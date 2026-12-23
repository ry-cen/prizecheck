"""Slice 2 of the Riftbound Standard check (#959) on a loaded Catalog: which cards are held now, the facts the check reads for
each Card Identity, and the audit. Cards and rules are made up, except where the audit's script reads the committed ones.
"""
import subprocess
import sys
from dataclasses import replace
from datetime import date
from uuid import uuid4

import pytest

from app.games.riftbound.catalog import writer
from app.games.riftbound.catalog.review import held_now
from app.games.riftbound.formats import audit
from app.games.riftbound.formats.catalog_facts import read_card_facts
from app.games.riftbound.formats.format_evaluator import CardFacts, DeckLine, PrintingNumber, evaluate_format, set_legality
from app.games.riftbound.formats.format_rules import format_rules
from app.games.riftbound.formats.reviewed_facts import ReviewedCard, reviewed_facts
from riftbound_format_rules_sample import RULES
from test_core_baseline import admin, databases  # noqa: F401
from test_riftbound_catalog_plan import product, pull
from test_riftbound_catalog_writer import conn, one, rows, url  # noqa: F401
from test_riftbound_migrate import ROOT, data

RADIANCE, ORIGINS = 24819, 24344
TEEMO = {'Card Type': 'Champion Unit', 'Domain': 'Mind', 'Tag': 'Teemo;Yordle'}


def load(conn, *cards, gid=RADIANCE):  # noqa: F811
    """Load one set from (product id, name, number, fields)."""
    conn.commit()  # ends the transaction a read above opened
    writer.apply_run(conn, [pull([product(pid, number, gid=gid, name=name, **fields) for pid, name, number, fields in cards], gid=gid)])


def printing(conn, source_id):  # noqa: F811
    return one(conn, 'SELECT id FROM catalog_printing WHERE source_id=%s', (str(source_id),))['id']


def test_a_printing_is_held_only_while_a_load_holds_it(conn):  # noqa: F811
    load(conn, (1, 'Synthetic One', '001/167', {}), (2, 'Synthetic Two', '002/167', {}))
    one_, two = printing(conn, 1), printing(conn, 2)
    assert held_now(conn, [one_, two, uuid4()]) == set()
    load(conn, (1, 'Synthetic One', '001/167', {'Domain': 'Mind'}), (2, 'Synthetic Two', '002/167', {}))
    assert held_now(conn, [one_, two]) == {one_}
    assert held_now(conn, [two]) == held_now(conn, []) == set()
    load(conn, (1, 'Synthetic One', '001/167', {}), (2, 'Synthetic Two', '002/167', {}))
    # The load accepts it again, and the review it raised stays pending.
    assert held_now(conn, [one_, two]) == set()
    assert rows(conn, "SELECT 1 FROM catalog_review WHERE printing_id=%s AND status='pending'", (one_,))


def test_labelled_versions_count_with_the_plain_card_and_have_its_facts(conn):  # noqa: F811
    load(conn, (1, 'Teemo, Scout', '010/167', TEEMO), (2, 'Teemo, Scout (Overnumbered)', '170/167', TEEMO))
    load(conn, (3, 'Teemo, Scout (Metal) (Prize Wall)', 'SP1/005', TEEMO), gid=24832)
    cards = read_card_facts(conn, reviewed={})
    assert cards == {'teemo, scout': CardFacts(
        'Teemo, Scout', frozenset({'Champion Unit'}), frozenset({'Mind'}), frozenset({'Teemo', 'Yordle'}), False,
        (PrintingNumber('24819', '010/167'), PrintingNumber('24819', '170/167'), PrintingNumber('24832', 'SP1/005')))}
    lines = [DeckLine(printing(conn, source_id), 2, 'teemo, scout', False) for source_id in (1, 2, 3)]
    reasons = {issue.reason for issue in evaluate_format(lines, cards, RULES, date(2026, 12, 22)).issues}
    assert 'More than 3 copies of Teemo, Scout (6)' in reasons
    assert not any('yet' in reason for reason in reasons)


def test_a_fact_comes_from_the_printings_that_record_it_when_they_agree(conn):  # noqa: F811
    load(conn, (1, 'Synthetic One', '001/167', {'Domain': 'Mind', 'Tag': 'Jinx'}))
    load(conn, (2, 'Synthetic One', '001/298', {'Domain': 'Mind', 'Tag': 'Jinx'}), gid=ORIGINS)

    def reads(changes):
        with conn.transaction(force_rollback=True):
            conn.execute(f'UPDATE riftbound_card_facts SET {changes} WHERE printing_id=%s', (printing_id,))
            card = read_card_facts(conn, ['synthetic one'], {})['synthetic one']
            return card.card_types, card.domains, card.tags, card.unique

    printing_id = printing(conn, 2)
    unit, mind, jinx = frozenset({'Unit'}), frozenset({'Mind'}), frozenset({'Jinx'})
    assert reads('energy_cost=1') == (unit, mind, jinx, False)
    assert reads("card_types='{}',domains='{}',domains_recorded=false,tags=NULL,is_unique=NULL") == (unit, mind, jinx, False)
    assert reads("card_types='{Spell}',domains='{Fury}',tags='{Vi}',is_unique=true") == (None, None, None, None)
    assert reads("domains='{}'") == (unit, None, jinx, False)  # no Domain, recorded, disagrees with Mind
    assert reads('domains_recorded=NULL') == (unit, mind, jinx, False)


def test_a_domain_of_none_is_no_domain_and_a_missing_one_is_unknown(conn):  # noqa: F811
    load(conn, (1, 'Synthetic None', '001/167', {'Domain': 'None'}), (2, 'Synthetic Missing', '002/167', {}))
    cards = read_card_facts(conn, reviewed={})
    assert cards['synthetic none'].domains == frozenset() and cards['synthetic missing'].domains is None


def test_a_held_printing_gives_no_fact_and_no_number(conn):  # noqa: F811
    load(conn, (1, 'Synthetic One', '001/167', {'Domain': 'Mind'}))
    load(conn, (2, 'Synthetic One', '001/298', {'Domain': 'Mind'}), gid=ORIGINS)
    load(conn, (1, 'Synthetic One', '001/167', {'Domain': 'Fury'}))
    assert held_now(conn, [printing(conn, 1)])
    both = (PrintingNumber('24344', '001/298'), PrintingNumber('24819', None))
    assert read_card_facts(conn, reviewed={})['synthetic one'] == CardFacts(
        'Synthetic One', frozenset({'Unit'}), frozenset({'Mind'}), None, False, both)
    load(conn, (2, 'Synthetic One', '001/298', {'Domain': 'Fury'}), gid=ORIGINS)
    assert read_card_facts(conn, reviewed={})['synthetic one'] == CardFacts(
        'Synthetic One', None, None, None, None, (PrintingNumber('24344', None), PrintingNumber('24819', None)))


def test_a_row_no_loader_vouches_for_gives_no_card_type(conn):  # noqa: F811
    load(conn, (1, 'Synthetic One', '001/167', TEEMO))
    with conn.transaction():  # as 007_card_facts.sql fills it, and as 010_format_facts.sql leaves an unaccepted record
        conn.execute("UPDATE riftbound_card_facts SET card_types='{Unit}',domains_recorded=NULL,tags=NULL,is_unique=NULL")
    card = read_card_facts(conn, reviewed={})['synthetic one']
    assert (card.card_types, card.domains, card.tags, card.unique) == (None, None, None, None)


def test_a_domain_the_rules_do_not_have_is_unknown(conn):  # noqa: F811
    load(conn, (1, 'Synthetic One', '001/167', {'Domain': 'Colorless'}))
    assert read_card_facts(conn, reviewed={})['synthetic one'].domains is None


def test_a_version_held_out_of_the_catalog_keeps_a_rotated_card_unknown(conn):  # noqa: F811
    load(conn, (1, 'Synthetic One', '001/298', {'Domain': 'Mind'}), gid=ORIGINS)
    load(conn, (2, 'Synthetic One', '001/167', {'Domain': 'Fury'}))
    card = read_card_facts(conn, reviewed={})['synthetic one']
    assert card.printings == (PrintingNumber('24344', '001/298'), PrintingNumber('24819', None))
    assert card.domains == frozenset({'Mind'})
    rotated = replace(RULES, sets={**RULES.sets, '24344': replace(RULES.sets['24344'], rotates_on=date(2028, 1, 14))})
    assert set_legality(card, rotated, date(2028, 1, 14)) == 'unknown'


def test_reviewed_facts_come_before_the_catalogs(conn):  # noqa: F811
    load(conn, (1, 'Synthetic One', '001/167', {'Domain': 'Mind', 'Tag': 'Jinx'}))
    entry = ReviewedCard('synthetic one', 'https://example.com', {'domains': frozenset({'Fury'})}, {'tags': frozenset({'Vi'})},
                         date(2026, 12, 22))
    card = read_card_facts(conn, ['synthetic one', 'synthetic two'], {'synthetic one': entry, 'synthetic two': entry})
    assert card == {'synthetic one': CardFacts('Synthetic One', frozenset({'Unit'}), frozenset({'Fury'}), None, False,
                                               (PrintingNumber('24819', '001/167'),))}


def run_audit(url):  # noqa: F811
    return subprocess.run([sys.executable, str(ROOT / 'scripts/riftbound_format_audit.py')], capture_output=True, text=True,
                          env={'RIFTBOUND_DATABASE_URL': url, 'DATABASE_URL': 'must-not-be-read'})


def test_the_audit_lists_what_the_check_cannot_match_and_writes_nothing(conn, url, monkeypatch, capsys):  # noqa: F811
    assert (run_audit(url).returncode, run_audit(url).stdout) == (audit.EMPTY, 'The Catalog has no cards\n')
    facts = {'Domain': 'Fury', 'Tag': 'Jinx'}
    load(conn, (1, 'Scrapheap', '001/167', {'Card Type': 'Gear', 'Domain': 'Fury'}),
         (2, 'Synthetic Legend', '002/167', {'Card Type': 'Legend', 'Domain': 'Fury'}),
         (3, 'Synthetic Champion', '003/167', {**facts, 'Card Type': 'Champion Unit', 'Tag': None}),
         (4, 'Synthetic Unit', '004/167', {'Description': None}),
         (5, 'Synthetic Rune', 'R04a', {'Card Type': 'Rune', 'Domain': 'Fury', 'Description': None}),
         (6, 'Synthetic Held', '006/167', facts), (7, "Doran's Blade", '007/167', {'Card Type': 'Gear'}),
         (8, 'Synthetic Whole', '008/167', facts))
    load(conn, (9, 'Synthetic Promo', '001/010', facts), gid=24832)
    load(conn, (6, 'Synthetic Held', '006/167', {**facts, 'Domain': 'Mind'}),
         (1, 'Scrapheap', '001/167', {'Card Type': 'Gear', 'Domain': 'Fury'}))
    before = data(url)
    done = run_audit(url)
    assert done.returncode == audit.UNMATCHED, done.stdout + done.stderr
    assert data(url) == before
    # The committed rules and facts change, so only their revision, and that both files are read, is checked here.
    assert done.stdout.startswith(f"Standard, revision {format_rules('standard').revision}: ")
    uncatalogued = reviewed_facts().keys() - {"doran's blade", 'scrapheap'}
    assert f"Cards with reviewed facts that aren't in the Catalog: {len(uncatalogued)}\n" in done.stdout

    reviewed = {key: ReviewedCard(key, 'https://example.com', {'domains': frozenset({'Fury'})}, {}, date(2026, 12, 22))
                for key in ("doran's blade", 'serrated dirk')}
    monkeypatch.setenv('RIFTBOUND_DATABASE_URL', url)
    monkeypatch.setattr(audit, 'format_rules', {'standard': RULES}.__getitem__)
    monkeypatch.setattr(audit, 'reviewed_facts', lambda: reviewed)
    assert audit.main() == audit.UNMATCHED
    assert data(url) == before
    out = capsys.readouterr().out
    assert 'Names in the rules with no card in the Catalog: 3\n' in out  # Neeko too, and not Scrapheap
    assert '  Dreaming Tree (the dreaming tree)\n' in out and 'scrapheap' not in out
    assert "  Neeko, Blending In (neeko, blending in), which isn't a ban: it allows extra Legends\n" in out
    assert '  serrated dirk\n' in out and "  doran's blade\n" not in out
    assert "Sets in the rules that the Catalog doesn't have: 1\n  Origins (24344)\n" in out
    assert "Sets in the Catalog that the rules don't list: 1\n  Synthetic Set 24832 (24832)\n" in out
    assert 'Cards held for review in every version: 1\n  Synthetic Held\n' in out
    assert out.endswith('''Cards missing a fact the check needs: 5
  Synthetic Champion: champion tag
  Synthetic Legend: champion tag
  Synthetic Promo: a normal number in a set the rules list
  Synthetic Rune: a normal number in a set the rules list
  Synthetic Unit: Domain, whether it is Unique
''')  # not Doran's Blade: the source has no Domain for it, and the owner's reviewed fact does


def test_the_audit_says_which_missing_facts_wait_for_the_owner(conn):  # noqa: F811
    load(conn, (1, 'Synthetic One', '001/167', {'Domain': 'Mind'}))
    entry = ReviewedCard('synthetic one', 'https://example.com', {}, {'domains': frozenset({'Fury'})}, None)
    lines, _ = audit.audit(conn, RULES, {'synthetic one': entry})
    assert lines[-2:] == ['Cards missing a fact the check needs: 1', "  Synthetic One: Domain (waiting for the owner's review)"]


def test_the_audit_reports_a_database_it_cannot_read(monkeypatch, capsys):
    monkeypatch.delenv('RIFTBOUND_DATABASE_URL', raising=False)
    assert audit.main() == audit.UNREACHABLE
    monkeypatch.setenv('RIFTBOUND_DATABASE_URL', 'postgresql://nobody@127.0.0.1:1/none')
    assert audit.main() == audit.UNREACHABLE
    assert capsys.readouterr().out == ('RIFTBOUND_DATABASE_URL is not set\n'
                                       'The database is unreachable or failed (OperationalError)\n')
