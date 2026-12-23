"""A card's facts: the Python rule, what a load stores, and the backfills in SQL.

CASES has the facts a collector filters by (#883), DETAIL_CASES the ones only the card popup shows (#947) and FORMAT_CASES
the ones only a Format check reads (#959).
"""
from dataclasses import astuple

import psycopg
import pytest

from app.games.riftbound.catalog import plan, review, writer
from app.games.riftbound.catalog.normalize import facts_of, normalise_group
from test_core_baseline import admin, databases  # noqa: F401
from test_riftbound_catalog_plan import previous, product, pull, run
from test_riftbound_catalog_writer import conn, one, rows, url  # noqa: F401
from test_riftbound_migrate import ROOT

SPACES = ''.join(filter(str.isspace, map(chr, range(0x110000))))
CASES = {
    'one value each': ({'Domain': 'Fury', 'Energy Cost': '5', 'Power Cost': '2'}, (('Unit',), ('Fury',), 5, 2)),
    'several values': ({'Card Type': 'Unit;Gear', 'Domain': 'Mind;Calm', 'Energy Cost': '12'}, (('Gear', 'Unit'), ('Calm', 'Mind'), 12, 0)),
    'repeated values': ({'Card Type': 'Unit;Unit', 'Domain': 'Mind;Mind'}, (('Unit',), ('Mind',), None, None)),
    'code point order': ({'Domain': 'body;Order;Écho;Body'}, (('Unit',), ('Body', 'Order', 'body', 'Écho'), None, None)),
    'another delimiter': ({'Domain': 'Fury, Mind'}, (('Unit',), ('Fury, Mind',), None, None)),
    'None is no value': ({'Domain': 'None', 'Energy Cost': 'None', 'Power Cost': 'None'}, (('Unit',), (), None, None)),
    'None power on a costed card': ({'Energy Cost': '4', 'Power Cost': 'None'}, (('Unit',), (), 4, 0)),
    'blank power on a costed card': ({'Energy Cost': '4', 'Power Cost': '  '}, (('Unit',), (), 4, 0)),
    'free card': ({'Card Type': 'Spell', 'Energy Cost': '0'}, (('Spell',), (), 0, 0)),
    'power without energy': ({'Power Cost': '1'}, (('Unit',), (), None, 1)),
    'padded cost': ({'Energy Cost': ' 3\t', 'Power Cost': '01'}, (('Unit',), (), 3, 1)),
    'cost with a letter v': ({'Energy Cost': '3v', 'Power Cost': '\x0b2'}, (('Unit',), (), None, 2)),
    'no-break space': ({'Energy Cost': '3\u00a0', 'Power Cost': '\u00a0'}, (('Unit',), (), 3, 0)),
    'every space': ({'Energy Cost': f'{SPACES}3{SPACES}', 'Power Cost': f'{SPACES}2{SPACES}'}, (('Unit',), (), 3, 2)),
    'zero-width space': ({'Energy Cost': '3\u200b', 'Power Cost': '1'}, (('Unit',), (), None, 1)),
    'text costs': ({'Energy Cost': 'X', 'Power Cost': '2.5'}, (('Unit',), (), None, None)),
    'text energy, no power': ({'Energy Cost': 'X'}, (('Unit',), (), None, None)),
    'text power on a costed card': ({'Energy Cost': '3', 'Power Cost': '-1'}, (('Unit',), (), 3, None)),
    'cost over two digits': ({'Energy Cost': '100000', 'Power Cost': '٣'}, (('Unit',), (), None, None)),
    'rune with zeros': ({'Card Type': 'Rune', 'Energy Cost': '0', 'Power Cost': '0'}, (('Rune',), (), None, None)),
    'battlefield without costs': ({'Card Type': 'Battlefield'}, (('Battlefield',), (), None, None)),
    'legend with an energy cost': ({'Card Type': 'Legend', 'Energy Cost': '3'}, (('Legend',), (), 3, None)),
    'legend with a power cost': ({'Card Type': 'Legend', 'Energy Cost': '0', 'Power Cost': '2'}, (('Legend',), (), None, 2)),
    'legend that is also a unit': ({'Card Type': 'Legend;Unit', 'Energy Cost': '0'}, (('Legend', 'Unit'), (), 0, 0)),
}
RULES = 'Synthetic rules.'  # what `product` gives a card that names no Description
# Might, rarity and rules text (#947), which the cases above leave out.
DETAIL_CASES = {
    'every detail': ({'Might': '4', 'Rarity': 'Epic', 'Description': '[TANK]<br>Draw 1.'}, (4, 'Epic', '[TANK]<br>Draw 1.')),
    'no detail': ({}, (None, None, RULES)),
    'None is no detail': ({'Might': 'None', 'Rarity': 'None'}, (None, None, RULES)),
    'blank details': ({'Might': ' ', 'Rarity': '\u00a0', 'Description': SPACES}, (None, None, None)),
    'an empty description': ({'Description': ''}, (None, None, None)),
    'padded details': ({'Might': ' 12\t', 'Rarity': f'{SPACES}Rare{SPACES}', 'Description': ' Draw 1.\r\n'}, (12, 'Rare', ' Draw 1.\r\n')),
    'text might': ({'Might': '+1'}, (None, None, RULES)),
    'a unit without might': ({'Card Type': 'Champion Unit', 'Might': '0'}, (0, None, RULES)),
    'a spell with a zero': ({'Card Type': 'Spell', 'Might': '0'}, (None, None, RULES)),
    'a legend with a zero': ({'Card Type': 'Legend', 'Might': '0'}, (None, None, RULES)),
    'a gear that gives might': ({'Card Type': 'Gear', 'Might': '2'}, (2, None, RULES)),
}
NO_TEXT = {'Description': None}
FORMAT_CASES = {  # (domains, domains_recorded, tags, is_unique)
    'nothing recorded': ({**NO_TEXT}, ((), False, None, None)),
    'blank fields': ({'Domain': ' ', 'Tag': '\u00a0', 'Description': ' \r\n'}, ((), False, None, None)),
    'None is no Domain and no tag': ({'Domain': 'None', 'Tag': ' None\n'}, ((), True, (), False)),
    'values': ({'Domain': 'Mind;Calm', 'Tag': 'Jinx;Zaun'}, (('Calm', 'Mind'), True, ('Jinx', 'Zaun'), False)),
    'repeated tag': ({'Domain': 'Body', 'Tag': 'Sett;Sett'}, (('Body',), True, ('Sett',), False)),
    'only separators': ({'Domain': ';', 'Tag': '; ;'}, ((), False, None, False)),
    'unknown separator': ({'Domain': 'Fury, Mind', 'Tag': 'Jinx/Zaun'}, (('Fury, Mind',), False, None, False)),
    'line break at the end': ({'Domain': 'Fury\n', 'Tag': 'Jinx\t'}, (('Fury\n',), False, None, False)),
    'Unique': ({'Description': '[UNIQUE] <em>(Your deck can have only 1 card with this name.)</em>'}, ((), False, None, True)),
    'Unique in another case': ({'Description': 'Equip.<br>[Unique]'}, ((), False, None, True)),
    'Unique without brackets': ({'Description': 'UNIQUE (Your deck can have only 1 card with this name.)'}, ((), False, None, None)),
}
COLUMNS = 'card_types,domains,energy_cost,power_cost,domains_recorded,tags,is_unique'
FACTS = f'SELECT {COLUMNS} FROM riftbound_card_facts'
STORED = f'''SELECT p.source_id,{COLUMNS}
    FROM riftbound_card_facts f JOIN catalog_printing p ON p.id=f.printing_id ORDER BY p.source_id'''


HELD = 'SELECT p.source_id FROM riftbound_held_card h JOIN catalog_printing p ON p.id=h.printing_id'


@pytest.mark.parametrize('fields,expected', CASES.values(), ids=CASES)
def test_facts_of(fields, expected):
    [printing] = normalise_group([product(**fields)]).printings
    facts = astuple(facts_of(printing))
    assert facts[:4] == expected and facts[4:7] == (None, None, RULES)


@pytest.mark.parametrize('fields,expected', DETAIL_CASES.values(), ids=DETAIL_CASES)
def test_details_of(fields, expected):
    [printing] = normalise_group([product(**fields)]).printings
    facts = facts_of(printing)
    assert (facts.might, facts.rarity, facts.rules_source) == expected


@pytest.mark.parametrize('fields,expected', FORMAT_CASES.values(), ids=FORMAT_CASES)
def test_facts_of_for_a_format_check(fields, expected):
    [printing] = normalise_group([product(**fields)]).printings
    facts = facts_of(printing)
    assert (facts.domains, facts.domains_recorded, facts.tags, facts.is_unique) == expected


def test_a_plan_has_facts_only_for_the_rows_it_writes():
    first = run(pull([product(), product(9000002, '002')]))
    assert first.facts.keys() == {'9000001', '9000002'}
    held = pull([product(**{'Energy Cost': '9'}), product(9000003, '003')])
    assert plan.plan_run(previous(first), [held]).facts.keys() == {'9000003'}


def backfill(conn):  # noqa: F811
    with conn.transaction():
        conn.execute('TRUNCATE riftbound_card_facts')
        for name in ('007_card_facts.sql', '010_format_facts.sql'):
            sql = (ROOT / 'migrations/riftbound' / name).read_text()
            conn.execute(sql[sql.index('WITH record'):])


def test_the_backfill_stores_what_the_loader_stores(conn):  # noqa: F811
    products = [product(9000100 + n, f'{n:03d}', name=f'Synthetic {name}', **fields)
                for n, (name, (fields, _)) in enumerate([*CASES.items(), *FORMAT_CASES.items()])]
    writer.apply_run(conn, [pull(products), pull([product(9000300, '001', gid=901, **{'Energy Cost': '7'})], gid=901)])
    # Group 901 now lists a product accepted in group 900, as another type: the card stays 900's, and so do its facts.
    moved = {**product(9000100, '002', gid=901, name='Synthetic Moved', **{'Card Type': 'Spell'})}
    writer.apply_run(conn, [pull([moved, product(9000300, '001', gid=901, **{'Energy Cost': '7'})], gid=901)])
    loaded = rows(conn, STORED)
    stored = {row['source_id']: tuple(row.values())[1:] for row in loaded}
    assert {sid: facts[:4] for sid, facts in stored.items() if int(sid) < 9000100 + len(CASES) or sid == '9000300'} == {
        **{str(9000100 + n): (list(types), list(domains), energy, power)
           for n, (_, (types, domains, energy, power)) in enumerate(CASES.values())},
        '9000300': (['Unit'], [], 7, 0)}
    assert [(tuple(domains), recorded, None if tags is None else tuple(tags), unique)
            for _, domains, _, _, recorded, tags, unique in
            (stored[str(9000100 + len(CASES) + n)] for n in range(len(FORMAT_CASES)))] == [case for _, case in FORMAT_CASES.values()]
    backfill(conn)
    assert [row['source_id'] for row in rows(conn, HELD)] == ['9000100']  # by its other listing, so its Format facts wait
    loaded[0].update(domains_recorded=None, tags=None, is_unique=None)
    assert rows(conn, STORED) == loaded


DETAILS = '''SELECT p.source_id,f.might,f.rarity,f.rules_source
    FROM riftbound_card_facts f JOIN catalog_printing p ON p.id=f.printing_id ORDER BY p.source_id'''


def backfill_details(conn):  # noqa: F811
    sql = (ROOT / 'migrations/riftbound/011_card_details.sql').read_text()
    with conn.transaction():
        conn.execute('UPDATE riftbound_card_facts SET might=NULL,rarity=NULL,rules_source=NULL')
        conn.execute(sql[sql.index('WITH record'):])


def test_the_details_backfill_stores_what_the_loader_stores(conn):  # noqa: F811
    writer.apply_run(conn, [pull([product(9000100 + n, f'{n:03d}', name=f'Synthetic {name}', **fields)
                                  for n, (name, (fields, _)) in enumerate(DETAIL_CASES.items())])])
    loaded = rows(conn, DETAILS)
    assert [tuple(row.values()) for row in loaded] == [
        (str(9000100 + n), *expected) for n, (_, expected) in enumerate(DETAIL_CASES.values())]
    backfill_details(conn)
    assert rows(conn, DETAILS) == loaded


def test_the_details_backfill_leaves_out_a_card_whose_newer_record_is_held(conn):  # noqa: F811
    cards = [product(Might='4', Rarity='Epic'), product(9000002, '002', Might='2')]
    writer.apply_run(conn, [pull(cards)])
    writer.apply_run(conn, [pull([{**product(Might='9', Rarity='Epic')}, cards[1]])])
    assert [row['might'] for row in rows(conn, DETAILS)] == [4, 2]  # the held change is not what the card says
    backfill_details(conn)
    assert [(row['might'], row['rarity']) for row in rows(conn, DETAILS)] == [(None, None), (2, None)]


def test_the_details_backfill_leaves_out_a_card_the_owner_rejected(conn):  # noqa: F811
    writer.apply_run(conn, [pull([product(Might='4')])])
    writer.apply_run(conn, [pull([product(Might='9')])])
    with conn.transaction():
        conn.execute('DELETE FROM catalog_review')  # a card held only because it changed after a rejection has no review
    backfill_details(conn)
    assert rows(conn, DETAILS)[0]['might'] == 9  # so only the decision says the stored record isn't the accepted one
    with conn.transaction():
        conn.execute("""INSERT INTO riftbound_card_decision(source_id,group_id,decision,card_sha256,reasons,card,note)
            SELECT source_id,900,'reject',repeat('a',64),'{held}','{}','not this card' FROM catalog_printing""")
    backfill_details(conn)
    assert rows(conn, DETAILS)[0]['might'] is None


def test_an_unchanged_reload_repairs_missing_and_wrong_facts(conn):  # noqa: F811
    cards = pull([product(**{'Energy Cost': '5'}), product(9000002, '002', Domain='Calm')])
    writer.apply_run(conn, [cards])
    stored = rows(conn, STORED)
    with conn.transaction():
        conn.execute("DELETE FROM riftbound_card_facts WHERE energy_cost=5")
        conn.execute("UPDATE riftbound_card_facts SET domains='{Wrong}',power_cost=9,domains_recorded=NULL,tags='{Wrong}',is_unique=true")
    assert not writer.apply_run(conn, [cards]).promoted
    assert rows(conn, STORED) == stored


@pytest.mark.parametrize('case', ['held', 'missing', 'group held'])
def test_a_card_a_load_does_not_accept_keeps_its_facts(conn, case):  # noqa: F811
    writer.apply_run(conn, [pull([product(**{'Energy Cost': '5'})])])
    second = {'held': [product(**{'Energy Cost': '6'})], 'missing': [], 'group held': [product(**{'Energy Cost': '6'})]}[case]
    writer.apply_run(conn, [pull(second, quality='suspicious' if case == 'group held' else 'acceptable')])
    assert one(conn, FACTS) == {'card_types': ['Unit'], 'domains': [], 'energy_cost': 5, 'power_cost': 0,
                                'domains_recorded': False, 'tags': None, 'is_unique': False}


@pytest.mark.parametrize('then', ['held', 'held before 009', 'rejected', 'delisted'])
def test_the_backfill_leaves_a_card_unknown_when_its_record_was_not_accepted(conn, then):  # noqa: F811
    other = product(9000002, '002', Domain='Calm')
    changed = [pull([product(Domain='None', Description='[UNIQUE]'), other])]
    writer.apply_run(conn, [pull([product(), other])])
    writer.apply_run(conn, changed)
    sha = one(conn, 'SELECT card_sha256 FROM riftbound_held_card')['card_sha256']
    if then == 'held before 009':
        with conn.transaction():
            conn.execute('TRUNCATE riftbound_held_card')
    if then == 'rejected':
        review.decide(conn, '9000001', sha, 'reject', 'Synthetic')
        writer.apply_run(conn, changed)
    if then == 'delisted':
        writer.apply_run(conn, [pull([other])])
    assert bool(rows(conn, HELD)) == (then == 'held')
    backfill(conn)
    assert [(row['source_id'], row['domains_recorded'], row['is_unique']) for row in rows(conn, STORED)] == [
        ('9000001', None, None), ('9000002', True, False)]


def test_the_backfill_leaves_a_card_that_changed_after_a_rejection_unknown(conn):  # noqa: F811
    # Held at first for sharing a Number, so nothing holds the changed card but the rejection, and no review row names it.
    first, twin, other = product(), product(9000002, '001'), product(9000003, '003')
    writer.apply_run(conn, [pull([first, twin, other])])
    sha = one(conn, "SELECT card_sha256 FROM riftbound_held_card WHERE source_id='9000001'")['card_sha256']
    review.decide(conn, '9000001', sha, 'accept', 'Synthetic')
    writer.apply_run(conn, [pull([first, twin, other])])
    review.decide(conn, '9000001', sha, 'reject', 'Synthetic')
    writer.apply_run(conn, [pull([product(Domain='None'), other])])
    assert one(conn, 'SELECT reasons FROM riftbound_held_card')['reasons'] == ['changed_after_rejection']
    backfill(conn)
    assert [(row['source_id'], row['domains_recorded']) for row in rows(conn, STORED)] == [
        ('9000001', None), ('9000003', False)]


def test_a_field_the_source_gives_twice_is_not_known(conn):  # noqa: F811
    twice = product(Domain='Fury', Tag='Jinx')
    twice['extendedData'] += [{'name': name, 'value': value} for name, value in
                              (('Domain', 'Calm'), ('Tag', 'Vi'), ('Description', 'Other rules.'))]
    writer.apply_run(conn, [pull([twice, product(9000002, '002')])])
    review.decide(conn, '9000001', one(conn, 'SELECT card_sha256 FROM riftbound_held_card')['card_sha256'], 'accept', 'Synthetic')
    writer.apply_run(conn, [pull([twice, product(9000002, '002')])])
    loaded = rows(conn, STORED)
    assert [loaded[0][column] for column in ('source_id', 'domains_recorded', 'tags', 'is_unique')] == ['9000001', False, None, None]
    backfill(conn)
    assert rows(conn, STORED) == loaded


def test_the_previous_release_writes_facts_with_the_new_columns_in_place(conn):  # noqa: F811
    writer.apply_run(conn, [pull([product(Domain='Fury', Tag='Jinx')])])
    # The statement writer.apply_run ran before #947 and #959.
    earlier = '''INSERT INTO riftbound_card_facts(printing_id,card_types,domains,energy_cost,power_cost)
        VALUES (%s,%s,%s,%s,%s) ON CONFLICT (printing_id) DO UPDATE SET card_types=excluded.card_types,
        domains=excluded.domains,energy_cost=excluded.energy_cost,power_cost=excluded.power_cost'''
    printing = one(conn, 'SELECT id FROM catalog_printing')['id']
    with conn.transaction():
        conn.execute(earlier, (printing, ['Spell'], ['Mind'], 1, 0))
        assert conn.execute(FACTS).fetchone()['card_types'] == ['Spell']
        conn.execute('TRUNCATE riftbound_card_facts')
        conn.execute(earlier, (printing, ['Unit'], [], 1, 0))
    assert one(conn, FACTS) == {'card_types': ['Unit'], 'domains': [], 'energy_cost': 1, 'power_cost': 0,
                                'domains_recorded': None, 'tags': None, 'is_unique': None}


def test_a_failed_load_stores_no_facts(conn, monkeypatch):  # noqa: F811
    monkeypatch.setattr(plan, 'snapshot_to_json', lambda snapshot: 1 / 0)
    with pytest.raises(ZeroDivisionError):
        writer.apply_run(conn, [pull()])
    assert rows(conn, FACTS) == []


def test_a_stored_cost_is_never_negative(conn):  # noqa: F811
    writer.apply_run(conn, [pull()])
    for column in ('energy_cost', 'power_cost'):
        with pytest.raises(psycopg.errors.CheckViolation), conn.transaction():
            conn.execute(f'UPDATE riftbound_card_facts SET {column}=-1')
