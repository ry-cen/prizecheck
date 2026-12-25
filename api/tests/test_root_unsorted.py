"""What a collector can do with their top-level Unsorted (#956), the same in both games: each test runs once against
Pokémon's app and once against Riftbound's, each on its own database with synthetic rows."""
from typing import NamedTuple
from uuid import uuid4

import psycopg
import pytest

from test_riftbound_catalog_read_api import entry, rb  # noqa: F401
from test_riftbound_catalog_track import admin, databases, fresh  # noqa: F401
from test_riftbound_collection_import import save, start
from test_riftbound_decks import create as new_deck, delete as delete_deck, edit as edit_deck
from test_riftbound_inventory_writes import (add, call, counts, create, create_set, delete, edit, editions, games,  # noqa: F401
                                             node, ok, pokemon_edition, refused, revision)

IMPORTS = {'riftbound': b'Name,Qty\nAlpha Sprite,4\n', 'pokemon': b'Name,Set,Number,Qty\nPikachu,Base Set,25,4\n'}


class Play(NamedTuple):
    game: object
    edition: str
    file: bytes


@pytest.fixture(params=['pokemon', 'riftbound'])
def play(request, games):  # noqa: F811
    edition = editions(games['riftbound'].url)[2]
    if request.param == 'pokemon':
        pokemon_edition(games['pokemon'].url, edition)
    return Play(games[request.param], edition, IMPORTS[request.param])


def rows(game, user):
    return ok(call(game, 'GET', '/api/location-tree', user))['locations']


def paths(game, user):
    """{path: row} of the owner's Locations, so a nested Unsorted and the top-level one stay apart."""
    by_id = {row['id']: row for row in rows(game, user)}

    def path(row):
        return row['name'] if row['parent_id'] is None else f"{path(by_id[row['parent_id']])} / {row['name']}"
    return {path(row): row for row in by_id.values()}


def shape(game, user):
    return {path: (row['kind'], row['copy_count']) for path, row in paths(game, user).items()}


def into(parent):
    return {'parent_id': parent['id'], 'parent_version': parent['version']}


def test_an_empty_unsorted_can_be_renamed_moved_and_deleted(play):
    game = play.game
    renamed, moved, deleted = (str(uuid4()) for _ in range(3))
    root = paths(game, renamed)['Unsorted']
    assert ok(edit(game, renamed, root, name='Loose cards'))['location']['id'] == root['id']
    assert shape(game, renamed) == {'Loose cards': ('storage_leaf', '0')}

    shelf = ok(create(game, moved, 'Shelf'), 201)['location']
    ok(edit(game, moved, paths(game, moved)['Unsorted'], **into(shelf)))
    assert shape(game, moved) == {'Shelf': ('organization', '0'), 'Shelf / Unsorted': ('storage_leaf', '0')}

    root = paths(game, deleted)['Unsorted']
    assert ok(delete(game, deleted, root))['deleted_id'] == root['id']
    assert rows(game, deleted) == []


@pytest.mark.parametrize('holding', ['cards', 'a Location'])
def test_an_unsorted_in_use_is_not_renamed_moved_or_deleted(play, holding):
    game, user = play.game, str(uuid4())
    shelf = ok(create(game, user, 'Shelf'), 201)['location']
    if holding == 'cards':
        ok(add(game, user, paths(game, user)['Unsorted']['id'], [(play.edition, 2)]))
    else:
        ok(create(game, user, 'Inside', parent=paths(game, user)['Unsorted']), 201)
    root, before = paths(game, user)['Unsorted'], (paths(game, user), revision(game, user))
    for attempt in (edit(game, user, root, name='Loose cards'), edit(game, user, root, **into(shelf)),
                    delete(game, user, root)):
        assert refused(attempt) == (409, 'LOCATION_NOT_EMPTY')
    assert (paths(game, user), revision(game, user)) == before


def test_locations_and_decks_go_inside_unsorted(play):
    game, user = play.game, str(uuid4())
    root = paths(game, user)['Unsorted']
    ok(create(game, user, 'Pages', parent=root), 201)
    deck = ok(new_deck(game, user, 'Dragons'), 201)['location']
    ok(edit_deck(game, user, deck, **into(paths(game, user)['Unsorted'])))
    ok(create_set(game, user, [{'key': 'box', 'name': 'Box', **into(paths(game, user)['Unsorted'])}]), 201)
    assert shape(game, user) == {'Unsorted': ('organization', '0'), 'Unsorted / Pages': ('storage_leaf', '0'),
                                 'Unsorted / Dragons': ('deck', '0'), 'Unsorted / Box': ('storage_leaf', '0')}
    assert paths(game, user)['Unsorted']['id'] == root['id']


@pytest.mark.parametrize('parent', ['Unsorted', 'Binder'])
@pytest.mark.parametrize('conversion,holds', [('move_holdings_to_child', 'Pages'), ('create_unsorted_child', 'Unsorted')])
def test_a_location_added_to_a_stocked_one_says_where_its_cards_go(play, parent, conversion, holds):
    game, user = play.game, str(uuid4())
    if parent == 'Binder':
        ok(create(game, user, 'Binder'), 201)
    ok(add(game, user, paths(game, user)[parent]['id'], [(play.edition, 3)]))
    stocked, before = paths(game, user)[parent], (paths(game, user), revision(game, user))
    assert refused(create(game, user, 'Pages', parent=stocked)) == (409, 'STOCKED_LOCATION_REQUIRES_CONVERSION')
    assert refused(create(game, user, 'unsorted', parent=stocked, conversion='create_unsorted_child')) == (
        409, 'LOCATION_NAME_CONFLICT')
    assert (paths(game, user), revision(game, user)) == before

    ok(create(game, user, 'Pages', parent=stocked, conversion=conversion), 201)
    after = paths(game, user)
    assert after[parent]['kind'] == 'organization' and (f'{parent} / Unsorted' in after) == (holds == 'Unsorted')
    assert counts(game, user, play.edition) == {after[f'{parent} / {holds}']['id']: '3'}


@pytest.mark.parametrize('parent', ['Unsorted', 'Binder'])
def test_a_location_moved_into_a_stocked_one_leaves_its_cards_in_a_nested_unsorted(play, parent):
    game, user = play.game, str(uuid4())
    if parent == 'Binder':
        ok(create(game, user, 'Binder'), 201)
    shelf = ok(create(game, user, 'Shelf'), 201)['location']
    ok(add(game, user, paths(game, user)[parent]['id'], [(play.edition, 3)]))
    stocked, before = paths(game, user)[parent], (paths(game, user), revision(game, user))
    assert refused(edit(game, user, shelf, **into(stocked))) == (409, 'STOCKED_LOCATION_REQUIRES_CONVERSION')
    assert (paths(game, user), revision(game, user)) == before

    ok(edit(game, user, shelf, **into(stocked), conversion='create_unsorted_child'))
    after = paths(game, user)
    assert after[f'{parent} / Shelf']['id'] == shelf['id']
    assert counts(game, user, play.edition) == {after[f'{parent} / Unsorted']['id']: '3'}


def without_root(game, user, how):
    """The collector's top-level Unsorted deleted, renamed or given a child, with a Binder beside it."""
    ok(create(game, user, 'Binder'), 201)
    root = paths(game, user)['Unsorted']
    if how == 'deleted':
        ok(delete(game, user, root))
    elif how == 'renamed':
        ok(edit(game, user, root, name='Loose cards'))
    else:
        ok(create(game, user, 'Pages', parent=root), 201)
    return root['id']


LEFT = {'deleted': set(), 'renamed': {'Loose cards'}, 'a parent': {'Unsorted', 'Unsorted / Pages'}}


@pytest.mark.parametrize('how', LEFT)
def test_adding_and_importing_cards_leave_a_changed_unsorted_as_it_is(play, how):
    game, user = play.game, str(uuid4())
    old = without_root(game, user, how)
    binder = paths(game, user)['Binder']['id']
    ok(add(game, user, binder, [(play.edition, 1)]))
    draft = ok(start(game, user, binder, play.file), 201)
    assert ok(save(game, user, draft['id'], 1))['copy_count'] == '4'
    assert counts(game, user, play.edition) == {binder: '5'}

    if how == 'renamed':
        ok(add(game, user, old, [(play.edition, 1)]))
        assert counts(game, user, play.edition) == {binder: '5', old: '1'}
    else:
        assert refused(add(game, user, old, [(play.edition, 1)])) == (404, 'LOCATION_NOT_FOUND')
        assert refused(start(game, user, old, play.file)) == (422, 'NOT_STORAGE_LEAF')
    # Neither these writes nor any later read or first step of a Move brings a top-level Unsorted back.
    ok(call(game, 'POST', '/api/moves/manifests', user, {}), 201)
    ok(new_deck(game, user, 'Dragons'), 201)
    for path in ('/api/decks', '/api/settings/preferences', '/api/collection/holdings'):
        ok(call(game, 'GET', path, user))
    assert set(paths(game, user)) == {'Binder', 'Dragons'} | LEFT[how]


@pytest.mark.parametrize('how', LEFT)
def test_deleting_a_deck_makes_a_new_unsorted_or_is_refused_while_the_name_is_a_parent(play, how):
    game, user = play.game, str(uuid4())
    old = without_root(game, user, how)
    deck = ok(new_deck(game, user, 'Dragons'), 201)['location']
    ok(add(game, user, deck['id'], [(play.edition, 2)]))
    before = (paths(game, user), revision(game, user))
    answer = delete_deck(game, user, deck)
    if how == 'a parent':
        assert refused(answer) == (409, 'UNSORTED_UNAVAILABLE')
        assert (paths(game, user), revision(game, user)) == before
        assert counts(game, user, play.edition) == {deck['id']: '2'}
        return
    made = ok(answer)['unsorted_id']
    after = paths(game, user)
    assert set(after) == {'Binder', 'Unsorted'} | LEFT[how]
    assert made not in (None, old) and node(after['Unsorted']) == (made, 'Unsorted', 'storage_leaf', None, 1)
    assert counts(game, user, play.edition) == {made: '2'}


def test_a_first_write_before_any_tree_read_makes_the_unsorted_once(play):
    game, user = play.game, str(uuid4())
    ok(call(game, 'POST', '/api/moves/manifests', user, {}), 201)
    [root] = rows(game, user)
    assert node(root) == (root['id'], 'Unsorted', 'storage_leaf', None, 1)
    ok(delete(game, user, root))
    ok(call(game, 'POST', '/api/moves/manifests', user, {}), 201)
    assert rows(game, user) == []


@pytest.mark.parametrize('first', ['/api/location-tree', '/api/decks', '/api/settings/preferences', 'a new Location'])
def test_an_owner_who_never_had_an_unsorted_gets_one_and_can_add_and_import(play, first):
    game, user = play.game, str(uuid4())
    with psycopg.connect(game.url) as conn:
        conn.execute('INSERT INTO inventory_owner(user_id) VALUES (%s)', (user,))
    made = set()
    if first == 'a new Location':
        ok(create(game, user, 'Binder'), 201)
        made = {'Binder'}
    else:
        ok(call(game, 'GET', first, user))
    with psycopg.connect(game.url) as conn:
        assert {row[0] for row in conn.execute('SELECT name FROM location WHERE owner_id=%s', (user,))} == {'Unsorted'} | made
    root = paths(game, user)['Unsorted']
    ok(add(game, user, root['id'], [(play.edition, 1)]))
    draft = ok(start(game, user, root['id'], play.file), 201)
    assert ok(save(game, user, draft['id'], 1))['copy_count'] == '4'
    assert counts(game, user, play.edition) == {root['id']: '5'}


def test_an_owner_given_their_unsorted_late_can_still_delete_it_for_good(play):
    game, user = play.game, str(uuid4())
    with psycopg.connect(game.url) as conn:
        conn.execute('INSERT INTO inventory_owner(user_id) VALUES (%s)', (user,))
    ok(delete(game, user, paths(game, user)['Unsorted']))
    for path in ('/api/location-tree', '/api/decks', '/api/settings/preferences'):
        ok(call(game, 'GET', path, user))
    assert rows(game, user) == []
