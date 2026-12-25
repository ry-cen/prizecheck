"""Riftbound Collection and Location writes (#662, WP-C in #683): batch Add, Move and Inventory Removal with Inventory
Undo, and Location commands, served by the core handlers Pokémon uses, against a disposable migrated Riftbound database
with synthetic rows. Riftbound's root Unsorted is fixed (CONTEXT.md "Unsorted", pending owner decision O3)."""
import json
import os
import threading
from concurrent.futures import ThreadPoolExecutor
from typing import NamedTuple
from uuid import uuid4

import psycopg
import pytest
from fastapi.testclient import TestClient

from app.main import app as pokemon_app
from riftbound_catalog_seed import seed
from test_holdings import fixture as pokemon_fixture
from test_moves import edition_like
from test_riftbound_catalog_read_api import POKEMON_SECRET, RB_SECRET, entry, rb, signed, writer_off  # noqa: F401
from test_riftbound_catalog_track import admin, databases, fresh  # noqa: F401

BEYOND_DOUBLE = 2 ** 53 + 1  # 9007199254740993: a JavaScript number reads it as ...992
LARGEST = 2 ** 63 - 1  # the most one Holding holds (bigint)
ABSENT = '6f1c2d3e-4a5b-4c6d-8e7f-0a1b2c3d4e5f'  # a fixed synthetic id, so pytest ids match across xdist workers
WRITES = [('POST', '/api/holdings/batch'), ('POST', '/api/moves/manifests'), ('PUT', f'/api/moves/manifests/{ABSENT}/items'),
          ('DELETE', f'/api/moves/manifests/{ABSENT}'), ('POST', f'/api/moves/manifests/{ABSENT}/commit'),
          ('POST', f'/api/moves/manifests/{ABSENT}/remove'), ('POST', '/api/moves/sort'), ('GET', '/api/moves/undo'),
          ('DELETE', f'/api/moves/undo/{ABSENT}'), ('POST', f'/api/moves/undo/{ABSENT}'), ('POST', '/api/location-tree'),
          ('POST', '/api/location-tree/batch'), ('PATCH', f'/api/location-tree/{ABSENT}'), ('DELETE', f'/api/location-tree/{ABSENT}')]


class Game(NamedTuple):
    http: TestClient
    secret: str
    url: str


@pytest.fixture
def game(rb):  # noqa: F811
    return Game(rb.http, RB_SECRET, rb.url)


@pytest.fixture
def games(fresh, entry, monkeypatch):  # noqa: F811
    """Both apps, each on its own database: Riftbound on this module's fresh one, Pokémon on the gate's. Pokémon's active
    catalog generation is put back afterwards."""
    rb_url, pk_url = fresh[0], os.environ['DATABASE_URL']
    monkeypatch.setenv('RIFTBOUND_DATABASE_URL', rb_url)
    monkeypatch.setenv('RIFTBOUND_INTERNAL_AUTH_SECRET', RB_SECRET)
    with psycopg.connect(pk_url) as conn:
        active = conn.execute('SELECT active_generation FROM catalog_state WHERE singleton').fetchone()[0]
    try:
        with writer_off(rb_url):
            yield {'riftbound': Game(TestClient(entry.app), RB_SECRET, rb_url),
                   'pokemon': Game(TestClient(pokemon_app), os.environ['INTERNAL_AUTH_SECRET'], pk_url)}
    finally:
        with psycopg.connect(pk_url) as conn:
            conn.execute('UPDATE catalog_state SET active_generation=%s WHERE singleton', (active,))


def call(game, method, path, user, body=None, **params):
    payload = b'' if body is None else json.dumps(body).encode()
    headers = signed(method, path, user=user, secret=game.secret, body=payload)
    if body is not None:
        headers['content-type'] = 'application/json'
    return game.http.request(method, path, params=params, headers=headers, content=payload or None)


def ok(response, status=200):
    assert response.status_code == status, response.text
    return response.json()


def refused(response):
    return response.status_code, response.json()['detail']['code']


def editions(url):
    """Three available Riftbound Editions: a Printing's normal and foil, and another Printing's normal."""
    _, made = seed(url, [('Synthetic Dragon', '001/100', 'syn01', 'Synthetic Set 900', ('normal', 'foil')),
                         ('Alpha Sprite', 'P-7', '24344', 'Origins Synthetic', ('normal',))])
    return (*made[('Synthetic Dragon', '001/100')]['editions'], *made[('Alpha Sprite', 'P-7')]['editions'])


def tree(game, user):
    """The owner's Locations by name; the first read makes their root Unsorted."""
    return {row['name']: row for row in ok(call(game, 'GET', '/api/location-tree', user))['locations']}


def revision(game, user):
    return ok(call(game, 'GET', '/api/collection/revision', user))['owner_revision']


def held(game, user, edition):
    """Where the owner's copies of one Edition are: {Location id: (quantity, Holding version)}."""
    rows = ok(call(game, 'GET', f'/api/collection/editions/{edition}', user))['holdings']
    return {row['location_id']: (row['quantity'], row['version']) for row in rows}


def counts(game, user, edition):
    return {location: quantity for location, (quantity, _) in held(game, user, edition).items()}


def add(game, user, location, items, key=None):
    return call(game, 'POST', '/api/holdings/batch', user, {
        'location_id': location, 'idempotency_key': str(key or uuid4()),
        'items': [{'edition_id': edition, 'quantity': str(quantity)} for edition, quantity in items]})


def select(game, user, items):
    """A new selection with no source of its own, staging ``items`` [(source id, Edition id, copies)] at their current
    Holding versions; returns its id."""
    manifest = ok(call(game, 'POST', '/api/moves/manifests', user, {}), 201)['id']
    staged = [{'source_id': source, 'edition_id': edition, 'quantity': str(copies),
               'expected_version': held(game, user, edition)[source][1]} for source, edition, copies in items]
    ok(call(game, 'PUT', f'/api/moves/manifests/{manifest}/items', user, {'items': staged}))
    return manifest


def commit(game, user, manifest, destination, key=None):
    return call(game, 'POST', f'/api/moves/manifests/{manifest}/commit', user,
                {'destination_id': destination, 'idempotency_key': str(key or uuid4())})


def remove(game, user, manifest, key=None):
    return call(game, 'POST', f'/api/moves/manifests/{manifest}/remove', user, {'idempotency_key': str(key or uuid4())})


def sort(game, user, source, items, key=None):
    """Sorts ``items`` [(Edition id, copies, destination id)] out of one Location, at their current Holding versions."""
    return send_sort(game, user, source, [(edition, copies, held(game, user, edition)[source][1], destination)
                                          for edition, copies, destination in items], key)


def send_sort(game, user, source, items, key=None):
    return call(game, 'POST', '/api/moves/sort', user, {
        'source_id': source, 'idempotency_key': str(key or uuid4()),
        'items': [{'edition_id': edition, 'quantity': str(copies), 'expected_version': version, 'destination_id': to}
                  for edition, copies, version, to in items]})


def undo(game, user, undo_id, key=None):
    return call(game, 'POST', f'/api/moves/undo/{undo_id}', user, {'idempotency_key': str(key or uuid4())})


def undo_records(game, user):
    return ok(call(game, 'GET', '/api/moves/undo', user))


def node(row):
    return row['id'], row['name'], row['kind'], row['parent_id'], row['version']


def create(game, user, name, parent=None, **extra):
    body = {'name': name, 'idempotency_key': str(uuid4()), **extra}
    if parent is not None:
        body |= {'parent_id': parent['id'], 'parent_version': parent['version']}
    return call(game, 'POST', '/api/location-tree', user, body)


def create_set(game, user, locations, key=None):
    return call(game, 'POST', '/api/location-tree/batch', user,
                {'locations': locations, 'idempotency_key': str(key or uuid4())})


def edit(game, user, location, **fields):
    return call(game, 'PATCH', f"/api/location-tree/{location['id']}", user,
                {'version': location['version'], 'idempotency_key': str(uuid4()), **fields})


def delete(game, user, location):
    return call(game, 'DELETE', f"/api/location-tree/{location['id']}", user,
                {'name': location['name'], 'version': location['version'], 'idempotency_key': str(uuid4())})


@pytest.mark.parametrize('method,path', WRITES)
@pytest.mark.parametrize('case', ['no-headers', 'pokemon-key'])
def test_every_write_requires_a_riftbound_signed_user(rb, method, path, case):  # noqa: F811
    body = b'' if method == 'GET' else b'{}'
    headers = {} if case == 'no-headers' else signed(method, path, secret=POKEMON_SECRET, body=body)
    response = rb.http.request(method, path, headers={**headers, 'content-type': 'application/json'}, content=body or None)
    assert (response.status_code, response.json()) == (401, {'detail': 'Authentication required'})


def test_a_batch_add_commits_once_replays_by_key_and_undoes(game):
    normal, foil, sprite = editions(game.url)
    user = str(uuid4())
    unsorted = tree(game, user)['Unsorted']['id']
    before = revision(game, user)
    key = uuid4()
    result = ok(add(game, user, unsorted, [(normal, 2), (sprite, 1)], key))
    assert result == {'location_id': unsorted, 'edition_count': 2, 'copy_count': '3', 'owner_revision': before + 1,
                      'undo_id': result['undo_id']}
    assert (counts(game, user, normal), counts(game, user, sprite)) == ({unsorted: '2'}, {unsorted: '1'})
    # The same key and items, in any order, answer the same result and write nothing more.
    assert ok(add(game, user, unsorted, [(sprite, 1), (normal, 2)], key)) == result
    assert (revision(game, user), counts(game, user, normal)) == (before + 1, {unsorted: '2'})
    assert refused(add(game, user, unsorted, [(normal, 3)], key)) == (409, 'IDEMPOTENCY_KEY_REUSED')
    assert [(entry['id'], entry['action'], entry['destination_id'], entry['source_count'])
            for entry in undo_records(game, user)] == [(result['undo_id'], 'add', unsorted, 0)]

    undo_key = uuid4()
    undone = ok(undo(game, user, result['undo_id'], undo_key))
    assert undone == {'edition_count': 2, 'copy_count': '3', 'owner_revision': before + 2, 'source_count': 0,
                      'already_at_destination_count': '0', 'undo_id': None}
    assert ok(undo(game, user, result['undo_id'], undo_key)) == undone
    assert (revision(game, user), held(game, user, normal), undo_records(game, user)) == (before + 2, {}, [])

    # A refused batch writes nothing.
    assert refused(add(game, user, unsorted, [(normal, 1), (normal, 2)])) == (422, 'DUPLICATE_ADD_ITEM')
    assert refused(add(game, user, ABSENT, [(normal, 1)])) == (404, 'LOCATION_NOT_FOUND')
    missing = add(game, user, unsorted, [(foil, 1), (ABSENT, 1)])
    assert missing.status_code == 422 and missing.json()['detail'] == {'code': 'EDITION_UNAVAILABLE', 'edition_id': ABSENT}
    assert (revision(game, user), held(game, user, foil)) == (before + 2, {})


def test_move_and_remove_many_copies_from_many_sources_with_undo(game):
    normal, foil, _ = editions(game.url)
    user = str(uuid4())
    unsorted = tree(game, user)['Unsorted']['id']
    shelf, binder = (ok(create(game, user, name), 201)['location']['id'] for name in ('Shelf', 'Binder'))
    ok(add(game, user, unsorted, [(normal, 3), (foil, 2)]))
    ok(add(game, user, shelf, [(normal, 4)]))
    stale_version = held(game, user, normal)[unsorted][1]
    before = revision(game, user)

    key = uuid4()
    manifest = select(game, user, [(unsorted, normal, 2), (unsorted, foil, 2), (shelf, normal, 4)])
    moved = ok(commit(game, user, manifest, binder, key))
    assert moved == {'edition_count': 2, 'copy_count': '8', 'owner_revision': before + 1, 'source_count': 2,
                     'already_at_destination_count': '0', 'undo_id': moved['undo_id']}
    assert (counts(game, user, normal), counts(game, user, foil)) == ({unsorted: '1', binder: '6'}, {binder: '2'})
    assert ok(commit(game, user, manifest, binder, key)) == moved
    assert revision(game, user) == before + 1

    # A selection staged against a Holding that has changed since refuses whole.
    manifest = ok(call(game, 'POST', '/api/moves/manifests', user, {}), 201)['id']
    ok(call(game, 'PUT', f'/api/moves/manifests/{manifest}/items', user, {'items': [
        {'source_id': binder, 'edition_id': foil, 'quantity': '1', 'expected_version': held(game, user, foil)[binder][1]},
        {'source_id': unsorted, 'edition_id': normal, 'quantity': '1', 'expected_version': stale_version}]}))
    stale = commit(game, user, manifest, shelf)
    assert stale.status_code == 409 and stale.json()['detail'] == {'code': 'STALE_HOLDING', 'source_id': unsorted,
                                                                   'edition_id': normal}
    assert (revision(game, user), counts(game, user, foil)) == (before + 1, {binder: '2'})
    assert call(game, 'DELETE', f'/api/moves/manifests/{manifest}', user).status_code == 204

    manifest = select(game, user, [(unsorted, normal, 1), (binder, foil, 2)])
    removed = ok(remove(game, user, manifest))
    assert removed == {'edition_count': 2, 'copy_count': '3', 'owner_revision': before + 2, 'source_count': 2,
                       'already_at_destination_count': '0', 'undo_id': removed['undo_id']}
    assert (counts(game, user, normal), counts(game, user, foil)) == ({binder: '6'}, {})
    assert [entry['action'] for entry in undo_records(game, user)] == ['remove', 'move', 'add', 'add']

    # Undo goes newest first: the Removal, then the Move, each one owner revision.
    for expected, record in ((before + 3, removed['undo_id']), (before + 4, moved['undo_id'])):
        assert ok(undo(game, user, record))['owner_revision'] == expected
    assert (counts(game, user, normal), counts(game, user, foil)) == ({unsorted: '3', shelf: '4'}, {unsorted: '2'})
    assert revision(game, user) == before + 4


def sorting_box(game, user):
    normal, foil, _ = editions(game.url)
    unsorted = tree(game, user)['Unsorted']['id']
    binder, bulk = (ok(create(game, user, name), 201)['location']['id'] for name in ('Binder', 'Bulk'))
    ok(add(game, user, unsorted, [(normal, 5), (foil, 2)]))
    return normal, foil, unsorted, binder, bulk


def test_a_sort_moves_one_location_to_several_and_one_undo_puts_it_all_back(game):
    user = str(uuid4())
    normal, foil, unsorted, binder, bulk = sorting_box(game, user)
    ok(add(game, user, binder, [(normal, 1)]))
    before, key = revision(game, user), uuid4()
    versions = {edition: held(game, user, edition)[unsorted][1] for edition in (normal, foil)}
    items = [(normal, 3, versions[normal], binder), (normal, 2, versions[normal], bulk), (foil, 1, versions[foil], bulk)]
    moved = ok(send_sort(game, user, unsorted, items, key))
    assert moved == {'edition_count': 2, 'copy_count': '6', 'owner_revision': before + 1, 'source_count': 1,
                     'already_at_destination_count': '0', 'undo_id': moved['undo_id']}
    assert (counts(game, user, normal), counts(game, user, foil)) == ({binder: '4', bulk: '2'}, {unsorted: '1', bulk: '1'})
    newest = undo_records(game, user)[0]
    assert {name: newest[name] for name in ('id', 'action', 'source_id', 'destination_id', 'source_count')} == {
        'id': moved['undo_id'], 'action': 'sort', 'source_id': None, 'destination_id': None, 'source_count': 1}
    assert ok(send_sort(game, user, unsorted, items[::-1], key)) == moved
    assert refused(send_sort(game, user, unsorted, items[:1], key)) == (409, 'IDEMPOTENCY_KEY_REUSED')
    assert revision(game, user) == before + 1

    assert ok(undo(game, user, moved['undo_id']))['owner_revision'] == before + 2
    assert (counts(game, user, normal), counts(game, user, foil)) == ({unsorted: '5', binder: '1'}, {unsorted: '2'})
    assert moved['undo_id'] not in [entry['id'] for entry in undo_records(game, user)]


def test_a_refused_sort_changes_nothing(game):
    user, other = str(uuid4()), str(uuid4())
    normal, foil, unsorted, binder, bulk = sorting_box(game, user)
    ok(add(game, user, bulk, [(foil, LARGEST - 1)]))
    ok(create(game, user, 'Pages', parent=tree(game, user)['Binder']), 201)
    shelf = ok(create(game, user, 'Shelf'), 201)['location']['id']
    deck = ok(call(game, 'POST', '/api/decks', user, {'name': 'Fury Deck', 'idempotency_key': str(uuid4())}), 201)['location']['id']
    ok(add(game, user, shelf, [(foil, 1)]))
    theirs = tree(game, other)['Unsorted']['id']
    ok(add(game, other, theirs, [(normal, 1)]))
    version = held(game, user, normal)[unsorted][1]
    foil_version = held(game, user, foil)[unsorted][1]
    before = (revision(game, user), held(game, user, normal), held(game, user, foil), undo_records(game, user), tree(game, user))
    others = revision(game, other), held(game, other, normal)
    first = (normal, 1, version, shelf)
    for source, items, refusal in (
            (unsorted, [first, (foil, 1, foil_version + 1, shelf)], (409, 'STALE_HOLDING')),
            (unsorted, [(normal, 3, version, shelf), (normal, 3, version, bulk)], (409, 'INSUFFICIENT_QUANTITY')),
            (unsorted, [first, (foil, 2, foil_version, bulk)], (409, 'QUANTITY_OVERFLOW')),
            (shelf, [(normal, 1, version, bulk)], (409, 'STALE_HOLDING')),
            (ABSENT, [first], (404, 'LOCATION_NOT_FOUND')),
            (unsorted, [first, (foil, 1, foil_version, ABSENT)], (404, 'LOCATION_NOT_FOUND')),
            (unsorted, [first, (foil, 1, foil_version, binder)], (404, 'LOCATION_NOT_FOUND')),  # it holds Pages now
            (unsorted, [first, (foil, 1, foil_version, deck)], (422, 'DESTINATION_IS_DECK')),
            (deck, [first], (422, 'SOURCE_IS_DECK')),
            (unsorted, [first, (foil, 1, foil_version, unsorted)], (409, 'SAME_LOCATION')),
            (unsorted, [first, (foil, 1, foil_version, theirs)], (404, 'LOCATION_NOT_FOUND')),
            (theirs, [first], (404, 'LOCATION_NOT_FOUND'))):
        assert refused(send_sort(game, user, source, items)) == refusal
    assert (revision(game, user), held(game, user, normal), held(game, user, foil), undo_records(game, user),
            tree(game, user)) == before
    assert (revision(game, other), held(game, other, normal)) == others


def test_a_sort_takes_300_items_and_refuses_301(game):
    user = str(uuid4())
    normal, unsorted = editions(game.url)[0], tree(game, user)['Unsorted']['id']
    boxes = [entry['location']['id'] for at in range(0, 301, 100) for entry in ok(create_set(
        game, user, [{'key': str(n), 'name': f'Box {n}'} for n in range(at, min(at + 100, 301))]), 201)['locations']]
    ok(add(game, user, unsorted, [(normal, 301)]))
    version, before = held(game, user, normal)[unsorted][1], revision(game, user)
    everywhere = [(normal, 1, version, box) for box in boxes]
    assert len(everywhere) == 301
    assert send_sort(game, user, unsorted, everywhere).status_code == 422
    assert send_sort(game, user, unsorted, []).status_code == 422
    assert (revision(game, user), counts(game, user, normal)) == (before, {unsorted: '301'})
    moved = ok(send_sort(game, user, unsorted, everywhere[:300]))
    assert (moved['copy_count'], moved['owner_revision']) == ('300', before + 1)
    assert counts(game, user, normal) == {unsorted: '1', **dict.fromkeys(boxes[:300], '1')}
    ok(undo(game, user, moved['undo_id']))
    assert counts(game, user, normal) == {unsorted: '301'}


def test_location_commands_and_a_fixed_root_unsorted(game):
    normal, _, _ = editions(game.url)
    user = str(uuid4())
    root = tree(game, user)['Unsorted']
    before = revision(game, user)
    key = str(uuid4())
    shelf = ok(call(game, 'POST', '/api/location-tree', user, {'name': 'Shelf', 'idempotency_key': key}), 201)
    assert ok(call(game, 'POST', '/api/location-tree', user, {'name': 'Shelf', 'idempotency_key': key}), 201) == shelf
    shelf = shelf['location']
    box = ok(create(game, user, 'Box', parent=shelf), 201)['location']
    assert tree(game, user)['Shelf']['kind'] == 'organization'
    renamed = ok(edit(game, user, box, name='Deck box'))['location']
    assert (renamed['name'], renamed['parent_id']) == ('Deck box', shelf['id'])
    moved = ok(edit(game, user, renamed, parent_id=None))['location']
    assert moved['parent_id'] is None and tree(game, user)['Shelf']['kind'] == 'storage_leaf'
    assert ok(delete(game, user, moved)) == {'deleted_id': box['id'], 'owner_revision': before + 5}
    assert sorted(tree(game, user)) == ['Shelf', 'Unsorted'] and revision(game, user) == before + 5
    assert refused(edit(game, user, shelf, name='Stale')) == (409, 'STALE_LOCATION')

    # The root Unsorted is never renamed, moved, deleted or given child Locations, empty or not.
    shelf = tree(game, user)['Shelf']
    for stocked in (False, True):
        if stocked:
            ok(add(game, user, root['id'], [(normal, 2)]))
        after = revision(game, user)
        for attempt in (edit(game, user, root, name='Loose cards'), edit(game, user, root, name='Unsorted'),
                        edit(game, user, root, parent_id=shelf['id'], parent_version=shelf['version']),
                        delete(game, user, root), create(game, user, 'Inside', parent=root),
                        create(game, user, 'Inside', parent=root, conversion='move_holdings_to_child'),
                        edit(game, user, shelf, parent_id=root['id'], parent_version=root['version'])):
            assert refused(attempt) == (409, 'UNSORTED_FIXED')
        assert (node(tree(game, user)['Unsorted']), revision(game, user)) == (node(root), after)

    # Any other stocked Storage Leaf still converts: its copies move into its new child.
    ok(add(game, user, shelf['id'], [(normal, 1)]))
    child = ok(create(game, user, 'Top shelf', parent=tree(game, user)['Shelf'], conversion='move_holdings_to_child'),
               201)['location']
    assert counts(game, user, normal) == {root['id']: '2', child['id']: '1'}


STARTER = [{'key': 'binder', 'name': 'Binder'}, {'key': 'bulk-box', 'name': 'Bulk box'}, {'key': 'runes', 'name': 'Runes'},
           {'key': 'deck-staging', 'name': 'Deck staging'}]


def test_a_set_of_locations_is_created_once_and_again_creates_nothing(game):
    user = str(uuid4())
    root = tree(game, user)['Unsorted']
    before = revision(game, user)
    key = uuid4()
    made = ok(create_set(game, user, STARTER, key), 201)
    assert [(entry['key'], entry['location']['name'], entry['existed']) for entry in made['locations']] == [
        ('binder', 'Binder', False), ('bulk-box', 'Bulk box', False), ('runes', 'Runes', False),
        ('deck-staging', 'Deck staging', False)]
    assert made['owner_revision'] == revision(game, user) == before + 1
    after = tree(game, user)
    assert sorted(after) == ['Binder', 'Bulk box', 'Deck staging', 'Runes', 'Unsorted']
    assert {(row['kind'], row['parent_id'], row['copy_count']) for row in after.values()} == {('storage_leaf', None, '0')}
    assert node(after['Unsorted']) == node(root) and undo_records(game, user) == []

    # The same key answers the first answer; another body under it is refused.
    assert ok(create_set(game, user, STARTER, key), 201) == made
    assert refused(create_set(game, user, STARTER[:1], key)) == (409, 'IDEMPOTENCY_KEY_REUSED')
    # A new key finds every Location already there and changes nothing, the owner revision included.
    again = ok(create_set(game, user, STARTER), 201)
    assert [(entry['existed'], entry['location']) for entry in again['locations']] == [
        (True, entry['location']) for entry in made['locations']]
    assert again['owner_revision'] == revision(game, user) == before + 1
    assert tree(game, user) == after


def test_a_set_uses_top_level_locations_by_name_and_leaves_them_as_they_are(game):
    normal, _, _ = editions(game.url)
    user = str(uuid4())
    binder = ok(create(game, user, 'BINDER'), 201)['location']
    shelf = ok(create(game, user, 'Shelf'), 201)['location']
    inside = ok(create(game, user, 'Runes', parent=shelf), 201)['location']
    ok(add(game, user, binder['id'], [(normal, 3)]))
    before, cards = {row['id']: row for row in tree(game, user).values()}, held(game, user, normal)
    after = revision(game, user)

    made = {entry['key']: entry for entry in ok(create_set(game, user, STARTER), 201)['locations']}
    assert made['binder']['existed'] and node(made['binder']['location']) == node(before[binder['id']])
    # A Runes inside another Location is not the top-level one.
    assert not made['runes']['existed'] and made['runes']['location']['id'] != inside['id']
    rows = {row['id']: row for row in ok(call(game, 'GET', '/api/location-tree', user))['locations']}
    assert {row_id: rows[row_id] for row_id in before} == before and len(rows) == len(before) + 3
    assert held(game, user, normal) == cards and revision(game, user) == after + 1


def test_a_refused_set_of_locations_creates_none_of_it(game):
    normal, _, _ = editions(game.url)
    user, other = str(uuid4()), str(uuid4())
    root = tree(game, user)['Unsorted']
    ok(create(game, user, 'Shelf'), 201)
    box = ok(create(game, user, 'Box'), 201)['location']
    ok(add(game, user, box['id'], [(normal, 1)]))
    ok(call(game, 'POST', '/api/decks', user, {'name': 'Fury Deck', 'idempotency_key': str(uuid4())}), 201)
    theirs = ok(create(game, other, 'Shelf'), 201)['location']
    before, after, cards = tree(game, user), revision(game, user), held(game, user, normal)
    others = tree(game, other), revision(game, other)

    def inside(parent):
        return {'key': 'in', 'name': 'Inside', 'parent_id': parent['id'], 'parent_version': parent['version']}
    new = {'key': 'new', 'name': 'New'}
    stocked = create_set(game, user, [new, inside(before['Box'])])
    assert (stocked.status_code, stocked.json()['detail']) == (
        409, {'code': 'STOCKED_LOCATION_REQUIRES_CONVERSION', 'location_id': box['id']})
    for locations, refusal in (
            ([new, inside(root)], (409, 'UNSORTED_FIXED')),
            ([new, {'key': 'root', 'name': 'unsorted'}, {'key': 'in', 'name': 'Inside', 'parent_key': 'root'}],
             (409, 'UNSORTED_FIXED')),
            ([new, {'key': 'deck', 'name': 'FURY DECK'}], (409, 'LOCATION_NAME_CONFLICT')),
            ([new, inside(theirs)], (404, 'LOCATION_NOT_FOUND')),
            ([new, inside({**before['Shelf'], 'version': 99})], (409, 'STALE_LOCATION')),
            ([new, {'key': 'twin', 'name': ' NEW '}], (422, 'INVALID_LOCATION_BATCH')),
            ([new, {'key': 'blank', 'name': '  '}], (422, 'INVALID_LOCATION_NAME')),
            ([new, {'key': 'long', 'name': 'x' * 121}], (422, 'INVALID_LOCATION_NAME'))):
        assert refused(create_set(game, user, locations)) == refusal
    assert (tree(game, user), revision(game, user), held(game, user, normal)) == (before, after, cards)
    assert (tree(game, other), revision(game, other)) == others


def test_a_set_of_locations_stops_at_12_levels_and_100_entries(game):
    user = str(uuid4())
    before = tree(game, user)
    chain = [{'key': '1', 'name': 'x' * 120},
             *({'key': str(n), 'name': f'Level {n}', 'parent_key': str(n - 1)} for n in range(2, 14))]
    boxes = [{'key': str(n), 'name': f'Box {n}'} for n in range(101)]
    assert refused(create_set(game, user, chain)) == (409, 'LOCATION_DEPTH_LIMIT')
    assert create_set(game, user, boxes).status_code == 422
    assert create_set(game, user, []).status_code == 422
    assert tree(game, user) == before
    assert ok(create_set(game, user, chain[:12]), 201)['locations'][-1]['location']['depth'] == 12
    assert len(ok(create_set(game, user, boxes[:100]), 201)['locations']) == 100


def test_two_devices_creating_the_same_set_at_once_end_with_one_of_each(game):
    user = str(uuid4())
    tree(game, user)
    before = revision(game, user)
    start = threading.Barrier(2)

    def send(_):
        start.wait()
        return create_set(game, user, STARTER)
    with ThreadPoolExecutor(2) as pool:
        answers = [ok(response, 201) for response in pool.map(send, range(2))]
    first, second = ([entry['existed'] for entry in answer['locations']] for answer in answers)
    assert sorted([first, second]) == [[False] * 4, [True] * 4]
    assert [entry['location'] for entry in answers[0]['locations']] == [entry['location'] for entry in answers[1]['locations']]
    names = sorted(row['name'] for row in ok(call(game, 'GET', '/api/location-tree', user))['locations'])
    assert names == ['Binder', 'Bulk box', 'Deck staging', 'Runes', 'Unsorted']
    assert revision(game, user) == before + 1


def test_a_first_write_before_any_tree_read_still_leaves_a_root_unsorted(game):
    """A new collector whose first request is a Move selection, not a tree read, still finds their root Unsorted on the
    next tree read, and every later read finds the same one."""
    user = str(uuid4())
    ok(call(game, 'POST', '/api/moves/manifests', user, {}), 201)
    first = tree(game, user)
    assert list(first) == ['Unsorted']
    assert (first['Unsorted']['kind'], first['Unsorted']['parent_id']) == ('storage_leaf', None)
    assert node(tree(game, user)['Unsorted']) == node(first['Unsorted'])


def test_two_owners_are_isolated(game):
    normal, _, _ = editions(game.url)
    alice, bob = str(uuid4()), str(uuid4())
    mine, theirs = tree(game, alice)['Unsorted'], tree(game, bob)['Unsorted']
    shelf = ok(create(game, alice, 'Shelf'), 201)['location']
    added = ok(add(game, alice, mine['id'], [(normal, 2)]))
    ok(add(game, bob, theirs['id'], [(normal, 1)]))
    manifest = select(game, alice, [(mine['id'], normal, 1)])
    version = held(game, alice, normal)[mine['id']][1]
    before = (revision(game, alice), held(game, alice, normal), undo_records(game, alice), tree(game, alice))

    assert refused(add(game, bob, mine['id'], [(normal, 1)])) == (404, 'LOCATION_NOT_FOUND')
    own = ok(call(game, 'POST', '/api/moves/manifests', bob, {}), 201)['id']
    assert refused(call(game, 'PUT', f'/api/moves/manifests/{own}/items', bob, {'items': [
        {'source_id': mine['id'], 'edition_id': normal, 'quantity': '1', 'expected_version': version}]})) == (
        404, 'LOCATION_NOT_FOUND')
    assert refused(commit(game, bob, manifest, theirs['id'])) == (404, 'MOVE_MANIFEST_NOT_FOUND')
    assert refused(remove(game, bob, manifest)) == (404, 'MOVE_MANIFEST_NOT_FOUND')
    assert refused(call(game, 'DELETE', f'/api/moves/manifests/{manifest}', bob)) == (404, 'MOVE_MANIFEST_NOT_FOUND')
    assert refused(undo(game, bob, added['undo_id'])) == (404, 'UNDO_NOT_FOUND')
    assert refused(call(game, 'DELETE', f"/api/moves/undo/{added['undo_id']}", bob)) == (404, 'UNDO_NOT_FOUND')
    own = select(game, bob, [(theirs['id'], normal, 1)])
    assert refused(commit(game, bob, own, mine['id'])) == (404, 'LOCATION_NOT_FOUND')
    for attempt in (edit(game, bob, shelf, name='Mine now'), delete(game, bob, shelf), create(game, bob, 'In', parent=shelf)):
        assert refused(attempt) == (404, 'LOCATION_NOT_FOUND')
    assert (revision(game, alice), held(game, alice, normal), undo_records(game, alice), tree(game, alice)) == before
    assert ok(commit(game, alice, manifest, shelf['id']))['source_count'] == 1


def pokemon_edition(url, edition):
    """A Pokémon Edition with ``edition``'s id, available in a newly active Pokémon catalog generation."""
    with psycopg.connect(url) as conn:
        identity = conn.execute("INSERT INTO catalog_identity(identity_key,display_name) VALUES (%s,'Pikachu') RETURNING id",
                                (str(uuid4()),)).fetchone()[0]
        printing = conn.execute("INSERT INTO catalog_printing(source,source_id,identity_id) VALUES ('tcgdex',%s,%s) RETURNING id",
                                (str(uuid4()), identity)).fetchone()[0]
        conn.execute("INSERT INTO catalog_edition(id,printing_id,descriptor_key,descriptor) VALUES (%s,%s,'unspecified','{}')",
                     (edition, printing))
        generation = uuid4()
        conn.execute("INSERT INTO catalog_generation(id,source_count,raw_gzip,raw_sha256) VALUES (%s,1,%s,'test')",
                     (generation, b'test'))
        conn.execute("""INSERT INTO catalog_generation_printing(generation_id,printing_id,source_id,set_id,set_name,
            collector_number,display_name,search_name,source_fingerprint,basic_energy)
          VALUES (%s,%s,%s,'base','Base Set','25','Pikachu','pikachu','test','not_basic')""", (generation, printing, str(uuid4())))
        conn.execute('INSERT INTO catalog_generation_edition(generation_id,edition_id,printing_id) VALUES (%s,%s,%s)',
                     (generation, edition, printing))
        conn.execute('UPDATE catalog_state SET active_generation=%s,revision=revision+1 WHERE singleton', (generation,))


def stored(url, user):
    with psycopg.connect(url) as conn:
        return conn.execute('SELECT location_id::text,edition_id::text,quantity FROM holding WHERE owner_id=%s',
                            (user,)).fetchall()


def test_colliding_ids_stay_in_their_game(games):
    """One user id, one root Unsorted id, one Edition id and one idempotency key in both games' databases: each app
    writes only its own, and only Riftbound keeps its root Unsorted fixed."""
    rb, pk = games['riftbound'], games['pokemon']
    edition = editions(rb.url)[0]
    pokemon_edition(pk.url, edition)
    user, unsorted, key = str(uuid4()), str(uuid4()), uuid4()
    for url in (rb.url, pk.url):
        with psycopg.connect(url) as conn:
            conn.execute('INSERT INTO inventory_owner(user_id) VALUES (%s)', (user,))
            conn.execute("INSERT INTO location(id,owner_id,name,kind) VALUES (%s,%s,'Unsorted','storage_leaf')", (unsorted, user))

    added = {name: ok(add(each, user, unsorted, [(edition, copies)], key))
             for name, each, copies in (('riftbound', rb, 3), ('pokemon', pk, 5))}
    assert added['riftbound']['undo_id'] == added['pokemon']['undo_id']  # derived from the owner and the key
    assert (stored(rb.url, user), stored(pk.url, user)) == ([(unsorted, edition, 3)], [(unsorted, edition, 5)])
    ok(undo(rb, user, added['riftbound']['undo_id']))
    assert (stored(rb.url, user), stored(pk.url, user)) == ([], [(unsorted, edition, 5)])
    assert [entry['id'] for entry in undo_records(pk, user)] == [added['pokemon']['undo_id']]

    root = {'id': unsorted, 'name': 'Unsorted', 'version': 1}
    assert refused(edit(rb, user, root, name='Loose cards')) == (409, 'UNSORTED_FIXED')
    assert refused(edit(pk, user, root, name='Loose cards')) == (409, 'LOCATION_NOT_EMPTY')
    ok(undo(pk, user, added['pokemon']['undo_id']))
    assert ok(edit(pk, user, root, name='Loose cards'))['location']['name'] == 'Loose cards'  # Pokémon's rule, unchanged
    assert refused(edit(rb, user, root, name='Loose cards')) == (409, 'UNSORTED_FIXED')
    assert (list(tree(rb, user)), list(tree(pk, user))) == (['Unsorted'], ['Loose cards'])


def test_quantities_beyond_a_double_are_exact(game):
    normal, foil, _ = editions(game.url)
    user = str(uuid4())
    unsorted = tree(game, user)['Unsorted']['id']
    shelf = ok(create(game, user, 'Shelf'), 201)['location']['id']
    added = ok(add(game, user, unsorted, [(normal, BEYOND_DOUBLE + 1), (foil, LARGEST)]))
    assert added['copy_count'] == str(BEYOND_DOUBLE + 1 + LARGEST)  # past bigint as well
    over = add(game, user, unsorted, [(normal, 1), (foil, 1)])
    assert over.status_code == 422 and over.json()['detail'] == {'code': 'QUANTITY_OVERFLOW', 'edition_id': foil}
    manifest = select(game, user, [(unsorted, normal, BEYOND_DOUBLE), (unsorted, foil, LARGEST)])
    moved = ok(commit(game, user, manifest, shelf))
    assert moved['copy_count'] == str(BEYOND_DOUBLE + LARGEST)
    assert (counts(game, user, normal), counts(game, user, foil)) == ({unsorted: '1', shelf: '9007199254740993'},
                                                                      {shelf: str(LARGEST)})
    assert {row['name']: row['copy_count'] for row in tree(game, user).values()} == {
        'Unsorted': '1', 'Shelf': str(BEYOND_DOUBLE + LARGEST)}
    ok(undo(game, user, moved['undo_id']))
    before = {unsorted: str(BEYOND_DOUBLE + 1)}, {unsorted: str(LARGEST)}
    assert (counts(game, user, normal), counts(game, user, foil)) == before
    binder = ok(create(game, user, 'Binder'), 201)['location']['id']
    spread = ok(sort(game, user, unsorted, [(normal, BEYOND_DOUBLE, shelf), (foil, LARGEST - 1, shelf), (foil, 1, binder)]))
    assert spread['copy_count'] == str(BEYOND_DOUBLE + LARGEST)
    assert (counts(game, user, normal), counts(game, user, foil)) == (
        {unsorted: '1', shelf: str(BEYOND_DOUBLE)}, {shelf: str(LARGEST - 1), binder: '1'})
    ok(undo(game, user, spread['undo_id']))
    assert (counts(game, user, normal), counts(game, user, foil)) == before


def test_concurrent_adds_serialise_on_the_owner(game):
    normal, _, _ = editions(game.url)
    user = str(uuid4())
    unsorted = tree(game, user)['Unsorted']['id']
    before = revision(game, user)
    answers = {}
    waiting = threading.Thread(target=lambda: answers.setdefault('held', add(game, user, unsorted, [(normal, 1)])))
    with psycopg.connect(game.url) as holder:  # another command holding the owner lock
        holder.execute('SELECT revision FROM inventory_owner WHERE user_id=%s FOR UPDATE', (user,))
        waiting.start()
        waiting.join(1)
        assert waiting.is_alive()  # the Add waits for the lock rather than writing beside it
        holder.execute('UPDATE inventory_owner SET revision=revision+1 WHERE user_id=%s', (user,))
    waiting.join(30)
    assert ok(answers['held'])['owner_revision'] == before + 2  # it read the revision the holder committed

    keys = [uuid4() for _ in range(8)]
    keys.append(keys[0])  # one key sent twice at once: one write, one answer
    start = threading.Barrier(len(keys))

    def send(key):
        start.wait()
        return add(game, user, unsorted, [(normal, 1)], key)
    with ThreadPoolExecutor(len(keys)) as pool:
        answered = [ok(response) for response in pool.map(send, keys)]
    assert answered[0] == answered[-1]
    assert sorted(answer['owner_revision'] for answer in answered[:-1]) == list(range(before + 3, before + 11))
    assert (revision(game, user), counts(game, user, normal)) == (before + 10, {unsorted: '9'})


def intervening_changes(game, user, cards):
    """One scenario of Undo after intervening changes, as Pokémon's batch-add tests drive it; returns what each step
    answered, with ids replaced by names so two games' answers compare."""
    first, second = cards
    unsorted = tree(game, user)['Unsorted']['id']
    shelf = ok(create(game, user, 'Shelf'), 201)['location']['id']
    names = {unsorted: 'Unsorted', shelf: 'Shelf', first: 'first', second: 'second'}
    trace = []

    def named(value):
        if isinstance(value, dict):
            return {key: named(item) for key, item in value.items()
                    if key not in ('id', 'undo_id', 'owner_revision', 'version', 'expires_at')}
        if isinstance(value, list):
            return [named(item) for item in value]
        return names.get(value, value) if isinstance(value, str) else value

    def step(label, response):
        body = response.json() if response.content else None
        trace.append((label, response.status_code, named(body['detail'] if isinstance(body, dict) and 'detail' in body else body)))
        return response

    batch = ok(step('add', add(game, user, unsorted, [(first, 2), (second, 1)])))
    moved = ok(step('move one', commit(game, user, select(game, user, [(unsorted, first, 1)]), shelf)))
    step('undo the add', undo(game, user, batch['undo_id']))
    step('dismiss the move', call(game, 'DELETE', f"/api/moves/undo/{moved['undo_id']}", user))
    step('undo the add again', undo(game, user, batch['undo_id']))
    refill = ok(step('add the copy back', add(game, user, unsorted, [(first, 1)])))
    step('dismiss that add', call(game, 'DELETE', f"/api/moves/undo/{refill['undo_id']}", user))
    step('undo the add once more', undo(game, user, batch['undo_id']))
    later = ok(step('add to Shelf', add(game, user, shelf, [(second, 2)])))
    shelf_row = next(row for row in tree(game, user).values() if row['id'] == shelf)
    top = step('give Shelf a child', create(game, user, 'Top', parent=shelf_row, conversion='move_holdings_to_child'))
    names[top.json()['location']['id']] = 'Top'
    step('undo the Shelf add', undo(game, user, later['undo_id']))
    step('undo records', call(game, 'GET', '/api/moves/undo', user))
    trace.append(('held', None, [{names[location]: copies for location, copies in counts(game, user, card).items()}
                                 for card in cards]))
    return trace


def test_undo_after_an_intervening_change_behaves_as_pokemons_does(games):
    rb, pk = games['riftbound'], games['pokemon']
    owner, _, _, _, edition, generation = pokemon_fixture()  # its leaf is that owner's root Unsorted
    pokemon = intervening_changes(pk, owner, (edition, edition_like(edition, generation)))
    riftbound = intervening_changes(rb, str(uuid4()), editions(rb.url)[:2])
    assert riftbound == pokemon
    assert [(label, status) for label, status, *_ in riftbound[:-2]] == [
        ('add', 200), ('move one', 200), ('undo the add', 409), ('dismiss the move', 204), ('undo the add again', 409),
        ('add the copy back', 200), ('dismiss that add', 204), ('undo the add once more', 200), ('add to Shelf', 200),
        ('give Shelf a child', 201), ('undo the Shelf add', 409)]
    assert [body for label, _, body in riftbound if label.startswith('undo the')] == [
        {'code': 'UNDO_NOT_NEWEST'}, {'code': 'UNDO_INCOMPATIBLE', 'destination_id': 'Unsorted', 'edition_id': 'first'},
        {'edition_count': 2, 'copy_count': '3', 'source_count': 0, 'already_at_destination_count': '0'},
        {'code': 'UNDO_INCOMPATIBLE', 'destination_id': 'Shelf'}]
    assert riftbound[-2:] == [
        ('undo records', 200, [{'action': 'add', 'source_id': None, 'destination_id': 'Shelf', 'source_count': 0}]),
        ('held', None, [{'Top': '1'}, {'Top': '2'}])]


def test_a_write_never_opens_the_pokemon_database(game, monkeypatch):
    normal, _, _ = editions(game.url)
    user = str(uuid4())
    unsorted = tree(game, user)['Unsorted']['id']
    opened, real = [], psycopg.connect

    def connect(conninfo='', *args, **kwargs):
        opened.append(conninfo)
        return real(conninfo, *args, **kwargs)
    monkeypatch.setattr(psycopg, 'connect', connect)
    shelf = ok(create(game, user, 'Shelf'), 201)['location']
    added = ok(add(game, user, unsorted, [(normal, 2)]))
    ok(remove(game, user, select(game, user, [(unsorted, normal, 1)])))
    ok(commit(game, user, select(game, user, [(unsorted, normal, 1)]), shelf['id']))
    assert call(game, 'DELETE', f"/api/moves/undo/{undo_records(game, user)[0]['id']}", user).status_code == 204
    ok(undo(game, user, undo_records(game, user)[0]['id']))
    assert refused(undo(game, user, added['undo_id'])) == (409, 'UNDO_INCOMPATIBLE')
    ok(undo(game, user, ok(sort(game, user, shelf['id'], [(normal, 1, unsorted)]))['undo_id']))
    ok(edit(game, user, tree(game, user)['Shelf'], name='Binder'))
    ok(delete(game, user, ok(create(game, user, 'Empty'), 201)['location']))
    assert opened and set(opened) == {game.url}
