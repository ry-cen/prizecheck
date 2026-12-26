"""Riftbound's Want List cost (#1011): ``GET /api/want-list/cost`` through signed HTTP against a disposable migrated
Riftbound database with synthetic cards, whose stored prices are written directly.

The arithmetic and the statuses are core's, tested in test_want_list_cost.py; which price an Edition shows is
test_riftbound_prices.py."""
import socket
import time
from uuid import uuid4

import psycopg
import pytest

from riftbound_catalog_seed import seed
from test_riftbound_catalog_read_api import POKEMON_SECRET, entry, rb, signed  # noqa: F401
from test_riftbound_catalog_track import admin, databases, fresh  # noqa: F401
from test_riftbound_decks import change, create
from test_riftbound_inventory_writes import ABSENT, BEYOND_DOUBLE, add, call, game, ok, refused  # noqa: F401
from test_riftbound_prices import NEWER, switch  # noqa: F401
from test_riftbound_settings import choose
from test_riftbound_want_list import shelf, want_list

PATH = '/api/want-list/cost'
PAIRED = ('deck_id', 'want_list_counting', 'settings_revision', 'owner_revision', 'deck_lists_digest')
NOTHING = ('empty', '0', '$0.00', '0', '0')
DRAGON, SPRITE, KNIGHT = 652772, 652773, 652774
CARDS = [('Synthetic Dragon', '001/100', 'syn01', 'Synthetic Set 900', ('normal', 'foil'), {'product': DRAGON}),
         ('Alpha Sprite', 'P-7', '24344', 'Origins Synthetic', ('normal',), {'product': SPRITE}),
         ('Synthetic Knight (Metal)', '002/100', 'syn01', 'Synthetic Set 900', ('metal',), {'product': KNIGHT})]
# The source names a Metal card Normal. It lists the Sprite and has no price for it.
PRICES = [(DRAGON, 'normal', '0.25'), (DRAGON, 'foil', '1.10'), (SPRITE, 'normal', None), (KNIGHT, 'normal', '40')]


@pytest.fixture
def cards(game):  # noqa: F811
    """The Edition ids of the Dragon ($0.25), its Foil ($1.10), the Sprite (no price) and the Metal Knight ($40)."""
    _, made = seed(game.url, CARDS)
    with psycopg.connect(game.url) as conn:
        conn.execute('DELETE FROM riftbound_price')
        for product, finish, amount in PRICES:
            conn.execute('''INSERT INTO riftbound_price(source_id,finish,market_price,seen_at,source_updated_at)
                VALUES (%s,%s,%s,%s,%s)''', (str(product), finish, amount, NEWER, NEWER))
    return [edition for name, number, *_ in CARDS for edition in made[(name, number)]['editions']]


@pytest.fixture
def price_reads(monkeypatch):
    """The Edition ids of every query that reads the stored prices."""
    reads, execute = [], psycopg.Connection.execute

    def spy(self, query, params=None, **options):
        if 'riftbound_price' in str(query):
            reads.append([str(edition) for edition in params[0]])
        return execute(self, query, params, **options)
    monkeypatch.setattr(psycopg.Connection, 'execute', spy)
    return reads


def deck(game, user, name, listed):  # noqa: F811
    made = ok(create(game, user, name), 201)['location']['id']
    ok(change(game, user, made, 1, listed))
    return made


def ask(game, user, scope=None):  # noqa: F811
    return call(game, 'GET', PATH, user, **({'deck': scope} if scope else {}))


def cost(game, user, scope=None):  # noqa: F811
    response = ask(game, user, scope)
    assert response.headers['cache-control'] == 'no-store'
    return ok(response)


def figure(found):
    return tuple(found[key] for key in ('status', 'amount', 'display_amount', 'priced_copies', 'total_copies'))


def agreeing(game, user, scope=None):  # noqa: F811
    """The cost, checked against the Want List of the same scope: what it was read at, and the copies of every figure."""
    priced, shown = cost(game, user, scope), ok(want_list(game, user, scope))
    assert {key: priced[key] for key in PAIRED} == {key: shown[key] for key in PAIRED}
    assert [(section['deck_id'], section['deck_list_revision'], section['cost']['total_copies']) for section in priced['sections']] \
        == [(section['deck_id'], section['deck_list_revision'], section['to_get']) for section in shown['sections']]

    def needs(rows):
        return sorted((row['edition_id'], row['need']) for row in rows)
    for figures, wanted in ((priced, shown), *zip(priced['sections'], shown['sections'])):
        rows = 'combined' if figures is priced else 'lines'
        assert needs(figures[rows]) == needs(wanted[rows])
        assert all(row['cost']['total_copies'] == row['need'] for row in figures[rows])
    assert priced['total']['total_copies'] == shown['to_get']
    return priced


# Two Decks need the Dragon and one loose copy exists. Built at once, only Dragons counts it (needs 2 and 2, together 4); one
# Deck at a time, both do (needs 2 and 1, at most 2).
@pytest.mark.parametrize('counting,total,sprites,sprites_dragon,dragon', [
    ('all_at_once', ('priced', '42.1', '$42.10', '6', '8'), ('priced', '40.5', '$40.50', '3', '3'),
     ('priced', '0.5', '$0.50', '2', '2'), ('priced', '1', '$1.00', '4', '4')),
    ('one_at_a_time', ('priced', '41.6', '$41.60', '4', '6'), ('priced', '40.25', '$40.25', '2', '2'),
     ('priced', '0.25', '$0.25', '1', '1'), ('priced', '0.5', '$0.50', '2', '2')),
])
def test_every_figure_prices_the_copies_the_want_list_says_to_get(
        game, cards, counting, total, sprites, sprites_dragon, dragon):  # noqa: F811
    normal, foil, unpriced, metal = cards
    user = str(uuid4())
    first = deck(game, user, 'Dragons', [(normal, 3), (foil, 1), (unpriced, 2)])
    second = deck(game, user, 'Sprites', [(normal, 2), (metal, 1)])
    ok(add(game, user, shelf(game, user), [(normal, 1)]))
    if counting != 'all_at_once':
        ok(choose(game, user, counting, 1))

    priced = agreeing(game, user)
    foils, metals = ('priced', '1.1', '$1.10', '1', '1'), ('priced', '40', '$40.00', '1', '1')
    without_a_price = ('no_quotes', None, None, '0', '2')
    assert (priced['want_list_counting'], figure(priced['total'])) == (counting, total)
    assert [figure(section['cost']) for section in priced['sections']] == [('priced', '1.6', '$1.60', '3', '5'), sprites]
    assert [{line['edition_id']: (line['price_each'], figure(line['cost'])) for line in section['lines']}
            for section in priced['sections']] == [
        {normal: ('$0.25', ('priced', '0.5', '$0.50', '2', '2')), foil: ('$1.10', foils), unpriced: (None, without_a_price)},
        {normal: ('$0.25', sprites_dragon), metal: ('$40.00', metals)}]
    assert {row['edition_id']: figure(row['cost']) for row in priced['combined']} == {
        normal: dragon, foil: foils, unpriced: without_a_price, metal: metals}

    for scope, section in zip((first, second), priced['sections']):
        scoped = agreeing(game, user, scope)
        assert (scoped['sections'], scoped['total']) == ([section], section['cost'])


def test_a_total_beyond_a_double_is_exact(game, cards):  # noqa: F811
    user = str(uuid4())
    deck(game, user, 'Dragons', [(cards[0], BEYOND_DOUBLE)])
    copies = str(BEYOND_DOUBLE)
    assert figure(agreeing(game, user)['total']) == (
        'priced', '2251799813685248.25', '$2,251,799,813,685,248.25', copies, copies)


def test_one_query_prices_the_cards_still_needed_and_none_runs_when_none_is(game, cards, price_reads):  # noqa: F811
    normal, foil, _, metal = cards
    user = str(uuid4())
    assert figure(cost(game, user)['total']) == NOTHING  # no Decks
    deck(game, user, 'Dragons', [(normal, 1), (foil, 1)])
    ok(add(game, user, shelf(game, user), [(normal, 1), (foil, 1)]))
    built = agreeing(game, user)
    assert [figure(built['total']), figure(built['sections'][0]['cost'])] == [NOTHING, NOTHING]
    assert (built['sections'][0]['lines'], built['combined'], price_reads) == ([], [], [])

    deck(game, user, 'Sprites', [(normal, 1), (metal, 1)])
    deck(game, user, 'Knights', [(normal, 1), (metal, 1)])
    cost(game, user)
    assert [sorted(read) for read in price_reads] == [sorted([normal, metal])]


def test_with_the_prices_off_no_copy_has_one(game, cards, switch):  # noqa: F811
    user = str(uuid4())
    deck(game, user, 'Dragons', [(cards[0], 2)])
    switch('off')
    priced = agreeing(game, user)
    assert figure(priced['total']) == figure(priced['sections'][0]['cost']) == ('no_quotes', None, None, '0', '2')
    assert priced['sections'][0]['lines'][0]['price_each'] is None


@pytest.mark.serial(reason='wall-clock: asserts an upper bound on elapsed time')
@pytest.mark.slow(reason='wall-clock: waits out a held lock')
@pytest.mark.parametrize('held,copies', [('SELECT 1 FROM inventory_owner WHERE user_id=%s FOR UPDATE', None),
                                         ('LOCK TABLE riftbound_price IN ACCESS EXCLUSIVE MODE', '2')],
                         ids=['the Want List', 'its prices'])
def test_what_cannot_be_read_in_time_is_incomplete_inside_three_seconds(game, cards, held, copies):  # noqa: F811
    user = str(uuid4())
    deck(game, user, 'Dragons', [(cards[0], 2)])
    with psycopg.connect(game.url) as locker:
        locker.execute(held, (user,) if '%s' in held else None)
        started = time.monotonic()
        priced = cost(game, user)
        elapsed = time.monotonic() - started
        locker.rollback()
    assert elapsed < 3, elapsed
    assert figure(priced['total']) == ('incomplete', None, None, None, copies)
    assert priced['total']['reason'] in {'deadline', 'inventory_unavailable', 'validation_unavailable'}
    read = copies is not None
    assert [priced[key] is not None for key in PAIRED[1:]] == [read] * 4
    assert (len(priced['sections']), len(priced['combined'])) == (read, read)
    assert figure(agreeing(game, user)['total']) == ('priced', '0.5', '$0.50', '2', '2')


@pytest.mark.serial(reason='wall-clock: asserts an upper bound on elapsed time')
@pytest.mark.slow(reason='wall-clock: waits out a connection that is never answered')
def test_a_database_that_never_answers_is_answered_for_inside_three_seconds(game, monkeypatch):  # noqa: F811
    with socket.socket() as server:
        server.bind(('127.0.0.1', 0))
        server.listen()  # takes the connection and never speaks
        monkeypatch.setenv('RIFTBOUND_DATABASE_URL', f'postgresql://nobody@127.0.0.1:{server.getsockname()[1]}/stopped')
        started = time.monotonic()
        priced = cost(game, 'synthetic-user')
        elapsed = time.monotonic() - started
    assert elapsed < 3, elapsed
    assert figure(priced['total']) == ('incomplete', None, None, None, None)
    assert [priced[key] for key in PAIRED] == [None] * 5


def test_a_deck_list_edit_moves_the_digest_the_cost_names(game, cards):  # noqa: F811
    user = str(uuid4())
    first = deck(game, user, 'Dragons', [(cards[0], 1)])
    second = deck(game, user, 'Sprites', [(cards[0], 1)])
    before = agreeing(game, user, first)
    ok(change(game, user, second, 2, [(cards[0], 2)]))
    after = agreeing(game, user, first)
    assert after['deck_lists_digest'] != before['deck_lists_digest']
    assert after == {**before, 'deck_lists_digest': after['deck_lists_digest']}


def test_another_collectors_deck_answers_as_a_missing_one(game, cards):  # noqa: F811
    user, stranger = str(uuid4()), str(uuid4())
    theirs = deck(game, stranger, 'Dragons', [(cards[0], 1)])
    for scope in (theirs, ABSENT, shelf(game, user)):
        assert refused(ask(game, user, scope)) == (404, 'DECK_NOT_FOUND')
    assert figure(cost(game, stranger, theirs)['total']) == ('priced', '0.25', '$0.25', '1', '1')


@pytest.mark.parametrize('case', ['no-headers', 'pokemon-key'])
def test_the_cost_requires_a_riftbound_signed_user(rb, case):  # noqa: F811
    headers = {} if case == 'no-headers' else signed('GET', PATH, secret=POKEMON_SECRET)
    response = rb.http.get(PATH, headers=headers)
    assert (response.status_code, response.json()) == (401, {'detail': 'Authentication required'})
