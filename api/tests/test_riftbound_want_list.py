"""Riftbound Want List, Deck Pick List, Gather and Put away (M6 item 7 in #683), served by the core routes the
Riftbound runtime declares, against a disposable migrated Riftbound database with synthetic rows. Riftbound has no
Friends, Loans or Swap hints: its Want List lines carry no Swap hint, and nothing is lent or borrowed. The owned
versions its lines list are tested in test_riftbound_owned_versions.py, and its TCGplayer export in
test_riftbound_mass_entry.py."""
import json
from uuid import uuid4

import psycopg
import pytest

from test_riftbound_catalog_read_api import POKEMON_SECRET, entry, rb, signed  # noqa: F401
from test_riftbound_catalog_track import admin, databases, fresh  # noqa: F401
from test_riftbound_decks import change, create, detail, lines
from test_riftbound_inventory_writes import (ABSENT, BEYOND_DOUBLE, LARGEST, add, call, commit, counts, editions,  # noqa: F401
                                             game, games, held, ok, pokemon_edition, refused, revision, select, tree,
                                             undo, undo_records)

ROUTES = [('GET', '/api/want-list'), ('GET', f'/api/decks/{ABSENT}/pick-list'),
          ('POST', f'/api/decks/{ABSENT}/pick-list/confirm')]


def want_list(game, user, deck=None):
    return call(game, 'GET', '/api/want-list', user, **({'deck': deck} if deck else {}))


def pick_list(game, user, deck):
    return call(game, 'GET', f'/api/decks/{deck}/pick-list', user)


def gather(game, user, deck, list_revision, items, key=None):
    """Confirms picks [(source id, Edition id, copies, Holding version)] into the Deck."""
    return call(game, 'POST', f'/api/decks/{deck}/pick-list/confirm', user, {
        'deck_list_revision': list_revision, 'idempotency_key': str(key or uuid4()),
        'items': [{'source_id': source, 'edition_id': edition, 'quantity': str(copies), 'expected_version': version}
                  for source, edition, copies, version in items]})


def suggested(picks):
    """[(source id, Edition id, suggested copies, Holding version)] of every source a Pick List suggests taking from."""
    return [(source['location_id'], row['edition_id'], int(source['suggested']), source['version'])
            for row in picks['rows'] for source in row['sources'] if source['suggested'] != '0']


def needs(body):
    """{Deck name: {Edition: need}} of a Want List."""
    return {section['name']: {line['edition_id']: line['need'] for line in section['lines']} for section in body['sections']}


def shelf(game, user, name='Shelf'):
    return ok(call(game, 'POST', '/api/location-tree', user, {'name': name, 'idempotency_key': str(uuid4())}),
              201)['location']['id']


@pytest.mark.parametrize('method,path', ROUTES)
@pytest.mark.parametrize('case', ['no-headers', 'pokemon-key'])
def test_every_route_requires_a_riftbound_signed_user(rb, method, path, case):  # noqa: F811
    body = b'' if method == 'GET' else b'{}'
    headers = {} if case == 'no-headers' else signed(method, path, secret=POKEMON_SECRET, body=body)
    response = rb.http.request(method, path, headers={**headers, 'content-type': 'application/json'}, content=body or None)
    assert (response.status_code, response.json()) == (401, {'detail': 'Authentication required'})


def test_the_want_list_counts_every_deck_and_gather_fills_one_with_one_undo(game):
    normal, foil, sprite = editions(game.url)
    user = str(uuid4())
    root = tree(game, user)['Unsorted']['id']
    box = shelf(game, user)
    dragons = ok(create(game, user, 'Dragons'), 201)['location']['id']   # the older Deck: Spare Copies go to it first
    sprites = ok(create(game, user, 'Sprites'), 201)['location']['id']
    ok(change(game, user, dragons, 1, [(normal, 3), (sprite, 1)]))
    ok(change(game, user, sprites, 1, [(normal, 2)]))
    ok(add(game, user, box, [(normal, 2)]))
    ok(add(game, user, root, [(normal, 1), (foil, 4)]))

    # Every Deck built at once: Dragons counts the 3 loose copies, Sprites needs both of its copies.
    body = ok(want_list(game, user))
    assert (body['want_list_counting'], body['deck_id'], [deck['name'] for deck in body['decks']]) == (
        'all_at_once', None, ['Dragons', 'Sprites'])
    assert needs(body) == {'Dragons': {sprite: '1'}, 'Sprites': {normal: '2'}}
    assert [(row['edition_id'], row['need'], [deck['need'] for deck in row['decks']]) for row in body['combined']] == [
        (sprite, '1', ['1']), (normal, '2', ['2'])]
    assert body['to_get'] == '3' and 'swap' not in json.dumps(body)
    [line] = body['sections'][1]['lines']
    assert (line['name'], line['set_name'], line['descriptor'], line['quantity'], line['spare'], line['owned']) == (
        'Synthetic Dragon', 'Synthetic Set 900', {'finish': 'normal'}, '2', '0', '3')
    scoped = ok(want_list(game, user, dragons))
    assert (scoped['deck_id'], needs(scoped), scoped['to_get'], len(scoped['decks'])) == (dragons, {'Dragons': {sprite: '1'}}, '1', 2)
    assert refused(want_list(game, user, box)) == (404, 'DECK_NOT_FOUND')

    # The Pick List suggests the largest loose Holding first, then the next.
    picks = ok(pick_list(game, user, dragons))
    [row] = picks['rows']
    assert (row['edition_id'], row['quantity'], row['in_deck'], row['elsewhere'], row['not_owned']) == (normal, '3', '0', '3', '0')
    assert [(source['name'], source['path'], source['available'], source['suggested']) for source in row['sources']] == [
        ('Shelf', 'Shelf', '2', '2'), ('Unsorted', 'Unsorted', '1', '1')]
    assert picks['put_away'] == []
    # Sprites counts the same loose copies as elsewhere too: more than the 3 Spare Copies are counted twice.
    [competing] = picks['competition']
    assert (competing['edition_id'], competing['spare'], competing['counted_elsewhere']) == (normal, '3', '5')
    assert [(deck['name'], deck['in_deck'], deck['elsewhere']) for deck in competing['decks']] == [('Sprites', '0', '2')]

    before, key = revision(game, user), uuid4()
    gathered = ok(gather(game, user, dragons, picks['deck_list_revision'], suggested(picks), key))
    assert (gathered['edition_count'], gathered['copy_count'], gathered['source_count'], gathered['owner_revision']) == (
        1, '3', 2, before + 1)
    assert counts(game, user, normal) == {dragons: '3'}
    assert lines(ok(detail(game, user, dragons))) == {normal: '3', sprite: '1'}   # the Deck List is left alone
    assert ok(pick_list(game, user, dragons))['rows'] == []
    # A retry with the same key answers the same result and moves nothing more.
    assert ok(gather(game, user, dragons, picks['deck_list_revision'], suggested(picks), key)) == gathered
    assert refused(gather(game, user, dragons, picks['deck_list_revision'], suggested(picks)[:1], key)) == (
        409, 'IDEMPOTENCY_KEY_REUSED')
    assert counts(game, user, normal) == {dragons: '3'} and revision(game, user) == before + 1

    # The Gather is one Undo record; undoing it through the inventory Undo returns every copy to its source.
    [record] = [entry for entry in undo_records(game, user) if entry['id'] == gathered['undo_id']]
    assert (record['action'], record['destination_id'], record['source_count']) == ('move', dragons, 2)
    undone = ok(undo(game, user, gathered['undo_id']))
    assert (undone['copy_count'], undone['source_count']) == ('3', 2)
    assert counts(game, user, normal) == {box: '2', root: '1'}
    assert needs(ok(want_list(game, user))) == {'Dragons': {sprite: '1'}, 'Sprites': {normal: '2'}}


def test_gather_refuses_a_stale_deck_list_or_holding_and_changes_nothing(game):
    normal, foil, _ = editions(game.url)
    user = str(uuid4())
    box = shelf(game, user)
    deck = ok(create(game, user, 'Dragons'), 201)['location']['id']
    ok(change(game, user, deck, 1, [(normal, 2)]))
    ok(add(game, user, box, [(normal, 3), (foil, 1)]))
    picks = ok(pick_list(game, user, deck))
    items = suggested(picks)
    assert items == [(box, normal, 2, held(game, user, normal)[box][1])]
    before = revision(game, user)

    ok(change(game, user, deck, picks['deck_list_revision'], [(normal, 3)]))   # the Deck List moved on
    assert refused(gather(game, user, deck, picks['deck_list_revision'], items)) == (409, 'STALE_DECK_LIST')
    current = ok(pick_list(game, user, deck))['deck_list_revision']
    ok(add(game, user, box, [(normal, 1)]))                                    # the Holding moved on
    records = undo_records(game, user)
    assert refused(gather(game, user, deck, current, items)) == (409, 'STALE_HOLDING')
    version = held(game, user, normal)[box][1]
    assert refused(gather(game, user, deck, current, [(box, normal, 5, version)])) == (409, 'INSUFFICIENT_QUANTITY')
    assert refused(gather(game, user, deck, current, [(box, foil, 1, held(game, user, foil)[box][1])])) == (
        422, 'EDITION_NOT_ON_DECK_LIST')
    assert refused(gather(game, user, deck, current, [(deck, normal, 1, version)])) == (409, 'SAME_LOCATION')
    assert (counts(game, user, normal), undo_records(game, user)) == ({box: '4'}, records)
    assert revision(game, user) == before + 1   # only the Add moved it


def test_put_away_moves_surplus_out_of_a_deck_and_its_undo_returns_it_as_surplus(game):
    normal, foil, _ = editions(game.url)
    user = str(uuid4())
    root = tree(game, user)['Unsorted']['id']
    box = shelf(game, user)
    deck = ok(create(game, user, 'Dragons'), 201)['location']['id']
    ok(add(game, user, deck, [(normal, 2), (foil, 3)]))         # copies put in grow the Deck List to cover them
    ok(change(game, user, deck, ok(detail(game, user, deck))['deck_list']['revision'], [(normal, 2), (foil, 1)]))
    listed = ok(detail(game, user, deck))['deck_list']

    picks = ok(pick_list(game, user, deck))
    assert [(row['edition_id'], row['quantity'], row['version']) for row in picks['put_away']] == [
        (foil, '2', held(game, user, foil)[deck][1])]
    put = call(game, 'POST', f"/api/moves/manifests/{select(game, user, [(deck, foil, 2)])}/commit", user,
               {'destination_id': box, 'idempotency_key': str(uuid4()), 'put_away': True})
    moved = ok(put)
    assert counts(game, user, foil) == {deck: '1', box: '2'}
    assert ok(pick_list(game, user, deck))['put_away'] == []
    ok(undo(game, user, moved['undo_id']))
    assert counts(game, user, foil) == {deck: '3'}
    assert ok(detail(game, user, deck))['deck_list'] == listed   # back as surplus: the Deck List is unchanged
    # A Put away takes copies out of exactly one Deck.
    ok(add(game, user, root, [(foil, 1)]))
    loose = select(game, user, [(root, foil, 1)])
    assert refused(call(game, 'POST', f'/api/moves/manifests/{loose}/commit', user,
                        {'destination_id': box, 'idempotency_key': str(uuid4()), 'put_away': True})) == (
        422, 'PUT_AWAY_NEEDS_ONE_DECK')
    assert counts(game, user, foil) == {deck: '3', root: '1'}


def test_two_owners_see_and_gather_only_their_own(game):
    normal, _, _ = editions(game.url)
    alice, bob = str(uuid4()), str(uuid4())
    mine = ok(create(game, alice, 'Dragons'), 201)['location']['id']
    ok(change(game, alice, mine, 1, [(normal, 2)]))
    my_box = shelf(game, alice)
    ok(add(game, alice, my_box, [(normal, 2)]))
    theirs = ok(create(game, bob, 'Dragons'), 201)['location']['id']
    ok(change(game, bob, theirs, 1, [(normal, 1)]))
    picks = ok(pick_list(game, alice, mine))
    before = (ok(want_list(game, alice)), picks, counts(game, alice, normal), revision(game, alice))

    assert refused(pick_list(game, bob, mine)) == (404, 'DECK_NOT_FOUND')
    assert refused(want_list(game, bob, mine)) == (404, 'DECK_NOT_FOUND')
    assert refused(gather(game, bob, mine, 2, suggested(picks))) == (404, 'DECK_NOT_FOUND')
    # Alice's Shelf is no source of Bob's.
    assert refused(gather(game, bob, theirs, 2, suggested(picks))) == (404, 'LOCATION_NOT_FOUND')
    theirs_wanted = ok(want_list(game, bob))
    assert ([deck['id'] for deck in theirs_wanted['decks']], needs(theirs_wanted)) == ([theirs], {'Dragons': {normal: '1'}})
    assert ok(pick_list(game, bob, theirs))['rows'] == []
    after = (ok(want_list(game, alice)), ok(pick_list(game, alice, mine)), counts(game, alice, normal), revision(game, alice))
    assert after == before


def test_colliding_ids_stay_in_their_game(games):
    """One user id, Deck id, source Location id, Edition id and idempotency key in both games' databases: a Riftbound
    Gather and its Undo read and write only Riftbound's copies."""
    rb, pk = games['riftbound'], games['pokemon']
    edition = editions(rb.url)[0]
    pokemon_edition(pk.url, edition)
    user, deck, source, key = str(uuid4()), str(uuid4()), str(uuid4()), uuid4()
    for url, copies in ((rb.url, 3), (pk.url, 5)):
        with psycopg.connect(url) as conn:
            conn.execute('INSERT INTO inventory_owner(user_id) VALUES (%s)', (user,))
            conn.execute("INSERT INTO location(id,owner_id,name,kind) VALUES (%s,%s,'Shared','deck')", (deck, user))
            conn.execute("INSERT INTO location(id,owner_id,name,kind) VALUES (%s,%s,'Box','storage_leaf')", (source, user))
            conn.execute('INSERT INTO holding(owner_id,location_id,edition_id,quantity,version) VALUES (%s,%s,%s,%s,1)',
                         (user, source, edition, copies))
            conn.execute('INSERT INTO deck_list_line(owner_id,deck_id,edition_id,quantity) VALUES (%s,%s,%s,%s)',
                         (user, deck, edition, copies + 1))
    riftbound_wants, pokemon_wants = ok(want_list(rb, user)), ok(want_list(pk, user))
    assert (needs(riftbound_wants), needs(pokemon_wants)) == ({'Shared': {edition: '1'}}, {'Shared': {edition: '1'}})
    assert 'swap' not in riftbound_wants['sections'][0]['lines'][0] and 'swap' in pokemon_wants['sections'][0]['lines'][0]
    pokemon_before = ok(pick_list(pk, user, deck))
    [row] = ok(pick_list(rb, user, deck))['rows']
    assert (row['elsewhere'], row['sources'][0]['available']) == ('3', '3')

    gathered = ok(gather(rb, user, deck, 1, [(source, edition, 3, 1)], key))
    assert counts(rb, user, edition) == {deck: '3'}
    assert counts(pk, user, edition) == {source: '5'} and ok(pick_list(pk, user, deck)) == pokemon_before
    ok(undo(rb, user, gathered['undo_id']))
    assert counts(rb, user, edition) == {source: '3'} and counts(pk, user, edition) == {source: '5'}
    # The same key in Pokémon is a new command there.
    pokemon = ok(gather(pk, user, deck, 1, [(source, edition, 5, 1)], key))
    assert (pokemon['copy_count'], counts(pk, user, edition), counts(rb, user, edition)) == ('5', {deck: '5'}, {source: '3'})


def test_pick_counts_beyond_a_double_are_exact(game):
    normal, foil, _ = editions(game.url)
    user = str(uuid4())
    root = tree(game, user)['Unsorted']['id']
    box = shelf(game, user)
    deck = ok(create(game, user, 'Dragons'), 201)['location']['id']
    ok(change(game, user, deck, 1, [(normal, LARGEST), (foil, BEYOND_DOUBLE)]))
    ok(add(game, user, box, [(normal, BEYOND_DOUBLE)]))
    ok(add(game, user, root, [(normal, 2), (foil, BEYOND_DOUBLE - 2)]))

    picks = ok(pick_list(game, user, deck))
    rows = {row['edition_id']: row for row in picks['rows']}
    assert (rows[normal]['elsewhere'], rows[normal]['not_owned']) == (str(BEYOND_DOUBLE + 2), str(LARGEST - BEYOND_DOUBLE - 2))
    assert [(source['available'], source['suggested']) for source in rows[normal]['sources']] == [
        ('9007199254740993', '9007199254740993'), ('2', '2')]
    assert (rows[foil]['elsewhere'], rows[foil]['not_owned']) == ('9007199254740991', '2')
    wanted = needs(ok(want_list(game, user)))
    assert wanted == {'Dragons': {normal: str(LARGEST - BEYOND_DOUBLE - 2), foil: '2'}}

    gathered = ok(gather(game, user, deck, picks['deck_list_revision'], suggested(picks)))
    assert (gathered['copy_count'], gathered['edition_count']) == (str(2 * BEYOND_DOUBLE), 2)
    assert (counts(game, user, normal), counts(game, user, foil)) == (
        {deck: '9007199254740995'}, {deck: '9007199254740991'})
    ok(undo(game, user, gathered['undo_id']))
    assert counts(game, user, normal) == {box: '9007199254740993', root: '2'}


def test_want_list_and_gather_never_open_the_pokemon_database(game, monkeypatch):
    normal, _, _ = editions(game.url)
    user = str(uuid4())
    box = shelf(game, user)
    deck = ok(create(game, user, 'Dragons'), 201)['location']['id']
    ok(change(game, user, deck, 1, [(normal, 2)]))
    ok(add(game, user, box, [(normal, 2)]))
    opened, real = [], psycopg.connect

    def connect(conninfo='', *args, **kwargs):
        opened.append(conninfo)
        return real(conninfo, *args, **kwargs)
    monkeypatch.setattr(psycopg, 'connect', connect)
    ok(want_list(game, user))
    picks = ok(pick_list(game, user, deck))
    ok(undo(game, user, ok(gather(game, user, deck, picks['deck_list_revision'], suggested(picks)))['undo_id']))
    assert opened and set(opened) == {game.url}
