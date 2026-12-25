"""A collector's Collection preferences on the account (#793) through signed HTTP against PostgreSQL.

``GET /api/settings/preferences`` answers every preference the game keeps, with the default for any the collector never
set, and the preferences revision. ``PUT`` names only the preferences it changes: last writer wins per preference, a stale
revision merges, a first upload fills only what the account lacks, and a replay answers as it did. A write never touches
the owner row, so the inventory and settings revisions stay put and the inventory Undo cleanup trigger never fires.
Pokémon runs on the gate's database; the last tests run both games' apps, each on its own database.
"""
import os
from concurrent.futures import ThreadPoolExecutor
from uuid import uuid4

import psycopg
import pytest
from psycopg.types.json import Jsonb

from test_holdings import call, client
from test_riftbound_catalog_read_api import entry, rb  # noqa: F401
from test_riftbound_catalog_track import admin, databases, fresh  # noqa: F401
from test_riftbound_inventory_writes import call as game_call, games, ok  # noqa: F401

PATH = '/api/settings/preferences'
DEFAULTS = {'sort': 'name-asc', 'layout': 'spread', 'card_size': 'small', 'names': False, 'prices': False}


def new_owner():
    return f'preferences-{uuid4()}'


def read(owner):
    response = call('GET', PATH, owner)
    assert response.status_code == 200, response.text
    return response.json()


def write(owner, changes, revision, key=None, first_upload=False):
    return call('PUT', PATH, owner, {'changes': changes, 'revision': revision, 'first_upload': first_upload,
                                     'idempotency_key': str(key or uuid4())})


def written(owner, changes, revision, **options):
    response = write(owner, changes, revision, **options)
    assert response.status_code == 200, response.text
    return response.json()


def store(owner, document, revision=1):
    """Stores ``document`` as the owner's Pokémon preferences, as an older or newer release might have written it."""
    read(owner)
    with psycopg.connect(os.environ['DATABASE_URL']) as conn:
        conn.execute("INSERT INTO collector_preferences(owner_id,game,preferences,revision) VALUES (%s,'pokemon',%s,%s)",
                     (owner, Jsonb(document), revision))


def test_a_new_account_reads_every_default_at_revision_zero():
    owner = new_owner()
    assert read(owner) == {'preferences': DEFAULTS, 'revision': 0}


def test_preferences_need_a_signed_request():
    assert client.get(PATH).status_code == 401
    body = {'changes': {'sort': 'set-asc'}, 'revision': 0, 'idempotency_key': str(uuid4())}
    assert client.put(PATH, json=body).status_code == 401


def test_a_change_sets_only_the_preferences_it_names_and_reads_back():
    owner = new_owner()
    first = written(owner, {'sort': 'set-desc', 'card_size': 'medium'}, 0)
    assert first == {'preferences': {**DEFAULTS, 'sort': 'set-desc', 'card_size': 'medium'}, 'revision': 1}
    second = written(owner, {'prices': True}, 1)
    assert second == {'preferences': {**DEFAULTS, 'sort': 'set-desc', 'card_size': 'medium', 'prices': True},
                      'revision': 2}
    assert read(owner) == second


def test_a_stale_revision_merges_per_preference_instead_of_failing():
    """Two devices read revision 1 and change different preferences: both keep their change. The same preference
    changed twice keeps the later write."""
    owner = new_owner()
    written(owner, {'names': True}, 0)
    laptop = written(owner, {'card_size': 'medium'}, 1)
    phone = written(owner, {'sort': 'quantity-desc'}, 1)
    assert laptop['revision'] == 2
    assert phone == {'preferences': {**DEFAULTS, 'names': True, 'card_size': 'medium', 'sort': 'quantity-desc'},
                     'revision': 3}
    assert written(owner, {'card_size': 'small'}, 2)['preferences']['card_size'] == 'small'
    assert read(owner)['preferences'] == {**DEFAULTS, 'names': True, 'card_size': 'small', 'sort': 'quantity-desc'}


def test_two_writes_at_once_both_keep_their_change():
    owner = new_owner()
    read(owner)
    with ThreadPoolExecutor(2) as pool:
        results = list(pool.map(lambda changes: write(owner, changes, 0), ({'prices': True}, {'sort': 'set-asc'})))
    assert [response.status_code for response in results] == [200, 200]
    assert read(owner) == {'preferences': {**DEFAULTS, 'prices': True, 'sort': 'set-asc'}, 'revision': 2}


def test_a_first_upload_reaches_only_an_account_with_no_preferences():
    """A device's stored choices reach an account once; a second device's upload changes nothing and the account wins."""
    owner = new_owner()
    laptop = written(owner, {'sort': 'set-desc'}, 0, first_upload=True)
    assert laptop == {'preferences': {**DEFAULTS, 'sort': 'set-desc'}, 'revision': 1}
    # The phone stored medium cards and another sort; the account keeps the laptop's choices, card size included.
    phone = written(owner, {'sort': 'name-desc', 'card_size': 'medium'}, 0, first_upload=True)
    assert phone == laptop
    assert read(owner) == laptop
    # An ordinary change still replaces the preference.
    assert written(owner, {'card_size': 'medium'}, 1)['preferences'] == {**DEFAULTS, 'sort': 'set-desc',
                                                                         'card_size': 'medium'}


def test_a_change_to_the_current_value_leaves_the_revision():
    owner = new_owner()
    once = written(owner, {'names': True}, 0)
    assert written(owner, {'names': True}, 1) == once


def test_the_write_is_idempotent_and_a_replay_answers_as_it_did_then():
    owner = new_owner()
    key = uuid4()
    first = written(owner, {'sort': 'set-asc'}, 0, key=key)
    assert written(owner, {'sort': 'set-asc'}, 0, key=key) == first
    assert read(owner)['revision'] == 1
    # A later change doesn't alter the replay, and the replay doesn't undo the later change.
    written(owner, {'sort': 'name-desc'}, 1)
    assert written(owner, {'sort': 'set-asc'}, 0, key=key) == first
    assert read(owner) == {'preferences': {**DEFAULTS, 'sort': 'name-desc'}, 'revision': 2}
    reused = write(owner, {'sort': 'quantity-asc'}, 0, key=key)
    assert reused.status_code == 409 and reused.json()['detail']['code'] == 'IDEMPOTENCY_KEY_REUSED'


@pytest.mark.parametrize('changes', [
    {'sort': 'price-desc'}, {'card_size': 'large'}, {'layout': 'stacked'}, {'names': 'true'}, {'names': 1}, {'prices': None}, {'sort': True},
    {'card_size': 'm' * 41}, {'': True},
])
def test_a_value_the_preference_never_takes_is_refused_and_changes_nothing(changes):
    owner = new_owner()
    response = write(owner, changes, 0)
    assert response.status_code == 422, changes
    assert read(owner) == {'preferences': DEFAULTS, 'revision': 0}


def test_a_malformed_command_is_refused():
    owner = new_owner()
    assert call('PUT', PATH, owner, {'changes': {}, 'idempotency_key': str(uuid4())}).status_code == 422
    assert call('PUT', PATH, owner, {'changes': {}, 'revision': 0}).status_code == 422
    assert call('PUT', PATH, owner, {'changes': ['sort'], 'revision': 0, 'idempotency_key': str(uuid4())}).status_code == 422
    assert write(owner, {}, -1).status_code == 422
    assert write(owner, {f'name{n}': True for n in range(21)}, 0).status_code == 422


def test_a_preference_the_game_does_not_keep_is_ignored_on_write():
    owner = new_owner()
    assert written(owner, {'filters': 'Energy', 'theme': 'dark', 'names': True}, 0) == {
        'preferences': {**DEFAULTS, 'names': True}, 'revision': 1}


def test_a_read_takes_the_default_for_a_missing_unknown_or_malformed_stored_value():
    """The server reads its document as the web's parsePrefs reads browser storage: every preference has a value."""
    owner = new_owner()
    store(owner, {'sort': 'price-desc', 'card_size': 'medium', 'names': 'yes', 'prices': 1, 'future': {'any': 'thing'}})
    assert read(owner) == {'preferences': {**DEFAULTS, 'card_size': 'medium'}, 'revision': 1}
    # The account has a document, so a first upload changes nothing; a change replaces the malformed value, and what a
    # newer release stored stays.
    assert written(owner, {'sort': 'set-asc', 'card_size': 'small'}, 1, first_upload=True) == read(owner)
    assert written(owner, {'sort': 'set-asc'}, 1)['preferences'] == {**DEFAULTS, 'sort': 'set-asc', 'card_size': 'medium'}
    with psycopg.connect(os.environ['DATABASE_URL']) as conn:
        stored = conn.execute("SELECT preferences FROM collector_preferences WHERE owner_id=%s", (owner,)).fetchone()[0]
    assert stored['future'] == {'any': 'thing'}


def test_preferences_belong_to_one_account():
    owner, other = new_owner(), new_owner()
    written(owner, {'prices': True}, 0)
    assert read(other) == {'preferences': DEFAULTS, 'revision': 0}


def test_a_preference_write_never_touches_the_owner_row():
    """No inventory revision, no settings revision, and no inventory Undo cleanup: an expired Undo record that the
    cleanup trigger (AFTER UPDATE OF revision ON inventory_owner) would delete is still there."""
    owner = new_owner()
    read(owner)
    with psycopg.connect(os.environ['DATABASE_URL']) as conn:
        conn.execute("""INSERT INTO inventory_undo(id,owner_id,action,destination_id,source_count,payload,expires_at)
                        VALUES (%s,%s,'add',%s,0,'{}',now() - interval '1 hour')""", (uuid4(), owner, uuid4()))
        before = conn.execute('SELECT revision,settings_revision FROM inventory_owner WHERE user_id=%s', (owner,)).fetchone()
    written(owner, {'sort': 'set-asc'}, 0)
    written(owner, {'prices': True}, 0, first_upload=True)
    with psycopg.connect(os.environ['DATABASE_URL']) as conn:
        assert conn.execute('SELECT revision,settings_revision FROM inventory_owner WHERE user_id=%s', (owner,)).fetchone() == before
        assert conn.execute('SELECT count(*) FROM inventory_undo WHERE owner_id=%s', (owner,)).fetchone()[0] == 1
    assert call('GET', '/api/collection/revision', owner).json()['owner_revision'] == before[0]


def test_each_game_keeps_its_own_preferences_on_its_own_database(games):  # noqa: F811
    """Riftbound keeps layout, card size, Names and Prices; Pokémon also sort. One user id in both games: a write in one never
    reaches the other."""
    rb, pk = games['riftbound'], games['pokemon']
    user = str(uuid4())
    assert ok(game_call(rb, 'GET', PATH, user)) == {
        'preferences': {'layout': 'spread', 'card_size': 'small', 'names': False, 'prices': False}, 'revision': 0}
    command = {'changes': {'layout': 'piles', 'card_size': 'medium', 'sort': 'set-asc', 'prices': True}, 'revision': 0,
               'idempotency_key': str(uuid4())}
    assert ok(game_call(rb, 'PUT', PATH, user, command)) == {
        'preferences': {'layout': 'piles', 'card_size': 'medium', 'names': False, 'prices': True}, 'revision': 1}
    assert ok(game_call(pk, 'GET', PATH, user)) == {'preferences': DEFAULTS, 'revision': 0}
    # The same key in the other game's database is that game's own command.
    assert ok(game_call(pk, 'PUT', PATH, user, command))['preferences'] == {
        **DEFAULTS, 'layout': 'piles', 'card_size': 'medium', 'sort': 'set-asc', 'prices': True}
    assert ok(game_call(rb, 'GET', PATH, user))['preferences'] == {
        'layout': 'piles', 'card_size': 'medium', 'names': False, 'prices': True}
    for game, url in ((rb, rb.url), (pk, pk.url)):
        with psycopg.connect(url) as conn:
            assert conn.execute('SELECT game FROM collector_preferences WHERE owner_id=%s', (user,)).fetchall() == [
                (('riftbound' if game is rb else 'pokemon'),)]
