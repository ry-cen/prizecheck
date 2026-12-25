"""Riftbound's Buy on TCGplayer: the Mass Entry exports of a Deck and of the Want List and their ``.txt`` downloads,
through signed HTTP against a disposable migrated Riftbound database with synthetic rows.

Each answer has a main list and, when the copies to buy include Foils of cards that also come in Normal, a Foil list of
just those. The formatter is tested in test_deck_mass_entry.py. Nothing here opens TCGplayer."""
from uuid import uuid4

import psycopg
import pytest

from riftbound_catalog_seed import seed
from test_riftbound_catalog_read_api import POKEMON_SECRET, entry, rb, signed  # noqa: F401
from test_riftbound_catalog_track import admin, databases, fresh  # noqa: F401
from test_riftbound_decks import change, create, detail
from test_riftbound_inventory_writes import ABSENT, BEYOND_DOUBLE, add, call, game, ok, refused, tree  # noqa: F401
from test_riftbound_settings import choose
from test_riftbound_want_list import shelf, want_list

LINK = 'https://www.tcgplayer.com/massentry?productline=Riftbound%20League%20of%20Legends%20Trading%20Card%20Game&c='
WANTED = '/api/want-list/exports/tcgplayer'
ORIGINS, PROMOS, NO_CODE = ('24344', 'Origins Synthetic'), ('24832', 'Synthetic Promos'), ('syn01', 'Synthetic Set 900')
BUCCANEER, CLEAVE, ALTERNATE, PRIZE_WALL, BEST_OF, UNSPECIFIED, UNCODED, MANUAL = range(652772, 652780)
CARDS = [
    ('Synthetic Buccaneer', '002/298', *ORIGINS, ('normal', 'foil'), {'product': BUCCANEER}),
    ('Synthetic Cleave', '004/298', *ORIGINS, ('normal', 'foil'), {'product': CLEAVE}),
    ('Synthetic Cleave (Alternate Art)', '004a/298', *ORIGINS, ('foil',), {'product': ALTERNATE}),
    ('Synthetic Knight (Metal) (Prize Wall)', '010/298', *PROMOS, ('normal', 'foil'), {'product': PRIZE_WALL}),
    ('Synthetic Knight (Metal) (Best Of)', '011/298', *PROMOS, ('normal', 'foil'), {'product': BEST_OF}),
    ('Synthetic Oddity', '012/298', *ORIGINS, ('unspecified', 'normal'), {'product': UNSPECIFIED}),
    ('Synthetic Lone Card', '001/100', *NO_CODE, ('normal', 'foil'), {'product': UNCODED}),
    ('Synthetic Handmade', '013/298', *ORIGINS, ('normal',), {'product': MANUAL}),
]


@pytest.fixture
def cards(game):  # noqa: F811
    """{product: its Editions, in the order CARDS names their finishes}. The Metal cards were corrected in place, so each
    keeps the key of the finish it had: Prize Wall's Metal Edition says normal and Best Of's says foil."""
    _, made = seed(game.url, CARDS)
    editions = {flags['product']: made[(name, number)]['editions'] for name, number, *_, flags in CARDS}
    with psycopg.connect(game.url) as conn:
        for edition in (editions[PRIZE_WALL][0], editions[BEST_OF][1]):
            conn.execute("""UPDATE catalog_edition SET descriptor='{"finish": "metal"}' WHERE id=%s""", (edition,))
        conn.execute("UPDATE catalog_printing SET source='manual',source_id=NULL WHERE source_id=%s", (str(MANUAL),))
    return editions


def deck(game, user, name, listed):  # noqa: F811
    made = ok(create(game, user, name), 201)['location']['id']
    if listed:
        ok(change(game, user, made, 1, listed))
    return made


def buy(game, user, deck_id, scope='not_owned'):  # noqa: F811
    return ok(call(game, 'GET', f'/api/decks/{deck_id}/exports/tcgplayer', user, scope=scope))


def buy_wanted(game, user, deck_id=None):  # noqa: F811
    return ok(call(game, 'GET', WANTED, user, **({'deck': deck_id} if deck_id else {})))


def download(game, user, deck_id, view, **params):  # noqa: F811
    """The Deck's ``.txt`` pinned to ``view``, as the page's link builds it."""
    pins = {key: view[key] for key in ('owner_revision', 'scope', 'deck_list_revision', 'settings_revision')}
    return call(game, 'GET', f'/api/decks/{deck_id}/exports/tcgplayer.txt', user, **{**pins, **params})


def download_wanted(game, user, view, **params):  # noqa: F811
    pins = {'owner_revision': view['owner_revision'], 'settings_revision': view['settings_revision'],
            'deck_lists': view['deck_lists_digest'], **({'deck': view['deck_id']} if view['deck_id'] else {})}
    return call(game, 'GET', f'{WANTED}.txt', user, **{**pins, **params})


def texts(buy_list):
    return [line['text'] for line in buy_list['lines']]


@pytest.mark.parametrize('path', [f'/api/decks/{ABSENT}/exports/tcgplayer', f'/api/decks/{ABSENT}/exports/tcgplayer.txt',
                                  WANTED, f'{WANTED}.txt'])
@pytest.mark.parametrize('case', ['no-headers', 'pokemon-key'])
def test_every_export_requires_a_riftbound_signed_user(rb, path, case):  # noqa: F811
    headers = {} if case == 'no-headers' else signed('GET', path, secret=POKEMON_SECRET)
    response = rb.http.get(path, headers=headers)
    assert (response.status_code, response.json()) == (401, {'detail': 'Authentication required'})


def test_foils_of_cards_that_come_in_normal_get_their_own_list_and_every_missing_copy_is_in_one(game, cards):  # noqa: F811
    user = str(uuid4())
    normal, foil = cards[BUCCANEER]
    listed = [(normal, 3), (foil, 1), (cards[CLEAVE][1], 2), (cards[ALTERNATE][0], 1)]
    dragons = deck(game, user, 'Dragons', listed)
    ok(add(game, user, shelf(game, user), [(normal, 1)]))

    view = buy(game, user, dragons)
    assert (view['status'], view['url'], view['text'], view['total_copies']) == (
        'link', f'{LINK}2-{BUCCANEER}%7C%7C1-{ALTERNATE}', None, '3')
    assert (view['foil']['status'], view['foil']['url'], view['foil']['total_copies']) == (
        'link', f'{LINK}1-{BUCCANEER}%7C%7C2-{CLEAVE}', '3')
    assert sorted(texts(view)) == ['1 Synthetic Cleave (Alternate Art) [OGN] 004a/298', '2 Synthetic Buccaneer [OGN] 002/298']
    assert sorted(texts(view['foil'])) == ['1 Synthetic Buccaneer [OGN] 002/298', '2 Synthetic Cleave [OGN] 004/298']
    assert view['less_specific_count'] == view['foil']['less_specific_count'] == 0
    assert ok(want_list(game, user, dragons))['to_get'] == '6'

    # The whole Deck List counts the owned copy too.
    whole = buy(game, user, dragons, 'deck_list')
    assert (whole['scope'], whole['total_copies'], whole['foil']['total_copies']) == ('deck_list', '4', '3')

    # The Want List's answer for the Deck, and for every Deck, buys the same copies.
    for scope in (dragons, None):
        wanted = buy_wanted(game, user, scope)
        assert (wanted['deck_id'], wanted['url'], wanted['foil']['url']) == (scope, view['url'], view['foil']['url'])


def test_the_want_list_buys_what_every_deck_needs_by_card_name(game, cards):  # noqa: F811
    user = str(uuid4())
    deck(game, user, 'Dragons', [(cards[MANUAL][0], 1), (cards[CLEAVE][0], 2), (cards[CLEAVE][1], 1)])
    second = deck(game, user, 'Sprites', [(cards[CLEAVE][0], 1), (cards[BUCCANEER][0], 1), (cards[BUCCANEER][1], 1)])
    view, shown = buy_wanted(game, user), ok(want_list(game, user))
    assert texts(view) == ['1 Synthetic Buccaneer [OGN] 002/298', '3 Synthetic Cleave [OGN] 004/298', '1 Synthetic Handmade']
    assert texts(view['foil']) == ['1 Synthetic Buccaneer [OGN] 002/298', '1 Synthetic Cleave [OGN] 004/298']
    assert int(view['total_copies']) + int(view['foil']['total_copies']) == int(shown['to_get']) == 7
    for key in ('want_list_counting', 'settings_revision', 'owner_revision', 'deck_lists_digest', 'deck_id'):
        assert view[key] == shown[key], key
    scoped = buy_wanted(game, user, second)
    assert (scoped['deck_id'], scoped['total_copies'], scoped['foil']['total_copies']) == (second, '2', '1')


def test_a_metal_or_unspecified_copy_is_in_the_main_list_whatever_its_editions_key_says(game, cards):  # noqa: F811
    """Best Of's Metal Edition has the key of a Foil and a Normal beside it. Prize Wall's Foil has beside it only a Metal
    Edition with the key of a Normal, so it is a card that comes in no Normal."""
    user = str(uuid4())
    listed = [(cards[PRIZE_WALL][0], 1), (cards[BEST_OF][1], 1), (cards[PRIZE_WALL][1], 1), (cards[UNSPECIFIED][0], 1)]
    view = buy(game, user, deck(game, user, 'Metals', listed))
    assert (view['foil'], view['url']) == (
        None, f'{LINK}2-{PRIZE_WALL}%7C%7C1-{BEST_OF}%7C%7C1-{UNSPECIFIED}')


def test_a_card_with_no_product_or_set_code_goes_by_name_and_makes_only_its_own_list_text(game, cards):  # noqa: F811
    user = str(uuid4())
    made = deck(game, user, 'Dragons', [(cards[MANUAL][0], 2), (cards[UNCODED][0], 1), (cards[BUCCANEER][0], 1),
                                        (cards[UNCODED][1], 1)])
    view = buy(game, user, made)
    assert (view['status'], view['url'], view['fallback_reason'], view['less_specific_count']) == (
        'text', None, 'missing_mapping', 2)
    text = {cards[MANUAL][0]: '2 Synthetic Handmade', cards[UNCODED][0]: '1 Synthetic Lone Card',
            cards[BUCCANEER][0]: '1 Synthetic Buccaneer [OGN] 002/298'}
    order = [line['edition_id'] for line in ok(detail(game, user, made))['deck_list']['lines']]
    assert view['text'] == '\n'.join(text[edition] for edition in order if edition in text)
    assert (view['foil']['status'], view['foil']['url'], texts(view['foil'])) == (
        'link', f'{LINK}1-{UNCODED}', ['1 Synthetic Lone Card'])


def test_a_count_over_999_and_a_list_too_long_for_a_link_give_complete_text(game, cards):  # noqa: F811
    user = str(uuid4())
    normal, foil = cards[BUCCANEER]
    view = buy(game, user, deck(game, user, 'Thousands', [(normal, BEYOND_DOUBLE), (foil, 1000)]))
    assert (view['status'], view['fallback_reason'], view['text'], view['total_copies']) == (
        'text', 'quantity_unsupported', '9007199254740993 Synthetic Buccaneer [OGN] 002/298', '9007199254740993')
    assert (view['foil']['fallback_reason'], view['foil']['text']) == (
        'quantity_unsupported', '1000 Synthetic Buccaneer [OGN] 002/298')

    _, made = seed(game.url, [(f'Synthetic Unit {n:03d}', f'{n:03d}/298', *ORIGINS, ('normal',)) for n in range(1, 201)])
    many = deck(game, user, 'Many', [(card['editions'][0], 1) for card in made.values()])
    view = buy(game, user, many)
    assert (view['status'], view['url'], view['fallback_reason'], view['line_count']) == ('text', None, 'encoded_length', 200)
    assert sorted(view['text'].split('\n')) == [f'1 Synthetic Unit {n:03d} [OGN] {n:03d}/298' for n in range(1, 201)]
    assert download(game, user, many, view).text == view['text']


def test_each_list_downloads_as_its_own_file(game, cards):  # noqa: F811
    user = str(uuid4())
    made = deck(game, user, 'Dragons', [(cards[BUCCANEER][0], 2), (cards[CLEAVE][1], 1)])
    main, foil = '2 Synthetic Buccaneer [OGN] 002/298', '1 Synthetic Cleave [OGN] 004/298'
    view, wanted = buy(game, user, made), buy_wanted(game, user)
    for response, expected in ((download(game, user, made, view), main), (download(game, user, made, view, list='main'), main),
                               (download(game, user, made, view, list='foil'), foil), (download_wanted(game, user, wanted), main),
                               (download_wanted(game, user, wanted, list='foil'), foil)):
        assert (response.status_code, response.text) == (200, expected)
        assert response.headers['content-disposition'] == 'attachment; filename="tcgplayer-mass-entry.txt"'
        assert response.headers['content-type'] == 'text/plain; charset=utf-8'
        assert response.headers['cache-control'] == 'no-store'
    assert download(game, user, made, view, list='normal').status_code == 422


@pytest.mark.parametrize('buy_list', ['main', 'foil'])
def test_a_download_is_refused_once_the_deck_list_the_collection_or_the_setting_changes(game, cards, buy_list):  # noqa: F811
    user = str(uuid4())
    listed = [(cards[BUCCANEER][0], 2), (cards[CLEAVE][1], 2)]
    made = deck(game, user, 'Dragons', listed)

    def stale(view, wanted):
        return [refused(download(game, user, made, view, list=buy_list)),
                refused(download_wanted(game, user, wanted, list=buy_list))]

    before = buy(game, user, made), buy_wanted(game, user)
    ok(change(game, user, made, before[0]['deck_list_revision'], [(cards[BUCCANEER][0], 3)]))
    assert stale(*before) == [(409, 'DECK_LIST_CHANGED')] * 2
    before = buy(game, user, made), buy_wanted(game, user)
    ok(choose(game, user, 'one_at_a_time', before[0]['settings_revision']))
    assert stale(*before) == [(409, 'SETTINGS_CHANGED')] * 2
    # The whole Deck List doesn't follow the setting, so its download survives that change.
    whole = {**before[0], 'scope': 'deck_list'}
    assert download(game, user, made, whole, list=buy_list).status_code == 200
    # Every copy arrives, so the old list would be empty too: the change is reported, not the empty list.
    before = buy(game, user, made), buy_wanted(game, user)
    ok(add(game, user, tree(game, user)['Unsorted']['id'], [(edition, 5) for edition, _ in listed]))
    assert stale(*before) == [(409, 'INVENTORY_CHANGED')] * 2


def test_an_empty_list_is_refused_even_when_the_other_has_copies(game, cards):  # noqa: F811
    user = str(uuid4())
    foils = deck(game, user, 'Foils', [(cards[CLEAVE][1], 2)])
    view, wanted = buy(game, user, foils), buy_wanted(game, user)
    for answer in (view, wanted):
        assert (answer['status'], answer['url'], answer['lines'], answer['total_copies']) == ('empty', None, [], '0')
        assert answer['foil']['url'] == f'{LINK}2-{CLEAVE}'
    assert refused(download(game, user, foils, view)) == (422, 'NOTHING_NOT_OWNED')
    assert refused(download_wanted(game, user, wanted)) == (422, 'NOTHING_NOT_OWNED')
    assert refused(download(game, user, foils, {**view, 'scope': 'deck_list'})) == (422, 'DECK_EMPTY')

    empty = deck(game, user, 'Empty', [])
    view = buy(game, user, empty, 'deck_list')
    assert (view['status'], view['foil']) == ('empty', None)
    assert refused(download(game, user, empty, view, list='foil')) == (422, 'DECK_EMPTY')
    wanted = buy_wanted(game, user, empty)
    assert (wanted['status'], wanted['foil']) == ('empty', None)
    assert refused(download_wanted(game, user, wanted, list='foil')) == (422, 'NOTHING_NOT_OWNED')


def test_another_owners_deck_is_not_found(game, cards):  # noqa: F811
    alice, bob = str(uuid4()), str(uuid4())
    mine = deck(game, alice, 'Dragons', [(cards[BUCCANEER][0], 2)])
    view, wanted = buy(game, alice, mine), buy_wanted(game, alice, mine)
    for response in (call(game, 'GET', f'/api/decks/{mine}/exports/tcgplayer', bob), download(game, bob, mine, view),
                     call(game, 'GET', WANTED, bob, deck=mine), download_wanted(game, bob, wanted)):
        assert refused(response) == (404, 'DECK_NOT_FOUND')
    assert buy_wanted(game, bob)['status'] == 'empty'
