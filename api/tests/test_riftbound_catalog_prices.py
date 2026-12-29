"""Riftbound's market prices (#1006): the Catalog job stores them after the cards, and a price problem never costs a card.

Everything runs through job.main against a disposable database and a synthetic TCGCSV, and is read back from the tables. One
test uses price rows copied from the source.
"""
import importlib.util
import json
import math
from datetime import datetime
from decimal import Decimal
from pathlib import Path

import httpx
import psycopg
import pytest

from app.games.riftbound.catalog import job, prices, writer
from test_core_baseline import admin, databases  # noqa: F401
from test_riftbound_catalog_assess import envelope
from test_riftbound_catalog_job import FIRST, group, source  # noqa: F401
from test_riftbound_catalog_plan import price, product
from test_riftbound_catalog_read_api import entry  # noqa: F401
from test_riftbound_ingest_to_catalog import api, migrated, state, writer_conn  # noqa: F401
from test_riftbound_migrate import ROOT

PUBLISHED = '2026-01-01T20:05:45+0000'
NEXT = '2026-01-02T20:05:45+0000'  # before the clock, so only the stored publish time says that a run is due
ONE_DAY = {('9000001', 'normal'): 2, ('9000001', 'foil'): 2, ('9000002', 'normal'): 2, ('9000011', 'foil'): 2}


class Store:
    """What the price tables hold. An amount is compared exactly."""

    def __init__(self, url):
        self.url = url

    def run(self, query, *args):
        with psycopg.connect(self.url) as conn:
            cursor = conn.execute(query, args)
            return cursor.fetchall() if cursor.description else None

    def prices(self):
        return {(pid, finish): amount for pid, finish, amount in self.run('SELECT source_id,finish,market_price FROM riftbound_price')}

    def published(self):
        """The publish time the next run compares with."""
        [(stamp,)] = self.run('SELECT source_updated_at FROM riftbound_price_state')
        return stamp


@pytest.fixture
def store(api, migrated):  # noqa: F811
    return Store(migrated)


@pytest.fixture
def run(capsys):
    """(exit code, printed lines) of one job run."""
    def run(*argv):
        capsys.readouterr()
        code = job.main(list(argv))
        return code, [line.removeprefix('riftbound-catalog: ') for line in capsys.readouterr().out.splitlines()]
    return run


def cards(gid, count, first=None):
    first = first or 9000001 + (gid - 900) * 10
    return [product(first + n, f'{n + 1:03}', gid, f'Synthetic Card {first + n}') for n in range(count)]


def told(lines):
    """What the price step printed."""
    return lines[next(n for n, line in enumerate(lines) if line.startswith('prices: ')):]


def test_the_sources_own_rows_store_the_market_price_exactly(source, store, run):  # noqa: F811
    rows = json.loads((Path(__file__).parent / 'fixtures/riftbound_tcgcsv/group-24344-prices.json').read_text())
    source.answers['/tcgplayer/89/groups'] = envelope([group(24344)])
    source.answers['/tcgplayer/89/24344/products'] = envelope([
        product(652772, '002/298', 24344, 'Brazen Buccaneer'), product(652774, '004/298', 24344, 'Cleave'),
        product(652909, '126/298', 24344, 'Body Rune')])
    source.answers['/tcgplayer/89/24344/prices'] = rows
    code, lines = run()
    assert code == 0 and lines[-1] == 'prices: 6 stored, 3 listed with no market price'
    assert store.prices() == {
        ('652772', 'normal'): Decimal('0.07'), ('652772', 'foil'): Decimal('0.14'),
        ('652774', 'normal'): Decimal('0.1'), ('652774', 'foil'): Decimal('0.3'),
        ('652909', 'normal'): Decimal('0.11'), ('652909', 'foil'): None,
        ('635373', 'normal'): None, ('653117', 'normal'): Decimal('0.18'), ('653117', 'foil'): None}
    published = datetime.fromisoformat(PUBLISHED)
    assert store.run('SELECT DISTINCT source_updated_at FROM riftbound_price') == [(published,)]
    assert store.run('SELECT source_updated_at,enabled FROM riftbound_price_state') == [(published, True)]


def test_a_day_that_changes_only_prices_keeps_the_catalog_and_the_price_of_a_vanished_row(api, source, migrated, store, run):  # noqa: F811
    assert run()[0] == 0 and store.prices() == ONE_DAY
    loaded, shown = state(migrated), api.everything()
    seen = dict(store.run("SELECT source_id||finish,(seen_at,source_updated_at)::text FROM riftbound_price"))
    source.publish(NEXT)
    source.group(900, cards(900, 2), [price(9000001, 'Normal', 2.35), price(9000002, 'Normal')])
    source.answers['/tcgplayer/89/900/products']['results'][0]['name'] = 'Synthetic Alpha'
    source.answers['/tcgplayer/89/900/products']['results'][1]['name'] = 'Synthetic Beta'
    code, lines = run()
    assert code == 0 and any('Catalog revision 1 (unchanged)' in line for line in lines)
    assert state(migrated) == loaded and api.everything() == shown
    assert store.prices() == {**ONE_DAY, ('9000001', 'normal'): Decimal('2.35')}
    now = dict(store.run("SELECT source_id||finish,(seen_at,source_updated_at)::text FROM riftbound_price"))
    assert {key for key in now if now[key] == seen[key]} == {'9000001foil'}
    assert store.published() == datetime.fromisoformat(NEXT)


def test_a_price_the_source_stops_listing_is_kept_and_reported_until_it_returns(source, store, run):  # noqa: F811
    assert run()[0] == 0
    source.publish(NEXT)
    one, both = cards(900, 1), cards(900, 2)
    normal, foil, beta = price(9000001, 'Normal'), price(9000001, 'Foil'), price(9000002, 'Normal')
    for listed, rows, first, kept in [
            (both, [normal, beta], '3 stored, 0', '1 (products 9000001 Foil)'),
            (one, [normal], '2 stored, 0', '2 (products 9000001 Foil, 9000002 Normal)'),
            (one, [normal], '2 stored, 0', '2 (products 9000001 Foil, 9000002 Normal)'),
            (one, [normal, foil, price(9000002, 'Normal', None)], '3 stored, 0', '1 (products 9000002 Normal)'),
            (both, [normal, foil, beta], '4 stored, 0', None)]:
        source.group(900, listed, rows)
        code, lines = run('--force')
        assert code == 0 and store.prices() == ONE_DAY and store.published() == datetime.fromisoformat(NEXT)
        assert told(lines) == [f'prices: {first} listed with no market price',
                               *([f'prices kept, because the source no longer lists them: {kept}'] if kept else [])]


def test_a_long_list_of_prices_the_source_stopped_listing_is_cut_short(source, store, run):  # noqa: F811
    listed = cards(900, 60, 999995)
    rows = [price(item['productId'], finish) for item in listed for finish in ('Foil', 'Normal')]
    source.group(900, listed, rows)
    assert run()[0] == 0
    source.publish(NEXT)
    source.group(900, listed, [rows[n] for n in range(120) if n != 1 and (n % 2 or n > 20)])
    code, lines = run()
    assert code == 0 and told(lines)[1:] == [
        'prices kept, because the source no longer lists them: 12 (products 999995 Foil, 999995 Normal, 999996 Foil, 999997 Foil, '
        '999998 Foil, 999999 Foil, 1000000 Foil, 1000001 Foil, 1000002 Foil, 1000003 Foil and 2 more)']


HELD = {'/tcgplayer/89/901/products': envelope([product(9000011, '001', 999, 'Synthetic Zeta')])}


@pytest.mark.parametrize('answer,after,more', [
    (HELD, 0, []),
    ({'/tcgplayer/89/groups': envelope([group(900)])}, 0, []),
    ({'/tcgplayer/89/901/prices': envelope([])}, 5, [
        'group 901 keeps its stored prices: no price in its answer could be read, and 1 are stored',
        'the cards loaded, but the prices of group 901 were not stored'])], ids=['held', 'not in the group list', 'no price rows'])
def test_a_price_is_not_reported_while_a_group_that_should_have_it_gave_no_answer(source, store, run, answer, after, more):  # noqa: F811
    """Set 900 lists set 901's card too, so one good answer of the two isn't enough."""
    assert run()[0] == 0
    source.publish(NEXT)
    source.group(900, [*cards(900, 2), product(9000011, '011', 900, 'Synthetic Zeta')],
                 [price(9000001, 'Normal'), price(9000002, 'Normal')])
    source.answers.update(answer)
    code, lines = run()
    assert code == after and store.prices() == ONE_DAY
    assert told(lines) == ['prices: 2 stored, 0 listed with no market price',
                           'prices kept, because the source no longer lists them: 1 (products 9000001 Foil)', *more]


@pytest.mark.parametrize('stored,gone,partial', [(4, 4, True), (3, 3, False), (39, 4, True), (40, 4, False)])
def test_a_group_that_is_missing_many_of_its_prices_may_have_answered_only_partly(source, store, run, stored, gone, partial):  # noqa: F811
    listed = cards(901, stored + 1)
    source.group(901, listed, [price(item['productId'], 'Foil') for item in listed[:stored]])
    assert run()[0] == 0
    before = store.prices()
    source.publish(NEXT)
    source.group(900, cards(900, 2), [price(9000001, 'Normal'), price(9000002, 'Normal')])
    source.group(901, listed, [price(item['productId'], 'Foil') for item in listed[gone:]])  # the last card had no price
    code, lines = run()
    assert code == 0 and store.prices() == {**before, (str(9000011 + stored), 'foil'): 2}
    assert store.published() == datetime.fromisoformat(NEXT)
    lost = [f'{item["productId"]} Foil' for item in listed[:gone]]
    names = ['9000001 Foil', *([] if partial else lost)]
    assert told(lines)[1:] == [
        f'prices kept, because the source no longer lists them: {len(names)} (products {", ".join(names)})',
        *([f'group 901 is missing {gone} stored prices (products {", ".join(lost)}). The answer may be partial, so they are kept '
           'and not counted as no longer listed'] if partial else [])]


def test_a_sealed_products_price_is_reported_only_while_the_product_is_listed(source, store, run):  # noqa: F811
    """Nothing says which group had one that is gone, so a set of sealed products that answers with nothing can't be told apart."""
    listed = [{**product(9000011 + n, None, 901, f'Synthetic Booster Pack {n}'), 'extendedData': []} for n in range(5)]
    source.group(901, listed, [price(item['productId'], 'Normal', 120) for item in listed])
    assert run()[0] == 0
    before = store.prices()
    source.publish(NEXT)
    for products, kept in [(listed, ['1 (products 9000011 Normal)']), ([], [])]:
        source.group(901, products, [price(item['productId'], 'Normal', 120) for item in products[1:]])
        code, lines = run('--force')
        assert code == 0 and store.prices() == before
        assert told(lines)[1:] == [f'prices kept, because the source no longer lists them: {what}' for what in kept]


def test_a_held_cards_price_is_reported_when_the_card_is_gone_and_another_group_is_no_longer_listed(source, store, run):  # noqa: F811
    source.group(900, [*cards(900, 1), product(9000003, '003', 900, 'Synthetic Held (Mystery Art)')],
                 [price(9000001, 'Normal'), price(9000003, 'Foil', 4)])
    assert run()[0] == 0
    before = store.prices()
    source.publish(NEXT)
    source.answers['/tcgplayer/89/groups'] = envelope([group(900)])
    source.group(900, cards(900, 1), [price(9000001, 'Normal')])
    for _ in range(2):
        code, lines = run('--force')
        assert code == 0 and store.prices() == before
        assert told(lines)[1:] == ['prices kept, because the source no longer lists them: 1 (products 9000003 Foil)']


# What one card's next price rows do to a stored 2: the rows, and the amount stored after them.
ROWS = {
    'a new amount': ([{'marketPrice': 3.21}], '3.21'),
    'six decimals': ([{'marketPrice': 0.000001}], '0.000001'),
    'the largest amount': ([{'marketPrice': 999999999999}], '999999999999'),
    'null': ([{'marketPrice': None}], None),
    'zero': ([{'marketPrice': 0.0}], None),
    'the same price twice': ([{'marketPrice': 4}, {'marketPrice': 4.0}], '4'),
    'null and zero': ([{'marketPrice': None}, {'marketPrice': 0}], None),
    'negative': ([{'marketPrice': -0.01}], 2),
    'seven decimals': ([{'marketPrice': 0.0000001}], 2),
    'too large': ([{'marketPrice': 10 ** 12}], 2),
    'text': ([{'marketPrice': '3.21'}], 2),
    'true': ([{'marketPrice': True}], 2),
    'a renamed field': ([{'market': 3.21}], 2),
    'two prices': ([{'marketPrice': 3}, {'marketPrice': 4}], 2),
    'a price and null': ([{'marketPrice': 3}, {'marketPrice': None}], 2),
    'a price and a refused amount': ([{'marketPrice': 3}, {'marketPrice': -1}], 2),
    'an unknown finish': ([{'marketPrice': 3, 'subTypeName': 'Holo'}], 2),
}


def test_each_price_row_stands_alone(source, store, run):  # noqa: F811
    listed = cards(900, len(ROWS))
    source.group(900, listed, [price(item['productId'], 'Normal') for item in listed])
    assert run()[0] == 0
    source.publish(NEXT)
    source.group(900, listed, [{'productId': item['productId'], 'subTypeName': 'Normal', **row}
                               for item, (rows, _) in zip(listed, ROWS.values()) for row in rows])
    code, lines = run()
    now = store.prices()
    assert {case: now[str(item['productId']), 'normal'] for item, case in zip(listed, ROWS)} == {
        case: after if after is None else Decimal(after) for case, (_, after) in ROWS.items()}
    assert code == 0 and store.published() == datetime.fromisoformat(NEXT)
    assert lines[-4:] == [
        'prices: 5 stored, 3 listed with no market price',
        'prices refused, because the amount is not a price: 6 (products 9000008, 9000009, 9000010, 9000011, 9000012, 9000013)',
        'prices refused, because the source gives different ones: 3 (products 9000014, 9000015, 9000016)',
        'prices skipped, because the finish is unknown: 1 (products 9000017)']


@pytest.mark.parametrize('value,amount', [(math.nan, prices.REFUSED), (math.inf, prices.REFUSED), (-math.inf, prices.REFUSED),
                                          (-0.0, None), (1e15, prices.REFUSED), (1234.56, Decimal('1234.56'))])
def test_an_amount_no_answer_can_carry_this_far_is_judged_too(value, amount):
    assert prices.read_amount({'marketPrice': value}) == amount


def test_a_long_list_of_refused_prices_is_cut_short(source, store, run):  # noqa: F811
    listed = cards(900, 13)
    source.group(900, listed, [price(item['productId'], 'Normal', -1) for item in listed])
    code, lines = run()
    assert code == 0 and lines[-1].endswith('13 (products 9000001, 9000002, 9000003, 9000004, 9000005, 9000006, 9000007, 9000008, '
                                            '9000009, 9000010 and 3 more)')


def test_a_product_in_two_groups_counts_once_when_they_agree_and_not_at_all_when_they_do_not(source, store, run):  # noqa: F811
    assert run()[0] == 0
    source.publish(NEXT)
    source.group(900, cards(900, 2), [price(9000001, 'Normal', 3), price(9000002, 'Normal', 3)])
    source.group(901, cards(901, 1), [price(9000011, 'Foil', 3), price(9000001, 'Normal', 3), price(9000002, 'Normal', 4)])
    code, lines = run()
    assert code == 0 and store.prices() == {**ONE_DAY, ('9000001', 'normal'): 3, ('9000011', 'foil'): 3}
    assert lines[-1] == 'prices refused, because the source gives different ones: 1 (products 9000002)'


@pytest.mark.parametrize('stored,gone,kept', [(4, 3, True), (4, 2, False), (3, 3, False), (5, 3, True)])
def test_a_group_that_loses_most_of_its_prices_at_once_keeps_them_all(source, store, run, stored, gone, kept):  # noqa: F811
    listed = cards(900, stored + 1)
    source.group(900, listed, [price(item['productId'], 'Normal') for item in listed[:stored]])
    assert run()[0] == 0
    before = store.prices()
    source.publish(NEXT)
    after = [None if n < gone else 5 for n in range(stored + 1)]  # the last card had no price, so the guard leaves it out
    source.group(900, listed, [price(item['productId'], 'Normal', amount) for item, amount in zip(listed, after)])
    source.group(901, cards(901, 1), [price(9000011, 'Foil', 7)])
    code, lines = run()
    new = {(str(item['productId']), 'normal'): amount for item, amount in zip(listed, after)}
    assert store.prices() == {**(before if kept else new), ('9000011', 'foil'): 7}  # the other group is stored either way
    if not kept:
        assert code == 0 and store.published() == datetime.fromisoformat(NEXT)
        return
    assert code == 5 and store.published() == datetime.fromisoformat(PUBLISHED)
    assert lines[-2:] == [f'group 900 keeps its stored prices: {gone} of {stored} would become empty. If those prices are '
                          'really gone, run the job once with --accept-missing-prices 900',
                          'the cards loaded, but the prices of group 900 were not stored']
    code, again = run()  # nothing new was published, and it is still reported
    assert code == 5 and again[-2:] == lines[-2:]
    assert run('--accept-missing-prices', '900')[0] == 0
    assert store.prices() == {**new, ('9000011', 'foil'): 7} and store.published() == datetime.fromisoformat(NEXT)
    assert run()[1][0].startswith('no change')


def test_accepting_a_groups_missing_prices_covers_its_products_in_every_group_and_no_others(source, store, run):  # noqa: F811
    """Set 901's answer also prices set 900's four cards. Set 902 loses its own."""
    source.answers['/tcgplayer/89/groups'] = envelope([group(900), group(901), group(902)])
    ours, others = cards(900, 4), cards(902, 4)

    def answers(amount):
        source.group(900, ours, [])
        source.group(901, cards(901, 1), [price(9000011, 'Foil', 3), *(price(item['productId'], 'Normal', amount) for item in ours)])
        source.group(902, others, [price(item['productId'], 'Normal', amount) for item in others])

    answers(2)
    assert run()[0] == 0
    before = store.prices()
    source.publish(NEXT)
    answers(None)
    code, lines = run()
    assert code == 5 and store.prices() == before
    assert lines[-3].endswith('run the job once with --accept-missing-prices 900')  # set 901 names the set that lists the cards
    assert lines[-1] == 'the cards loaded, but the prices of groups 901, 902 were not stored'
    code, lines = run('--accept-missing-prices', '900')
    assert code == 5 and lines[-1] == 'the cards loaded, but the prices of group 902 were not stored'
    assert store.prices() == {**before, ('9000011', 'foil'): 3, **{(str(item['productId']), 'normal'): None for item in ours}}
    assert run('--accept-missing-prices', '902')[0] == 0
    assert {amount for (pid, _), amount in store.prices().items() if pid != '9000011'} == {None}


def test_a_kept_groups_prices_win_over_another_groups_row_for_the_same_card(source, store, run):  # noqa: F811
    listed = cards(900, 5)
    source.group(900, listed, [price(item['productId'], 'Normal') for item in listed])
    assert run()[0] == 0
    source.publish(NEXT)
    source.group(900, listed, [price(item['productId'], 'Normal', 9 if n == 4 else None) for n, item in enumerate(listed)])
    source.group(901, cards(901, 1), [price(9000005, 'Normal', 9)])
    assert run()[0] == 5
    assert store.prices()['9000005', 'normal'] == 2


def test_missing_prices_can_be_accepted_only_for_a_group_the_load_accepts(source, store, run):  # noqa: F811
    assert run()[0] == 0
    source.answers['/tcgplayer/89/901/products'] = envelope([product(9000011, '001', 999, 'Synthetic Zeta')])
    source.answers['/tcgplayer/89/901/prices'] = envelope([price(9000011, 'Foil', None)])
    code, lines = run('--accept-missing-prices', '901', '--accept-missing-prices', '999')  # and it runs with nothing new published
    assert code == 0 and store.prices() == ONE_DAY
    assert lines[-2:] == [f"group {gid} is held, or TCGCSV doesn't list it, so --accept-missing-prices {gid} changed nothing"
                          for gid in (901, 999)]


UNREADABLE = {'an empty answer': [], 'only refused amounts': [price(9000011, 'Foil', -1)],
              'only a renamed field': [{'productId': 9000011, 'subTypeName': 'Foil', 'market': 3}],
              'only an unknown finish': [price(9000011, 'Holo', 3)],
              'only contradictory amounts': [price(9000011, 'Foil', 3), price(9000011, 'Foil', 4)],
              'refused amounts beside a null': [price(9000011, 'Foil', '3'), price(9000011, 'Normal', None)]}


@pytest.mark.parametrize('case', UNREADABLE)
def test_a_group_with_no_price_that_can_be_read_keeps_what_it_has(source, store, run, case):  # noqa: F811
    assert run()[0] == 0
    source.publish(NEXT)
    source.group(900, cards(900, 2), [price(9000001, 'Normal', 3)])
    source.group(901, cards(901, 1), UNREADABLE[case])
    for argv in ([], ['--accept-missing-prices', '901']):  # nothing accepts it
        code, lines = run(*argv)
        assert code == 5 and lines[-2:] == [
            'group 901 keeps its stored prices: no price in its answer could be read, and 1 are stored',
            'the cards loaded, but the prices of group 901 were not stored']
        assert {key: amount for key, amount in store.prices().items() if amount} == {**ONE_DAY, ('9000001', 'normal'): 3}
        assert store.published() == datetime.fromisoformat(PUBLISHED)


def test_a_null_beside_refused_amounts_empties_nothing(source, store, run):  # noqa: F811
    source.group(901, cards(901, 2), [price(9000011, 'Foil'), price(9000012, 'Foil')])
    assert run()[0] == 0
    before = store.prices()
    source.publish(NEXT)
    source.group(901, cards(901, 2), [price(9000011, 'Foil', '3'), price(9000012, 'Foil', None)])
    assert run()[0] == 5 and store.prices() == before


def test_a_run_of_nothing_but_nulls_empties_nothing_and_offers_no_option(source, store, run):  # noqa: F811
    listed = cards(900, 5)
    source.group(900, listed, [price(item['productId'], 'Normal') for item in listed])
    assert run()[0] == 0
    before = store.prices()
    source.publish(NEXT)
    source.group(900, listed, [price(item['productId'], 'Normal', None) for item in listed])
    source.group(901, cards(901, 1), [price(9000011, 'Foil', None)])
    code, lines = run()
    assert code == 5 and store.prices() == before
    assert not any('--accept-missing-prices' in line for line in lines)  # it could not help


@pytest.mark.parametrize('elsewhere', [['3'], [3, 4]], ids=['refused', 'contradictory'])
def test_a_useless_row_in_another_group_does_not_excuse_an_unreadable_one(source, store, run, elsewhere):  # noqa: F811
    assert run()[0] == 0
    source.publish(NEXT)
    source.group(900, cards(900, 2), [price(9000001, 'Normal', 3), *(price(9000011, 'Foil', amount) for amount in elsewhere)])
    source.group(901, cards(901, 1), [price(9000011, 'Foil', '3')])
    assert run()[0] == 5 and store.prices() == {**ONE_DAY, ('9000001', 'normal'): 3}


def test_null_rows_for_cards_that_no_group_lists_keep_their_prices_without_a_warning(source, store, run):  # noqa: F811
    listed = cards(901, 5)
    source.group(901, listed, [price(item['productId'], 'Foil') for item in listed])
    assert run()[0] == 0
    before = store.prices()
    source.publish(NEXT)
    source.group(901, [], [price(item['productId'], 'Foil', None) for item in listed])
    code, lines = run()
    assert code == 0 and store.prices() == before
    assert told(lines)[1:] == ['group 901 is missing 5 stored prices (products 9000011 Foil, 9000012 Foil, 9000013 Foil, 9000014 Foil, '
                               '9000015 Foil). The answer may be partial, so they are kept and not counted as no longer listed']


def test_a_null_that_another_group_contradicts_is_a_conflict_and_not_a_missing_price(source, store, run):  # noqa: F811
    listed = cards(900, 5)
    source.group(900, listed, [price(item['productId'], 'Normal') for item in listed])
    assert run()[0] == 0
    before = store.prices()
    source.publish(NEXT)
    source.group(900, listed, [price(item['productId'], 'Normal', None) for item in listed])
    source.group(901, cards(901, 1), [price(9000011, 'Foil', 3), *(price(item['productId'], 'Normal', 3) for item in listed)])
    code, lines = run()
    assert code == 0 and lines[-1].startswith('prices refused, because the source gives different ones: 5')
    assert store.prices() == {**before, ('9000011', 'foil'): 3}


def test_a_small_group_whose_prices_are_really_gone_stores_that(source, store, run):  # noqa: F811
    assert run()[0] == 0
    source.publish(NEXT)
    source.group(901, cards(901, 1), [price(9000011, 'Foil', None)])
    assert run()[0] == 0 and store.prices() == {**ONE_DAY, ('9000011', 'foil'): None}


def test_a_group_the_source_emptied_keeps_its_cards_and_prices_without_a_warning(api, source, store, run):  # noqa: F811
    assert run()[0] == 0
    source.publish(NEXT)
    source.group(901, [], [])
    assert run()[0] == 0 and api.shown() == FIRST and store.prices() == ONE_DAY
    assert store.published() == datetime.fromisoformat(NEXT)


def test_a_group_without_prices_is_no_problem_when_nothing_is_stored_or_another_group_has_them(source, store, run):  # noqa: F811
    source.answers['/tcgplayer/89/groups'] = envelope([group(900), group(901), group(902)])
    source.group(902, cards(902, 1), [])  # a new set, before its prices
    assert run()[0] == 0 and store.prices() == ONE_DAY
    source.publish(NEXT)
    source.group(901, [], [])
    source.group(902, cards(902, 1), [price(9000011, 'Foil', 3)])
    assert run()[0] == 0 and store.prices() == {**ONE_DAY, ('9000011', 'foil'): 3}


def renamed(row):
    row['market'] = row.pop('marketPrice')


def contradicted(row):
    return {**row, 'marketPrice': row['marketPrice'] + 1}


def text(row):
    row['marketPrice'] = str(row['marketPrice'])


@pytest.mark.parametrize('stored', [False, True])
@pytest.mark.parametrize('change', [renamed, text, contradicted, None])
def test_a_run_without_one_amount_is_reported_and_writes_nothing(api, source, store, run, change, stored):  # noqa: F811
    """`None` is a source that answers every price request with no rows. The others leave a null beside what they break."""
    before = {}
    if stored:
        assert run()[0] == 0
        before = store.prices()
        source.publish(NEXT)
    for path in ('/tcgplayer/89/900/prices', '/tcgplayer/89/901/prices'):
        rows = source.answers[path]['results']
        added = [row for row in [change(row) for row in rows] if row] if change else []
        rows[:] = [*rows, *added, price(9000002, 'Foil', None)] if change and '900' in path else [*rows, *added] if change else []
    code, lines = run()
    assert code == 5 and lines[-1] == 'the cards loaded, but the prices were not stored: none of them could be read'
    assert change or told(lines) == ['prices: 0 stored, 0 listed with no market price', lines[-1]]
    assert store.prices() == before and api.everything()
    assert store.published() == (datetime.fromisoformat(PUBLISHED) if stored else None)


def sql_failure(store, monkeypatch):
    store.run('ALTER TABLE riftbound_price ADD CONSTRAINT synthetic CHECK (market_price < 3)')
    return lambda: store.run('ALTER TABLE riftbound_price DROP CONSTRAINT synthetic')


def lost_connection(store, monkeypatch):
    real = prices.store

    def fail(conn, *args):
        store.run('SELECT pg_terminate_backend(%s)', conn.info.backend_pid)
        return real(conn, *args)
    monkeypatch.setattr(prices, 'store', fail)
    return lambda: monkeypatch.setattr(prices, 'store', real)


def closed_by_the_summary(store, monkeypatch):
    real = writer.apply_run

    def fail(conn, pulls):
        report = real(conn, pulls)
        conn.close()
        return report
    monkeypatch.setattr(writer, 'apply_run', fail)
    return lambda: monkeypatch.setattr(writer, 'apply_run', real)


def a_bug(store, monkeypatch):
    real = prices.read_amount
    monkeypatch.setattr(prices, 'read_amount', lambda row: {}['synthetic'])
    return lambda: monkeypatch.setattr(prices, 'read_amount', real)


@pytest.mark.parametrize('fail,error', [
    (sql_failure, 'CheckViolation'), (lost_connection, 'AdminShutdown'), (closed_by_the_summary, 'OperationalError'),
    (a_bug, 'KeyError; the traceback names the error')])
def test_a_price_step_that_fails_keeps_the_new_cards_and_the_old_prices_and_is_tried_again(
        api, source, migrated, store, monkeypatch, capsys, fail, error):  # noqa: F811
    assert job.main([]) == 0
    source.next_day()
    source.publish(NEXT)
    source.answers['/tcgplayer/89/900/prices'] = envelope([price(9000001, 'Normal', 2.5), price(9000002, 'Normal', 3)])
    mend = fail(store, monkeypatch)
    capsys.readouterr()
    assert job.main([]) == 5
    out, err = capsys.readouterr()
    assert out.splitlines()[-1] == f'riftbound-catalog: the cards loaded, but the prices were not stored ({error})'
    assert out.splitlines()[-2].startswith('riftbound-catalog: Catalog revision 2 (new)')  # so it printed nothing about prices
    assert 'nothing was changed' not in out and ('Traceback' in err) == (fail is a_bug)
    assert state(migrated)[1] == 2 and ('Synthetic Eta', '901', '002', 'foil') in api.shown()
    assert store.prices() == ONE_DAY and store.published() == datetime.fromisoformat(PUBLISHED)
    mend()
    assert job.main([]) == 0
    assert capsys.readouterr().out.endswith('the source no longer lists them: 1 (products 9000001 Foil)\n')
    assert store.prices() == {**ONE_DAY, ('9000001', 'normal'): Decimal('2.5'), ('9000002', 'normal'): 3, ('9000012', 'foil'): 2}
    assert state(migrated)[1] == 2 and store.published() == datetime.fromisoformat(NEXT)


def unusable(source):  # noqa: F811
    for gid in (900, 901):
        source.answers[f'/tcgplayer/89/{gid}/products'] = envelope([product(9000011, '001', 999, 'Synthetic Zeta')])


@pytest.mark.parametrize('code,spoil', [
    (1, lambda source, patch: patch.setattr(writer, 'apply_run', lambda *_: (_ for _ in ()).throw(psycopg.OperationalError()))),
    (2, lambda source, patch: source.answers.update({'/tcgplayer/89/901/prices': 500})),
    (2, lambda source, patch: unusable(source)),
    (3, lambda source, patch: patch.setattr(writer, 'apply_run', lambda *_: (_ for _ in ()).throw(writer.WriterBusy()))),
    (4, lambda source, patch: source.answers.update({'/tcgplayer/89/901/prices': httpx.InvalidURL('synthetic')}))],
    ids=['database fails', 'download fails', 'no group accepted', 'busy', 'job fails'])
def test_a_run_that_loads_no_cards_leaves_the_prices_alone(source, migrated, store, run, monkeypatch, code, spoil):  # noqa: F811
    assert run()[0] == 0
    loaded = state(migrated)
    source.next_day()
    source.publish(NEXT)
    source.answers['/tcgplayer/89/900/prices'] = envelope([price(9000001, 'Normal', 9)])
    spoil(source, monkeypatch)
    assert run('--force', '--accept-missing-prices', '900')[0] == code
    assert state(migrated) == loaded and store.prices() == ONE_DAY and store.published() == datetime.fromisoformat(PUBLISHED)


def test_a_group_the_catalog_holds_keeps_its_prices_and_a_held_card_gets_one(source, store, run):  # noqa: F811
    source.group(900, [*cards(900, 1), product(9000003, '003', 900, 'Synthetic Held (Mystery Art)')],
                 [price(9000001, 'Normal'), price(9000003, 'Foil', 4)])
    assert run()[0] == 0
    first = {('9000001', 'normal'): 2, ('9000003', 'foil'): 4, ('9000011', 'foil'): 2}
    assert store.prices() == first
    source.publish(NEXT)
    source.group(900, cards(900, 1), [price(9000001, 'Normal', 3)])
    source.group(901, [product(9000011, '001', 999, 'Synthetic Zeta')], [price(9000011, 'Foil', 9)])
    code, lines = run()
    assert code == 0 and 'group 901 held: invalid_id' in lines
    assert store.prices() == {**first, ('9000001', 'normal'): 3} and store.published() == datetime.fromisoformat(NEXT)


def test_a_catalog_loaded_before_prices_existed_gets_them_from_one_ordinary_run(source, migrated, store, run):  # noqa: F811
    assert run()[0] == 0
    loaded = state(migrated)
    store.run('TRUNCATE riftbound_price')
    store.run('UPDATE riftbound_price_state SET source_updated_at=NULL')
    assert run()[0] == 0
    assert store.prices() == ONE_DAY and state(migrated) == loaded
    assert run()[1][0].startswith('no change')


def test_a_metal_card_finds_the_price_its_product_gets_later(source, store, run):  # noqa: F811
    """The source prices a Metal card as Normal or Foil, so its row is found by product and keeps the source's finish."""
    def found():
        return store.run('''SELECT p.source_id,e.descriptor->>'finish',r.finish,r.market_price FROM catalog_edition e
            JOIN catalog_printing p ON p.id=e.printing_id LEFT JOIN riftbound_price r ON r.source_id=p.source_id
            WHERE p.source_id>='9000011' ORDER BY 1,3''')

    listed = [product(9000011 + n, f'{n + 1:03}', 901, f'Synthetic Card {n} (Metal) (Prize Wall)') for n in range(3)]
    source.group(901, listed, [])
    assert run()[0] == 0
    assert found() == [('9000011', 'metal', None, None), ('9000012', 'metal', None, None), ('9000013', 'metal', None, None)]
    source.publish(NEXT)
    source.group(901, listed, [price(9000011, 'Normal', 40), price(9000012, 'Foil', 60.5), price(9000012, 'Normal', 50)])
    assert run()[0] == 0
    assert found() == [('9000011', 'metal', 'normal', 40), ('9000012', 'metal', 'foil', Decimal('60.5')),
                       ('9000012', 'metal', 'normal', 50), ('9000013', 'metal', None, None)]


@pytest.fixture
def switch(migrated, monkeypatch, capsys):  # noqa: F811
    monkeypatch.setenv('RIFTBOUND_DATABASE_URL', migrated)
    spec = importlib.util.spec_from_file_location('riftbound_prices', ROOT / 'scripts/riftbound_prices.py')
    script = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(script)

    def run(*argv):
        capsys.readouterr()
        assert script.main(list(argv)) == 0
        return capsys.readouterr().out.splitlines()
    return run


def test_the_switch_reports_what_is_stored_and_a_load_never_turns_prices_on(source, store, run, switch):  # noqa: F811
    assert switch() == ['on', '0 prices stored, 0 with an amount']
    source.answers['/tcgplayer/89/901/prices'] = envelope([price(9000011, 'Foil', None)])
    assert run()[0] == 0
    stored = ['4 prices stored, 3 with an amount', 'newest published 2026-01-01T20:05:45Z']
    assert switch() == ['on', *stored]
    assert switch('off') == ['off', *stored]
    assert run('--force')[0] == 0 and switch() == ['off', *stored]
    store.run('DELETE FROM riftbound_price_state')  # no row means off
    assert switch() == ['off', *stored]
    assert run()[0] == 0 and store.published() == datetime.fromisoformat(PUBLISHED)
    assert switch() == ['off', *stored] and run()[1][0].startswith('no change')
    assert switch('on') == ['on', *stored]
    store.run('DELETE FROM riftbound_price_state')
    assert switch('on') == ['on', *stored]
