"""The Riftbound Format check route (#959, slice 4): what a collector is told about a Deck, that the answer belongs to one Deck
List revision and gives nothing away, and that it never stops a change. The Catalog is loaded by the real writer. Cards and
rules are made up, except in the test of the committed rules.
"""
import json
from datetime import datetime, timedelta, timezone
from typing import NamedTuple
from uuid import uuid4

import psycopg
import pytest
from fastapi.testclient import TestClient
from psycopg.rows import dict_row

from app.games.riftbound.formats import catalog_facts, deck_format_checks
from app.games.riftbound.formats.format_rules import format_rules
from app.games.riftbound.formats.reviewed_facts import ReviewedCard
from riftbound_counts import counter, restore_counter
from riftbound_format_rules_sample import RULES
from test_riftbound_catalog_read_api import RB_SECRET, entry  # noqa: F401
from test_riftbound_catalog_track import admin, databases, fresh  # noqa: F401
from test_riftbound_decklist import import_deck
from test_riftbound_decks import change, create
from test_riftbound_format_catalog import ORIGINS, RADIANCE, load
from test_riftbound_inventory_writes import Game, add, call, commit, ok, refused, select, tree

UNITS = [f'Synthetic Unit {n:02d}' for n in range(1, 15)]
CARDS = {
    'Synthetic Legend': {'Card Type': 'Legend', 'Domain': 'Fury;Chaos', 'Tag': 'Jinx'},
    'Synthetic Second Legend': {'Card Type': 'Legend', 'Domain': 'Fury;Order', 'Tag': 'Vi'},
    'Synthetic Champion': {'Card Type': 'Champion Unit', 'Domain': 'Fury', 'Tag': 'Jinx;Zaun'},
    'Synthetic Second Champion': {'Card Type': 'Champion Unit', 'Domain': 'Fury', 'Tag': 'Vi;Zaun'},
    'Neeko, Blending In': {'Card Type': 'Champion Unit', 'Domain': 'None', 'Tag': 'Neeko;Ixtal'},
    'Called Shot': {'Card Type': 'Spell', 'Domain': 'Fury'},  # banned
    'Synthetic Gone': {'Domain': 'Fury'},
    **{name: {'Domain': 'Fury'} for name in UNITS},
    **{f'Synthetic {domain} Rune': {'Card Type': 'Rune', 'Domain': domain} for domain in ('Fury', 'Chaos', 'Order')},
    **{f'Synthetic Field {n}': {'Card Type': 'Battlefield', 'Domain': 'None'} for n in (1, 2, 3)},
}
HELD = 'Synthetic Held'
LEGAL = {'Synthetic Legend': 1, 'Synthetic Champion': 3, **dict.fromkeys(UNITS[:12], 3), UNITS[12]: 1,
         'Synthetic Fury Rune': 7, 'Synthetic Chaos Rune': 5,
         'Synthetic Field 1': 1, 'Synthetic Field 2': 1, 'Synthetic Field 3': 1}
DISCLAIMER = 'This is a guide, not a ruling. Check with your event before you play.'


class Catalog(NamedTuple):
    url: str
    editions: dict[str, str]    # by card name


@pytest.fixture(scope='module')
def catalog(fresh):  # noqa: F811
    with psycopg.connect(fresh[0], row_factory=dict_row) as conn:
        load(conn, *((9000000 + n, name, f'{n:03d}/167', fields) for n, (name, fields) in enumerate(CARDS.items(), 1)),
             gid=RADIANCE)
        for domain in ('Fury', 'Mind'):  # the second load disagrees with the first, so it holds the card
            load(conn, (9000100, HELD, '100/298', {'Domain': domain}), gid=ORIGINS)
        rows = conn.execute('''SELECT i.display_name,e.id::text AS edition FROM catalog_edition e
            JOIN catalog_printing p ON p.id=e.printing_id JOIN catalog_identity i ON i.id=p.identity_id''').fetchall()
    return Catalog(fresh[0], {row['display_name']: row['edition'] for row in rows})


@pytest.fixture
def game(catalog, entry, monkeypatch):  # noqa: F811
    monkeypatch.setenv('RIFTBOUND_DATABASE_URL', catalog.url)
    monkeypatch.setenv('RIFTBOUND_INTERNAL_AUTH_SECRET', RB_SECRET)
    monkeypatch.setattr(deck_format_checks, 'format_rules', {'standard': RULES}.__getitem__)
    previous = counter.set_writer(None)
    try:
        yield Game(TestClient(entry.app), RB_SECRET, catalog.url)
    finally:
        restore_counter(previous)


@pytest.fixture
def user():
    return str(uuid4())


@pytest.fixture
def deck(game, user, catalog):
    """Imports a Deck of the legal Deck List with some quantities changed, in this order, and returns its id."""
    def make(changes=None, base=LEGAL):
        lines = [(catalog.editions[name], quantity) for name, quantity in {**base, **(changes or {})}.items() if quantity]
        return ok(import_deck(game, user, f'Deck {uuid4()}', lines), 201)['location']['id']
    return make


def request(game, user, deck_id, **params):
    return call(game, 'GET', f'/api/decks/{deck_id}/format-checks', user, **params)


def check(game, user, deck_id, **params):
    return ok(request(game, user, deck_id, **params))


def reasons(answer):
    return {issue['reason'] for issue in answer['issues']}


def test_a_complete_deck_is_legal(game, user, deck):
    assert check(game, user, deck(), as_of='2026-12-22') == {
        'deck_list_revision': 2, 'format': 'standard', 'status': 'legal', 'issues': [], 'evaluated_on': '2026-12-22',
        'notes': [], 'disclaimer': DISCLAIMER}


def test_a_new_deck_with_no_cards_is_not_legal(game, user):
    made = ok(create(game, user, 'Empty Deck'), 201)['location']['id']
    answer = check(game, user, made)
    assert (answer['deck_list_revision'], answer['status']) == (1, 'not_legal')
    assert reasons(answer) == {f'A Standard deck has exactly {size}; this one has none'
                               for size in ('1 Legend', '40 Main Deck cards', '12 Runes', '3 Battlefields')}


def test_a_deck_with_a_sideboard_is_legal_and_says_what_it_counted(game, user, deck):
    answer = check(game, user, deck({UNITS[12]: 3, UNITS[13]: 1}))
    assert (answer['status'], answer['issues']) == ('legal', [])
    assert answer['notes'] == ['3 cards over 40 count as your sideboard']


def test_a_banned_card_makes_the_deck_not_legal_and_names_its_line(game, user, deck, catalog):
    answer = check(game, user, deck({UNITS[12]: 0, 'Called Shot': 1}))
    assert answer['status'] == 'not_legal'
    assert answer['issues'] == [{'code': 'banned', 'reason': 'Banned in Standard since March 31, 2026', 'kind': 'card',
                                 'effect': 'not_legal', 'lines': [catalog.editions['Called Shot']]}]


def test_the_committed_rules_are_the_ones_checked(game, user, deck, catalog, monkeypatch):
    # On a past date, so a later lift or rotation can't change the answers. Entries are never deleted.
    monkeypatch.setattr(deck_format_checks, 'format_rules', format_rules)
    assert check(game, user, deck(), as_of='2026-12-22')['status'] == 'legal'
    answer = check(game, user, deck({UNITS[12]: 0, 'Called Shot': 1}), as_of='2026-12-22')
    assert answer['status'] == 'not_legal'
    assert [(issue['reason'], issue['lines']) for issue in answer['issues']] == [
        ('Banned in Standard since March 31, 2026', [catalog.editions['Called Shot']])]


def test_the_check_is_for_the_date_asked_for(game, user, deck):
    made = deck()
    before = check(game, user, made, as_of='2026-11-22')
    assert (before['status'], reasons(before)) == ('unknown', {'We can only check from November 23, 2026'})
    first = check(game, user, made, as_of='2026-11-23')
    assert (before['evaluated_on'], first['evaluated_on'], first['status']) == ('2026-11-22', '2026-11-23', 'legal')


def test_with_no_date_the_check_is_for_today_in_utc_read_once(game, user, deck, monkeypatch):
    # The rules start on November 23. A second look at the clock would land on that day and find the Deck legal.
    made, midnight, reads = deck(), datetime(2026, 11, 23, tzinfo=timezone.utc), []

    class Clock(datetime):
        @classmethod
        def now(cls, tz=None):
            reads.append(tz)
            return (midnight - timedelta(seconds=1) if len(reads) == 1 else midnight).astimezone(tz)
    monkeypatch.setattr(deck_format_checks, 'datetime', Clock)
    answer = check(game, user, made)
    assert (answer['evaluated_on'], answer['status']) == ('2026-11-22', 'unknown')
    assert reads == [timezone.utc]


@pytest.mark.parametrize('as_of', ['', 'today', '2026-12-1', '20261222', '2026-02-30', '2026-W52-2', '2026-12-22T00:00:00',
                                   ' 2026-12-22', '\u0662\u0660\u0662\u0666-12-22'])
def test_a_date_in_any_other_form_is_refused(game, user, deck, as_of):
    assert refused(request(game, user, deck(), as_of=as_of)) == (422, 'INVALID_AS_OF')


def test_a_card_held_for_review_makes_the_deck_unknown(game, user, deck, catalog):
    answer = check(game, user, deck({UNITS[12]: 0, HELD: 1}))
    assert answer['status'] == 'unknown'
    assert {'code': 'card_unknown', 'reason': "We can't check this card yet", 'kind': 'card', 'effect': 'unknown',
            'lines': [catalog.editions[HELD]]} in answer['issues']


def test_a_fact_waiting_for_the_owners_review_makes_the_deck_unknown(game, user, deck, catalog, monkeypatch):
    proposed = ReviewedCard(UNITS[12].lower(), 'https://example.com', {}, {'domains': frozenset({'Fury'})}, None)
    monkeypatch.setattr(catalog_facts, 'reviewed_facts', lambda: {proposed.identity_key: proposed})
    answer = check(game, user, deck())
    assert answer['status'] == 'unknown'
    assert [(issue['reason'], issue['lines']) for issue in answer['issues']] == [
        ("We can't check this card yet", [catalog.editions[UNITS[12]]])]


def test_a_card_that_left_the_catalog_reads_as_one_we_cannot_check(game, user, deck, catalog):
    made = deck({UNITS[12]: 0, 'Synthetic Gone': 1})
    assert check(game, user, made)['status'] == 'legal'
    with psycopg.connect(catalog.url) as conn:
        conn.execute("UPDATE catalog_generation_printing SET tombstoned=true WHERE display_name='Synthetic Gone'")
    answer = check(game, user, made)
    assert answer['status'] == 'unknown'
    assert ("We can't check this card yet", [catalog.editions['Synthetic Gone']]) in [
        (issue['reason'], issue['lines']) for issue in answer['issues']]


def test_a_tie_between_legends_goes_to_the_first_in_the_deck_list(game, user, deck):
    # Neeko allows both Legends. Each breaks one rule as the lead: the other's Rune is outside its Domains.
    rest = {**LEGAL, 'Synthetic Second Champion': 1, 'Neeko, Blending In': 1, UNITS[11]: 2, UNITS[12]: 0,
            'Synthetic Fury Rune': 10, 'Synthetic Chaos Rune': 1, 'Synthetic Order Rune': 1}
    del rest['Synthetic Legend']
    first, second = {'Synthetic Legend': 1}, {'Synthetic Second Legend': 1}
    assert reasons(check(game, user, deck(base={**first, **second, **rest}))) == {"Order isn't one of your Legend's Domains"}
    assert reasons(check(game, user, deck(base={**second, **first, **rest}))) == {"Chaos isn't one of your Legend's Domains"}


def test_anything_but_the_callers_own_deck_answers_as_a_missing_one(game, user, deck):
    theirs, stranger = deck(), str(uuid4())
    not_a_deck = tree(game, stranger)['Unsorted']['id']
    answers = [request(game, stranger, location) for location in (theirs, str(uuid4()), not_a_deck)]
    assert [(answer.status_code, answer.json()) for answer in answers] == [(404, {'detail': {'code': 'DECK_NOT_FOUND'}})] * 3
    assert check(game, user, theirs)['status'] == 'legal'


def test_an_edit_during_the_check_does_not_mix_into_the_answer(game, user, deck, catalog, monkeypatch):
    made, edits, connect = deck(), [], deck_format_checks.connect

    def edited_before_the_lines_are_read():
        conn = connect()
        run = conn.execute

        def execute(query, *args, **options):
            if 'deck_list_line' in query and not edits:
                edits.append(ok(change(game, user, made, 2, [(catalog.editions['Called Shot'], 1)])))
            return run(query, *args, **options)
        conn.execute = execute
        return conn
    monkeypatch.setattr(deck_format_checks, 'connect', edited_before_the_lines_are_read)
    during = check(game, user, made)
    assert edits
    assert (during['deck_list_revision'], during['status'], during['notes']) == (2, 'legal', [])
    after = check(game, user, made)
    assert (after['deck_list_revision'], after['status']) == (3, 'not_legal')


def test_a_deck_that_is_not_legal_still_takes_edits_moves_and_imports(game, user, deck, catalog):
    banned = catalog.editions['Called Shot']
    made = deck({'Called Shot': 1})
    assert check(game, user, made)['status'] == 'not_legal'
    ok(change(game, user, made, 2, [(banned, 2)]))
    unsorted = tree(game, user)['Unsorted']['id']
    ok(add(game, user, unsorted, [(banned, 1)]))
    ok(commit(game, user, select(game, user, [(unsorted, banned, 1)]), made))
    ok(import_deck(game, user, 'Another Deck with a banned card', [(banned, 3)]), 201)
    assert check(game, user, made)['status'] == 'not_legal'


def test_the_answer_holds_no_set_source_or_other_provenance(game, user, deck, catalog):
    answer = check(game, user, deck({'Called Shot': 1, HELD: 1}))
    assert {issue['code'] for issue in answer['issues']} >= {'banned', 'card_unknown'}
    assert set(answer) == {'deck_list_revision', 'format', 'status', 'issues', 'evaluated_on', 'notes', 'disclaimer'}
    assert all(set(issue) == {'code', 'reason', 'kind', 'effect', 'lines'} for issue in answer['issues'])
    # Random Edition ids can hold any digits, so check them apart from the rest.
    lines = {line for issue in answer['issues'] for line in issue.pop('lines')}
    assert {catalog.editions['Called Shot'], catalog.editions[HELD]} <= lines <= set(catalog.editions.values())
    text = json.dumps(answer).lower()
    for withheld in (str(RADIANCE), str(ORIGINS), 'synthetic', 'tcgcsv', '9000', '/167', '/298', 'http'):
        assert withheld not in text, withheld
