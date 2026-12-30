"""Riftbound's private publication routes (#1085), through signed HTTP on a disposable Riftbound database and a public folder of
the test's own: what a collector can publish and take down, what reaches the public file, and what never does.

The Decks come from test_riftbound_deck_format_checks.py: made-up cards, loaded by the real writer, and made-up Standard rules.
The commands both games share are tested in test_publications.py and test_shared_publishing.py too, and the folder's rebuild and
restore in test_riftbound_public_store.py.
"""
import json
import os
import re
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from uuid import uuid4

import psycopg
import pytest
from psycopg.rows import dict_row
from psycopg.types.json import Jsonb
from pydantic import ValidationError

from app.core.publications import publish as shared
from app.core.publications.public_projection import FilePublicProjection
from app.games.riftbound.catalog import writer
from app.games.riftbound.publications import publications, store
from app.games.riftbound.publications.models import PublicSnapshot, StoredSnapshot
from test_riftbound_catalog_plan import price, product, pull
from test_riftbound_catalog_read_api import POKEMON_SECRET, entry, signed  # noqa: F401
from test_riftbound_catalog_track import admin, databases, fresh  # noqa: F401
from test_riftbound_deck_format_checks import CARDS, HELD, LEGAL, UNITS, Catalog, check, deck, game, user  # noqa: F401
from test_riftbound_decklist import import_deck
from test_riftbound_decks import change, detail
from test_riftbound_format_catalog import ORIGINS, RADIANCE, load
from test_riftbound_inventory_writes import ABSENT, add, call, create as create_location, ok, refused, tree
from test_title_rules import ADDRESS, PUBLISHED, REFUSED_ONCE_EACH

FINISHES = {UNITS[0]: 'Normal', UNITS[1]: 'Foil'}  # the source names no finish for the other cards
NUMBERS = {name: number for number, name in enumerate(CARDS, 1)}
TITLE = {'title': 'Public deck'}
DECK_ROUTES = [('GET', '/publication', None), ('POST', '/publication', TITLE), ('PUT', '/publication', TITLE),
               ('DELETE', '/publication', {}), ('PATCH', '/publication/visibility', {'visibility': 'listed'})]
TOKEN_ROUTES = [('DELETE', '', {}), ('PATCH', '/visibility', {'visibility': 'listed'})]
ROUTES = [(method, f'/api/decks/{ABSENT}{path}') for method, path, _ in DECK_ROUTES] + [('GET', '/api/publications')] + [
    (method, f"/api/publications/{'A' * 32}{path}") for method, path, _ in TOKEN_ROUTES]
BANNED, UNKNOWN = {UNITS[12]: 0, 'Called Shot': 1}, {UNITS[12]: 0, HELD: 1}
SET_DOMAINS = '''UPDATE riftbound_card_facts SET domains=%s
  WHERE printing_id=(SELECT printing_id FROM catalog_edition WHERE id=%s)'''


def load_radiance(url, changed=None):
    """Load the set with the real writer. ``changed`` gives a card other fields: {name: fields}."""
    fields = {**CARDS, **{name: {**CARDS[name], **new} for name, new in (changed or {}).items()}}
    products = [product(9000000 + number, f'{number:03d}/167', gid=RADIANCE, name=name, **fields[name])
                for name, number in NUMBERS.items()]
    prices = [price(9000000 + NUMBERS[name], finish) for name, finish in FINISHES.items()]
    with psycopg.connect(url, row_factory=dict_row) as conn:
        writer.apply_run(conn, [pull(products, prices, gid=RADIANCE)])


def query(url, statement, *args):
    with psycopg.connect(url, row_factory=dict_row) as conn:
        cursor = conn.execute(statement, args)
        return cursor.fetchall() if cursor.description else None


@pytest.fixture(scope='module')
def catalog(fresh):  # noqa: F811
    load_radiance(fresh[0])
    with psycopg.connect(fresh[0], row_factory=dict_row) as conn:
        for domain in ('Fury', 'Mind'):  # the second load disagrees with the first, so it holds the card
            load(conn, (9000100, HELD, '100/298', {'Domain': domain}), gid=ORIGINS)
    return Catalog(fresh[0], {row['display_name']: row['edition'] for row in query(fresh[0], '''
        SELECT i.display_name,e.id::text AS edition FROM catalog_edition e
        JOIN catalog_printing p ON p.id=e.printing_id JOIN catalog_identity i ON i.id=p.identity_id''')})


@pytest.fixture
def folder(game, tmp_path, monkeypatch):  # noqa: F811
    """Publishing is on and nothing is published, as after the owner's install steps."""
    folder = tmp_path / 'riftbound-public'
    monkeypatch.setenv('RIFTBOUND_PUBLIC_DIR', str(folder))
    monkeypatch.delenv('PUBLIC_PROJECTION_DIR', raising=False)
    monkeypatch.setenv('DATABASE_URL', 'postgresql://unused.invalid/pokemon')  # must never be opened
    query(game.url, 'DELETE FROM publication_command')
    query(game.url, 'DELETE FROM deck_publication')
    switch(game.url, True)
    with store.open_store().writer(initialize=True):
        pass
    return folder


@pytest.fixture
def cards_put_back(game):  # noqa: F811
    """For a test that changes the Catalog: the set is loaded as it was afterwards."""
    yield
    load_radiance(game.url)


def switch(url, on):
    with psycopg.connect(url) as conn:
        store.set_publishing(conn, on)


def by_deck(deck_id):
    return f'/api/decks/{deck_id}/publication'


def by_token(token):
    return f'/api/publications/{token}'


def send(game, user, method, path, body, key=None):  # noqa: F811
    return call(game, method, path, user, None if body is None else {**body, 'idempotency_key': str(key or uuid4())})


def publish(game, user, deck_id, title='Public deck', key=None):  # noqa: F811
    return send(game, user, 'POST', by_deck(deck_id), {'title': title}, key)


def republish(game, user, deck_id, title='Public deck', key=None):  # noqa: F811
    return send(game, user, 'PUT', by_deck(deck_id), {'title': title}, key)


def show(game, user, path, visibility, key=None):  # noqa: F811
    return send(game, user, 'PATCH', f'{path}/visibility', {'visibility': visibility}, key)


def revoke(game, user, path, key=None):  # noqa: F811
    return send(game, user, 'DELETE', path, {}, key)


def status(game, user, deck_id):  # noqa: F811
    return ok(call(game, 'GET', by_deck(deck_id), user))


def owned(game, user):  # noqa: F811
    return ok(call(game, 'GET', '/api/publications', user))['publications']


def stored(folder):
    """The published Decks in the public file, by token."""
    return json.loads((folder / 'current.json').read_text())['decks']


def cards(folder, token):
    return stored(folder)[token]['snapshot']['cards']


def rows(game):  # noqa: F811
    """Every stored publication and command."""
    return [query(game.url, f'SELECT * FROM {table} ORDER BY {key}')
            for table, key in (('deck_publication', 'token'), ('publication_command', 'sequence'))]


def everything(game, folder):  # noqa: F811
    return rows(game), (folder / 'current.json').read_bytes()


def expected_cards(url, quantities):
    """What the public file must say about a Deck List, from the cards as the source gave them."""
    refs = {row['display_name']: row for row in query(url, '''SELECT i.display_name,e.public_ref AS edition_ref,
        p.public_ref AS printing_ref FROM catalog_edition e JOIN catalog_printing p ON p.id=e.printing_id
        JOIN catalog_identity i ON i.id=p.identity_id''')}
    return [{'name': name, 'set_name': f'Synthetic Set {RADIANCE}', 'set_code': 'RAD',
             'collector_number': f'{NUMBERS[name]:03d}/167', 'finish': FINISHES.get(name, 'unspecified').lower(),
             'card_types': [CARDS[name].get('Card Type', 'Unit')],
             'domains': sorted(set(CARDS[name]['Domain'].split(';')) - {'None'}),
             'quantity': str(quantity), 'position': position, 'edition_ref': refs[name]['edition_ref'],
             'printing_ref': refs[name]['printing_ref']} for position, (name, quantity) in enumerate(quantities.items())]


def failing(*_):
    raise OSError('the disk is full')


def wait_until_blocked(url, holder, running):
    """Until something waits for a lock that the connection ``holder`` has."""
    deadline = time.monotonic() + 30
    with psycopg.connect(url, autocommit=True) as watch:
        while not watch.execute('''SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock'
                AND %s=ANY(pg_blocking_pids(pid))''', (holder,)).fetchone():
            assert not running.done() and time.monotonic() < deadline, 'it did not wait'
            time.sleep(0.01)


@pytest.mark.parametrize('method,path', ROUTES)
@pytest.mark.parametrize('case', ['no-headers', 'pokemon-key'])
def test_every_route_requires_a_riftbound_signed_user(game, method, path, case):  # noqa: F811
    body = b'' if method == 'GET' else b'{}'
    headers = {} if case == 'no-headers' else signed(method, path, secret=POKEMON_SECRET, body=body)
    response = game.http.request(method, path, headers={**headers, 'content-type': 'application/json'}, content=body or None)
    assert (response.status_code, response.json()) == (401, {'detail': 'Authentication required'})


def test_the_public_file_holds_exactly_the_listed_fields_and_nothing_private(game, user, deck, folder):  # noqa: F811
    made = deck()
    shelf = ok(create_location(game, user, 'Planted shelf'), 201)['location']['id']
    assert query(game.url, '''UPDATE collector_profile SET handle='planted_handle',handle_key='planted_handle',
        display_name='Planted Person' WHERE user_id=%s RETURNING user_id''', user)
    before = datetime.now(timezone.utc)
    published = ok(publish(game, user, made, '  Public deck '))
    token = published['token']
    assert published == {'token': token, 'version': 1, 'revoked': False} and re.fullmatch('[A-Za-z0-9_-]{32}', token)
    [record] = stored(folder).values()
    at = record['snapshot'].pop('published_at')
    assert before <= datetime.fromisoformat(at) <= datetime.now(timezone.utc)
    assert record == {'visibility': 'unlisted', 'snapshot': {
        'game': 'riftbound', 'title': 'Public deck', 'version': 1, 'target_format': 'standard', 'total': '56',
        'cards': expected_cards(game.url, LEGAL)}}
    names = [row['name'] for row in query(game.url, 'SELECT name FROM location WHERE owner_id=%s', user)]
    ids = [row['id'] for row in query(game.url, '''SELECT id::text FROM catalog_edition
        UNION SELECT id::text FROM catalog_printing UNION SELECT id::text FROM catalog_identity UNION SELECT id::text FROM catalog_generation
        UNION SELECT id::text FROM location''')]
    assert {'Planted shelf', 'Unsorted'} < set(names) and {made, shelf} < set(ids)
    text = (folder / 'current.json').read_text().lower()
    assert not [value for value in (user, 'planted', *names, *ids) if value.lower() in text]


def test_the_writer_refuses_a_field_that_is_not_listed_and_the_reader_drops_it(game, user, deck, folder):  # noqa: F811
    token = ok(publish(game, user, deck()))['token']
    snapshot = stored(folder)[token]['snapshot']
    first, *rest = snapshot['cards']
    assert PublicSnapshot.model_validate(snapshot).model_dump(mode='json') == snapshot
    for extra in ({**snapshot, 'owner_id': user}, {**snapshot, 'cards': [{**first, 'owned': '3'}, *rest]}):
        with pytest.raises(ValidationError):
            PublicSnapshot.model_validate(extra)
        assert StoredSnapshot.model_validate(extra).model_dump(mode='json') == snapshot


def test_owning_every_card_or_none_makes_no_difference_to_the_snapshot(game, user, deck, catalog, folder):  # noqa: F811
    collector = str(uuid4())
    none = deck()
    copies = [(catalog.editions[name], quantity) for name, quantity in LEGAL.items()]
    every = ok(import_deck(game, collector, 'Every card', copies), 201)['location']['id']
    for location in (every, tree(game, collector)['Unsorted']['id']):
        ok(add(game, collector, location, copies))
    tokens = [ok(publish(game, *who))['token'] for who in ((user, none), (collector, every))]
    snapshots = [stored(folder)[token]['snapshot'] for token in tokens]
    for snapshot in snapshots:
        del snapshot['published_at']
    assert snapshots[0] == snapshots[1] and snapshots[0]['cards'] == expected_cards(game.url, LEGAL)


def test_publish_and_republish_each_act_once_for_a_key(game, user, deck, catalog, folder):  # noqa: F811
    made, key = deck(), uuid4()
    first = ok(publish(game, user, made, key=key))
    after = everything(game, folder)
    assert ok(publish(game, user, made, key=key)) == first
    assert refused(publish(game, user, made, 'Other title', key)) == (409, 'IDEMPOTENCY_KEY_REUSED')
    assert refused(publish(game, user, made)) == (409, 'DECK_ALREADY_PUBLISHED')
    # An edit stays private until the Deck is republished.
    ok(change(game, user, made, 2, [(catalog.editions[UNITS[13]], 1)]))
    assert everything(game, folder) == after

    key = uuid4()
    second = ok(republish(game, user, made, 'New title', key))
    assert second == {**first, 'version': 2}
    [(token, record)] = stored(folder).items()
    snapshot = record['snapshot']
    assert (token, record['visibility'], snapshot['title'], snapshot['version'], snapshot['total']) == (
        first['token'], 'unlisted', 'New title', 2, '57')
    assert snapshot['cards'] == expected_cards(game.url, {**LEGAL, UNITS[13]: 1})
    after = everything(game, folder)
    assert ok(republish(game, user, made, 'New title', key)) == second
    assert refused(republish(game, user, made, 'Other title', key)) == (409, 'IDEMPOTENCY_KEY_REUSED')
    assert everything(game, folder) == after
    assert refused(republish(game, user, deck())) == (409, 'DECK_NOT_PUBLISHED')


@pytest.mark.parametrize('command', [publish, republish])
def test_publishing_and_republishing_refuse_the_same_titles_and_write_nothing(game, user, deck, folder, command):  # noqa: F811
    made = deck()
    if command is republish:
        ok(publish(game, user, made))
    before = everything(game, folder)
    for title, code in REFUSED_ONCE_EACH:
        answer = command(game, user, made, title)
        assert (answer.status_code, answer.json()) == (422, {'detail': {'code': code}}), ascii(title)
    assert everything(game, folder) == before
    for title in PUBLISHED:
        token = ok(command(game, user, made, title))['token']
        assert stored(folder)[token]['snapshot']['title'] == title
        command = republish


def test_a_title_from_before_the_rule_stays_until_the_deck_is_published_again(game, user, deck, folder, monkeypatch):  # noqa: F811
    made, taken_down, key, old = deck(), deck(), uuid4(), 'Cards at example.com'
    with monkeypatch.context() as patch:
        patch.setattr(shared, 'check_title', lambda title: None)
        first = ok(publish(game, user, made, old, key))
        other = ok(publish(game, user, taken_down, old))['token']
    token = first['token']

    def shown():
        return stored(folder)[token]['snapshot']['title'], stored(folder)[token]['visibility']
    assert shown() == (old, 'unlisted') and status(game, user, made)['title'] == old
    ok(show(game, user, by_deck(made), 'listed'))
    assert shown() == (old, 'listed')
    with monkeypatch.context() as patch:
        patch.setattr(os, 'replace', failing)
        assert show(game, user, by_token(token), 'unlisted').status_code == 503
    ok(show(game, user, by_token(token), 'unlisted'))
    assert shown() == (old, 'unlisted') and status(game, user, made)['projection_pending'] is False
    ok(revoke(game, user, by_deck(taken_down)))
    assert other not in stored(folder)

    before = everything(game, folder)
    assert refused(republish(game, user, made, old)) == (422, ADDRESS)
    assert ok(publish(game, user, made, old, key)) == first and everything(game, folder) == before
    assert ok(republish(game, user, made, 'Cards'))['version'] == 2 and shown() == ('Cards', 'unlisted')


@pytest.mark.parametrize('address', ['Deck', 'link', 'link of a deleted Deck'])
def test_list_unlist_and_revoke_each_act_once_for_a_key(game, user, deck, folder, address):  # noqa: F811
    made = deck()
    token = ok(publish(game, user, made))['token']
    snapshot, path = stored(folder)[token]['snapshot'], by_deck(made) if address == 'Deck' else by_token(token)
    if address == 'link of a deleted Deck':  # deleted by a release that left its publication active
        query(game.url, 'DELETE FROM location WHERE owner_id=%s AND id=%s', user, made)
        assert [row['deck_id'] for row in owned(game, user)] == [None]
    for visibility, other in (('listed', 'unlisted'), ('unlisted', 'listed')):
        key = uuid4()
        answer = ok(show(game, user, path, visibility, key))
        assert answer == {'token': token, 'version': 1, 'revoked': False}
        assert stored(folder) == {token: {'visibility': visibility, 'snapshot': snapshot}}
        after = everything(game, folder)
        assert ok(show(game, user, path, visibility, key)) == answer
        assert refused(show(game, user, path, other, key)) == (409, 'IDEMPOTENCY_KEY_REUSED')
        assert everything(game, folder) == after
    key = uuid4()
    gone = ok(revoke(game, user, path, key))
    assert gone == {'token': token, 'version': 1, 'revoked': True} and stored(folder) == {} and owned(game, user) == []
    after = everything(game, folder)
    assert ok(revoke(game, user, path, key)) == gone
    assert refused(show(game, user, path, 'listed', key)) == (409, 'IDEMPOTENCY_KEY_REUSED')
    for again in (revoke(game, user, path), show(game, user, path, 'listed')):
        assert refused(again) == (409, 'DECK_NOT_PUBLISHED' if address == 'Deck' else 'PUBLICATION_REVOKED')
    assert everything(game, folder) == after


def test_a_collector_reads_what_each_deck_has_published(game, user, deck, folder):  # noqa: F811
    first, second = deck(), deck()
    nothing = {'token': None, 'version': None, 'title': None, 'visibility': None, 'projection_pending': False, 'enabled': True}
    assert status(game, user, first) == nothing and owned(game, user) == []
    one, two = (ok(publish(game, user, made, title))['token'] for made, title in ((first, 'One'), (second, 'Two')))
    ok(show(game, user, by_deck(second), 'listed'))
    mine = {'token': one, 'version': 1, 'title': 'One', 'visibility': 'unlisted', 'projection_pending': False}
    assert status(game, user, first) == {**mine, 'enabled': True}
    assert owned(game, user) == [{**mine, 'deck_id': first},
                                 {**mine, 'token': two, 'title': 'Two', 'visibility': 'listed', 'deck_id': second}]
    ok(revoke(game, user, by_deck(first)))
    assert status(game, user, first) == nothing and [row['token'] for row in owned(game, user)] == [two]
    # Publishing again makes a new link.
    assert ok(publish(game, user, first))['token'] not in (one, two)


@pytest.mark.parametrize('result,changes', [('not_legal', BANNED), ('unknown', UNKNOWN)])
def test_only_a_legal_deck_can_be_published_and_any_deck_can_be_taken_down(
        game, user, deck, catalog, folder, result, changes):  # noqa: F811
    def refusal(response, made):
        assert response.status_code == 409
        answer = check(game, user, made)
        assert answer['status'] == result
        assert response.json() == {'detail': {'code': 'TARGET_FORMAT_NOT_LEGAL', 'target_format': 'standard',
                                              'format_checks': answer}}
    never, before = deck(changes), everything(game, folder)
    refusal(publish(game, user, never), never)
    assert everything(game, folder) == before and status(game, user, never)['token'] is None

    made, key = deck(), uuid4()
    first = ok(publish(game, user, made, key=key))
    ok(show(game, user, by_deck(made), 'listed'))
    ok(change(game, user, made, 2, [(catalog.editions[name], quantity) for name, quantity in changes.items()]))
    before = everything(game, folder)
    refusal(republish(game, user, made), made)
    assert ok(publish(game, user, made, key=key)) == first  # a stored publish answers as it did
    assert everything(game, folder) == before
    ok(show(game, user, by_deck(made), 'unlisted'))
    assert stored(folder)[first['token']]['visibility'] == 'unlisted'
    ok(revoke(game, user, by_deck(made)))
    assert stored(folder) == {}


CHANGES = {'a Deck List edit': 'TARGET_FORMAT_NOT_LEGAL', 'a card load': 'TARGET_FORMAT_NOT_LEGAL',
           'a corrected card': 'TARGET_FORMAT_NOT_LEGAL', 'turning publishing off': 'PUBLISHING_OFF'}


@pytest.mark.parametrize('what', CHANGES)
def test_a_change_after_the_check_waits_until_the_deck_is_published(
        game, user, deck, catalog, folder, monkeypatch, cards_put_back, what):  # noqa: F811
    made = deck()
    holder, checked, go, check_deck = [], threading.Event(), threading.Event(), publications.check_deck

    def pausing(conn, *args):
        result = check_deck(conn, *args)
        holder.append(conn.info.backend_pid)
        checked.set()
        assert go.wait(60)
        return result

    def correct_a_card():  # as every writer of the Catalog does it: its lock first
        with psycopg.connect(game.url) as conn:
            conn.execute('SELECT 1 FROM catalog_state WHERE singleton FOR UPDATE')
            conn.execute(SET_DOMAINS, (['Order'], catalog.editions[UNITS[0]]))
    changes = {'a Deck List edit': lambda: ok(change(game, user, made, 2, [(catalog.editions['Called Shot'], 1)])),
               'a card load': lambda: load_radiance(game.url, {UNITS[0]: {'Domain': 'Order'}}),
               'a corrected card': correct_a_card, 'turning publishing off': lambda: switch(game.url, False)}
    with ThreadPoolExecutor(2) as pool, monkeypatch.context() as patch:
        patch.setattr(publications, 'check_deck', pausing)
        try:
            publishing = pool.submit(publish, game, user, made)
            assert checked.wait(30)
            changing = pool.submit(changes[what])
            wait_until_blocked(game.url, holder[0], changing)
        finally:
            go.set()
        token = ok(publishing.result(30))['token']
        changing.result(30)
    assert cards(folder, token) == expected_cards(game.url, LEGAL)
    # The change did happen, and would have refused the Deck.
    assert refused(republish(game, user, made)) == (409, CHANGES[what])


def test_a_publish_waits_for_a_running_card_load_and_then_reads_the_new_cards(
        game, user, deck, catalog, folder, cards_put_back):  # noqa: F811
    made = deck()
    with ThreadPoolExecutor(1) as pool, psycopg.connect(game.url) as loading:
        loading.execute('SELECT 1 FROM catalog_state WHERE singleton FOR UPDATE')
        loading.execute(SET_DOMAINS, (['Chaos'], catalog.editions[UNITS[0]]))
        publishing = pool.submit(publish, game, user, made)
        wait_until_blocked(game.url, loading.info.backend_pid, publishing)
        loading.commit()
        token = ok(publishing.result(30))['token']
    assert [card['domains'] for card in cards(folder, token) if card['name'] == UNITS[0]] == [['Chaos']]


def test_a_publish_gives_up_on_a_long_card_load_so_that_others_can_take_their_decks_down(
        game, user, deck, folder, monkeypatch):  # noqa: F811
    made, other = deck(), deck()
    ok(publish(game, user, other))
    monkeypatch.setattr(publications, 'LOCK_TIMEOUT', '100ms')
    before = everything(game, folder)
    with psycopg.connect(game.url) as loading:
        loading.execute("SET idle_in_transaction_session_timeout='30s'")  # a publish that never gives up fails here, not hangs
        loading.execute('SELECT 1 FROM catalog_state WHERE singleton FOR UPDATE')
        assert refused(publish(game, user, made)) == (503, 'PUBLICATION_UNAVAILABLE')
        assert everything(game, folder) == before
        ok(revoke(game, user, by_deck(other)))
    ok(publish(game, user, made))


def test_a_failed_file_write_answers_503_and_the_next_command_completes_it(game, user, deck, folder, monkeypatch):  # noqa: F811
    made, other, key = deck(), deck(), uuid4()
    token = ok(publish(game, user, made, 'First'))['token']
    before = (folder / 'current.json').read_bytes()
    with monkeypatch.context() as patch:
        patch.setattr(os, 'replace', failing)
        assert refused(republish(game, user, made, 'Second', key)) == (503, 'PUBLICATION_UNAVAILABLE')
    assert (folder / 'current.json').read_bytes() == before
    waiting = status(game, user, made)
    assert (waiting['version'], waiting['title'], waiting['projection_pending']) == (2, 'Second', True)
    assert [row['projection_pending'] for row in owned(game, user)] == [True]
    ok(publish(game, user, other))  # any command finishes it, not only a retry
    assert (stored(folder)[token]['snapshot']['title'], stored(folder)[token]['snapshot']['version']) == ('Second', 2)
    assert status(game, user, made)['projection_pending'] is False
    after = everything(game, folder)
    assert ok(republish(game, user, made, 'Second', key))['version'] == 2 and everything(game, folder) == after


def test_an_older_publish_never_undoes_a_revoke(game, user, deck, folder, monkeypatch):  # noqa: F811
    made, first, taken_down, late = deck(), uuid4(), uuid4(), uuid4()
    published = ok(publish(game, user, made, key=first))
    with monkeypatch.context() as patch:
        patch.setattr(os, 'replace', failing)
        assert refused(revoke(game, user, by_deck(made), taken_down)) == (503, 'PUBLICATION_UNAVAILABLE')
    assert list(stored(folder)) == [published['token']]
    # The link still opens, so neither read says that the Deck is down.
    assert (status(game, user, made)['token'], status(game, user, made)['projection_pending']) == (None, True)
    assert [(row['token'], row['projection_pending']) for row in owned(game, user)] == [(published['token'], True)]
    # Its own retry is not needed: replaying the publish delivers the revoke.
    assert ok(publish(game, user, made, key=first)) == published and stored(folder) == {}
    assert ok(revoke(game, user, by_deck(made), taken_down))['revoked'] is True
    assert status(game, user, made)['projection_pending'] is False and owned(game, user) == []

    again = ok(publish(game, user, made))
    with monkeypatch.context() as patch:
        patch.setattr(os, 'replace', failing)
        assert republish(game, user, made, 'Late', late).status_code == 503
    ok(revoke(game, user, by_token(again['token'])))
    assert ok(republish(game, user, made, 'Late', late))['revoked'] is False and stored(folder) == {}


def test_anything_but_the_callers_own_answers_as_a_missing_one(game, user, deck, folder, monkeypatch):  # noqa: F811
    theirs, revoked = deck(), deck()
    token = ok(publish(game, user, theirs))['token']
    old = ok(publish(game, user, revoked))['token']
    ok(revoke(game, user, by_token(old)))
    stranger = str(uuid4())
    not_a_deck, before = tree(game, stranger)['Unsorted']['id'], everything(game, folder)

    def answers(method, paths, body):
        return {(answer.status_code, answer.content, answer.headers['content-type'])
                for answer in (send(game, stranger, method, path, body) for path in paths)}

    def missing(code):
        return {(404, json.dumps({'detail': {'code': code}}, separators=(',', ':')).encode(), 'application/json')}
    for usable in (True, False):  # nor does an outage of the public folder tell them apart
        if not usable:
            monkeypatch.delenv('RIFTBOUND_PUBLIC_DIR')
        for method, path, body in DECK_ROUTES:
            asked = [f'/api/decks/{deck_id}{path}' for deck_id in (theirs, revoked, not_a_deck, uuid4())]
            assert answers(method, asked, body) == missing('DECK_NOT_FOUND'), (method, path)
        for method, path, body in TOKEN_ROUTES:
            asked = [by_token(link) + path for link in (token, old, 'A' * 32, 'A' * 31, 'A' * 31 + '~')]
            assert answers(method, asked, body) == missing('PUBLICATION_NOT_FOUND'), (method, path)
        assert owned(game, stranger) == []
    assert everything(game, folder) == before


@pytest.mark.parametrize('off', ['off', 'no row'])
def test_with_publishing_off_a_deck_can_only_be_taken_down(game, user, deck, folder, off):  # noqa: F811
    made, other, key = deck(), deck(), uuid4()
    first = ok(publish(game, user, made, key=key))
    link = by_token(first['token'])
    ok(show(game, user, link, 'listed'))
    switch(game.url, False)
    if off == 'no row':
        query(game.url, 'DELETE FROM riftbound_publishing_setting')
    before = everything(game, folder)
    for refusal in (publish(game, user, other), republish(game, user, made), show(game, user, by_deck(made), 'listed'),
                    show(game, user, link, 'listed')):
        assert (refusal.status_code, refusal.json()) == (409, {'detail': {'code': 'PUBLISHING_OFF'}})
    assert ok(publish(game, user, made, key=key)) == first
    assert everything(game, folder) == before
    assert [status(game, user, deck_id)['enabled'] for deck_id in (made, other)] == [False, False]
    ok(show(game, user, by_deck(made), 'unlisted'))
    assert stored(folder)[first['token']]['visibility'] == 'unlisted'
    ok(revoke(game, user, link))
    assert stored(folder) == {}


@pytest.mark.parametrize('broken', ['no folder', 'relative folder', 'restore waiting'])
def test_without_a_usable_public_folder_no_command_runs_and_pokemons_is_never_used(
        game, user, deck, folder, tmp_path, monkeypatch, broken):  # noqa: F811
    made, other = deck(), deck()
    token = ok(publish(game, user, made))['token']
    pokemon = FilePublicProjection(tmp_path / 'pokemon')
    with pokemon.writer(initialize=True):
        pass
    monkeypatch.setenv('PUBLIC_PROJECTION_DIR', str(pokemon.directory))
    if broken == 'no folder':
        monkeypatch.delenv('RIFTBOUND_PUBLIC_DIR')
    elif broken == 'relative folder':
        monkeypatch.chdir(tmp_path)
        monkeypatch.setenv('RIFTBOUND_PUBLIC_DIR', folder.name)
    else:
        (folder / store.MARKER).write_text('synthetic.dump\n')

    def files():
        return {path: path.read_bytes() for path in tmp_path.rglob('*') if path.is_file()}
    before = rows(game), files()
    for command in (publish(game, user, other), republish(game, user, made),
                    *(command for path in (by_deck(made), by_token(token)) for command in (
                        show(game, user, path, 'listed'), show(game, user, path, 'unlisted'), revoke(game, user, path)))):
        assert (command.status_code, command.json()) == (503, {'detail': {'code': 'PUBLICATION_UNAVAILABLE'}})
    assert (rows(game), files()) == before
    assert status(game, user, made)['token'] == token and [row['token'] for row in owned(game, user)] == [token]
    assert check(game, user, other)['status'] == 'legal' and ok(detail(game, user, other))['deck']['id'] == other


def rewrite(game, folder, token, change_snapshot):  # noqa: F811
    """Change a stored snapshot in the public file, as another release would have written it, and return its text there."""
    path = folder / 'current.json'
    state = json.loads(path.read_text())
    change_snapshot(state['decks'][token]['snapshot'])
    # Every snapshot in the file came through PostgreSQL, which orders its keys.
    [row] = query(game.url, 'SELECT %s AS record', Jsonb(state['decks'][token]))
    state['decks'][token] = row['record']
    path.write_text(json.dumps(state, ensure_ascii=False, separators=(',', ':')))
    return snapshot_text(folder, token)


def snapshot_text(folder, token):
    return json.dumps(stored(folder)[token]['snapshot'], ensure_ascii=False, separators=(',', ':'))


def test_a_field_from_a_newer_release_survives_list_and_unlist_unchanged(game, user, deck, folder):  # noqa: F811
    made = deck()
    token = ok(publish(game, user, made))['token']

    def newer(snapshot):
        snapshot.update(later_field={'note': 'é'}, published_at='2026-12-26T03:04:05.120000+00:00')
        snapshot['cards'][0]['later_field'] = 1
    before = rewrite(game, folder, token, newer)
    assert before.count('later_field') == 2
    for path, visibility in ((by_deck(made), 'listed'), (by_token(token), 'unlisted')):
        answer = ok(show(game, user, path, visibility))
        assert answer == {'token': token, 'version': 1, 'revoked': False}
        assert stored(folder)[token]['visibility'] == visibility and snapshot_text(folder, token) == before


@pytest.mark.parametrize('game_name', [None, 'pokemon'])
def test_a_snapshot_that_is_not_riftbounds_is_never_listed_and_can_be_revoked(
        game, user, deck, folder, game_name):  # noqa: F811
    made = deck()
    token = ok(publish(game, user, made))['token']
    rewrite(game, folder, token, lambda snapshot: snapshot.pop('game') if game_name is None else snapshot.update(game=game_name))
    before = everything(game, folder)
    for path in (by_deck(made), by_token(token)):
        for visibility in ('listed', 'unlisted'):
            assert refused(show(game, user, path, visibility)) == (503, 'PUBLICATION_UNAVAILABLE')
    assert everything(game, folder) == before
    ok(revoke(game, user, by_deck(made)))
    assert stored(folder) == {}
