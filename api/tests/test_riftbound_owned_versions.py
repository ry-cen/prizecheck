"""The versions a Riftbound Want List line can switch to (#952): ``versions`` on ``GET /api/want-list``, and the Deck List
batch a switch sends, against a disposable migrated Riftbound database with synthetic rows. A version is another Edition of
the same Card Identity that the collector has copies of free for the Deck, never one whose Printing is held for review."""
from uuid import uuid4

import psycopg
import pytest

from riftbound_catalog_seed import seed
from test_riftbound_catalog_read_api import entry, rb  # noqa: F401
from test_riftbound_catalog_track import admin, databases, fresh  # noqa: F401
from test_riftbound_decks import change, create, detail, lines
from test_riftbound_inventory_writes import add, game, ok, refused, tree  # noqa: F401
from test_riftbound_settings import choose
from test_riftbound_want_list import shelf, want_list

DRAGON, OTHER = {'identity': 'dragon'}, {'identity': 'other dragon'}
CARDS = [
    ('Synthetic Dragon', '001/100', 'syn01', 'Synthetic Set 900', ('normal', 'foil'), DRAGON),
    ('Synthetic Dragon', '010/050', 'syn02', 'Synthetic Set 901', ('normal',), DRAGON),
    ('Synthetic Dragon (Overnumbered)', '199/100', 'syn01', 'Synthetic Set 900', ('foil',), DRAGON),
    ('Synthetic Dragon', '050/100', 'syn03', 'Synthetic Set 902', ('normal',), OTHER),
    ('Alpha Sprite', 'P-7', '24344', 'Origins Synthetic', ('normal',)),
]


@pytest.fixture
def cards(game):  # noqa: F811
    """The Editions by a short name, on a Catalog with nothing held for review."""
    _, made = seed(game.url, CARDS)
    normal, foil = made[('Synthetic Dragon', '001/100')]['editions']
    yield {'normal': normal, 'foil': foil, 'reprint': made[('Synthetic Dragon', '010/050')]['editions'][0],
           'overnumbered': made[('Synthetic Dragon (Overnumbered)', '199/100')]['editions'][0],
           'namesake': made[('Synthetic Dragon', '050/100')]['editions'][0],
           'sprite': made[('Alpha Sprite', 'P-7')]['editions'][0]}
    settle(game.url)


def settle(url):
    with psycopg.connect(url) as conn:
        conn.execute('TRUNCATE riftbound_held_card')


def hold_for_review(url, edition):
    with psycopg.connect(url) as conn:
        conn.execute("""INSERT INTO riftbound_held_card(source_id,group_id,card_sha256,printing_id,reasons,card)
            SELECT p.source_id,900,repeat('a',64),p.id,'{held}','{}' FROM catalog_printing p
            JOIN catalog_edition e ON e.printing_id=p.id WHERE e.id=%s""", (edition,))


def withdraw(url, edition):
    with psycopg.connect(url) as conn:
        conn.execute("""UPDATE catalog_generation_printing SET tombstoned=true
            WHERE printing_id=(SELECT printing_id FROM catalog_edition WHERE id=%s)""", (edition,))


def deck(game, user, name, listed):  # noqa: F811
    made = ok(create(game, user, name), 201)['location']['id']
    ok(change(game, user, made, 1, listed))
    return made


def offers(game, user, scope=None):  # noqa: F811
    """{Deck name: {line's Edition: [(version's Edition, copies, listed now)]}} of the lines that still need copies."""
    return {section['name']: {line['edition_id']: [(found['edition_id'], found['count'], found['listed'])
                                                   for found in line['versions']] for line in section['lines']}
            for section in ok(want_list(game, user, scope))['sections']}


def test_every_owned_version_of_the_same_card_is_offered_and_no_other_card(game, cards):  # noqa: F811
    user = str(uuid4())
    box = shelf(game, user)
    deck(game, user, 'Dragons', [(cards['normal'], 3), (cards['sprite'], 1)])
    assert offers(game, user) == {'Dragons': {cards['normal']: [], cards['sprite']: []}}

    # Another set, finish and labelled version; a card with the same name and another Card Identity; an unrelated card.
    ok(add(game, user, box, [(cards['reprint'], 5), (cards['foil'], 2), (cards['overnumbered'], 1), (cards['namesake'], 4)]))
    assert offers(game, user) == {'Dragons': {cards['sprite']: [], cards['normal']: [
        (cards['reprint'], '3', '0'), (cards['foil'], '2', '0'), (cards['overnumbered'], '1', '0')]}}
    [section] = ok(want_list(game, user))['sections']
    [line] = [line for line in section['lines'] if line['edition_id'] == cards['normal']]
    assert line['versions'][2] == {
        'edition_id': cards['overnumbered'], 'name': 'Synthetic Dragon (Overnumbered)', 'set_name': 'Synthetic Set 900',
        'collector_number': '199/100', 'descriptor': {'finish': 'foil'}, 'image_url': line['versions'][2]['image_url'],
        'count': '1', 'listed': '0'}
    assert line['versions'][2]['image_url'].startswith('/api/riftbound/art/')


def test_a_version_held_for_review_is_not_offered_until_it_is_settled_and_a_held_line_gets_none(game, cards):  # noqa: F811
    user = str(uuid4())
    box = shelf(game, user)
    deck(game, user, 'Dragons', [(cards['normal'], 2), (cards['overnumbered'], 1)])
    ok(add(game, user, box, [(cards['reprint'], 3), (cards['foil'], 1)]))
    # The lines read by name: the plain one first, so its best version is held back from the overnumbered one.
    settled = {'Dragons': {cards['normal']: [(cards['reprint'], '2', '0'), (cards['foil'], '1', '0')],
                           cards['overnumbered']: [(cards['foil'], '1', '0'), (cards['reprint'], '1', '0')]}}
    assert offers(game, user) == settled

    hold_for_review(game.url, cards['reprint'])
    assert offers(game, user) == {'Dragons': {cards['normal']: [(cards['foil'], '1', '0')], cards['overnumbered']: []}}
    # A line whose own Printing is held gets nothing, though a settled version is owned.
    settle(game.url)
    hold_for_review(game.url, cards['overnumbered'])
    assert offers(game, user) == {'Dragons': {**settled['Dragons'], cards['overnumbered']: []}}
    # This Printing is the plain line's and the foil's.
    settle(game.url)
    hold_for_review(game.url, cards['normal'])
    assert offers(game, user) == {'Dragons': {cards['normal']: [], cards['overnumbered']: [(cards['reprint'], '1', '0')]}}
    settle(game.url)
    assert offers(game, user) == settled


def test_a_version_that_left_the_catalog_is_offered_only_when_the_deck_already_lists_it(game, cards):  # noqa: F811
    user = str(uuid4())
    box = shelf(game, user)
    deck(game, user, 'Listed', [(cards['normal'], 2), (cards['reprint'], 1)])
    deck(game, user, 'Not listed', [(cards['normal'], 1)])
    ok(add(game, user, box, [(cards['reprint'], 6)]))
    withdraw(game.url, cards['reprint'])
    assert offers(game, user) == {'Listed': {cards['normal']: [(cards['reprint'], '2', '1')]},
                                  'Not listed': {cards['normal']: []}}


def test_a_version_counts_only_the_copies_free_for_the_deck(game, cards):  # noqa: F811
    user = str(uuid4())
    box = shelf(game, user)
    older = deck(game, user, 'Older', [(cards['reprint'], 3)])
    newer = deck(game, user, 'Newer', [(cards['normal'], 4)])
    ok(add(game, user, older, [(cards['reprint'], 2)]))
    ok(add(game, user, box, [(cards['reprint'], 3)]))
    # Every Deck built at once: Older counts its own two copies and a spare one, which leaves two.
    assert offers(game, user) == {'Older': {}, 'Newer': {cards['normal']: [(cards['reprint'], '2', '0')]}}
    assert offers(game, user, newer) == {'Newer': {cards['normal']: [(cards['reprint'], '2', '0')]}}
    # One Deck at a time: every copy counts for Newer, up to what its line needs.
    ok(choose(game, user, 'one_at_a_time', 1))
    assert offers(game, user) == {'Older': {}, 'Newer': {cards['normal']: [(cards['reprint'], '4', '0')]}}
    assert offers(game, user, newer) == {'Newer': {cards['normal']: [(cards['reprint'], '4', '0')]}}


def test_two_decks_are_never_offered_the_same_copy_as_their_best(game, cards):  # noqa: F811
    user = str(uuid4())
    box = shelf(game, user)
    deck(game, user, 'Older', [(cards['normal'], 2)])
    newer = deck(game, user, 'Newer', [(cards['normal'], 2)])
    ok(add(game, user, box, [(cards['reprint'], 3), (cards['foil'], 1)]))
    expected = {'Older': {cards['normal']: [(cards['reprint'], '2', '0'), (cards['foil'], '1', '0')]},
                'Newer': {cards['normal']: [(cards['foil'], '1', '0'), (cards['reprint'], '1', '0')]}}
    assert offers(game, user) == expected
    assert offers(game, user, newer) == {'Newer': expected['Newer']}


def test_a_deck_that_lists_a_version_the_collector_has_none_of_is_still_offered_first(game, cards):  # noqa: F811
    user = str(uuid4())
    box = shelf(game, user)
    deck(game, user, 'Older', [(cards['overnumbered'], 2)])
    newer = deck(game, user, 'Newer', [(cards['normal'], 2)])
    ok(add(game, user, box, [(cards['reprint'], 3)]))
    # Newer's own read counts the two copies offered to Older, whose line no copy is owned of.
    expected = {'Older': {cards['overnumbered']: [(cards['reprint'], '2', '0')]},
                'Newer': {cards['normal']: [(cards['reprint'], '1', '0')]}}
    assert offers(game, user) == expected
    assert offers(game, user, newer) == {'Newer': expected['Newer']}


def test_switching_lowers_the_need_by_the_copies_offered(game, cards):  # noqa: F811
    user = str(uuid4())
    root = tree(game, user)['Unsorted']['id']
    made = deck(game, user, 'Dragons', [(cards['normal'], 3), (cards['foil'], 1), (cards['sprite'], 1)])
    ok(add(game, user, root, [(cards['foil'], 3)]))
    [section] = ok(want_list(game, user, made))['sections']
    assert (section['to_get'], offers(game, user)['Dragons'][cards['normal']]) == ('4', [(cards['foil'], '2', '1')])
    batch = [(cards['normal'], 3 - 2), (cards['foil'], 1 + 2)]
    ok(change(game, user, made, section['deck_list_revision'], batch))
    assert lines(ok(detail(game, user, made))) == {cards['normal']: '1', cards['foil']: '3', cards['sprite']: '1'}
    assert ok(want_list(game, user, made))['to_get'] == '2'
    assert offers(game, user) == {'Dragons': {cards['normal']: [], cards['sprite']: []}}
    # An offer read before the Deck List changed saves nothing.
    assert refused(change(game, user, made, section['deck_list_revision'], batch)) == (409, 'STALE_DECK_LIST')


def test_another_collectors_copies_are_never_offered(game, cards):  # noqa: F811
    alice, bob = str(uuid4()), str(uuid4())
    deck(game, alice, 'Dragons', [(cards['normal'], 2)])
    deck(game, bob, 'Dragons', [(cards['normal'], 2)])
    ok(add(game, bob, shelf(game, bob), [(cards['foil'], 2)]))
    assert offers(game, alice) == {'Dragons': {cards['normal']: []}}
    assert offers(game, bob) == {'Dragons': {cards['normal']: [(cards['foil'], '2', '0')]}}
