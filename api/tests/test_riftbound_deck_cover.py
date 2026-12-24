"""A Riftbound Deck's cover card and its lines' Card Types (#950), through the core Decks routes against PostgreSQL.

``GET /api/decks`` gives each Deck a ``cover``: the card picked with ``PUT /api/decks/{id}/cover``, or else its
Legend, or with none the Deck List line with the most copies (ties: the first name, then the lowest Edition id). The pick is Pokémon's ``deck_cover``
row and command (test_deck_cover.py), so it clears when its line leaves the Deck List and moves no revision. A line's
``card_types`` are the Catalog's own."""
import json
from uuid import uuid4

import psycopg
import pytest

from riftbound_catalog_seed import seed
from test_riftbound_art import switch  # noqa: F401
from test_riftbound_catalog_read_api import entry, rb  # noqa: F401
from test_riftbound_catalog_track import admin, databases, fresh  # noqa: F401
from test_riftbound_decks import change, create, detail, edit, index
from test_riftbound_inventory_writes import ABSENT, call, game, ok, refused  # noqa: F401

SET = ('syn01', 'Synthetic Set 900')
CARDS = [('Zed Legend', '001/100', *SET, ('normal',), {'types': ('Legend',)}),
         ('Alpha Unit', '002/100', *SET, ('normal',), {'types': ('Champion Unit', 'Unit')}),
         ('Bravo Spell', '003/100', *SET, ('normal', 'foil'), {'types': ('Spell',)}),
         ('Mystery', '004/100', *SET, ('normal',))]


@pytest.fixture
def cards(game):  # noqa: F811
    """{short name: Edition id} of a Legend, a Unit, a Spell's normal and foil, and a card with no known type."""
    _, made = seed(game.url, CARDS)
    editions = {name: made[(name, number)]['editions'] for name, number, *_ in CARDS}
    return {'legend': editions['Zed Legend'][0], 'unit': editions['Alpha Unit'][0], 'spell': editions['Bravo Spell'][0],
            'spell foil': editions['Bravo Spell'][1], 'mystery': editions['Mystery'][0]}


def new_deck(game, user, quantities=(), name='Dragons'):  # noqa: F811
    deck = ok(create(game, user, name), 201)['location']['id']
    if quantities:
        ok(change(game, user, deck, 1, list(quantities.items())))
    return deck


def set_cover(game, user, deck, edition, expected, key=None):  # noqa: F811
    return call(game, 'PUT', f'/api/decks/{deck}/cover', user,
                {'edition_id': edition, 'expected_edition_id': expected, 'idempotency_key': str(key or uuid4())})


def cover(game, user, deck):  # noqa: F811
    return {row['id']: row['cover'] for row in index(game, user)['decks']}[deck]


def picked(game, user, deck):  # noqa: F811
    return ok(detail(game, user, deck))['cover_edition_id']


def types(answer):
    return {line['edition_id']: line['card_types'] for line in answer['deck_list']['lines']}


def test_an_empty_deck_has_no_cover(game):  # noqa: F811
    user = str(uuid4())
    deck = new_deck(game, user)
    assert (cover(game, user, deck), picked(game, user, deck)) == (None, None)


@pytest.mark.parametrize('quantities,leads', [
    ({'legend': 1, 'unit': 3, 'mystery': 12}, 'legend'),   # the Legend, last by name and with the fewest copies
    ({'unit': 2, 'spell': 3}, 'spell'),                    # no Legend: the most copies
    ({'spell': 3, 'unit': 3}, 'unit'),                     # then the first name
    ({'mystery': 3, 'spell': 1}, 'mystery'),               # a card of unknown type is no Legend, but can have the most
], ids=['legend', 'most-copies', 'name', 'unknown-type'])
def test_the_automatic_cover_is_the_legend_or_else_the_line_with_most_copies_then_the_first_name(
        game, cards, quantities, leads):  # noqa: F811
    user = str(uuid4())
    deck = new_deck(game, user, {cards[key]: copies for key, copies in quantities.items()})
    names = {'legend': 'Zed Legend', 'unit': 'Alpha Unit', 'spell': 'Bravo Spell', 'mystery': 'Mystery'}
    found = cover(game, user, deck)
    assert (found['edition_id'], found['name']) == (cards[leads], names[leads])
    assert found['image_url'].startswith('/api/riftbound/art/')
    assert picked(game, user, deck) is None


def test_two_finishes_of_one_card_tie_on_the_lowest_edition_id(game, cards):  # noqa: F811
    user = str(uuid4())
    deck = new_deck(game, user, {cards['spell']: 2, cards['spell foil']: 2})
    assert cover(game, user, deck)['edition_id'] == min(cards['spell'], cards['spell foil'])


def test_setting_and_clearing_the_cover_moves_no_revision(game, cards):  # noqa: F811
    user = str(uuid4())
    deck = new_deck(game, user, {cards['unit']: 3, cards['legend']: 1})
    before = ok(detail(game, user, deck))
    # A pick wins over the Legend.
    assert ok(set_cover(game, user, deck, cards['unit'], None)) == {'deck_id': deck, 'cover_edition_id': cards['unit']}
    assert (picked(game, user, deck), cover(game, user, deck)['edition_id']) == (cards['unit'],) * 2
    assert ok(set_cover(game, user, deck, None, cards['unit'])) == {'deck_id': deck, 'cover_edition_id': None}
    assert (picked(game, user, deck), cover(game, user, deck)['edition_id']) == (None, cards['legend'])
    assert ok(detail(game, user, deck)) == before
    # Edits made with what was read before the cover commands aren't stale.
    ok(edit(game, user, before['deck'], name='Wyrms'))
    ok(change(game, user, deck, before['deck_list']['revision'], [(cards['unit'], 2)]))


def test_a_stale_pick_is_refused(game, cards):  # noqa: F811
    user = str(uuid4())
    deck = new_deck(game, user, {cards['unit']: 3, cards['legend']: 1})
    ok(set_cover(game, user, deck, cards['legend'], None))
    for edition in (cards['unit'], None):
        assert refused(set_cover(game, user, deck, edition, None)) == (409, 'STALE_DECK_COVER')
    assert picked(game, user, deck) == cards['legend']


def test_a_repeated_cover_command_answers_as_then(game, cards):  # noqa: F811
    user, key = str(uuid4()), uuid4()
    deck = new_deck(game, user, {cards['unit']: 3, cards['legend']: 1})
    first = ok(set_cover(game, user, deck, cards['legend'], None, key))
    ok(set_cover(game, user, deck, cards['unit'], cards['legend']))
    assert ok(set_cover(game, user, deck, cards['legend'], None, key)) == first
    assert picked(game, user, deck) == cards['unit']
    assert refused(set_cover(game, user, deck, cards['unit'], None, key)) == (409, 'IDEMPOTENCY_KEY_REUSED')


def test_only_a_listed_card_of_the_owners_own_deck_can_be_its_cover(game, cards):  # noqa: F811
    user, other = str(uuid4()), str(uuid4())
    deck = new_deck(game, user, {cards['unit']: 3})
    assert refused(set_cover(game, user, deck, cards['legend'], None)) == (409, 'COVER_NOT_ON_DECK_LIST')
    for who, target in ((other, deck), (user, ABSENT)):
        assert refused(set_cover(game, who, target, cards['unit'], None)) == (404, 'DECK_NOT_FOUND')
    assert picked(game, user, deck) is None
    assert call(game, 'PUT', f'/api/decks/{deck}/cover', user,
                {'edition_id': cards['unit'], 'idempotency_key': str(uuid4())}).status_code == 422


def test_a_cover_whose_line_leaves_falls_back_and_adding_it_again_does_not_restore_it(game, cards):  # noqa: F811
    user = str(uuid4())
    deck = new_deck(game, user, {cards['unit']: 3, cards['legend']: 1})
    ok(set_cover(game, user, deck, cards['unit'], None))
    ok(change(game, user, deck, 2, [(cards['unit'], 0)]))
    assert (picked(game, user, deck), cover(game, user, deck)['edition_id']) == (None, cards['legend'])
    ok(change(game, user, deck, 3, [(cards['unit'], 3)]))
    assert (picked(game, user, deck), cover(game, user, deck)['edition_id']) == (None, cards['legend'])


def test_the_automatic_cover_follows_a_legend_added_and_removed_later(game, cards):  # noqa: F811
    user = str(uuid4())
    deck = new_deck(game, user, {cards['unit']: 3})
    # Added, removed, and put back as the Deck List's Undo does.
    for revision, copies, leads in ((2, 1, 'legend'), (3, 0, 'unit'), (4, 1, 'legend')):
        ok(change(game, user, deck, revision, [(cards['legend'], copies)]))
        assert (picked(game, user, deck), cover(game, user, deck)['edition_id']) == (None, cards[leads])


def test_of_several_legends_the_most_copies_leads_then_the_first_name_then_the_lowest_edition_id(game):  # noqa: F811
    _, made = seed(game.url, [
        *CARDS, ('Yara Legend', '005/100', *SET, ('normal', 'foil'), {'types': ('Legend',)}),
        # A name that says Legend, with another type or none, as the Catalog shows it.
        ('A Legend In Name', '006/100', *SET, ('normal',), {'types': ('Unit',)}),
        ('A Legend Unrecorded', '007/100', *SET, ('normal',))])
    zed, [yara, foil], typed, untyped = (made[key]['editions'] for key in (
        ('Zed Legend', '001/100'), ('Yara Legend', '005/100'), ('A Legend In Name', '006/100'), ('A Legend Unrecorded', '007/100')))
    user = str(uuid4())
    others = {typed[0]: 9, untyped[0]: 9}
    for name, legends, leads in (('Copies', {zed[0]: 2, yara: 1}, zed[0]), ('Name', {zed[0]: 1, yara: 1}, yara),
                                 ('Editions', {foil: 1, yara: 1, zed[0]: 1}, min(yara, foil))):
        assert cover(game, user, new_deck(game, user, {**others, **legends}, name))['edition_id'] == leads, name
    assert cover(game, user, new_deck(game, user, others, 'None'))['edition_id'] == typed[0]


def test_a_legend_without_a_picture_still_leads(game):  # noqa: F811
    _, made = seed(game.url, [*CARDS, ('Plain Legend', '008/100', *SET, ('normal',), {'types': ('Legend',), 'product': 10**12})])
    user, [legend], [unit] = str(uuid4()), made[('Plain Legend', '008/100')]['editions'], made[('Alpha Unit', '002/100')]['editions']
    deck = new_deck(game, user, {legend: 1, unit: 3})
    assert cover(game, user, deck) == {'edition_id': legend, 'name': 'Plain Legend', 'image_url': None}


def test_the_index_makes_as_many_reads_for_many_decks_as_for_one(game, cards, monkeypatch):  # noqa: F811
    user, reads, execute = str(uuid4()), [], psycopg.Connection.execute
    monkeypatch.setattr(psycopg.Connection, 'execute', lambda self, query, *a, **k: reads.append(query) or execute(self, query, *a, **k))

    def counted():
        reads.clear()
        found = index(game, user)['decks']
        return len(found), len(reads)

    new_deck(game, user, {cards['unit']: 3, cards['legend']: 1}, 'Deck 0')
    _, one = counted()
    for n in range(1, 12):
        new_deck(game, user, {cards['spell' if n % 2 else 'unit']: 3, cards['legend' if n % 3 else 'mystery']: 1}, f'Deck {n}')
    assert one > 0 and counted() == (12, one)


def test_changes_that_keep_the_covers_line_keep_the_pick(game, cards):  # noqa: F811
    user = str(uuid4())
    deck = new_deck(game, user, {cards['unit']: 3, cards['legend']: 1})
    ok(set_cover(game, user, deck, cards['unit'], None))
    ok(change(game, user, deck, 2, [(cards['unit'], 2)]))
    # A Replace is one batch over the whole list. The other line leaves; a new one has more copies.
    ok(change(game, user, deck, 3, [(cards['legend'], 0), (cards['spell'], 3), (cards['unit'], 1)]))
    assert (picked(game, user, deck), cover(game, user, deck)['edition_id']) == (cards['unit'],) * 2


def test_a_card_that_left_the_catalog_still_reads_as_a_line_and_as_a_cover(game, cards):  # noqa: F811
    user = str(uuid4())
    deck = new_deck(game, user, {cards['legend']: 1, cards['unit']: 1})
    ok(set_cover(game, user, deck, cards['unit'], None))
    seed(game.url, [('Newer Card', '009/100', *SET, ('normal',))])  # a newer generation without either card
    assert types(ok(detail(game, user, deck))) == {cards['legend']: ['Legend'], cards['unit']: ['Champion Unit', 'Unit']}
    assert cover(game, user, deck)['name'] == 'Alpha Unit'
    ok(set_cover(game, user, deck, None, cards['unit']))
    assert cover(game, user, deck)['name'] == 'Zed Legend'
    ok(set_cover(game, user, deck, cards['unit'], None))


def test_a_cover_has_no_picture_while_pictures_are_off(game, cards, switch):  # noqa: F811
    user = str(uuid4())
    deck = new_deck(game, user, {cards['unit']: 1})
    switch('off')
    assert cover(game, user, deck) == {'edition_id': cards['unit'], 'name': 'Alpha Unit', 'image_url': None}


def test_lines_carry_the_catalogs_card_types_in_the_detail_and_in_a_changes_answer(game, cards):  # noqa: F811
    user = str(uuid4())
    deck = new_deck(game, user)
    changed = ok(change(game, user, deck, 1, [(edition, 1) for edition in cards.values()]))
    assert types(changed) == types(ok(detail(game, user, deck))) == {
        cards['legend']: ['Legend'], cards['unit']: ['Champion Unit', 'Unit'], cards['spell']: ['Spell'],
        cards['spell foil']: ['Spell'], cards['mystery']: []}
    for edition, card_types in types(changed).items():
        assert ok(call(game, 'GET', f'/api/catalog/editions/{edition}', user))['card_types'] == card_types


def test_a_change_stored_before_lines_had_card_types_replays(game, cards):  # noqa: F811
    user, key = str(uuid4()), uuid4()
    deck = new_deck(game, user)
    ok(change(game, user, deck, 1, [(cards['unit'], 2)], key))
    with psycopg.connect(game.url) as conn:
        [stored] = conn.execute('SELECT response FROM location_command WHERE owner_id=%s AND request_key=%s',
                                (user, key)).fetchone()
        for line in stored['deck_list']['lines']:
            del line['card_types']
        conn.execute('UPDATE location_command SET response=%s WHERE owner_id=%s AND request_key=%s',
                     (json.dumps(stored), user, key))
    assert types(ok(change(game, user, deck, 1, [(cards['unit'], 2)], key))) == {cards['unit']: []}
