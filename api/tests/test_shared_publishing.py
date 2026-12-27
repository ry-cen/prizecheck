"""Publishing's shared code uses only the database, public folder and cursor key it is given (#1083): a second game's
commands, reads and cursors never meet Pokémon's in one process."""
import json
import os
import subprocess
import sys
import time
from dataclasses import replace
from pathlib import Path
from types import SimpleNamespace
from uuid import uuid4

import psycopg
import pytest
from fastapi import HTTPException
from psycopg.rows import dict_row
from pydantic import BaseModel

from app.core.decks.deck_deletion import DeleteDeck, delete_deck
from app.core.publications import discovery
from app.core.publications.active_snapshot import SnapshotChanged, SnapshotGone, SnapshotReader, snapshot_digest
from app.core.publications.public_projection import FilePublicProjection
from app.core.publications.publish import PublishCommand, RevokeCommand, VisibilityCommand, mutate
from app.games.riftbound.runtime import RIFTBOUND
from test_riftbound_catalog_track import admin, databases, fresh  # noqa: F401

API = Path(__file__).resolve().parents[1]
A = 'A' * 32
HEADERS = {'X-Robots-Tag': 'noindex, nofollow'}


class CardList(BaseModel):
    title: str
    version: int


def store_in(directory):
    store = FilePublicProjection(directory)
    with store.writer(initialize=True):
        pass
    return store


def record(title, version=1, visibility='listed'):
    return {'visibility': visibility, 'snapshot': {'title': title, 'version': version}}


@pytest.fixture
def game(fresh, tmp_path, monkeypatch):  # noqa: F811
    """A second game: its own database and folder, with every setting of Pokémon's publishing taken away."""
    for name in ('DATABASE_URL', 'INTERNAL_AUTH_SECRET', 'PUBLIC_PROJECTION_DIR'):
        monkeypatch.delenv(name, raising=False)
    owner, deck, store, refused = str(uuid4()), uuid4(), store_in(tmp_path / 'second'), []

    def connect(**options):
        return psycopg.connect(fresh[0], row_factory=dict_row, **options)

    with connect() as conn:
        conn.execute('INSERT INTO inventory_owner(user_id) VALUES (%s)', (owner,))
        conn.execute("INSERT INTO location(id,owner_id,name,kind) VALUES (%s,%s,'Deck','deck')", (deck, owner))

    def allow(conn, action, command):
        if action in refused or getattr(command, 'visibility', None) in refused:
            raise HTTPException(409, {'code': 'PUBLISHING_OFF'})

    def run(action, command):
        return mutate(deck, command, owner, action, connect=connect, open_store=lambda: store, allow=allow,
                      legal=lambda conn, owner, deck_id: 'standard', snapshot_model=CardList,
                      snapshot=lambda conn, owner, deck_id, title, version, target_format: {'title': title, 'version': version})
    return SimpleNamespace(run=run, store=store, refused=refused, connect=connect, owner=owner, deck=deck)


def publish(title='Deck'):
    return PublishCommand(title=title, idempotency_key=uuid4())


def test_commands_write_only_to_the_database_and_folder_they_are_given(game, tmp_path, monkeypatch):
    first = store_in(tmp_path / 'first')
    monkeypatch.setenv('PUBLIC_PROJECTION_DIR', str(tmp_path / 'first'))
    before = first.path.read_bytes()
    token = game.run('publish', publish())['token']
    assert game.run('republish', publish('Again')) == {'token': token, 'version': 2, 'revoked': False}
    game.run('visibility', VisibilityCommand(visibility='listed', idempotency_key=uuid4()))
    assert game.store.read() == {token: record('Again', 2)}
    assert game.run('revoke', RevokeCommand(idempotency_key=uuid4()))['revoked']
    assert game.store.read() == {} and first.path.read_bytes() == before
    with game.connect() as conn:
        assert conn.execute('SELECT count(*) AS n FROM publication_command WHERE owner_id=%s AND projected',
                            (game.owner,)).fetchone()['n'] == 4


def test_deleting_a_deck_unpublishes_it_in_its_own_game_only(game, tmp_path, monkeypatch):
    first = store_in(tmp_path / 'first')
    first.apply(A, record('Other game'))
    monkeypatch.setenv('PUBLIC_PROJECTION_DIR', str(tmp_path / 'first'))
    token = game.run('publish', publish())['token']

    def delete(open_store):
        return delete_deck(game.deck, DeleteDeck(name='Deck', version=1, idempotency_key=uuid4()), game.owner,
                           replace(RIFTBOUND, connect=game.connect, public_store=open_store))
    # A game that publishes without naming its store can't delete a published Deck, rather than leave it public.
    with pytest.raises(RuntimeError):
        delete(None)
    assert list(game.store.read()) == [token]
    assert delete(lambda: game.store)['deleted_id'] == str(game.deck)
    assert game.store.read() == {} and list(first.read()) == [A]


def test_the_game_can_refuse_any_command_and_a_refusal_writes_nothing(game):
    published = publish()
    done = game.run('publish', published)
    before = game.store.path.read_bytes()
    game.refused[:] = ['publish', 'republish', 'listed']
    for action, command in (('publish', publish()), ('republish', publish()),
                            ('visibility', VisibilityCommand(visibility='listed', idempotency_key=uuid4()))):
        with pytest.raises(HTTPException) as refusal:
            game.run(action, command)
        assert refusal.value.detail == {'code': 'PUBLISHING_OFF'}, action
    assert game.store.path.read_bytes() == before
    with game.connect() as conn:
        assert conn.execute('SELECT count(*) AS n FROM publication_command WHERE owner_id=%s', (game.owner,)).fetchone()['n'] == 1
    # A stored command still replays, and the commands the game allows still run.
    assert game.run('publish', published) == done
    assert game.run('visibility', VisibilityCommand(visibility='unlisted', idempotency_key=uuid4()))['version'] == 1
    assert game.run('revoke', RevokeCommand(idempotency_key=uuid4()))['revoked']


def test_two_stores_in_one_process_never_answer_with_each_others_decks(tmp_path):
    first, second = store_in(tmp_path / 'first'), store_in(tmp_path / 'second')
    first.apply(A, record('One'))
    second.apply(A, record('Two'))
    assert first.path.stat().st_size == second.path.stat().st_size  # the same token, revision and size

    def parse(token, stored):  # shared by both, as the reads keep what they work out by this function
        return SimpleNamespace(token=token, version=stored['snapshot']['version'], title=stored['snapshot']['title'],
                               digest=snapshot_digest(stored['snapshot']))

    def answers(store):
        listed, revision = discovery.listed_snapshots(parse=parse, open_store=lambda: store, headers=HEADERS)
        reader = SnapshotReader(record=lambda token, timeout: store.read_record(token, timeout), parse=parse)
        active = reader.read_active(A, 1, deadline=time.monotonic() + 5)
        reader.revalidate(active, deadline=time.monotonic() + 5)
        return [found.title for _, found in listed], revision, active.title, reader

    for _ in range(3):
        assert answers(first)[:3] == (['One'], 1, 'One')
        assert answers(second)[:3] == (['Two'], 1, 'Two')
    readers = answers(first)[3], answers(second)[3]
    active = readers[0].read_current(A, deadline=time.monotonic() + 5)
    with pytest.raises(SnapshotChanged):
        readers[1].revalidate(active, deadline=time.monotonic() + 5)
    first.apply(A, None)
    with pytest.raises(SnapshotGone):
        readers[0].read_current(A, deadline=time.monotonic() + 5)
    assert readers[1].read_current(A, deadline=time.monotonic() + 5).title == 'Two'


def test_a_cursor_works_only_with_the_key_and_list_state_it_was_made_with():
    # A list's state is Pokémon's revision number, or another game's hash of its Listed Decks.
    key, headers = ['2026-12-26T00:00:00+00:00', A], {**HEADERS, 'X-Test': 'given'}
    for state, moved, other_kind in ((7, 8, 'hash'), ('hash', 'other', 7)):
        cursor = discovery.cursor_encode('q', None, state, key, secret=lambda: b'one')

        def refusal(state, secret):
            with pytest.raises(HTTPException) as caught:
                discovery.cursor_decode(cursor, 'q', None, state, secret=lambda: secret, headers=headers)
            assert caught.value.headers == headers
            return caught.value.status_code, caught.value.detail['code']
        assert discovery.cursor_decode(cursor, 'q', None, state, secret=lambda: b'one', headers=headers) == tuple(key)
        assert refusal(moved, b'one') == (409, 'DISCOVERY_CHANGED')
        assert refusal(other_kind, b'one') == (400, 'INVALID_CURSOR')
        assert refusal(state, b'two') == (400, 'INVALID_CURSOR')


def test_the_shared_modules_load_no_games_database_identity_or_code():
    script = ('import sys, json\n'
              'from app.core.publications import active_snapshot, discovery, public_projection, publish\n'
              "print(json.dumps([m for m in sys.modules if m in ('app.db', 'app.identity', 'app.main') or m.startswith('app.games')]))\n")
    env = {key: value for key, value in os.environ.items() if key not in ('DATABASE_URL', 'INTERNAL_AUTH_SECRET')}
    done = subprocess.run([sys.executable, '-c', script], cwd=API, env=env, capture_output=True, text=True, timeout=120)
    assert done.returncode == 0, done.stderr
    assert json.loads(done.stdout) == []
