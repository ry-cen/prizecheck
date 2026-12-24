"""Riftbound Collection Import (M6 item 8 in #683): a file read by its header or a pasted card list becomes an import
draft, which the collector reviews and saves into one Storage Leaf with one owner revision, served by the core import
routes Pokémon uses, against a disposable migrated Riftbound database with synthetic Catalog rows. Riftbound's root
Unsorted stays fixed (pending owner decision O3) and is a Storage Leaf like any other."""
import json
from uuid import uuid4

import psycopg
import pytest

from riftbound_catalog_seed import seed
from test_riftbound_catalog_read_api import POKEMON_SECRET, entry, rb, signed  # noqa: F401
from test_riftbound_catalog_track import admin, databases, fresh  # noqa: F401
from test_riftbound_inventory_writes import (ABSENT, BEYOND_DOUBLE, LARGEST, add, call, counts, game, games,  # noqa: F401
                                             ok, pokemon_edition, refused, revision, stored, tree, undo_records)

ROUTES = [('POST', '/api/collection-imports'), ('GET', '/api/collection-imports/current'),
          ('GET', f'/api/collection-imports/{ABSENT}/rows'), ('POST', f'/api/collection-imports/{ABSENT}/changes'),
          ('GET', f'/api/collection-imports/{ABSENT}/skipped.csv'),
          ('GET', f'/api/collection-imports/{ABSENT}/left-out.csv'), ('POST', f'/api/collection-imports/{ABSENT}/save')]
# Fiery Blade has a normal and a foil Edition; Jinx, Loose Cannon has an alternate art of the same name; Synthetic Knight
# has only the Unspecified Variant. Set 24344 is OGN (migrations/riftbound/003_set_codes.sql).
CARDS = [('Fiery Blade', '027/298', '24344', 'Origins Synthetic', ('normal', 'foil')),
         ('Jinx, Loose Cannon', '251/298', '24344', 'Origins Synthetic', ('normal',)),
         ('Jinx, Loose Cannon (Alternate Art)', '299/298', '24344', 'Origins Synthetic', ('normal',)),
         ('Synthetic Knight', '002/100', 'syn01', 'Synthetic Set 900', ('unspecified',))]
FILE = '\n'.join(['Card Name,Set,Card Number,Qty,Foil,Binder',
                  'Fiery Blade,OGN,027/298,3,Foil,Main',  # set code and number, foil
                  'Fiery Blade,Origins Synthetic,27,2,,Main',  # set name and number: its finish to pick
                  '"Jinx, Loose Cannon",,,1,,Side',  # name alone: the card and its alternate art
                  f'Synthetic Knight,,,{BEYOND_DOUBLE},,',  # name alone, one card
                  'Nobody,OGN,999,1,,',  # not found
                  'Fiery Blade,OGN,27,two,,']).encode()  # quantity can't be read


def catalog(url):
    """{name: (Printing, [Edition ids in seed order])} for CARDS."""
    _, made = seed(url, CARDS)
    return {name: (made[(name, number)]['printing'], made[(name, number)]['editions']) for name, number, *_ in CARDS}


def start(game, user, location, data, paste=False):
    body = json.dumps({'text': data}).encode() if paste else data
    headers = signed('POST', '/api/collection-imports', user=user, secret=game.secret, body=body)
    headers['content-type'] = 'application/json' if paste else 'text/csv'
    return game.http.post('/api/collection-imports', params={'location_id': location}, headers=headers, content=body)


def rows(game, user, draft, filter_='all'):
    return {row['row_number']: row for row in ok(call(game, 'GET', f'/api/collection-imports/{draft}/rows', user,
                                                      filter=filter_))['rows']}


def change(game, user, draft, revision_, *changes):
    return call(game, 'POST', f'/api/collection-imports/{draft}/changes', user,
                {'draft_revision': revision_, 'changes': list(changes)})


def save(game, user, draft, revision_, key=None):
    return call(game, 'POST', f'/api/collection-imports/{draft}/save', user,
                {'draft_revision': revision_, 'idempotency_key': str(key or uuid4())})


def download(game, user, draft, name):
    path = f'/api/collection-imports/{draft}/{name}'
    return game.http.get(path, headers=signed('GET', path, user=user, secret=game.secret))


@pytest.mark.parametrize('method,path', ROUTES)
@pytest.mark.parametrize('case', ['no-headers', 'pokemon-key'])
def test_every_import_route_requires_a_riftbound_signed_user(rb, method, path, case):  # noqa: F811
    body = b'' if method == 'GET' else b'{}'
    headers = {} if case == 'no-headers' else signed(method, path, secret=POKEMON_SECRET, body=body)
    response = rb.http.request(method, path, headers={**headers, 'content-type': 'application/json'}, content=body or None)
    assert (response.status_code, response.json()) == (401, {'detail': 'Authentication required'})


def test_a_file_is_matched_reviewed_and_saved_with_one_owner_revision(game, monkeypatch):
    cards = catalog(game.url)
    (fiery, (normal, foil)), (jinx, (jinx_normal,)) = cards['Fiery Blade'], cards['Jinx, Loose Cannon']
    alternate, (knight, (knight_edition,)) = cards['Jinx, Loose Cannon (Alternate Art)'][0], cards['Synthetic Knight']
    user = str(uuid4())
    unsorted = tree(game, user)['Unsorted']['id']
    before, undo_before = revision(game, user), undo_records(game, user)
    opened, real = [], psycopg.connect

    def connect(conninfo='', *args, **kwargs):
        opened.append(conninfo)
        return real(conninfo, *args, **kwargs)
    monkeypatch.setattr(psycopg, 'connect', connect)

    summary = ok(start(game, user, unsorted, FILE), 201)
    assert summary['counts'] == {'rows': 6, 'needs_you': 4, 'ready': 2, 'finish_unknown': 0, 'by_name': 1,
                                 'skipped': 0}
    assert (summary['location_name'], summary['lines'], summary['left_out']) == ('Unsorted', False, [])
    assert summary['groups'] == [{'name': 'Main', 'rows': 2, 'included': True},
                                 {'name': 'Side', 'rows': 1, 'included': True}]
    assert summary['cards_to_add'] == str(3 + BEYOND_DOUBLE) and revision(game, user) == before
    found = rows(game, user, summary['id'])
    assert {number: (row['status'], row['card'] and row['card']['printing_id'],
                     row['edition'] and row['edition']['edition_id'], row['quantity'])
            for number, row in found.items()} == {
        1: ('matched', fiery, foil, '3'), 2: ('ambiguous', fiery, None, '2'), 3: ('ambiguous', None, None, '1'),
        4: ('by_name', knight, knight_edition, str(BEYOND_DOUBLE)), 5: ('not_found', None, None, '1'),
        6: ('unreadable', None, None, None)}
    assert [edition['descriptor'] for edition in found[2]['editions']] == [{'finish': 'foil'}, {'finish': 'normal'}]
    assert {card['printing_id'] for card in found[3]['candidates']} == {jinx, alternate}
    assert set(rows(game, user, summary['id'], 'needs')) == {2, 3, 5, 6}

    changed = ok(change(game, user, summary['id'], 1,
                        {'rows': [2], 'finish': {'finish': 'normal'}}, {'rows': [3], 'pick': {'printing_id': jinx}},
                        {'rows': [5, 6], 'skip': True}))
    assert [result['applied'] for result in changed['results']] == [1, 1, 2]
    assert changed['summary']['counts'] == {'rows': 6, 'needs_you': 0, 'ready': 4, 'finish_unknown': 0,
                                            'by_name': 1, 'skipped': 2}
    skipped = download(game, user, summary['id'], 'skipped.csv')
    assert skipped.text == '﻿Card Name,Set,Card Number,Qty,Foil,Binder\r\nNobody,OGN,999,1,,\r\nFiery Blade,OGN,27,two,,\r\n'
    assert download(game, user, summary['id'], 'left-out.csv').text == '﻿Card Name,Set,Card Number,Qty,Foil,Binder\r\n'

    key = uuid4()
    saved = ok(save(game, user, summary['id'], 2, key))
    assert saved == {'import_id': summary['id'], 'location_id': unsorted, 'edition_count': 4,
                     'copy_count': str(3 + 2 + 1 + BEYOND_DOUBLE), 'owner_revision': before + 1}
    assert (counts(game, user, foil), counts(game, user, normal), counts(game, user, jinx_normal),
            counts(game, user, knight_edition)) == ({unsorted: '3'}, {unsorted: '2'}, {unsorted: '1'},
                                                    {unsorted: str(BEYOND_DOUBLE)})
    assert ok(save(game, user, summary['id'], 2, key)) == saved  # a repeated key answers the first result
    assert ok(save(game, user, summary['id'], 2)) == saved  # so does a second save of a saved draft
    assert revision(game, user) == before + 1 and undo_records(game, user) == undo_before  # no Undo for a save
    assert refused(call(game, 'GET', '/api/collection-imports/current', user)) == (404, 'IMPORT_NOT_FOUND')
    assert opened and set(opened) == {game.url}  # never Pokémon's database


def test_a_metal_card_is_matched_whatever_finish_a_file_names_and_metal_picks_one_of_two(game):
    single, double = 'Jinx (Metal) (Best Of)', 'Zed (Metal) (Prize Wall)'
    _, made = seed(game.url, [(single, '251/298', '24344', 'Origins Synthetic', ('metal',)),
                              (double, '252/298', '24344', 'Origins Synthetic', ('normal', 'metal'))])
    [jinx], [normal, metal] = made[(single, '251/298')]['editions'], made[(double, '252/298')]['editions']
    user = str(uuid4())
    draft = ok(start(game, user, tree(game, user)['Unsorted']['id'], '\n'.join([
        'Card Name,Set,Card Number,Qty,Foil', 'Jinx,OGN,251,1,Foil', 'Jinx,OGN,251,1,', 'Zed,OGN,252,1,Metal', 'Zed,OGN,252,1,Normal',
        'Zed,OGN,252,1,Foil']).encode()), 201)
    assert [(row['status'], row['edition'] and row['edition']['edition_id']) for _, row in sorted(rows(game, user, draft['id']).items())] == [
        ('matched', jinx), ('matched', jinx), ('matched', metal), ('matched', normal), ('ambiguous', None)]


def test_a_pasted_card_list_reads_lines_and_downloads_them_back(game):
    cards = catalog(game.url)
    user = str(uuid4())
    unsorted = tree(game, user)['Unsorted']['id']
    text = 'Main Deck: 4\n2x Fiery Blade (OGN-027)\n1 Jinx, Loose Cannon OGN-251\n\nRunes (1)\nSynthetic Knight\nmystery card\n'
    summary = ok(start(game, user, unsorted, text, paste=True), 201)
    assert summary['lines'] is True and summary['counts']['rows'] == 4
    found = rows(game, user, summary['id'])
    assert {number: (row['status'], row['source']['name'], row['source']['set_name'], row['source']['number'],
                     row['quantity']) for number, row in found.items()} == {
        1: ('ambiguous', 'Fiery Blade', 'OGN', '027', '2'), 2: ('matched', 'Jinx, Loose Cannon', 'OGN', '251', '1'),
        3: ('by_name', 'Synthetic Knight', '', '', '1'), 4: ('not_found', 'mystery card', '', '', '1')}
    assert found[1]['card']['printing_id'] == cards['Fiery Blade'][0]
    ok(change(game, user, summary['id'], 1, {'filter': 'needs', 'skip': True}))
    skipped = download(game, user, summary['id'], 'skipped.csv')
    assert skipped.headers['content-type'].startswith('text/plain') and 'skipped-rows.txt' in skipped.headers[
        'content-disposition']
    assert skipped.text == '2x Fiery Blade (OGN-027)\nmystery card\n'


def test_an_unreadable_file_or_a_deck_is_refused_and_nothing_is_stored(game):
    catalog(game.url)
    user = str(uuid4())
    unsorted = tree(game, user)['Unsorted']['id']
    response = start(game, user, unsorted, b'Qty,Rarity\n1,Common\n')
    assert refused(response) == (422, 'IMPORT_UNREADABLE')
    assert response.json()['detail']['message'] == ("PrizeCheck can't read this file. It reads CSV files with a header row "
                                                    "and columns for each card's name, or its set and number.")
    deck = ok(call(game, 'POST', '/api/decks', user, {'name': 'Fury', 'idempotency_key': str(uuid4())}), 201)
    assert refused(start(game, user, deck['location']['id'], FILE)) == (422, 'NOT_STORAGE_LEAF')
    assert refused(call(game, 'GET', '/api/collection-imports/current', user)) == (404, 'IMPORT_NOT_FOUND')


def test_one_open_draft_per_collector_expires_24_hours_after_its_last_change(game):
    catalog(game.url)
    user = str(uuid4())
    unsorted = tree(game, user)['Unsorted']['id']
    first = ok(start(game, user, unsorted, FILE), 201)['id']
    second = ok(start(game, user, unsorted, FILE), 201)
    assert ok(call(game, 'GET', '/api/collection-imports/current', user))['id'] == second['id']
    assert refused(call(game, 'GET', f'/api/collection-imports/{first}/rows', user)) == (404, 'IMPORT_NOT_FOUND')
    changed = ok(change(game, user, second['id'], 1, {'rows': [5], 'skip': True}))['summary']
    assert changed['expires_at'] > second['expires_at']
    with psycopg.connect(game.url) as conn:
        hours = conn.execute("SELECT extract(epoch FROM expires_at-now())/3600 FROM collection_import WHERE id=%s",
                             (second['id'],)).fetchone()[0]
        assert 23.9 < hours <= 24
        conn.execute("UPDATE collection_import SET expires_at=now()-interval '1 second' WHERE id=%s", (second['id'],))
    for response in (call(game, 'GET', '/api/collection-imports/current', user),
                     call(game, 'GET', f"/api/collection-imports/{second['id']}/rows", user),
                     change(game, user, second['id'], 2, {'rows': [6], 'skip': True}),
                     save(game, user, second['id'], 2)):
        assert refused(response) == (404, 'IMPORT_NOT_FOUND')
    with psycopg.connect(game.url) as conn:  # the current route's sweep deleted it with its rows
        assert conn.execute('SELECT count(*) FROM collection_import_row WHERE import_id=%s',
                            (second['id'],)).fetchone()[0] == 0


def test_a_stale_revision_is_refused_and_changes_nothing(game):
    catalog(game.url)
    user = str(uuid4())
    unsorted = tree(game, user)['Unsorted']['id']
    draft = ok(start(game, user, unsorted, FILE), 201)['id']
    ok(change(game, user, draft, 1, {'rows': [2, 3, 5, 6], 'skip': True}))
    before = (rows(game, user, draft), revision(game, user))
    assert refused(change(game, user, draft, 1, {'rows': [1], 'skip': True})) == (409, 'STALE_DRAFT')
    assert refused(save(game, user, draft, 1)) == (409, 'STALE_DRAFT')
    assert (rows(game, user, draft), revision(game, user)) == before
    assert ok(save(game, user, draft, 2))['edition_count'] == 2


def test_two_owners_are_isolated(game):
    catalog(game.url)
    alice, bob = str(uuid4()), str(uuid4())
    mine, theirs = tree(game, alice)['Unsorted']['id'], tree(game, bob)['Unsorted']['id']
    draft = ok(start(game, alice, mine, FILE), 201)['id']
    assert refused(start(game, bob, mine, FILE)) == (422, 'NOT_STORAGE_LEAF')
    assert refused(call(game, 'GET', '/api/collection-imports/current', bob)) == (404, 'IMPORT_NOT_FOUND')
    for response in (call(game, 'GET', f'/api/collection-imports/{draft}/rows', bob),
                     change(game, bob, draft, 1, {'rows': [1], 'skip': True}),
                     download(game, bob, draft, 'skipped.csv'), download(game, bob, draft, 'left-out.csv'),
                     save(game, bob, draft, 1)):
        assert refused(response) == (404, 'IMPORT_NOT_FOUND')
    own = ok(start(game, bob, theirs, FILE), 201)['id']
    assert refused(change(game, alice, draft, 1, {'location_id': theirs})) == (422, 'NOT_STORAGE_LEAF')
    assert ok(call(game, 'GET', '/api/collection-imports/current', alice))['id'] == draft
    assert ok(call(game, 'GET', '/api/collection-imports/current', bob))['id'] == own


def test_quantities_past_a_holding_s_limit_are_refused_exactly(game):
    cards = catalog(game.url)
    knight = cards['Synthetic Knight'][1][0]
    user = str(uuid4())
    unsorted = tree(game, user)['Unsorted']['id']
    over = ok(start(game, user, unsorted, f'Name,Qty\nSynthetic Knight,{LARGEST + 1}\n'.encode()), 201)
    assert rows(game, user, over['id'])[1]['status'] == 'unreadable'
    ok(add(game, user, unsorted, [(knight, LARGEST)]))
    before = revision(game, user)
    draft = ok(start(game, user, unsorted, b'Name,Qty\nSynthetic Knight,1\n'), 201)
    response = save(game, user, draft['id'], 1)
    assert response.status_code == 422 and response.json()['detail'] == {'code': 'QUANTITY_OVERFLOW',
                                                                         'edition_id': knight}
    assert (revision(game, user), counts(game, user, knight)) == (before, {unsorted: str(LARGEST)})


def test_colliding_ids_stay_in_their_game(games):
    """One user id, one Storage Leaf id, one Edition id and one idempotency key in both games' databases: each game's
    draft is its own, and each save adds only to its own game's Holdings."""
    rb, pk = games['riftbound'], games['pokemon']
    edition = catalog(rb.url)['Synthetic Knight'][1][0]
    pokemon_edition(pk.url, edition)
    user, unsorted, key = str(uuid4()), str(uuid4()), uuid4()
    for url in (rb.url, pk.url):
        with psycopg.connect(url) as conn:
            conn.execute('INSERT INTO inventory_owner(user_id) VALUES (%s)', (user,))
            conn.execute("INSERT INTO location(id,owner_id,name,kind) VALUES (%s,%s,'Unsorted','storage_leaf')",
                         (unsorted, user))
    drafts = {'riftbound': ok(start(rb, user, unsorted, b'Name,Qty\nSynthetic Knight,3\n'), 201)['id'],
              'pokemon': ok(start(pk, user, unsorted, b'Name,Set,Number,Qty\nPikachu,Base Set,25,5\n'), 201)['id']}
    for name, here, there in (('riftbound', rb, pk), ('pokemon', pk, rb)):
        assert ok(call(here, 'GET', '/api/collection-imports/current', user))['id'] == drafts[name]
        assert refused(call(there, 'GET', f'/api/collection-imports/{drafts[name]}/rows', user)) == (
            404, 'IMPORT_NOT_FOUND')
    assert ok(save(rb, user, drafts['riftbound'], 1, key))['copy_count'] == '3'
    assert (stored(rb.url, user), stored(pk.url, user)) == ([(unsorted, edition, 3)], [])
    assert ok(save(pk, user, drafts['pokemon'], 1, key))['copy_count'] == '5'
    assert (stored(rb.url, user), stored(pk.url, user)) == ([(unsorted, edition, 3)], [(unsorted, edition, 5)])
