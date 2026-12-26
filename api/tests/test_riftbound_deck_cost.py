"""Riftbound's Estimated Deck Cost (#1010): the cards in a Deck, its Deck List and what it still needs, through signed HTTP
against a disposable migrated Riftbound database whose stored prices are written directly.

The arithmetic both games share is tested in test_shared_price_reads.py and test_deck_cost.py, and which row prices an
Edition in test_riftbound_prices.py."""
import socket
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from uuid import uuid4

import psycopg
import pytest

from riftbound_catalog_seed import seed
from test_riftbound_catalog_read_api import POKEMON_SECRET, entry, rb, signed  # noqa: F401
from test_riftbound_catalog_track import admin, databases, fresh  # noqa: F401
from test_riftbound_decklist import entries, import_deck, review
from test_riftbound_decks import change, create, detail
from test_riftbound_inventory_writes import ABSENT, BEYOND_DOUBLE, add, call, game, ok, refused, tree  # noqa: F401
from test_riftbound_mass_entry import buy, deck
from test_riftbound_settings import choose
from test_riftbound_want_list import shelf

ORIGINS = ('24344', 'Origins Synthetic')
# Each card's type, finishes and stored prices {finish: amount}.
CARDS = {
    'Synthetic Legend': ('Legend', ('foil',), {'foil': '12.5'}),
    'Synthetic Field': ('Battlefield', ('normal',), {'normal': '0.07'}),
    'Synthetic Rune': ('Rune', ('normal',), {'normal': '0.04'}),
    'Synthetic Unit': ('Unit', ('normal', 'foil'), {'normal': '0.25', 'foil': '1.1'}),
    'Synthetic Reserve': ('Spell', ('normal',), {'normal': '2.005'}),
    'Synthetic Oddity': ('Gear', ('normal',), {'normal': None}),
    'Synthetic Knight (Metal)': ('Champion Unit', ('metal',), {'foil': '60.5'}),
}
STALE = 'Synthetic Field'  # its price is three days old
FIGURE = ('status', 'reason', 'total_copies', 'priced_copies', 'stale_copies', 'unknown_age_copies', 'fallback_copies',
          'amount', 'display_amount', 'currency')
EMPTY = dict(zip(FIGURE, ('empty', None, '0', '0', '0', '0', '0', '0', '$0.00', 'USD')))


def figure(amount, display_amount, priced, total, stale='0'):
    return dict(zip(FIGURE, ('priced', None, total, priced, stale, '0', '0', amount, display_amount, 'USD')))


def no_quotes(total):
    return dict(zip(FIGURE, ('no_quotes', None, total, '0', '0', '0', '0', None, None, 'USD')))


def incomplete(reason, total=None):
    return dict(zip(FIGURE, ('incomplete', reason, total, None, None, None, None, None, None, 'USD')))


def store(url, prices, hours_ago=1):
    """Stores prices {product: {finish: amount}}, published ``hours_ago``."""
    published = datetime.now(timezone.utc) - timedelta(hours=hours_ago)
    with psycopg.connect(url) as conn, conn.cursor() as cur:
        cur.executemany('INSERT INTO riftbound_price(source_id,finish,market_price,seen_at,source_updated_at) VALUES (%s,%s,%s,%s,%s)',
                        [(str(product), finish, amount, published, published)
                         for product, rows in prices.items() for finish, amount in rows.items()])


@pytest.fixture
def cards(game):  # noqa: F811
    """{name: its Editions, in the order CARDS names their finishes}, with only CARDS' prices stored and shown."""
    with psycopg.connect(game.url) as conn:
        conn.execute('TRUNCATE riftbound_price')
        conn.execute('UPDATE riftbound_price_state SET enabled=true')
    products = {name: 700001 + n for n, name in enumerate(CARDS)}
    _, made = seed(game.url, [(name, f'{n:03d}/298', *ORIGINS, finishes, {'product': products[name], 'types': (kind,)})
                              for n, (name, (kind, finishes, _)) in enumerate(CARDS.items(), 1)])
    for name, (_, _, prices) in CARDS.items():
        store(game.url, {products[name]: prices}, hours_ago=72 if name == STALE else 1)
    return {name: card['editions'] for (name, _), card in made.items()}


def ask(game, user, deck_id):  # noqa: F811
    return call(game, 'GET', f'/api/decks/{deck_id}/cost', user)


def cost(game, user, deck_id):  # noqa: F811
    response = ask(game, user, deck_id)
    assert response.headers['cache-control'] == 'no-store'
    return ok(response)


def figures(body):
    """The cost of the cards in the Deck, of its Deck List and of what it still needs."""
    return [{key: of[key] for key in FIGURE} for of in (body, body['deck_list_cost'], body['cost_to_complete'])]


def amounts(body):
    return [(of['amount'], of['priced_copies'], of['total_copies']) for of in figures(body)]


@pytest.mark.parametrize('case', ['no-headers', 'pokemon-key', 'other-path'])
def test_the_cost_requires_a_riftbound_signed_user(rb, case):  # noqa: F811
    path = f'/api/decks/{ABSENT}/cost'
    headers = {'no-headers': {}, 'pokemon-key': signed('GET', path, secret=POKEMON_SECRET),
               'other-path': signed('GET', f'/api/decks/{ABSENT}')}[case]
    response = rb.http.get(path, headers=headers)
    assert (response.status_code, response.json()) == (401, {'detail': 'Authentication required'})


def test_every_section_counts_and_an_unpriced_card_only_lowers_the_coverage(game, cards):  # noqa: F811
    user = str(uuid4())
    pasted = ok(review(game, user, '\n'.join([
        'Legend: 1', '1 Synthetic Legend', 'Battlefields: 1', '1 Synthetic Field', 'Runes: 12', '12 Synthetic Rune',
        'Main Deck: 5', '3 Synthetic Unit', '2 Synthetic Oddity', 'Sideboard: 2', '2 Synthetic Reserve'])))
    assert {line['section'] for line in pasted['lines']} == {'legend', 'battlefield', 'rune', 'main', 'sideboard'}
    made = ok(import_deck(game, user, 'Dragons', entries(pasted)), 201)['location']['id']
    normal, foil = cards['Synthetic Unit']
    ok(change(game, user, made, 2, [(foil, 1)]))
    ok(add(game, user, made, [(cards['Synthetic Rune'][0], 5), (normal, 1), (cards['Synthetic Oddity'][0], 1)]))

    body = cost(game, user, made)
    assert body['deck_id'] == made
    assert figures(body) == [
        # 5 x 0.04 + 0.25, and one Oddity with no price
        figure('0.45', '$0.45', '6', '7'),
        # 12.50 + 0.07 + 12 x 0.04 + 3 x 0.25 + 1.10 + 2 x 2.005, and two Oddities
        figure('18.91', '$18.91', '20', '22', stale='1'),
        # 12.50 + 0.07 + 7 x 0.04 + 2 x 0.25 + 1.10 + 2 x 2.005, and one Oddity
        figure('18.46', '$18.46', '14', '15', stale='1')]


def test_the_cost_to_complete_prices_the_copies_buy_missing_sends_under_either_setting(game, cards):  # noqa: F811
    user = str(uuid4())
    (normal, foil), [reserve], [oddity] = cards['Synthetic Unit'], cards['Synthetic Reserve'], cards['Synthetic Oddity']
    older = deck(game, user, 'Older', [(reserve, 1)])
    made = deck(game, user, 'Dragons', [(normal, 4), (foil, 1), (reserve, 2), (oddity, 1)])
    ok(add(game, user, older, [(reserve, 1)]))
    ok(add(game, user, made, [(normal, 1)]))
    ok(add(game, user, shelf(game, user), [(normal, 1)]))

    def to_complete():
        body, missing = cost(game, user, made), buy(game, user, made)
        assert (body['want_list_counting'], body['settings_revision']) == (
            missing['want_list_counting'], missing['settings_revision'])
        assert body['cost_to_complete']['total_copies'] == str(
            int(missing['total_copies']) + int(missing['foil']['total_copies']))
        return body['want_list_counting'], figures(body)[2]
    # 2 Normal, 1 Foil, 2 Reserve and 1 Oddity: the older Deck keeps its own Reserve.
    assert to_complete() == ('all_at_once', figure('5.61', '$5.61', '5', '6'))
    ok(choose(game, user, 'one_at_a_time', 1))
    # 2 Normal, 1 Foil, 1 Reserve and 1 Oddity, 3.605 in all, rounded once.
    assert to_complete() == ('one_at_a_time', figure('3.605', '$3.61', '4', '5'))
    ok(add(game, user, made, [(normal, 2), (foil, 1), (reserve, 2), (oddity, 1)]))
    assert figures(cost(game, user, made))[2] == EMPTY  # nothing left to buy is a true zero


@pytest.mark.parametrize('hide', ['TRUNCATE riftbound_price', 'UPDATE riftbound_price_state SET enabled=false'],
                         ids=['nothing stored', 'switched off'])
def test_a_deck_with_no_prices_has_no_amount(game, cards, hide):  # noqa: F811
    user = str(uuid4())
    made = deck(game, user, 'Dragons', [(cards['Synthetic Unit'][0], 3), (cards['Synthetic Legend'][0], 1)])
    ok(add(game, user, made, [(cards['Synthetic Unit'][0], 1)]))
    assert amounts(cost(game, user, made)) == [('0.25', '1', '1'), ('13.25', '4', '4'), ('13', '3', '3')]
    with psycopg.connect(game.url) as conn:
        conn.execute(hide)
    assert figures(cost(game, user, made)) == [no_quotes('1'), no_quotes('4'), no_quotes('3')]


def test_copies_cut_from_the_deck_list_stay_in_the_cost_of_the_cards_in_the_deck(game, cards):  # noqa: F811
    user = str(uuid4())
    [legend], [reserve] = cards['Synthetic Legend'], cards['Synthetic Reserve']
    made = deck(game, user, 'Dragons', [(legend, 1), (reserve, 1)])
    ok(add(game, user, made, [(legend, 1), (reserve, 1)]))
    ok(change(game, user, made, 2, [(legend, 0)]))
    body = cost(game, user, made)
    assert amounts(body)[:2] == [('14.505', '2', '2'), ('2.005', '1', '1')]
    assert figures(body)[2] == EMPTY


def test_a_metal_card_costs_what_its_product_does(game, cards):  # noqa: F811
    user = str(uuid4())
    made = deck(game, user, 'Metals', [(cards['Synthetic Knight (Metal)'][0], 2)])
    assert amounts(cost(game, user, made))[1] == ('121', '2', '2')


def test_a_count_no_javascript_number_holds_is_priced_exactly(game, cards):  # noqa: F811
    user = str(uuid4())
    made = deck(game, user, 'Thousands', [(cards['Synthetic Unit'][1], BEYOND_DOUBLE)])
    exact = figure('9907919180215092.3', '$9,907,919,180,215,092.30', '9007199254740993', '9007199254740993')
    assert figures(cost(game, user, made)) == [EMPTY, exact, exact]


def test_a_deck_of_more_editions_than_one_price_request_takes_is_priced_in_one_read(game, cards, monkeypatch):  # noqa: F811
    _, made = seed(game.url, [(f'Synthetic Card {n:02d}', f'{100 + n}/298', *ORIGINS, ('normal',), {'product': 710000 + n})
                              for n in range(1, 71)])
    store(game.url, {710000 + n: {'normal': f'0.{n:02d}'} for n in range(1, 71)})
    user = str(uuid4())
    many = deck(game, user, 'Many', [(card['editions'][0], 1) for card in made.values()])
    queries, execute = [], psycopg.Connection.execute
    monkeypatch.setattr(psycopg.Connection, 'execute',
                        lambda self, query, *a, **k: queries.append(query) or execute(self, query, *a, **k))
    assert amounts(cost(game, user, many)) == [('0', '0', '0'), ('24.85', '70', '70'), ('24.85', '70', '70')]
    assert len([query for query in queries if 'riftbound_price' in query]) == 1


def test_another_collectors_deck_answers_exactly_as_a_missing_one(game, cards):  # noqa: F811
    alice, bob = str(uuid4()), str(uuid4())
    mine = deck(game, alice, 'Dragons', [(cards['Synthetic Unit'][0], 1)])
    foreign, missing, box = (ask(game, bob, location) for location in (mine, uuid4(), shelf(game, bob)))
    assert refused(missing) == (404, 'DECK_NOT_FOUND')
    for response in (foreign, box):
        assert (response.status_code, response.headers, response.content) == (404, missing.headers, missing.content)


def test_the_answer_names_the_revisions_it_belongs_to(game, cards):  # noqa: F811
    user = str(uuid4())
    normal, foil = cards['Synthetic Unit']
    made, root = deck(game, user, 'Dragons', [(normal, 1)]), tree(game, user)['Unsorted']['id']

    def named():
        body = cost(game, user, made)
        assert (body['owner_revision'], body['deck_list_revision']) == (
            (shown := ok(detail(game, user, made)))['owner_revision'], shown['deck_list']['revision'])
        return body['owner_revision'], body['deck_list_revision'], body['settings_revision'], body['want_list_counting']
    owner, _, _, _ = before = named()
    assert before == (owner, 2, 1, 'all_at_once')
    ok(change(game, user, made, 2, [(foil, 1)]))
    assert named() == (owner, 3, 1, 'all_at_once')
    ok(add(game, user, root, [(normal, 1)]))
    assert named() == (owner + 1, 3, 1, 'all_at_once')
    ok(choose(game, user, 'one_at_a_time', 1))
    assert named() == (owner + 1, 3, 2, 'one_at_a_time')


def waits_for_prices(conn):
    """Whether a read is waiting for the lock on the stored prices."""
    return conn.execute("SELECT count(*) FROM pg_locks WHERE relation='riftbound_price'::regclass AND NOT granted").fetchone()[0]


def test_the_collection_can_change_while_prices_are_read(game, cards):  # noqa: F811
    user = str(uuid4())
    [legend] = cards['Synthetic Legend']
    made = deck(game, user, 'Dragons', [(legend, 1)])
    before = ok(detail(game, user, made))['owner_revision']
    with psycopg.connect(game.url) as locker, ThreadPoolExecutor(1) as pool:
        locker.execute('LOCK TABLE riftbound_price IN ACCESS EXCLUSIVE MODE')
        reading = pool.submit(cost, game, user, made)
        while not waits_for_prices(locker) and not reading.done():
            time.sleep(0.01)
        ok(add(game, user, made, [(legend, 1)]))
        assert not reading.done()
        locker.rollback()
        body = reading.result()
    assert (body['owner_revision'], amounts(body)[2]) == (before, ('12.5', '1', '1'))  # the Deck as it was captured
    assert (after := cost(game, user, made))['owner_revision'] == before + 1 and figures(after)[2] == EMPTY


def timed(game, user, deck_id):  # noqa: F811
    started = time.monotonic()
    body = cost(game, user, deck_id)
    assert (elapsed := time.monotonic() - started) < 3, elapsed
    return body


@pytest.mark.serial(reason='wall-clock: asserts an upper bound on elapsed time')
@pytest.mark.slow(reason='wall-clock: waits out a stalled price query')
def test_stalled_prices_leave_every_figure_with_cards_incomplete_inside_three_seconds(game, cards):  # noqa: F811
    user = str(uuid4())
    made, empty = deck(game, user, 'Dragons', [(cards['Synthetic Unit'][0], 3)]), deck(game, user, 'Empty', [])
    with psycopg.connect(game.url) as locker:
        locker.execute('LOCK TABLE riftbound_price IN ACCESS EXCLUSIVE MODE')
        body = timed(game, user, made)
        assert figures(timed(game, user, empty)) == [EMPTY] * 3  # it has nothing to price, so it waits for nothing
        locker.rollback()
    reason = body['deck_list_cost']['reason']
    assert reason in ('deadline', 'validation_unavailable')
    assert figures(body) == [EMPTY, incomplete(reason, '3'), incomplete(reason, '3')]
    assert body['deck_list_revision'] == 2
    assert amounts(cost(game, user, made))[1] == ('0.75', '3', '3')


def uncaptured(body):
    """Checks that the answer names no revision and no count, and that every figure gives one reason."""
    assert figures(body) == [incomplete(body['reason'])] * 3
    assert body['reason'] in ('deadline', 'inventory_unavailable')
    assert [body[key] for key in ('owner_revision', 'deck_list_revision', 'settings_revision', 'want_list_counting')] == [None] * 4


@pytest.mark.serial(reason='wall-clock: asserts an upper bound on elapsed time')
@pytest.mark.slow(reason='wall-clock: waits out a held inventory lock')
def test_a_deck_that_cannot_be_read_in_time_has_no_figures(game, cards):  # noqa: F811
    user = str(uuid4())
    made = deck(game, user, 'Dragons', [(cards['Synthetic Unit'][0], 3)])
    with psycopg.connect(game.url) as writer:
        writer.execute('SELECT 1 FROM inventory_owner WHERE user_id=%s FOR UPDATE', (user,))
        uncaptured(timed(game, user, made))
        writer.rollback()
    assert amounts(cost(game, user, made))[1] == ('0.75', '3', '3')


@pytest.mark.serial(reason='wall-clock: asserts an upper bound on elapsed time')
@pytest.mark.slow(reason='wall-clock: waits out a connection that is never answered')
@pytest.mark.parametrize('listening', [False, True], ids=['refuses', 'never answers'])
def test_a_stopped_database_is_answered_for_inside_three_seconds(game, monkeypatch, listening):  # noqa: F811
    with socket.socket() as server:
        server.bind(('127.0.0.1', 0))
        monkeypatch.setenv('RIFTBOUND_DATABASE_URL', f'postgresql://nobody@127.0.0.1:{server.getsockname()[1]}/stopped')
        if listening:
            server.listen()  # takes the connection and never speaks
        else:
            server.close()  # macOS leaves a caller waiting on a port that is bound and not listening
        uncaptured(timed(game, 'synthetic-user', uuid4()))
