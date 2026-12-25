"""Riftbound's Edition prices (#1008): signed HTTP against a disposable migrated Riftbound database whose stored prices are
written directly. How the card load stores them is test_riftbound_catalog_prices.py."""
import importlib.util
import itertools
import socket
import time
from datetime import datetime, timedelta, timezone
from uuid import uuid4

import psycopg
import pytest

from riftbound_catalog_seed import seed
from test_collection_import_matching import verify
from test_prices import post as ask_pokemon, seed as seed_pokemon
from test_riftbound_catalog_read_api import POKEMON_SECRET, entry, rb  # noqa: F401
from test_riftbound_catalog_track import admin, databases, fresh  # noqa: F401
from test_riftbound_inventory_writes import call, game, games, ok, pokemon_edition, refused  # noqa: F401
from test_riftbound_migrate import ROOT

PATH = '/api/prices/editions'
OLDER, NEWER = '2026-01-01T20:05:45Z', '2026-01-02T20:05:45Z'
products = itertools.count(9000001)


def card(url, finishes, *rows):
    """The Edition ids of a new card in ``finishes``, whose product has these stored prices [(finish, amount, publish time)].
    Each new card is a whole new Catalog, so the ones made before it have left the Catalog."""
    product = next(products)
    _, made = seed(url, [(f'Synthetic Card {product}', '001/100', 'syn01', 'Synthetic Set 900', finishes,
                          {'product': product})])
    with psycopg.connect(url) as conn:
        for finish, amount, published in rows:
            conn.execute('''INSERT INTO riftbound_price(source_id,finish,market_price,seen_at,source_updated_at)
                VALUES (%s,%s,%s,%s,%s)''', (str(product), finish, amount, published, published))
    [ids] = made.values()
    return ids['editions']


def ask(game, editions, **extra):  # noqa: F811
    return call(game, 'POST', PATH, 'synthetic-user', {'edition_ids': list(editions), **extra})


def rows_of(response, editions):
    body = ok(response)
    assert [row['edition_id'] for row in body['prices']] == list(editions) and body['withheld'] is False
    return body['prices']


def shown(game, *editions):  # noqa: F811
    """What each Edition shows: its amount, or why it has none."""
    return [row['amount'] or row['reason'] for row in rows_of(ask(game, editions), editions)]


def test_normal_and_foil_each_answer_with_their_own_price(game):  # noqa: F811
    both = card(game.url, ('normal', 'foil'), ('normal', '0.07', NEWER), ('foil', '1234.5', NEWER))
    only_normal = card(game.url, ('normal', 'foil'), ('normal', '3', NEWER))
    empty_foil = card(game.url, ('normal', 'foil'), ('normal', '4', NEWER), ('foil', None, NEWER))
    assert shown(game, *both, *only_normal, *empty_foil) == ['0.07', '1234.5', '3', 'no_price', '4', 'no_price']


def test_an_answer_carries_the_amount_as_text_and_its_age(game):  # noqa: F811
    yesterday = (datetime.now(timezone.utc) - timedelta(days=1)).isoformat().replace('+00:00', 'Z')
    normal, foil = editions = card(game.url, ('normal', 'foil'), ('normal', '1234.5', yesterday), ('foil', '0.004', OLDER))
    response = ask(game, editions)
    quote = {'status': 'quote', 'reason': None, 'currency': 'USD', 'age': 'known'}
    assert rows_of(response, editions) == [
        {**quote, 'edition_id': normal, 'amount': '1234.5', 'display_amount': '$1,234.50', 'stale': False,
         'provider_updated_at': yesterday, 'checked_at': yesterday},
        {**quote, 'edition_id': foil, 'amount': '0.004', 'display_amount': '<$0.01', 'stale': True,
         'provider_updated_at': OLDER, 'checked_at': OLDER}]
    assert response.headers['cache-control'] == 'no-store'


# An Edition's finish, its product's stored prices, and what the Edition shows.
CORRECTED = {
    'metal: a Normal row': ('metal', [('normal', '40', NEWER)], '40'),
    'metal: a Foil row': ('metal', [('foil', '60.5', NEWER)], '60.5'),
    'metal: no row': ('metal', [], 'no_price'),
    'metal: renamed at the source': ('metal', [('normal', '40', OLDER), ('foil', '60.5', NEWER)], '60.5'),
    'metal: renamed, with no amount yet': ('metal', [('foil', '60.5', OLDER), ('normal', None, NEWER)], 'no_price'),
    'metal: one amount in one publish': ('metal', [('normal', None, NEWER), ('foil', '60.5', NEWER)], '60.5'),
    'metal: two amounts in one publish': ('metal', [('normal', '40', NEWER), ('foil', '60.5', NEWER)], 'no_price'),
    'metal: no longer listed': ('metal', [('normal', '40', OLDER)], '40'),
    'bundle: a Foil row': ('foil', [('normal', '40', NEWER), ('foil', '60.5', NEWER)], '60.5'),
    'bundle: only a Normal row': ('foil', [('normal', '40', NEWER)], 'no_price'),
}


@pytest.mark.parametrize('finish,rows,expected', CORRECTED.values(), ids=CORRECTED)
def test_a_corrected_edition_is_priced_by_the_finish_it_shows(game, finish, rows, expected):  # noqa: F811
    """The card load corrects a finish in place: the Edition keeps its id and its key, which still says Normal."""
    [edition] = card(game.url, ('normal',), *rows)
    with psycopg.connect(game.url) as conn:
        conn.execute("UPDATE catalog_edition SET descriptor=jsonb_build_object('finish',%s::text) WHERE id=%s",
                     (finish, edition))
    [other] = card(game.url, ('normal',), ('normal', '1', NEWER))
    assert shown(game, edition, other) == [expected, '1']


def test_a_metal_edition_beside_a_normal_one_shows_the_same_price(game):  # noqa: F811
    assert shown(game, *card(game.url, ('normal', 'metal'), ('normal', '40', NEWER))) == ['40', '40']


def test_an_unknown_edition_and_an_unspecified_variant_have_no_price(game):  # noqa: F811
    [unspecified] = card(game.url, ('unspecified',), ('normal', '1', NEWER), ('foil', '2', NEWER))
    [priced] = card(game.url, ('normal',), ('normal', '3', NEWER))
    assert shown(game, unspecified, str(uuid4()), priced) == ['unspecified_variant', 'not_found', '3']


def test_a_request_names_1_to_64_editions_and_nothing_else(game):  # noqa: F811
    ids = [str(uuid4()) for _ in range(65)]
    assert shown(game, *ids[:64]) == ['not_found'] * 64
    for response in (ask(game, ids), ask(game, []), ask(game, ['wrong']), ask(game, ids[:1], force=True)):
        assert refused(response) == (422, 'INVALID_REQUEST')
    assert refused(ask(game, ids[:1], pad='x' * 16 * 1024)) == (413, 'PAYLOAD_TOO_LARGE')


def test_only_the_riftbound_gateway_key_is_believed(game):  # noqa: F811
    ids = [str(uuid4())]
    for response in (game.http.post(PATH, json={'edition_ids': ids}), ask(game._replace(secret=POKEMON_SECRET), ids)):
        assert (response.status_code, response.json()) == (401, {'detail': 'Authentication required'})


def withheld(response):
    """Checks that no row has a price, and returns why."""
    body = ok(response)
    assert body['withheld'] is True
    assert {(row['status'], row['amount'], row['display_amount']) for row in body['prices']} == {('failed', None, None)}
    return {row['reason'] for row in body['prices']}


@pytest.mark.serial(reason='wall-clock: asserts an upper bound on elapsed time')
@pytest.mark.slow(reason='wall-clock: waits out a stalled price query')
def test_a_stalled_database_is_answered_for_inside_three_seconds(game):  # noqa: F811
    editions = card(game.url, ('normal', 'foil'), ('normal', '1', NEWER))
    with psycopg.connect(game.url) as locker:
        locker.execute('LOCK TABLE riftbound_price IN ACCESS EXCLUSIVE MODE')
        started = time.monotonic()
        response = ask(game, editions)
        elapsed = time.monotonic() - started
        locker.rollback()
    assert elapsed < 3, elapsed
    assert withheld(response) <= {'deadline', 'validation_unavailable'}
    assert shown(game, *editions) == ['1', 'no_price']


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
        started = time.monotonic()
        response = ask(game, [str(uuid4()), str(uuid4())])
        elapsed = time.monotonic() - started
    assert elapsed < 3, elapsed
    assert withheld(response) <= {'deadline', 'validation_unavailable'}


def test_each_game_answers_only_for_its_own_editions(games, monkeypatch):  # noqa: F811
    """Both apps in one process. One Edition id is in both databases, at another price in each."""
    rb, pk = games['riftbound'], games['pokemon']  # noqa: F811
    both, riftbound_only = card(rb.url, ('normal', 'foil'), ('normal', '5', NEWER), ('foil', '6', NEWER))
    pokemon_only, product = str(uuid4()), 800000000 + uuid4().int % 99999999
    for n, edition in enumerate((both, pokemon_only)):
        pokemon_edition(pk.url, edition)
        verify(edition, product + n)
        with psycopg.connect(pk.url) as conn:
            [revision] = conn.execute('SELECT mapping_revision FROM catalog_edition_metadata WHERE edition_id=%s',
                                      (edition,)).fetchone()
        seed_pokemon(None, {'id': edition, 'quote_variant': 'normal', 'product_id': product + n, 'mapping_revision': revision},
                     f'0.4{n}')
    ids = [both, riftbound_only, pokemon_only]

    def pokemon_shown():
        return [row['amount'] or row['reason'] for row in rows_of(ask_pokemon({'edition_ids': ids}), ids)]
    assert shown(rb, *ids) == ['5', '6', 'not_found']
    assert pokemon_shown() == ['0.4', 'not_found', '0.41']
    monkeypatch.setenv('PRICE_READS', 'off')  # Pokémon's switch
    assert (shown(rb, *ids), pokemon_shown()) == (['5', '6', 'not_found'], ['no_price'] * 3)


@pytest.fixture
def switch(game):  # noqa: F811
    """scripts/riftbound_prices.py. Prices are on again afterwards."""
    spec = importlib.util.spec_from_file_location('riftbound_prices', ROOT / 'scripts/riftbound_prices.py')
    script = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(script)
    yield lambda state: script.main([state])
    script.main(['on'])


def test_the_switch_hides_every_price_from_the_next_read(game, switch):  # noqa: F811
    [unspecified], [priced] = card(game.url, ('unspecified',)), card(game.url, ('normal',), ('normal', '5', NEWER))
    editions = [priced, unspecified, str(uuid4())]
    on, off = ['5', 'unspecified_variant', 'not_found'], ['no_price'] * 3
    assert shown(game, *editions) == on
    switch('off')
    assert shown(game, *editions) == off
    switch('on')
    assert shown(game, *editions) == on
    with psycopg.connect(game.url) as conn:
        conn.execute('DELETE FROM riftbound_price_state')  # no row means off
    assert shown(game, *editions) == off
    switch('on')
    assert shown(game, *editions) == on


def test_one_query_reads_every_price(game, monkeypatch):  # noqa: F811
    editions = [*card(game.url, ('normal', 'foil', 'metal'), ('normal', '5', NEWER)), *(str(uuid4()) for _ in range(61))]
    queries, execute = [], psycopg.Connection.execute
    monkeypatch.setattr(psycopg.Connection, 'execute',
                        lambda self, query, *a, **k: queries.append(query) or execute(self, query, *a, **k))
    for asked in (editions[:1], editions):
        queries.clear()
        assert shown(game, *asked)[0] == '5'
        assert len([query for query in queries if 'FROM' in query]) == 1, queries
