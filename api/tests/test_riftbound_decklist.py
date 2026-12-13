"""Riftbound Decklist Import and text export (M6 item 6 in #683): a pasted list is reviewed against the Riftbound Catalog,
then creates a Deck or replaces a Deck's Deck List through the Deck List batch at the reviewed revision, and a Deck List
reads back as text, served by the core decklist routes against a disposable migrated Riftbound database with synthetic
Catalog rows."""
import psycopg
import pytest
from uuid import uuid4

from riftbound_catalog_seed import seed
from test_riftbound_catalog_read_api import POKEMON_SECRET, entry, rb, signed  # noqa: F401
from test_riftbound_catalog_track import admin, databases, fresh  # noqa: F401
from test_riftbound_decks import change, create, detail, lines
from test_riftbound_inventory_writes import (ABSENT, BEYOND_DOUBLE, LARGEST, call, game, games, ok,  # noqa: F401
                                             pokemon_edition, refused, revision)

ROUTES = [('POST', '/api/decks/import/review'), ('POST', '/api/decks/import'), ('GET', f'/api/decks/{ABSENT}/text-export')]
# Fiery Blade has a normal and a foil Edition; Jinx, Loose Cannon has an alternate art of the same name; Synthetic Knight
# has only the Unspecified Variant and a set with no code. Set 24344 is OGN (migrations/riftbound/003_set_codes.sql).
CARDS = [('Fiery Blade', '027/298', '24344', 'Origins Synthetic', ('normal', 'foil')),
         ('Jinx, Loose Cannon', '251/298', '24344', 'Origins Synthetic', ('normal',)),
         ('Jinx, Loose Cannon (Alternate Art)', '299/298', '24344', 'Origins Synthetic', ('normal',)),
         ('Synthetic Knight', '002/100', 'syn01', 'Synthetic Set 900', ('unspecified',))]
PASTE = '\n'.join(['Legend: 1',
                   '1 Jinx, Loose Cannon OGN-251',  # 2: a set code joined to its number
                   'Main Deck: 40',
                   '3 Fiery Blade OGN 027',  # 4: set code and number
                   '2 Fiery Blade (OGN-027)',  # 5: the same card, in brackets
                   '1 Jinx, Loose Cannon',  # 6: the name alone: the card and its alternate art
                   '4 Synthetic Knight',  # 7: the name alone, one card
                   '2 Nobody OGN 999',  # 8: not in the Catalog
                   'Total cards: 13'])  # 9: ignored


def catalog(url):
    """{name: (Printing, [Edition ids in seed order])} for CARDS."""
    _, made = seed(url, CARDS)
    return {name: (made[(name, number)]['printing'], made[(name, number)]['editions']) for name, number, *_ in CARDS}


def review(game, user, text, fixes=(), deck_id=None):
    return call(game, 'POST', '/api/decks/import/review', user,
                {'text': text, 'fixes': list(fixes), **({'deck_id': deck_id} if deck_id else {})})


def import_deck(game, user, name, entries, key=None):
    return call(game, 'POST', '/api/decks/import', user, {
        'name': name, 'idempotency_key': str(key or uuid4()),
        'lines': [{'edition_id': edition, 'quantity': str(quantity)} for edition, quantity in entries]})


def export(game, user, deck_id):
    return call(game, 'GET', f'/api/decks/{deck_id}/text-export', user)


def entries(body):
    """The review's Deck List as [(Edition, quantity)], in its order."""
    return [(entry['edition_id'], entry['quantity']) for entry in body['deck_list']]


def summary(body):
    """{line: (status, card, Edition)} of a review."""
    return {line['line']: (line['status'], line['card'] and line['card']['printing_id'], line['edition_id'])
            for line in body['lines']}


@pytest.mark.parametrize('method,path', ROUTES)
@pytest.mark.parametrize('case', ['no-headers', 'pokemon-key'])
def test_every_decklist_route_requires_a_riftbound_signed_user(rb, method, path, case):  # noqa: F811
    body = b'' if method == 'GET' else b'{}'
    headers = {} if case == 'no-headers' else signed(method, path, secret=POKEMON_SECRET, body=body)
    response = rb.http.request(method, path, headers={**headers, 'content-type': 'application/json'}, content=body or None)
    assert (response.status_code, response.json()) == (401, {'detail': 'Authentication required'})


def test_a_pasted_list_is_reviewed_fixed_and_creates_a_deck(game):
    cards = catalog(game.url)
    (fiery, (normal, foil)), (jinx, (jinx_normal,)) = cards['Fiery Blade'], cards['Jinx, Loose Cannon']
    (alternate, (alternate_normal,)), (knight, (knight_edition,)) = (cards['Jinx, Loose Cannon (Alternate Art)'],
                                                                      cards['Synthetic Knight'])
    user = str(uuid4())
    # A descriptor key that isn't physical stays out of the review, as Collection Import leaves it out.
    with psycopg.connect(game.url) as conn:
        conn.execute('''UPDATE catalog_edition SET descriptor = descriptor || '{"marketplace_sku": 1}' WHERE id = %s''',
                     (foil,))

    read = ok(review(game, user, PASTE))
    assert summary(read) == {2: ('matched', jinx, jinx_normal), 4: ('matched', fiery, normal),
                             5: ('matched', fiery, normal), 6: ('ambiguous', None, None),
                             7: ('by_name', knight, knight_edition), 8: ('not_found', None, None)}
    by_line = {line['line']: line for line in read['lines']}
    assert [by_line[n]['section'] for n in (2, 4, 7)] == ['legend', 'main', 'main']
    assert (by_line[4]['set_code'], by_line[4]['number'], by_line[6]['set_code']) == ('OGN', '027', None)
    assert by_line[4]['card'] == {'printing_id': fiery, 'name': 'Fiery Blade', 'set_code': 'OGN',
                                  'set_name': 'Origins Synthetic', 'collector_number': '027/298'}
    # A card with several Editions gets its Normal one; the chooser lists them in catalog order.
    assert [edition['descriptor'] for edition in by_line[4]['editions']] == [{'finish': 'foil'}, {'finish': 'normal'}]
    assert {card['printing_id'] for card in by_line[6]['candidates']} == {jinx, alternate}
    assert read['ignored'] == [{'line': 9, 'text': 'Total cards: 13'}]
    assert read['totals'] == {'card_lines': 6, 'cards': '13', 'ignored': 1, 'to_resolve': 2}
    assert entries(read) == [(jinx_normal, '1'), (normal, '5'), (knight_edition, '4')]
    assert read['replace'] is None
    assert revision(game, user) == 1  # the review writes nothing

    fixes = [{'line': 4, 'edition_id': foil}, {'line': 6, 'printing_id': alternate}, {'line': 8, 'drop': True}]
    fixed = ok(review(game, user, PASTE, fixes))
    assert summary(fixed) == {2: ('matched', jinx, jinx_normal), 4: ('matched', fiery, foil),
                              5: ('matched', fiery, normal), 6: ('picked', alternate, alternate_normal),
                              7: ('by_name', knight, knight_edition), 8: ('dropped', None, None)}
    assert fixed['totals'] == {'card_lines': 6, 'cards': '11', 'ignored': 1, 'to_resolve': 0}
    assert entries(fixed) == [(jinx_normal, '1'), (foil, '3'), (normal, '2'), (alternate_normal, '1'),
                              (knight_edition, '4')]

    for bad in ({'line': 1, 'drop': True}, {'line': 4, 'edition_id': jinx_normal}, {'line': 4},
                {'line': 4, 'drop': True, 'printing_id': fiery}):
        assert refused(review(game, user, PASTE, [bad])) == (422, 'INVALID_FIX')
    assert refused(review(game, user, PASTE, [{'line': 4, 'edition_id': ABSENT}])) == (422, 'EDITION_UNAVAILABLE')
    assert refused(review(game, user, PASTE, [{'line': 6, 'printing_id': ABSENT}])) == (422, 'PRINTING_UNAVAILABLE')

    before, key = revision(game, user), uuid4()
    deck_list = [(edition, quantity) for edition, quantity in entries(fixed)]
    made = ok(import_deck(game, user, 'Jinx Aggro', deck_list, key), 201)
    assert (made['location']['name'], made['location']['kind'], made['owner_revision']) == ('Jinx Aggro', 'deck', before + 1)
    assert lines(made) == dict(deck_list) and made['deck_list']['revision'] == 2
    assert ok(import_deck(game, user, 'Jinx Aggro', deck_list, key), 201) == made  # a retry replays
    assert refused(import_deck(game, user, 'Jinx Aggro', deck_list[:1], key)) == (409, 'IDEMPOTENCY_KEY_REUSED')
    assert lines(ok(detail(game, user, made['location']['id']))) == dict(deck_list)
    assert revision(game, user) == before + 1

    assert refused(import_deck(game, user, 'jinx aggro', deck_list)) == (409, 'LOCATION_NAME_CONFLICT')
    assert refused(import_deck(game, user, 'Twice', [(foil, 1), (foil, 2)])) == (422, 'DUPLICATE_EDITION')
    assert refused(import_deck(game, user, 'Absent', [(foil, 1), (ABSENT, 1)])) == (422, 'EDITION_UNAVAILABLE')
    assert refused(import_deck(game, user, 'Zero', [(foil, 0)])) == (422, 'INVALID_QUANTITY')
    assert revision(game, user) == before + 1  # nothing else was created
    empty = ok(import_deck(game, user, 'Empty', []), 201)
    assert (lines(empty), empty['deck_list']['revision']) == ({}, 1)


def test_a_review_replaces_a_deck_list_at_its_revision_and_undoes_with_the_inverse_batch(game):
    cards = catalog(game.url)
    (_, (normal, foil)), (_, (jinx_normal,)) = cards['Fiery Blade'], cards['Jinx, Loose Cannon']
    knight_edition = cards['Synthetic Knight'][1][0]
    user, other = str(uuid4()), str(uuid4())
    deck = ok(import_deck(game, user, 'Burn', [(foil, 3), (jinx_normal, 1)]), 201)
    deck_id, at = deck['location']['id'], deck['deck_list']['revision']

    read = ok(review(game, user, '2 Fiery Blade OGN 027\n1 Synthetic Knight', deck_id=deck_id))
    replace = read['replace']
    assert (replace['deck_id'], replace['name'], replace['deck_list_revision']) == (deck_id, 'Burn', at)
    assert {(row['edition_id'], row['quantity']) for row in replace['current']} == {(foil, '3'), (jinx_normal, '1')}
    assert [(row['edition_id'], row['quantity']) for row in replace['changes']] == [
        (normal, '2'), (knight_edition, '1'), *sorted([(foil, '0'), (jinx_normal, '0')])]
    assert set(replace) == {'deck_id', 'name', 'deck_list_revision', 'current', 'changes'}  # nothing about copies
    assert refused(review(game, other, 'x', deck_id=deck_id)) == (404, 'DECK_NOT_FOUND')
    assert refused(review(game, user, 'x', deck_id=ABSENT)) == (404, 'DECK_NOT_FOUND')

    saved = ok(change(game, user, deck_id, at, [(row['edition_id'], row['quantity']) for row in replace['changes']]))
    assert lines(saved) == {normal: '2', knight_edition: '1'}
    undo = [(row['edition_id'], next((was['quantity'] for was in replace['current']
                                      if was['edition_id'] == row['edition_id']), '0')) for row in replace['changes']]
    restored = ok(change(game, user, deck_id, saved['deck_list']['revision'], undo))
    assert lines(restored) == {foil: '3', jinx_normal: '1'}

    # A review the Deck List moved past is refused, and nothing is written.
    stale = ok(review(game, user, '4 Synthetic Knight', deck_id=deck_id))['replace']
    ok(change(game, user, deck_id, restored['deck_list']['revision'], [(foil, 4)]))
    assert refused(change(game, user, deck_id, stale['deck_list_revision'],
                          [(row['edition_id'], row['quantity']) for row in stale['changes']])) == (409, 'STALE_DECK_LIST')
    assert lines(ok(detail(game, user, deck_id))) == {foil: '4', jinx_normal: '1'}


def test_a_paste_is_held_to_200_card_lines_and_20000_characters(game):
    cards = catalog(game.url)
    knight_edition = cards['Synthetic Knight'][1][0]
    user = str(uuid4())
    most = '\n'.join(['1 Synthetic Knight'] * 200)
    assert ok(review(game, user, most))['totals'] == {'card_lines': 200, 'cards': '200', 'ignored': 0, 'to_resolve': 0}
    assert refused(review(game, user, most + '\n1 Synthetic Knight')) == (422, 'IMPORT_TOO_MANY_LINES')
    assert refused(review(game, user, 'x' * 20_001)) == (422, 'IMPORT_TOO_LONG')
    fixes = [{'line': n, 'drop': True} for n in range(1, 202)]
    assert call(game, 'POST', '/api/decks/import/review', user, {'text': most, 'fixes': fixes}).status_code == 422
    many = [{'edition_id': str(uuid4()), 'quantity': '1'} for _ in range(201)]
    assert call(game, 'POST', '/api/decks/import', user, {'name': 'Too many', 'idempotency_key': str(uuid4()),
                                                          'lines': many}).status_code == 422
    assert ok(import_deck(game, user, 'Knights', [(knight_edition, 200)]), 201)['deck_list']['lines'][0]['quantity'] == '200'


def test_the_text_export_is_exact_and_reads_back_as_the_same_cards(game):
    cards = catalog(game.url)
    (fiery, (normal, foil)), (jinx, (jinx_normal,)) = cards['Fiery Blade'], cards['Jinx, Loose Cannon']
    (alternate, (alternate_normal,)), (knight, (knight_edition,)) = (cards['Jinx, Loose Cannon (Alternate Art)'],
                                                                      cards['Synthetic Knight'])
    user, other = str(uuid4()), str(uuid4())
    deck = ok(import_deck(game, user, 'Burn', [(knight_edition, 4), (foil, 3), (normal, 2), (alternate_normal, 1),
                                               (jinx_normal, 1)]), 201)
    deck_id = deck['location']['id']

    text = ok(export(game, user, deck_id))
    # In the Deck List's order, the order the import named them (#880): Fiery Blade where its first Edition is.
    assert text == {'text': '4 Synthetic Knight\n5 Fiery Blade OGN 027/298\n'
                            '1 Jinx, Loose Cannon (Alternate Art) OGN 299/298\n1 Jinx, Loose Cannon OGN 251/298',
                    'total_copies': '11', 'deck_list_revision': 2}
    back = ok(review(game, user, text['text']))
    assert {line['card']['printing_id']: line['quantity'] for line in back['lines']} == {
        fiery: '5', jinx: '1', alternate: '1', knight: '4'}
    assert back['totals']['to_resolve'] == 0

    # Counts beyond a double stay exact, summed over a card's Editions.
    ok(change(game, user, deck_id, 2, [(normal, BEYOND_DOUBLE), (foil, LARGEST)]))
    exact = ok(export(game, user, deck_id))
    assert exact['text'].split('\n')[1] == f'{BEYOND_DOUBLE + LARGEST} Fiery Blade OGN 027/298'
    assert exact['total_copies'] == str(BEYOND_DOUBLE + LARGEST + 6)

    assert ok(export(game, user, ok(create(game, user, 'Empty'), 201)['location']['id']))['text'] == ''
    assert refused(export(game, other, deck_id)) == (404, 'DECK_NOT_FOUND')
    assert refused(export(game, user, ABSENT)) == (404, 'DECK_NOT_FOUND')


def test_colliding_ids_stay_in_their_game(games):
    """One user id and Deck id in both games' databases, and a Pokémon Edition with a Riftbound Edition's id: the
    Riftbound routes read and write only Riftbound's."""
    rb, pk = games['riftbound'], games['pokemon']
    cards = catalog(rb.url)
    (_, (normal, _)), knight_edition = cards['Fiery Blade'], cards['Synthetic Knight'][1][0]
    pokemon_edition(pk.url, normal)
    user, deck = str(uuid4()), str(uuid4())
    for url in (rb.url, pk.url):
        with psycopg.connect(url) as conn:
            conn.execute('INSERT INTO inventory_owner(user_id) VALUES (%s)', (user,))
            conn.execute("INSERT INTO location(id,owner_id,name,kind) VALUES (%s,%s,'Shared','deck')", (deck, user))
    ok(change(pk, user, deck, 1, [(normal, 5)]))
    # Each pokemon_edition activates a new Pokémon catalog generation, so this one comes after the Pokémon change.
    pokemon_only = str(uuid4())
    pokemon_edition(pk.url, pokemon_only)
    ok(change(rb, user, deck, 1, [(knight_edition, 2)]))

    assert ok(export(rb, user, deck))['text'] == '2 Synthetic Knight'
    replace = ok(review(rb, user, '3 Fiery Blade OGN 027', deck_id=deck))['replace']
    assert [(row['edition_id'], row['quantity']) for row in replace['current']] == [(knight_edition, '2')]
    assert refused(import_deck(rb, user, 'Pokémon only', [(pokemon_only, 1)])) == (422, 'EDITION_UNAVAILABLE')
    assert refused(review(rb, user, '1 Pikachu', [{'line': 1, 'edition_id': pokemon_only}])) == (
        422, 'EDITION_UNAVAILABLE')
    made = ok(import_deck(rb, user, 'Riftbound', [(normal, 1)]), 201)
    with psycopg.connect(pk.url) as conn:
        assert conn.execute('SELECT count(*) FROM location WHERE owner_id=%s AND id=%s',
                            (user, made['location']['id'])).fetchone()[0] == 0
    assert lines(ok(detail(pk, user, deck))) == {normal: '5'}


def test_a_decklist_route_never_opens_the_pokemon_database(game, monkeypatch):
    cards = catalog(game.url)
    knight_edition = cards['Synthetic Knight'][1][0]
    user = str(uuid4())
    opened, real = [], psycopg.connect

    def connect(conninfo='', *args, **kwargs):
        opened.append(conninfo)
        return real(conninfo, *args, **kwargs)
    monkeypatch.setattr(psycopg, 'connect', connect)
    deck = ok(import_deck(game, user, 'Knights', [(knight_edition, 2)]), 201)['location']['id']
    ok(review(game, user, '4 Synthetic Knight', deck_id=deck))
    ok(export(game, user, deck))
    assert opened and set(opened) == {game.url}
