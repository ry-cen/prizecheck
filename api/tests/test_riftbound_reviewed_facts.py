"""The reviewed card facts file (#959): what an approved and a proposed fact do, and what stops the loader. No database."""
from datetime import date

import pytest

from app.games.riftbound.formats.format_evaluator import CardFacts
from app.games.riftbound.formats.format_rules import FormatRulesError
from app.games.riftbound.formats.reviewed_facts import load_reviewed_facts, reviewed_facts

ENTRY = '''[[cards]]
identity_key = "synthetic one"
evidence = "https://example.com/one.png"
facts = { card_types = ["Champion Unit"], domains = [], unique = false }
proposed = { tags = ["Jinx", "Zaun"] }
reviewed_on = 2026-12-22
'''
SOURCE = CardFacts("Synthetic One", frozenset({"Unit"}), frozenset({"Fury"}), frozenset({"Vi"}), True, ())


def test_an_approved_fact_wins_over_the_source_and_a_proposed_one_reads_as_unknown():
    [card] = load_reviewed_facts(ENTRY.encode()).values()
    assert card.reviewed_on == date(2026, 12, 22)
    assert card.correct(SOURCE) == CardFacts("Synthetic One", frozenset({"Champion Unit"}), frozenset(), None, False, ())


def test_an_entry_changes_only_the_facts_it_names():
    entry = ENTRY.replace('card_types = ["Champion Unit"], domains = [], unique = false', 'domains = ["Mind", "Calm"]')
    card = load_reviewed_facts(entry.replace('proposed = { tags = ["Jinx", "Zaun"] }\n', "").encode())["synthetic one"]
    assert card.correct(SOURCE) == CardFacts("Synthetic One", frozenset({"Unit"}), frozenset({"Mind", "Calm"}),
                                             frozenset({"Vi"}), True, ())


@pytest.mark.parametrize("old, new, message", [
    ("[[cards]]", "[cards]", "cards: expected at least one"),
    ('identity_key = "synthetic one"', 'identity_key = "Synthetic One"', "is not a catalog key"),
    ('identity_key = "synthetic one"\n', "", "cards[0]: missing identity_key"),
    ('evidence = "https:', 'evidence = "http:', "cards[0].evidence: expected an https address"),
    ("reviewed_on = 2026-12-22\n", "", "cards[0]: facts and reviewed_on go together"),
    ("reviewed_on = 2026-12-22", 'reviewed_on = "today"', "cards[0].reviewed_on: expected a date"),
    ("facts = {", "fact = {", "cards[0]: unknown key fact"),
    ("domains = []", 'domains = ["Fire"]', "cards[0].facts.domains: unknown name Fire"),
    ("domains = []", 'domains = ["Fury", "Fury"]', "cards[0].facts.domains: expected a list of different names"),
    ("domains = []", 'domains = "Fury"', "cards[0].facts.domains: expected a list"),
    ("domains = []", "domains = [1]", "cards[0].facts.domains: expected a list"),
    ("domains = []", "tags = []", "cards[0]: tags is both approved and proposed"),
    ("domains = []", "cost = 1", "cards[0].facts: unknown key cost"),
    ('["Champion Unit"]', '["Champion"]', "cards[0].facts.card_types: unknown name Champion"),
    ('["Champion Unit"]', "[]", "cards[0].facts.card_types: expected a list"),
    ("unique = false", "unique = 0", "cards[0].facts.unique: expected true or false"),
    ('{ tags = ["Jinx", "Zaun"] }', "{}", "cards[0].proposed: expected at least one fact"),
    ('facts = { card_types = ["Champion Unit"], domains = [], unique = false }\n', "", "facts and reviewed_on go together"),
    (ENTRY, ENTRY + ENTRY, "cards[1].identity_key: synthetic one listed twice"),
])
def test_the_loader_stops_on_anything_outside_the_schema(old, new, message):
    assert ENTRY.count(old) == 1
    with pytest.raises(FormatRulesError) as stopped:
        load_reviewed_facts(ENTRY.replace(old, new).encode())
    assert message in str(stopped.value)


def test_an_entry_needs_a_fact():
    with pytest.raises(FormatRulesError, match="expected facts or proposed"):
        load_reviewed_facts(b'[[cards]]\nidentity_key = "synthetic one"\nevidence = "https://example.com"\n')


def test_the_committed_file_loads():
    assert reviewed_facts()
