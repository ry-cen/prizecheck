"""Riftbound Collection and Location reads (#662, WP-B in #683), served by core routes the Riftbound runtime declares,
against a disposable migrated Riftbound database with synthetic rows inserted directly. The writes are
test_riftbound_inventory_writes.py."""
import base64
import itertools
import json
import os
from uuid import uuid4

import psycopg
import pytest
from fastapi.testclient import TestClient

from app.core.game_runtime import Capability
from app.core.inventory import capabilities
from app.core.inventory.cursors import encode_cursor
from app.games.pokemon.runtime import POKEMON
from app.games.riftbound.runtime import RIFTBOUND
from app.main import app as pokemon_app
from riftbound_catalog_seed import NAMES, seed
from test_riftbound_catalog_read_api import POKEMON_SECRET, RB_SECRET, entry, rb, route_table, signed, writer_off  # noqa: F401
from test_riftbound_catalog_track import admin, databases, fresh  # noqa: F401

PATHS = ['/api/collection/holdings', '/api/collection/sets', '/api/collection/revision', '/api/location-tree',
         '/api/collection/editions/6f1c2d3e-4a5b-4c6d-8e7f-0a1b2c3d4e5f']
BEYOND_DOUBLE = 2 ** 53 + 1  # 9007199254740993: a JavaScript number reads it as ...992
LARGEST = 2 ** 63 - 1  # the most one Holding holds (bigint)


def read(rb, path, user, **params):  # noqa: F811
    return rb.http.get(path, params=params, headers=signed('GET', path, user=user))


def owner(url, user, *leaves):
    """The owner row and one top-level Storage Leaf per name; returns their ids in order."""
    with psycopg.connect(url) as conn:
        conn.execute('INSERT INTO inventory_owner(user_id) VALUES (%s) ON CONFLICT DO NOTHING', (user,))
        return [str(conn.execute("INSERT INTO location(id,owner_id,name,kind) VALUES (%s,%s,%s,'storage_leaf') RETURNING id",
                                 (uuid4(), user, name)).fetchone()[0]) for name in leaves]


def hold(url, user, leaf, edition, quantity):
    with psycopg.connect(url) as conn:
        conn.execute('INSERT INTO holding(owner_id,location_id,edition_id,quantity,version) VALUES (%s,%s,%s,%s,1)',
                     (user, leaf, edition, quantity))


def rows_of(body):
    return [(row['printing_name'], row['location_name'], row['quantity']) for row in body['holdings']]


def flat(app):
    for route in app.routes:
        yield from (route.effective_route_contexts() if hasattr(route, 'effective_route_contexts') else [route])


def test_the_runtime_declares_what_the_app_serves(entry):  # noqa: F811
    # Riftbound's own routes beside core's
    own = {(('GET',), '/api/decks/{deck_id}/format-checks'), (('GET',), '/api/decks/{deck_id}/cost'),
           (('GET',), '/api/want-list'), (('GET',), '/api/want-list/cost'),
           (('GET',), '/api/collection/holdings'), (('POST',), '/api/prices/editions'),
           *((('GET',), f'/api/{of}/exports/tcgplayer{form}') for of in ('decks/{deck_id}', 'want-list') for form in ('', '.txt')),
           *(((method,), '/api/decks/{deck_id}/publication') for method in ('GET', 'POST', 'PUT', 'DELETE')),
           (('PATCH',), '/api/decks/{deck_id}/publication/visibility'), (('GET',), '/api/publications'),
           (('DELETE',), '/api/publications/{token}'), (('PATCH',), '/api/publications/{token}/visibility'),
           *((('GET',), f'/api/public/{path}') for path in (
               'decks/{token}', 'decks/{token}/versions/{version}/format-checks', 'decks/{token}/versions/{version}/cost',
               'art/{printing_ref}/{size}')),
           (('GET',), '/api/art/{printing_id}/{size}'), (('GET',), '/api/health')}
    assert set(capabilities.ROUTES) == set(Capability)
    served = {(tuple(methods or ()), path) for methods, path, _ in route_table(entry.app)}
    declared = {(tuple(sorted(route.methods)), route.path)
                for capability in RIFTBOUND.capabilities for route in capabilities.ROUTES[capability].routes}
    catalog = {(m, p) for m, p in served if p.startswith('/api/catalog/')}
    assert {(m, p) for m, p in served if p.startswith('/api/')} == declared | catalog | own
    endpoints = {route.endpoint for capability in RIFTBOUND.capabilities for route in capabilities.ROUTES[capability].routes}
    mounted = {item.endpoint for item in flat(entry.app)
               if item.path not in {path for _, path in own}
               and item.path.startswith(('/api/collection', '/api/location', '/api/holdings', '/api/moves', '/api/decks',
                                         '/api/settings'))}
    assert mounted == endpoints  # core's handlers, not copies
    pokemon = {(tuple(methods or ()), path) for methods, path, _ in route_table(pokemon_app)}
    for capability in POKEMON.capabilities:  # Pokémon mounts its own routers; each declared route is among them
        assert {(tuple(sorted(r.methods)), r.path) for r in capabilities.ROUTES[capability].routes} <= pokemon, capability


@pytest.mark.parametrize('path', PATHS)
@pytest.mark.parametrize('case', ['no-headers', 'pokemon-key', 'other-path', 'no-secret'])
def test_every_read_requires_a_riftbound_signed_user(rb, monkeypatch, path, case):  # noqa: F811
    headers = {'no-headers': {}, 'pokemon-key': signed('GET', path, secret=POKEMON_SECRET),
               'other-path': signed('GET', '/api/collection/other'), 'no-secret': signed('GET', path)}[case]
    if case == 'no-secret':
        monkeypatch.delenv('RIFTBOUND_INTERNAL_AUTH_SECRET')
    response = rb.http.get(path, headers=headers)
    assert (response.status_code, response.json()) == (401, {'detail': 'Authentication required'})


def test_a_new_collector_reads_an_empty_collection_and_a_root_unsorted(rb):  # noqa: F811
    user = str(uuid4())
    tree = read(rb, '/api/location-tree', user)
    assert tree.status_code == 200, tree.text
    locations = tree.json()['locations']
    assert [(row['name'], row['kind'], row['parent_id'], row['depth'], row['copy_count']) for row in locations] == [
        ('Unsorted', 'storage_leaf', None, 1, '0')]
    assert read(rb, '/api/location-tree', user).json()['locations'] == locations  # read again: the same one Unsorted
    page = read(rb, '/api/collection/holdings', user).json()
    assert (page['holdings'], page['totals'], page['next_cursor'], page['owner_revision']) == (
        [], {'holdings': 0, 'editions': 0, 'copies': '0'}, None, 1)
    assert read(rb, '/api/collection/sets', user).json() == {'sets': [], 'owner_revision': 1}
    assert read(rb, '/api/collection/revision', user).json() == {'owner_revision': 1}


def test_two_owners_read_only_their_own(rb):  # noqa: F811
    _, made = seed(rb.url, [('Synthetic Dragon', '001/100', 'syn01', 'Synthetic Set 900', ('normal', 'foil')),
                            ('Alpha Sprite', 'P-7', '24344', 'Origins Synthetic', ('normal',))])
    normal, foil = made[('Synthetic Dragon', '001/100')]['editions']
    sprite = made[('Alpha Sprite', 'P-7')]['editions'][0]
    alice, bob = str(uuid4()), str(uuid4())
    shelf, binder = owner(rb.url, alice, 'Shelf', 'Binder')
    [box] = owner(rb.url, bob, 'Box')
    hold(rb.url, alice, shelf, normal, 2)
    hold(rb.url, alice, binder, normal, 1)
    hold(rb.url, alice, binder, foil, 4)
    hold(rb.url, bob, box, normal, 7)
    hold(rb.url, bob, box, sprite, 1)

    mine = read(rb, '/api/collection/holdings', alice)
    assert mine.status_code == 200, mine.text
    listed = [(row['printing_name'], row['descriptor']['finish'], row['location_name'], row['quantity'])
              for row in mine.json()['holdings']]
    assert sorted(listed) == [('Synthetic Dragon', 'foil', 'Binder', '4'), ('Synthetic Dragon', 'normal', 'Binder', '1'),
                              ('Synthetic Dragon', 'normal', 'Shelf', '2')]
    assert listed[0][1] == 'foil' or listed[2][1] == 'foil'  # one Edition's Holdings stay together
    assert mine.json()['totals'] == {'holdings': 3, 'editions': 2, 'copies': '7'}
    assert rows_of(read(rb, '/api/collection/holdings', alice, location_id=shelf).json()) == [('Synthetic Dragon', 'Shelf', '2')]
    assert rows_of(read(rb, '/api/collection/holdings', bob).json()) == [('Alpha Sprite', 'Box', '1'), ('Synthetic Dragon', 'Box', '7')]

    spread = read(rb, f'/api/collection/editions/{normal}', alice).json()['holdings']
    assert [(row['location_name'], row['quantity']) for row in spread] == [('Binder', '1'), ('Shelf', '2')]
    assert read(rb, f'/api/collection/editions/{sprite}', alice).json() == {'holdings': []}
    assert read(rb, '/api/collection/sets', alice).json()['sets'] == [{'set_id': 'syn01', 'set_name': 'Synthetic Set 900'}]
    assert [s['set_id'] for s in read(rb, '/api/collection/sets', bob).json()['sets']] == ['24344', 'syn01']

    for path, params in (('/api/collection/holdings', {'location_id': box}), ('/api/collection/sets', {'location_id': box})):
        refused = read(rb, path, alice, **params)  # another owner's Location is not found, not listed
        assert (refused.status_code, refused.json()['detail']['code']) == (404, 'LOCATION_NOT_FOUND')
    trees = {user: read(rb, '/api/location-tree', user).json()['locations'] for user in (alice, bob)}
    assert {(row['name'], row['copy_count']) for row in trees[alice]} == {('Binder', '5'), ('Shelf', '2')}
    assert {(row['name'], row['copy_count']) for row in trees[bob]} == {('Box', '8')}
    assert not {row['id'] for row in trees[alice]} & {row['id'] for row in trees[bob]}


def test_an_edition_no_longer_in_the_catalog_stays_in_the_collection(rb):  # noqa: F811
    _, old = seed(rb.url, [('Synthetic Retired Hero', '009/100', 'old01', 'Old Synthetic Set', ('normal',))])
    seed(rb.url, [('Synthetic Dragon', '001/100', 'syn01', 'Synthetic Set 900', ('normal',))])  # a newer generation without it
    retired = old[('Synthetic Retired Hero', '009/100')]['editions'][0]
    assert rb.get('/api/catalog/editions', q='hero').json()['total'] == 0
    user = str(uuid4())
    [leaf] = owner(rb.url, user, 'Shelf')
    hold(rb.url, user, leaf, retired, 3)
    [row] = read(rb, '/api/collection/holdings', user).json()['holdings']
    assert (row['printing_name'], row['set_name'], row['collector_number'], row['quantity'], row['image_url']) == (
        'Synthetic Retired Hero', 'Old Synthetic Set', '009/100', '3',
        f"/api/riftbound/art/{old[('Synthetic Retired Hero', '009/100')]['printing']}/small")


def test_a_search_ignores_punctuation_and_finds_near_misses_among_the_owners_cards(rb):  # noqa: F811
    def card(name, number='001/100'):
        return name, number, 'syn01', 'Synthetic Set 900', ('normal',)
    _, old = seed(rb.url, [card('Irelja, Retired')])
    _, made = seed(rb.url, [*NAMES, card('Irelua, Synthetic')])  # a newer generation without Irelja
    editions = {name: ids['editions'][0] for (name, _), ids in (old | made).items()}
    alice, bob = str(uuid4()), str(uuid4())
    shelf, binder = owner(rb.url, alice, 'Shelf', 'Binder')
    [box] = owner(rb.url, bob, 'Box')
    for user, leaf, name in ((alice, shelf, "Kai'Sa, Survivor"), (alice, binder, "Kai'Sa, Survivor"), (alice, binder, 'Mega-Mech'),
                             (alice, shelf, 'Irelja, Retired'), (alice, binder, 'Irelua, Synthetic'), (bob, box, "Kai'Sa, Evolutionary")):
        hold(rb.url, user, leaf, editions[name], 1)

    def found(name, user=alice, **params):
        response = read(rb, '/api/collection/holdings', user, name=name, **params)
        assert response.status_code == 200, response.text
        page = response.json()
        assert page['totals']['holdings'] == len(page['holdings'])
        return sorted({row['printing_name'] for row in page['holdings']})
    survivor, retired, irelua = ["Kai'Sa, Survivor"], ['Irelja, Retired'], ['Irelua, Synthetic']
    typed = {**dict.fromkeys(("Kai'Sa, Survivor", 'Kai’Sa', 'KAISA', 'kai sa', 'kasia', 'kaisa survivr'), survivor),
             **dict.fromkeys(('Mega-Mech', 'mega mech', 'megmech', 'MEGAMEHC'), ['Mega-Mech']),
             **dict.fromkeys(('irelja', 'irejla'), retired), 'irelka': [*retired, *irelua],
             # Under five letters, too far, or no letters or digits; Rek'Sai is a card alice doesn't hold.
             **dict.fromkeys(('kasi', 'blitzcrank', '!!!', '%', '_', "Rek'Sai", 'reskai'), [])}
    assert {name: found(name) for name in typed} == typed
    # Another owner's cards are never listed, exact or near.
    assert found('kaisa', bob) == found('kasia', bob) == ["Kai'Sa, Evolutionary"] and found('irelja', bob) == found('megmech', bob) == []
    # A name in the Catalog, or on a card in another Location, is spelled right.
    assert found('irelia') == found('irelja', location_id=binder) == []
    # The Location and the set narrow near misses.
    assert found('irelka', location_id=binder) == irelua and found('irelka', location_id=shelf) == retired
    assert found('kasia', set_id='24819') == survivor and found('kasia', set_id='24344') == []


@pytest.mark.parametrize('sort', ['name-desc', 'set-asc', 'quantity-desc'])
def test_near_misses_page_past_the_first_page_in_the_chosen_sort(rb, sort):  # noqa: F811
    from app.core.inventory.collection import HOLDING_PAGE_SIZE
    _, made = seed(rb.url, NAMES + [('Irelia, Synthetic', '001/100', 'syn01', 'Synthetic Set 900', ('normal',))])
    held = [made[key]['editions'][0] for key in (('Irelia, Fervent', '002/298'), ('Irelia, Synthetic', '001/100'), ('Mega-Mech', 'P-7'))]
    user = str(uuid4())
    with psycopg.connect(rb.url) as conn:
        conn.execute('INSERT INTO inventory_owner(user_id) VALUES (%s)', (user,))
        conn.execute("""INSERT INTO location(id,owner_id,name,kind)
          SELECT gen_random_uuid(),%s,'Leaf '||n,'storage_leaf' FROM generate_series(1,%s) n""", (user, HOLDING_PAGE_SIZE // 2 + 1))
        conn.execute("""INSERT INTO holding(owner_id,location_id,edition_id,quantity,version)
          SELECT owner_id,location.id,edition,n,1 FROM location, unnest(%s::uuid[]) WITH ORDINALITY held(edition,n)
          WHERE owner_id=%s""", (held, user))

    def walk(**params):
        rows, page = [], read(rb, '/api/collection/holdings', user, sort=sort, **params).json()
        totals = page['totals']
        while True:
            rows += page['holdings']
            if not page['next_cursor']:
                return rows, totals
            page = read(rb, '/api/collection/holdings', user, sort=sort, cursor=page['next_cursor'], **params).json()
    rows, totals = walk(name='irelai')
    assert rows == [row for row in walk()[0] if row['edition_id'] in held[:2]]
    assert len(rows) == totals['holdings'] == HOLDING_PAGE_SIZE + 2 and totals['editions'] == 2


def filter_card(name, number, set_id='syn01', finishes=('normal',), **facts):
    return name, number, set_id, f'Synthetic Set {set_id}', finishes, facts


# Every kind of fact a filter reads: broad and exact Card Types, two Domains, a cost of zero, one cost missing, no facts row.
FILTERED = [
    filter_card('Synthetic Dragon', '001/100', finishes=('normal', 'foil'), types=('Unit',), domains=('Fury', 'Mind'), energy=5, power=2),
    filter_card('Synthetic Knight', '002/100', types=('Champion Unit',), domains=('Order',), energy=3, power=0),
    filter_card('Synthetic Squire', '003/100', 'syn02', types=('Signature Unit',), domains=('Fury',), energy=0, power=1),
    filter_card('Synthetic Flare', '004/100', 'syn02', types=('Signature Spell',), domains=('Fury',), energy=0, power=0),
    filter_card('Synthetic Shield', '005/100', types=('Gear', 'Unit'), domains=(), energy=2),
    filter_card('Synthetic Field', '006/100', 'syn02', types=('Battlefield',), domains=()),
    filter_card('Synthetic Blank', '007/100'),
]


def filtered_collection(url):
    """Two owners' copies of FILTERED, with one card alice doesn't hold: ``(made, alice, bob, shelf, binder)``."""
    _, made = seed(url, [*FILTERED, filter_card('Synthetic Absent', '008/100', types=('Unit',), domains=('Fury',), energy=1, power=1)])
    alice, bob = str(uuid4()), str(uuid4())
    shelf, binder = owner(url, alice, 'Shelf', 'Binder')
    [box] = owner(url, bob, 'Box')
    for n, (name, number, *_) in enumerate(FILTERED, 1):
        for edition in made[(name, number)]['editions']:
            hold(url, alice, shelf if n % 2 else binder, edition, n)
    hold(url, alice, binder, made[('Synthetic Dragon', '001/100')]['editions'][0], 10)
    hold(url, bob, box, made[('Synthetic Absent', '008/100')]['editions'][0], 4)
    return made, alice, bob, shelf, binder


def listing(rb, user, **params):  # noqa: F811
    response = read(rb, '/api/collection/holdings', user, **params)
    assert response.status_code == 200, response.text
    page = response.json()
    rows = page['holdings']
    assert page['totals'] == {'holdings': len(rows), 'editions': len({row['edition_id'] for row in rows}),
                              'copies': str(sum(int(row['quantity']) for row in rows))}
    return rows


def test_each_card_filter_narrows_the_listing_and_its_totals(rb):  # noqa: F811
    _, alice, bob, shelf, binder = filtered_collection(rb.url)

    def found(user=alice, **params):
        return ' '.join(sorted({row['printing_name'].removeprefix('Synthetic ') for row in listing(rb, user, **params)}))
    everything = 'Blank Dragon Field Flare Knight Shield Squire'
    cases = [
        ({}, everything), ({'type': '', 'domain': ''}, everything),
        ({'type': 'Unit'}, 'Dragon Knight Shield Squire'), ({'type': 'Champion Unit'}, 'Knight'), ({'type': 'Spell'}, 'Flare'),
        ({'type': 'Gear'}, 'Shield'), ({'type': 'Battlefield'}, 'Field'), ({'type': 'unit'}, ''),
        ({'domain': 'Fury'}, 'Dragon Flare Squire'), ({'domain': 'Mind'}, 'Dragon'), ({'domain': 'Chaos'}, ''),
        ({'energy_max': 0}, 'Flare Squire'), ({'energy_min': 0}, 'Dragon Flare Knight Shield Squire'),
        ({'energy_min': 3}, 'Dragon Knight'), ({'energy_min': 2, 'energy_max': 3}, 'Knight Shield'), ({'energy_min': 4, 'energy_max': 3}, ''),
        ({'power_min': 0}, 'Dragon Flare Knight Squire'), ({'power_max': 0}, 'Flare Knight'), ({'power_min': 1, 'power_max': 2}, 'Dragon Squire'),
        ({'set_id': 'syn02'}, 'Field Flare Squire'),
        ({'type': 'Unit', 'domain': 'Fury'}, 'Dragon Squire'), ({'type': 'Unit', 'domain': 'Fury', 'energy_max': 0}, 'Squire'),
        ({'set_id': 'syn02', 'domain': 'Fury', 'power_max': 0}, 'Flare'), ({'set_id': 'syn01', 'domain': 'Fury', 'energy_max': 4}, ''),
        ({'name': 'synthetic', 'type': 'Unit', 'power_max': 0}, 'Knight'),
        # A near miss is still found under a filter, which narrows it.
        ({'name': 'dragno', 'type': 'Unit'}, 'Dragon'), ({'name': 'dragno', 'type': 'Spell'}, ''),
        ({'location_id': shelf, 'type': 'Unit'}, 'Dragon Shield Squire'), ({'location_id': binder, 'type': 'Unit'}, 'Dragon Knight'),
        ({'location_id': binder, 'name': 'synthetic', 'domain': 'Fury', 'energy_max': 0}, 'Flare'),
    ]
    assert [(params, found(**params)) for params, _ in cases] == cases
    # Another owner's cards are never listed, whatever the filters.
    assert found(bob) == found(bob, type='Unit') == found(bob, domain='Fury', energy_min=1, power_max=1) == 'Absent'
    assert found(bob, energy_max=0) == ''


def test_filtered_rows_keep_the_sort_and_a_quantity_sort_counts_only_them(rb):  # noqa: F811
    _, alice, _, _, binder = filtered_collection(rb.url)
    assert [(row['printing_name'], row['location_name'], row['quantity']) for row in
            listing(rb, alice, domain='Fury', sort='quantity-desc')] == [
        ('Synthetic Dragon', 'Binder', '10'), ('Synthetic Dragon', 'Shelf', '1'), ('Synthetic Flare', 'Binder', '4'),
        ('Synthetic Squire', 'Shelf', '3'), ('Synthetic Dragon', 'Shelf', '1')]
    assert [row['printing_name'] for row in listing(rb, alice, type='Unit', location_id=binder, sort='name-desc')] == [
        'Synthetic Knight', 'Synthetic Dragon']


def test_the_filters_list_the_same_editions_as_the_catalogs_owned_cards(rb):  # noqa: F811
    _, alice, *_ = filtered_collection(rb.url)
    compared = 0
    for set_id, card_type, domain, energy, power in itertools.product(
            ('', 'syn02'), ('', 'Unit', 'Signature Spell'), ('', 'Fury'),
            ((None, None), (0, None), (None, 0), (2, 5)), ((None, None), (0, None), (None, 1))):
        shared = {key: value for key, value in {
            'type': card_type, 'domain': domain, 'energy_min': energy[0], 'energy_max': energy[1],
            'power_min': power[0], 'power_max': power[1]}.items() if value not in ('', None)}
        catalog = read(rb, '/api/catalog/editions', alice, owned='true', set=set_id, **shared).json()
        assert catalog['pages'] == 1
        held = {row['edition_id'] for row in listing(rb, alice, set_id=set_id, **shared)}
        assert held == {edition['id'] for edition in catalog['editions']}, (set_id, shared)
        compared += bool(held)
    assert compared > 30


def test_filters_page_past_the_first_page_and_bind_the_cursor(rb):  # noqa: F811
    from app.core.inventory.collection import HOLDING_PAGE_SIZE
    _, made = seed(rb.url, FILTERED)
    editions = [made[(name, number)]['editions'][0] for name, number, *_ in FILTERED]
    dragon, _, squire, flare = editions[:4]
    user = str(uuid4())
    with psycopg.connect(rb.url) as conn:
        conn.execute('INSERT INTO inventory_owner(user_id) VALUES (%s)', (user,))
        conn.execute("""INSERT INTO location(id,owner_id,name,kind)
          SELECT gen_random_uuid(),%s,'Leaf '||n,'storage_leaf' FROM generate_series(1,%s) n""", (user, HOLDING_PAGE_SIZE // 2 + 1))
        conn.execute("""INSERT INTO holding(owner_id,location_id,edition_id,quantity,version)
          SELECT owner_id,location.id,edition,n,1 FROM location, unnest(%s::uuid[]) WITH ORDINALITY held(edition,n)
          WHERE owner_id=%s""", (editions, user))
    filters = {'domain': 'Fury', 'energy_max': 0, 'sort': 'quantity-desc'}
    first = read(rb, '/api/collection/holdings', user, **filters).json()
    leaves = HOLDING_PAGE_SIZE // 2 + 1
    assert first['totals'] == {'holdings': 2 * leaves, 'editions': 2, 'copies': str((3 + 4) * leaves)}
    cursor = first['next_cursor']
    second = read(rb, '/api/collection/holdings', user, cursor=cursor, **filters).json()
    rows = first['holdings'] + second['holdings']
    assert (len(first['holdings']), second['next_cursor'], second['totals']) == (HOLDING_PAGE_SIZE, None, None)
    assert [row['edition_id'] for row in rows] == [flare] * leaves + [squire] * leaves
    assert len({(row['edition_id'], row['location_id']) for row in rows}) == 2 * leaves and dragon not in {row['edition_id'] for row in rows}
    for changed in ({'domain': 'Mind'}, {'domain': ''}, {'energy_max': 1}, {'energy_min': 0}, {'power_min': 0}, {'power_max': 9}, {'type': 'Unit'},
                    {'set_id': 'syn02'}):
        refused = read(rb, '/api/collection/holdings', user, cursor=cursor, **{**filters, **changed})
        assert (refused.status_code, refused.json()['detail']['code']) == (400, 'INVALID_CURSOR'), changed


@pytest.mark.parametrize('params', [
    {'type': 'x' * 81}, {'domain': 'x' * 81}, {'type': 'Unit\x00'}, {'domain': '\x00'},
    *[{bound: value} for bound in ('energy_min', 'energy_max', 'power_min', 'power_max') for value in ('-1', '100', '1.5', 'two')]], ids=str)
def test_a_filter_the_catalog_would_refuse_is_refused(rb, params):  # noqa: F811
    assert read(rb, '/api/collection/holdings', str(uuid4()), **params).status_code == 422


def test_colliding_ids_stay_in_their_game(fresh, entry, monkeypatch):  # noqa: F811
    """One user id, one Location id and one Edition id exist in both games' databases; each app reads only its own."""
    rb_url, pk_url = fresh[0], os.environ['DATABASE_URL']
    monkeypatch.setenv('RIFTBOUND_DATABASE_URL', rb_url)
    monkeypatch.setenv('RIFTBOUND_INTERNAL_AUTH_SECRET', RB_SECRET)
    pk_secret = os.environ['INTERNAL_AUTH_SECRET']
    user, leaf = str(uuid4()), uuid4()
    with writer_off(rb_url):
        _, made = seed(rb_url, [('Synthetic Dragon', '001/100', 'syn01', 'Synthetic Set 900', ('normal',))])
        edition = made[('Synthetic Dragon', '001/100')]['editions'][0]
        for url, name, card, quantity in ((rb_url, 'RB shelf', None, 3), (pk_url, 'PK shelf', 'Pikachu', 5)):
            with psycopg.connect(url) as conn:
                if card:  # the Pokémon Edition takes the Riftbound Edition's id
                    identity = conn.execute("INSERT INTO catalog_identity(identity_key,display_name) VALUES (%s,%s) RETURNING id",
                                            (str(uuid4()), card)).fetchone()[0]
                    printing = conn.execute("INSERT INTO catalog_printing(source,source_id,identity_id) VALUES ('tcgdex',%s,%s) RETURNING id",
                                            (str(uuid4()), identity)).fetchone()[0]
                    conn.execute("INSERT INTO catalog_edition(id,printing_id,descriptor_key,descriptor) VALUES (%s,%s,'unspecified','{}')",
                                 (edition, printing))
                    conn.execute("""INSERT INTO catalog_printing_display(printing_id,display_name,set_id,set_name,collector_number)
                      VALUES (%s,%s,'base','Base Set','25')""", (printing, card))
                conn.execute('INSERT INTO inventory_owner(user_id) VALUES (%s)', (user,))
                conn.execute("INSERT INTO location(id,owner_id,name,kind) VALUES (%s,%s,%s,'storage_leaf')", (leaf, user, name))
                conn.execute('INSERT INTO holding(owner_id,location_id,edition_id,quantity,version) VALUES (%s,%s,%s,%s,1)',
                             (user, leaf, edition, quantity))
        games = ((TestClient(entry.app), RB_SECRET, ('Synthetic Dragon', 'RB shelf', '3'), 'syn01'),
                 (TestClient(pokemon_app), pk_secret, ('Pikachu', 'PK shelf', '5'), 'base'))
        for client, secret, expected, set_id in games:
            def get(path, **params):
                response = client.get(path, params=params, headers=signed('GET', path, user=user, secret=secret))
                assert response.status_code == 200, response.text
                return response.json()
            assert rows_of(get('/api/collection/holdings')) == [expected]
            assert rows_of(get('/api/collection/holdings', location_id=str(leaf))) == [expected]
            assert rows_of(get(f'/api/collection/editions/{edition}')) == [expected]
            assert [s['set_id'] for s in get('/api/collection/sets')['sets']] == [set_id]
            tree = {row['name']: (row['id'], row['copy_count']) for row in get('/api/location-tree')['locations']}
            assert tree == {expected[1]: (str(leaf), expected[2])}


def many_holdings(url, user, count):
    """``count`` Holdings of one Edition, one per new Storage Leaf, so the listing has a second page."""
    _, made = seed(url, [('Synthetic Dragon', '001/100', 'syn01', 'Synthetic Set 900', ('normal',))])
    edition = made[('Synthetic Dragon', '001/100')]['editions'][0]
    with psycopg.connect(url) as conn:
        conn.execute('INSERT INTO inventory_owner(user_id) VALUES (%s)', (user,))
        conn.execute("""INSERT INTO location(id,owner_id,name,kind)
          SELECT gen_random_uuid(),%s,'Leaf '||lpad(n::text,4,'0'),'storage_leaf' FROM generate_series(1,%s) n""", (user, count))
        conn.execute("""INSERT INTO holding(owner_id,location_id,edition_id,quantity,version)
          SELECT owner_id,id,%s,1,1 FROM location WHERE owner_id=%s""", (edition, user))


def test_a_cursor_pages_on_only_for_its_game_owner_and_revisions(rb, monkeypatch):  # noqa: F811
    from app.core.inventory.collection import HOLDING_PAGE_SIZE
    user, other = str(uuid4()), str(uuid4())
    many_holdings(rb.url, user, HOLDING_PAGE_SIZE + 1)
    first = read(rb, '/api/collection/holdings', user).json()
    assert len(first['holdings']) == HOLDING_PAGE_SIZE and first['totals']['copies'] == str(HOLDING_PAGE_SIZE + 1)
    cursor = first['next_cursor']
    second = read(rb, '/api/collection/holdings', user, cursor=cursor)
    assert second.status_code == 200 and second.json()['totals'] is None
    assert [row['location_name'] for row in second.json()['holdings']] == [f'Leaf {HOLDING_PAGE_SIZE + 1:04d}']

    def refusal(response):
        return response.status_code, response.json()['detail']['code']
    assert refusal(read(rb, '/api/collection/holdings', other, cursor=cursor)) == (400, 'INVALID_CURSOR')
    assert refusal(read(rb, '/api/collection/holdings', user, cursor=cursor, sort='name-desc')) == (400, 'INVALID_CURSOR')
    assert refusal(read(rb, '/api/collection/holdings', user, cursor=cursor[:-4] + 'AAAA')) == (400, 'INVALID_CURSOR')

    # Pokémon's cursor for the very same listing, even with both games configured with one secret.
    monkeypatch.setenv('INTERNAL_AUTH_SECRET', RB_SECRET)
    payload = json.loads(base64.urlsafe_b64decode(cursor + '=' * (-len(cursor) % 4))[:-32])
    foreign = encode_cursor(payload['context'], payload['key'], secret=POKEMON.cursor_secret)
    assert encode_cursor(payload['context'], payload['key'], secret=RIFTBOUND.cursor_secret) == cursor
    assert refusal(read(rb, '/api/collection/holdings', user, cursor=foreign)) == (400, 'INVALID_CURSOR')

    with psycopg.connect(rb.url) as conn:  # a change elsewhere moves the owner revision
        conn.execute('UPDATE inventory_owner SET revision=revision+1 WHERE user_id=%s', (user,))
    assert refusal(read(rb, '/api/collection/holdings', user, cursor=cursor)) == (409, 'INVENTORY_CHANGED')
    fresh_cursor = read(rb, '/api/collection/holdings', user).json()['next_cursor']
    with psycopg.connect(rb.url) as conn:  # a newly accepted catalog generation moves the catalog revision
        conn.execute('UPDATE catalog_state SET revision=revision+1 WHERE singleton')
    assert refusal(read(rb, '/api/collection/holdings', user, cursor=fresh_cursor)) == (409, 'CATALOG_CHANGED')


def test_quantities_beyond_a_double_are_exact(rb):  # noqa: F811
    _, made = seed(rb.url, [('Synthetic Dragon', '001/100', 'syn01', 'Synthetic Set 900', ('normal',)),
                            ('Alpha Sprite', 'P-7', '24344', 'Origins Synthetic', ('normal',))])
    dragon, sprite = made[('Synthetic Dragon', '001/100')]['editions'][0], made[('Alpha Sprite', 'P-7')]['editions'][0]
    user = str(uuid4())
    shelf, binder = owner(rb.url, user, 'Shelf', 'Binder')
    hold(rb.url, user, shelf, dragon, BEYOND_DOUBLE)
    hold(rb.url, user, binder, dragon, LARGEST)
    hold(rb.url, user, binder, sprite, BEYOND_DOUBLE - 1)
    page = read(rb, '/api/collection/holdings', user, sort='quantity-desc').json()
    assert rows_of(page) == [('Synthetic Dragon', 'Binder', str(LARGEST)), ('Synthetic Dragon', 'Shelf', '9007199254740993'),
                             ('Alpha Sprite', 'Binder', '9007199254740992')]
    assert page['totals']['copies'] == str(BEYOND_DOUBLE + LARGEST + BEYOND_DOUBLE - 1)  # beyond bigint as well
    spread = read(rb, f'/api/collection/editions/{dragon}', user).json()['holdings']
    assert [row['quantity'] for row in spread] == [str(LARGEST), '9007199254740993']
    tree = {row['name']: row['copy_count'] for row in read(rb, '/api/location-tree', user).json()['locations']}
    assert tree == {'Shelf': '9007199254740993', 'Binder': str(LARGEST + BEYOND_DOUBLE - 1)}


def test_a_read_never_opens_the_pokemon_database(rb, monkeypatch):  # noqa: F811
    opened, real = [], psycopg.connect

    def connect(conninfo='', *args, **kwargs):
        opened.append(conninfo)
        return real(conninfo, *args, **kwargs)
    monkeypatch.setattr(psycopg, 'connect', connect)
    user = str(uuid4())
    for path in PATHS:
        assert read(rb, path, user).status_code == 200, path
    assert opened and set(opened) == {rb.url}

