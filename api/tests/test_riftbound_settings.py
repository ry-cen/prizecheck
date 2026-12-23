"""Riftbound's account settings (#944), served by the game-free core routes the Riftbound runtime declares, against a
disposable migrated Riftbound database: the Want List counting setting, the Want List that follows it, and
Pokémon's own setting, which it never touches. The commands themselves are tested in test_settings.py."""
import json
from uuid import uuid4

import psycopg
import pytest

from test_riftbound_catalog_read_api import POKEMON_SECRET, entry, rb, signed  # noqa: F401
from test_riftbound_catalog_track import admin, databases, fresh  # noqa: F401
from test_riftbound_decks import change, create
from test_riftbound_inventory_writes import (add, call, editions, game, games, ok, pokemon_edition, refused,  # noqa: F401
                                             revision, tree)
from test_riftbound_want_list import needs, want_list

SETTINGS = '/api/settings'
COUNTING = '/api/settings/want-list-counting'
DEFAULT = {'want_list_counting': 'all_at_once', 'revision': 1}


def settings(game, user):
    return ok(call(game, 'GET', SETTINGS, user))


def choose(game, user, counting, settings_revision, key=None):
    return call(game, 'PUT', COUNTING, user, {'want_list_counting': counting, 'revision': settings_revision,
                                              'idempotency_key': str(key or uuid4())})


def figures(game, user):
    """How the Want List says it counts, and the copies it says to get."""
    body = ok(want_list(game, user))
    return body['want_list_counting'], body['to_get']


@pytest.mark.parametrize('method,path', [('GET', SETTINGS), ('PUT', COUNTING)])
@pytest.mark.parametrize('case', ['no-headers', 'pokemon-key'])
def test_settings_require_a_riftbound_signed_user(rb, method, path, case):  # noqa: F811
    body = b'' if method == 'GET' else json.dumps(
        {'want_list_counting': 'one_at_a_time', 'revision': 1, 'idempotency_key': str(uuid4())}).encode()
    headers = {} if case == 'no-headers' else signed(method, path, secret=POKEMON_SECRET, body=body)
    response = rb.http.request(method, path, headers={**headers, 'content-type': 'application/json'}, content=body or None)
    assert (response.status_code, response.json()) == (401, {'detail': 'Authentication required'})


def test_a_new_account_counts_every_deck_built_at_once_and_has_its_unsorted(game):  # noqa: F811
    user = str(uuid4())
    assert settings(game, user) == DEFAULT
    assert list(tree(game, user)) == ['Unsorted']


def test_each_choice_is_saved_and_changes_the_want_list(game):  # noqa: F811
    normal, _, _ = editions(game.url)
    user = str(uuid4())
    root = tree(game, user)['Unsorted']['id']
    older = ok(create(game, user, 'Older'), 201)['location']['id']
    newer = ok(create(game, user, 'Newer'), 201)['location']['id']
    ok(change(game, user, older, 1, [(normal, 3)]))
    ok(change(game, user, newer, 1, [(normal, 3)]))
    ok(add(game, user, root, [(normal, 2)]))
    inventory = revision(game, user)

    # Every Deck built at once: the older Deck counts both copies, so the newer one needs all of its own.
    body = ok(want_list(game, user))
    assert (body['want_list_counting'], needs(body), body['to_get']) == (
        'all_at_once', {'Older': {normal: '1'}, 'Newer': {normal: '3'}}, '4')
    assert ok(want_list(game, user, newer))['to_get'] == '3'

    assert ok(choose(game, user, 'one_at_a_time', 1)) == {'want_list_counting': 'one_at_a_time', 'revision': 2}
    assert settings(game, user) == {'want_list_counting': 'one_at_a_time', 'revision': 2}
    # One Deck at a time: both Decks count the same two copies, and one more copy completes either.
    body = ok(want_list(game, user))
    assert (body['want_list_counting'], needs(body), body['to_get']) == (
        'one_at_a_time', {'Older': {normal: '1'}, 'Newer': {normal: '1'}}, '1')
    assert ok(want_list(game, user, newer))['to_get'] == '1'

    assert ok(choose(game, user, 'all_at_once', 2)) == {'want_list_counting': 'all_at_once', 'revision': 3}
    assert settings(game, user) == {'want_list_counting': 'all_at_once', 'revision': 3}
    assert figures(game, user) == ('all_at_once', '4')
    assert revision(game, user) == inventory   # a setting is not an inventory change


def test_a_stale_change_is_refused_and_a_replay_answers_as_it_did(game):  # noqa: F811
    user, key = str(uuid4()), uuid4()
    chosen = ok(choose(game, user, 'one_at_a_time', 1, key))
    assert refused(choose(game, user, 'all_at_once', 1)) == (409, 'STALE_SETTINGS')
    assert settings(game, user) == chosen
    ok(choose(game, user, 'all_at_once', 2))
    assert ok(choose(game, user, 'one_at_a_time', 1, key)) == chosen
    assert settings(game, user) == {'want_list_counting': 'all_at_once', 'revision': 3}
    assert refused(choose(game, user, 'all_at_once', 1, key)) == (409, 'IDEMPOTENCY_KEY_REUSED')


def test_the_setting_belongs_to_one_account(game):  # noqa: F811
    alice, bob = str(uuid4()), str(uuid4())
    ok(choose(game, alice, 'one_at_a_time', 1))
    assert settings(game, bob) == DEFAULT


def test_each_game_keeps_its_own_setting_and_want_list(games):  # noqa: F811
    """One user id with the same two Decks and copies in both games: a choice made in one changes only that game's
    setting and Want List, and the same key in the other game is that game's own command."""
    rb, pk = games['riftbound'], games['pokemon']  # noqa: F811
    edition = editions(rb.url)[0]
    pokemon_edition(pk.url, edition)
    user, box, key = str(uuid4()), str(uuid4()), uuid4()
    for url in (rb.url, pk.url):
        with psycopg.connect(url) as conn:
            conn.execute('INSERT INTO inventory_owner(user_id) VALUES (%s)', (user,))
            conn.execute("INSERT INTO location(id,owner_id,name,kind) VALUES (%s,%s,'Box','storage_leaf')", (box, user))
            conn.execute('INSERT INTO holding(owner_id,location_id,edition_id,quantity,version) VALUES (%s,%s,%s,2,1)',
                         (user, box, edition))
            for name in ('One', 'Two'):
                deck = str(uuid4())
                conn.execute("INSERT INTO location(id,owner_id,name,kind) VALUES (%s,%s,%s,'deck')", (deck, user, name))
                conn.execute('INSERT INTO deck_list_line(owner_id,deck_id,edition_id,quantity) VALUES (%s,%s,%s,2)',
                             (user, deck, edition))
    assert figures(rb, user) == figures(pk, user) == ('all_at_once', '2')

    ok(choose(rb, user, 'one_at_a_time', 1, key))
    assert figures(rb, user) == ('one_at_a_time', '0')
    assert (settings(pk, user), figures(pk, user)) == (DEFAULT, ('all_at_once', '2'))

    ok(choose(rb, user, 'all_at_once', 2))
    assert ok(choose(pk, user, 'one_at_a_time', 1, key)) == {'want_list_counting': 'one_at_a_time', 'revision': 2}
    assert figures(pk, user) == ('one_at_a_time', '0')
    assert (settings(rb, user), figures(rb, user)) == (
        {'want_list_counting': 'all_at_once', 'revision': 3}, ('all_at_once', '2'))
