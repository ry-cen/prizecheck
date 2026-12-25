"""Riftbound's Standard check against the approved spec (#959): each rule R1 to R13 passing, broken and unknown.

Cards, names and rules are made up, except in the test that reads the committed bans. No database:
``PYTHONPATH=api .venv/bin/pytest api/tests/test_riftbound_format_evaluator.py``.
"""
from dataclasses import replace
from datetime import date, timedelta
from itertools import product
from uuid import NAMESPACE_URL, uuid5

import pytest

from app.games.riftbound.formats.format_evaluator import CardFacts, DeckLine, FormatStanding, PrintingNumber, evaluate_format, format_standing
from app.games.riftbound.formats.format_rules import format_rules
from app.games.riftbound.formats.standings import _standing
from riftbound_format_rules_sample import RULES

COMMITTED_BANS = format_rules("standard").bans
TODAY = date(2026, 12, 22)
ORIGINS, RADIANCE, UNLISTED = "24344", "24819", "24832"
NEEKO = "neeko, blending in"

CARD_GAP = "We can't check this card yet"
LEGEND_GAP = "We can't check cards against your Legend yet"
SET_GAP = "We don't know yet whether this card is legal in Standard"
NO_CHAMPION = "No Champion Unit matches your Legend"
SIGNATURE_MISMATCH = "This Signature card doesn't match your Legend"


def count_gap(section):
    return f"We can't count the {section} yet, because we can't check every card"


def card(name, card_type, domains=(), tags=(), unique=False, printings=((ORIGINS, "1/298"),)):
    return CardFacts(name, frozenset(card_type.split(";")), frozenset(domains), frozenset(tags), unique,
                     tuple(PrintingNumber(*printing) for printing in printings))


CARDS = {
    "jinx": card("Jinx", "Legend", ["Fury", "Chaos"], ["Jinx"]),
    "vi": card("Vi", "Legend", ["Fury", "Order"], ["Vi"]),
    "lux": card("Lux", "Legend", ["Mind", "Order"], ["Lux"]),
    "annie": card("Annie", "Legend", ["Fury", "Chaos"], ["Annie"]),
    "sett": card("Sett", "Legend", ["Body", "Order"], ["Sett"]),
    "test champion": card("Test Champion", "Champion Unit", ["Fury"], ["Jinx", "Zaun"]),
    "vi, brawler": card("Vi, Brawler", "Champion Unit", ["Fury"], ["Vi", "Zaun"]),
    NEEKO: card("Neeko, Blending In", "Champion Unit", [], ["Neeko", "Ixtal"]),
    "rocket": card("Rocket", "Signature Spell", ["Fury"], ["Jinx"]),
    "zapper": card("Zapper", "Signature Gear", ["Chaos"], ["Jinx"]),
    "fury rune": card("Fury Rune", "Rune", ["Fury"]),
    "chaos rune": card("Chaos Rune", "Rune", ["Chaos"]),
    **{f"field {n}": card(f"Field {n}", "Battlefield") for n in range(1, 5)},
    **{f"unit {n}": card(f"Unit {n}", "Unit", ["Fury"]) for n in range(1, 20)},
}
LEGAL = {"jinx": 1, "test champion": 3, **{f"unit {n}": 3 for n in range(1, 13)}, "unit 13": 1,
         "fury rune": 7, "chaos rune": 5, "field 1": 1, "field 2": 1, "field 3": 1}


def edition(key, printing=""):
    return uuid5(NAMESPACE_URL, key + printing)


def check(changes=None, facts=None, held=(), on=TODAY, rules=RULES, extra_lines=()):
    """Check the legal Deck List above after setting some quantities, changing some cards' facts and holding some."""
    cards = {**CARDS, **(facts or {})}
    lines = [DeckLine(edition(key), quantity, key, key in held)
             for key, quantity in {**LEGAL, **(changes or {})}.items() if quantity]
    return evaluate_format([*lines, *extra_lines], cards, rules, on)


def facts(key, **changes):
    return {key: replace(CARDS[key], **changes)}


def reasons(result):
    return {issue.reason for issue in result.issues}


def assert_result(result, status, *expected):
    assert (result.status, reasons(result)) == (status, set(expected))


def main_deck(size, **more):
    """Quantities that bring the Main Deck to ``size``, with ``more`` cards counted in it."""
    left = size - LEGAL["test champion"] - sum(more.values())
    counts = dict(more)
    for key in (f"unit {n}" for n in range(1, 20)):
        if key not in more:
            counts[key] = min(3, left)
            left -= counts[key]
    return counts


def test_a_deck_that_meets_every_rule_is_legal():
    result = check()
    assert_result(result, "legal")
    assert (result.format, result.notes, result.evaluated_on) == ("standard", (), TODAY)


# R1: the Legend


def test_a_missing_legend_is_reported_once_and_skips_the_comparisons():
    result = check({"jinx": 0, "test champion": 0, "unit 14": 3}, facts("unit 1", domains=None))
    assert_result(result, "not_legal", "A Standard deck has exactly 1 Legend; this one has none")


def test_two_legends_without_neeko_are_reported_once_and_skip_the_comparisons():
    assert_result(check({"vi": 1, "test champion": 0, "unit 14": 3}), "not_legal",
                  "A Standard deck has exactly 1 Legend; this one has 2")


# R2 and R6: the Main Deck and sideboard


@pytest.mark.parametrize("size, status, expected, notes", [
    (39, "not_legal", ["A Standard deck has exactly 40 Main Deck cards; this one has 39"], ()),
    (40, "legal", [], ()),
    (41, "legal", [], ("1 card over 40 counts as your sideboard",)),
    (50, "legal", [], ("10 cards over 40 count as your sideboard",)),
    (51, "not_legal", ["A Standard deck has 40 Main Deck cards and up to 10 in the sideboard; this one has 51"], ()),
])
def test_main_deck_sizes(size, status, expected, notes):
    result = check(main_deck(size))
    assert_result(result, status, *expected)
    assert result.notes == notes


@pytest.mark.parametrize("known, unsure, expected", [
    (38, 1, {"A Standard deck has exactly 40 Main Deck cards; this one has at most 39"}),
    (39, 1, {count_gap("Main Deck")}),
    (40, 1, set()),
    (50, 1, {count_gap("Main Deck")}),
    (51, 1, {"A Standard deck has 40 Main Deck cards and up to 10 in the sideboard; this one has at least 51"}),
])
def test_copies_of_unknown_type_leave_a_size_unknown_only_when_they_could_change_it(known, unsure, expected):
    mystery = {"mystery": replace(card("Mystery", "Unit"), card_types=None)}
    result = check({**main_deck(known), "mystery": unsure}, mystery)
    others = {CARD_GAP, count_gap("Legends"), count_gap("Runes"), count_gap("Battlefields")}
    assert reasons(result) == expected | others
    assert result.status == ("not_legal" if any("deck has" in reason for reason in expected) else "unknown")
    assert result.notes == ()


@pytest.mark.parametrize("card_types", [None, frozenset(), frozenset({"Unit", "Token"}), frozenset({"Unit", "Rune"})])
def test_a_card_type_that_names_no_one_section_is_unknown(card_types):
    result = check(facts=facts("unit 13", card_types=card_types))
    assert result.status == "unknown"
    assert CARD_GAP in reasons(result)


def test_a_card_that_is_both_unit_and_gear_is_a_main_deck_card():
    assert check(facts=facts("unit 13", card_types=frozenset({"Unit", "Gear"}))).status == "legal"


# R3: the Chosen Champion


def test_a_deck_needs_a_champion_unit_with_its_legends_tag():
    assert_result(check({"test champion": 0, "vi, brawler": 3}), "not_legal", NO_CHAMPION)


def test_a_signature_unit_is_not_a_chosen_champion():
    facts_ = facts("test champion", card_types=frozenset({"Signature Unit"}))
    assert_result(check(facts=facts_), "not_legal", NO_CHAMPION)


@pytest.mark.parametrize("tags", [None, frozenset()])
def test_a_champion_unit_without_tags_is_unknown_only_when_no_other_matches(tags):
    unknown = facts("vi, brawler", tags=tags)
    result = check({"test champion": 0, "vi, brawler": 3}, unknown)
    assert_result(result, "unknown", CARD_GAP)
    assert result.issues[0].lines == (edition("vi, brawler"),)
    assert_result(check({"vi, brawler": 1, "unit 13": 0}, unknown), "legal")


def test_a_held_champion_unit_could_be_the_chosen_champion():
    result = check(held={"test champion"})
    assert result.status == "unknown"
    assert NO_CHAMPION not in reasons(result)


def test_a_card_of_unknown_type_could_be_the_chosen_champion_unless_its_tags_rule_it_out():
    changes = {"test champion": 0, "vi, brawler": 3}
    maybe = check(changes, facts("vi, brawler", card_types=None, tags=None))
    tagged = check(facts=facts("test champion", card_types=None))
    ruled_out = check(changes, facts("vi, brawler", card_types=None))
    assert NO_CHAMPION not in reasons(maybe) and maybe.status == "unknown"
    assert NO_CHAMPION not in reasons(tagged) and tagged.status == "unknown"
    assert NO_CHAMPION in reasons(ruled_out) and ruled_out.status == "not_legal"


# R4 and R5: Runes and Battlefields


@pytest.mark.parametrize("changes, expected", [
    ({"fury rune": 5}, "A Standard deck has exactly 12 Runes; this one has 10"),
    ({"fury rune": 8}, "A Standard deck has exactly 12 Runes; this one has 13"),
    ({"field 3": 0}, "A Standard deck has exactly 3 Battlefields; this one has 2"),
    ({"field 4": 1}, "A Standard deck has exactly 3 Battlefields; this one has 4"),
    ({"field 1": 2, "field 2": 0}, "Field 1 is in the deck twice; each Battlefield must be different"),
    ({"field 1": 3, "field 2": 0, "field 3": 0}, "Field 1 is in the deck 3 times; each Battlefield must be different"),
])
def test_runes_and_battlefields(changes, expected):
    assert_result(check(changes), "not_legal", expected)


def test_runes_have_no_copy_limit():
    assert_result(check({"fury rune": 12, "chaos rune": 0}), "legal")


@pytest.mark.parametrize("key, section", [("fury rune", "Runes"), ("field 1", "Battlefields")])
def test_runes_and_battlefields_of_unknown_type_leave_their_count_unknown(key, section):
    result = check(facts=facts(key, card_types=None))
    assert result.status == "unknown"
    assert {CARD_GAP, count_gap(section)} <= reasons(result)


def test_a_rune_outside_the_domain_identity_is_not_legal():
    assert_result(check(facts=facts("chaos rune", domains=frozenset({"Mind"}))), "not_legal",
                  "Mind isn't one of your Legend's Domains")


# R7 and R8: copies


def test_copies_count_across_the_main_deck_and_sideboard():
    assert_result(check(main_deck(43, **{"unit 1": 4})), "not_legal", "More than 3 copies of Unit 1 (4)")


def test_two_printings_of_one_name_count_together():
    other = DeckLine(edition("unit 1", "alternate art"), 1, "unit 1", False)
    result = check({"unit 13": 0}, extra_lines=[other])
    assert_result(result, "not_legal", "More than 3 copies of Unit 1 (4)")
    assert result.issues[0].lines == tuple(sorted((edition("unit 1"), other.edition_id), key=str))


def test_a_held_copy_that_could_pass_the_copy_limit_leaves_the_deck_unknown():
    held = DeckLine(edition("unit 1", "alternate art"), 1, "unit 1", True)
    result = check({"unit 13": 0}, extra_lines=[held])
    assert result.status == "unknown"
    assert not any(reason.startswith("More than") for reason in reasons(result))


def test_a_unique_card_is_limited_to_one_copy():
    unique = facts("unit 12", unique=True)
    assert_result(check(facts=unique), "not_legal", "Only 1 copy of Unit 12 is allowed (3)")
    assert_result(check(main_deck(40, **{"unit 12": 2}), unique), "not_legal", "Only 1 copy of Unit 12 is allowed (2)")
    assert_result(check(main_deck(40, **{"unit 12": 1}), unique), "legal")


def test_an_unknown_unique_matters_only_from_the_second_copy():
    assert_result(check(facts=facts("unit 1", unique=None)), "unknown", CARD_GAP)
    assert_result(check(main_deck(40, **{"unit 1": 2}), facts("unit 1", unique=None)), "unknown", CARD_GAP)
    assert_result(check(facts=facts("unit 13", unique=None)), "legal")


# R9: Signature cards


def test_signature_cards_must_match_the_legend():
    changes = main_deck(40, rocket=1)
    assert_result(check(changes), "legal")
    assert_result(check(changes, facts("rocket", tags=frozenset({"Vi"}))), "not_legal", SIGNATURE_MISMATCH)
    assert_result(check(changes, facts("rocket", tags=None)), "unknown", CARD_GAP)


UNSETTLED = "This deck has {} Signature cards. The rules don't say whether the sideboard counts toward the limit of 3"


@pytest.mark.parametrize("size, rocket, zapper, status, expected", [
    (40, 2, 1, "legal", None),
    (40, 2, 2, "not_legal", "More than 3 Signature cards (4)"),
    (41, 2, 2, "unknown", UNSETTLED.format(4)),
    (41, 3, 2, "not_legal", "More than 3 Signature cards (5)"),
    (42, 3, 2, "unknown", UNSETTLED.format(5)),
    (50, 3, 0, "legal", None),
])
def test_the_signature_limit_at_its_edges(size, rocket, zapper, status, expected):
    assert_result(check(main_deck(size, rocket=rocket, zapper=zapper)), status, *([expected] if expected else []))


def test_a_card_of_unknown_type_leaves_a_passed_signature_limit_unknown():
    mystery = {"mystery": replace(CARDS["unit 1"], card_types=None)}
    result = check({**main_deck(40, rocket=2, zapper=2), "mystery": 1}, mystery)
    assert result.status == "unknown"
    assert count_gap("Main Deck") in reasons(result)


def test_the_signature_limit_applies_without_a_legend():
    assert "More than 3 Signature cards (4)" in reasons(check({**main_deck(40, rocket=2, zapper=2), "jinx": 0}))


# R10: Domains


@pytest.mark.parametrize("key", ["unit 1", "field 1"])
@pytest.mark.parametrize("domains, status, expected", [
    (["Fury"], "legal", []),
    (["Fury", "Chaos"], "legal", []),
    ([], "legal", []),
    (["Mind"], "not_legal", ["Mind isn't one of your Legend's Domains"]),
    (["Fury", "Mind"], "not_legal", ["Mind isn't one of your Legend's Domains"]),
    (None, "unknown", [CARD_GAP]),
])
def test_domains_must_fit_the_domain_identity(key, domains, status, expected):
    changed = facts(key, domains=None if domains is None else frozenset(domains))
    assert_result(check(facts=changed), status, *expected)


def test_a_sideboard_card_must_fit_the_domain_identity():
    assert_result(check(main_deck(41, **{"unit 19": 1}), facts("unit 19", domains=frozenset({"Mind"}))), "not_legal",
                  "Mind isn't one of your Legend's Domains")


# A Legend whose facts are unknown


@pytest.mark.parametrize("changes", [{"tags": None}, {"tags": frozenset()}, {"tags": frozenset({"Jinx", "Vi"})},
                                     {"domains": None}, {"domains": frozenset()}])
def test_a_legend_with_an_unknown_fact_is_reported_once_for_the_deck(changes):
    result = check(facts=facts("jinx", **changes))
    assert_result(result, "unknown", LEGEND_GAP)
    assert [issue.kind for issue in result.issues] == ["deck"]


def test_a_legends_known_facts_are_still_compared():
    mind = facts("unit 1", domains=frozenset({"Mind"}))
    assert reasons(check(facts={**facts("jinx", tags=None), **mind})) == {
        LEGEND_GAP, "Mind isn't one of your Legend's Domains"}
    no_champion = {"test champion": 0, "vi, brawler": 3}
    assert reasons(check(no_champion, facts("jinx", domains=None))) == {LEGEND_GAP, NO_CHAMPION}


def test_a_held_legend_leaves_the_comparisons_unknown():
    result = check(facts=facts("unit 1", domains=frozenset({"Mind"})), held={"jinx"})
    assert result.status == "unknown"
    assert {CARD_GAP, LEGEND_GAP, count_gap("Legends")} <= reasons(result)


# R11 and R12: legal sets


ROTATING = replace(RULES, sets={**RULES.sets, ORIGINS: replace(RULES.sets[ORIGINS], rotates_on=date(2028, 1, 14))})
LAST_DAY, ROTATED = date(2028, 1, 13), date(2028, 1, 14)
NOT_IN_SET = "This card isn't in a set that's legal in Standard"


@pytest.mark.parametrize("printings, on, status, expected", [
    ([(ORIGINS, "1/298")], LAST_DAY, "legal", None),
    ([(ORIGINS, "1/298")], ROTATED, "not_legal", NOT_IN_SET),
    ([(ORIGINS, "1/298"), (RADIANCE, "167a/167")], ROTATED, "legal", None),
    ([(ORIGINS, "1/298"), (RADIANCE, "168/167")], ROTATED, "not_legal", NOT_IN_SET),
    ([(ORIGINS, "1/298"), (RADIANCE, None)], ROTATED, "unknown", SET_GAP),
    ([(ORIGINS, None)], ROTATED, "unknown", SET_GAP),
    ([(ORIGINS, None), (ORIGINS, "1/298")], ROTATED, "not_legal", NOT_IN_SET),
    ([(ORIGINS, "1/298"), (UNLISTED, "1/200")], ROTATED, "unknown", SET_GAP),
    ([(UNLISTED, "1/200"), (RADIANCE, "1/167")], TODAY, "legal", None),
    ([(UNLISTED, "1/200")], TODAY, "unknown", SET_GAP),
    ([(RADIANCE, "168/167")], TODAY, "unknown", SET_GAP),
    ([(RADIANCE, "168*/167")], TODAY, "unknown", SET_GAP),
    ([(RADIANCE, "SP1/005")], TODAY, "unknown", SET_GAP),
    ([(RADIANCE, "R04a")], TODAY, "unknown", SET_GAP),
    ([(RADIANCE, None)], TODAY, "unknown", SET_GAP),
    ([], TODAY, "unknown", SET_GAP),
])
def test_a_card_is_legal_through_a_normally_numbered_printing_in_a_legal_set(printings, on, status, expected):
    base = {key: replace(facts_, printings=(PrintingNumber(RADIANCE, "1/167"),)) for key, facts_ in CARDS.items()}
    changed = replace(CARDS["unit 1"], printings=tuple(PrintingNumber(*printing) for printing in printings))
    assert_result(check(facts={**base, "unit 1": changed}, on=on, rules=ROTATING), status,
                  *([expected] if expected else []))


def test_a_set_is_not_legal_before_its_first_day():
    later = replace(RULES.sets[RADIANCE], legal_from=date(2027, 1, 29))
    rules = replace(RULES, sets={**RULES.sets, RADIANCE: later})
    new = facts("unit 1", printings=(PrintingNumber(RADIANCE, "1/167"),))
    assert_result(check(facts=new, rules=rules, on=date(2027, 1, 28)), "not_legal", NOT_IN_SET)
    assert_result(check(facts=new, rules=rules, on=date(2027, 1, 29)), "legal")


# R13: bans


def test_a_ban_applies_from_its_first_day_until_it_is_lifted():
    ban = replace(RULES.bans["scrapheap"], identity_key="unit 1", banned_from=date(2027, 2, 5),
                  lifted_on=date(2027, 6, 1))
    rules = replace(RULES, bans={"unit 1": ban})
    banned = "Banned in Standard since February 5, 2027"
    assert_result(check(rules=rules, on=date(2027, 2, 4)), "legal")
    assert_result(check(rules=rules, on=date(2027, 2, 5)), "not_legal", banned)
    assert_result(check(rules=rules, on=date(2027, 5, 31)), "not_legal", banned)
    assert_result(check(rules=rules, on=date(2027, 6, 1)), "legal")


@pytest.mark.parametrize("key", sorted(COMMITTED_BANS))
def test_every_listed_ban_makes_a_deck_not_legal(key):
    day = COMMITTED_BANS[key].banned_from
    result = check(main_deck(40, **{key: 1}), {key: replace(CARDS["unit 1"], name=key)},
                   on=max(day, RULES.covers_from), rules=replace(RULES, bans=COMMITTED_BANS))
    assert_result(result, "not_legal", f"Banned in Standard since {day:%B} {day.day}, {day.year}")
    assert result.issues[0].lines == (edition(key),)


def test_a_held_printing_of_a_banned_card_is_unknown_and_gives_no_other_reason():
    result = check({"scrapheap": 1, "unit 13": 0}, held={"scrapheap"})  # with no facts to look up
    assert result.status == "unknown"
    assert {issue.reason for issue in result.issues if issue.kind == "card"} == {CARD_GAP}


# Neeko, Blending In: up to 3 extra Legends


NEEKO_DECK = main_deck(40, **{NEEKO: 1})


@pytest.mark.parametrize("legends, status, expected", [
    (["jinx"], "legal", None),
    (["jinx", "vi"], "legal", None),
    (["jinx", "vi", "lux", "annie"], "legal", None),  # Lux's Mind is outside Jinx's Domain Identity
    (["jinx", "vi", "lux", "annie", "sett"], "not_legal",
     "With Neeko, Blending In, a deck can have up to 3 extra Legends; this one has 4"),
    ([], "not_legal", "A Standard deck has exactly 1 Legend; this one has none"),
])
def test_neeko_allows_up_to_three_extra_legends(legends, status, expected):
    result = check({**NEEKO_DECK, "jinx": 0, **dict.fromkeys(legends, 1)})
    assert_result(result, status, *([expected] if expected else []))


@pytest.mark.parametrize("legends", [{"jinx": 2}, {"vi": 2}])
def test_each_extra_legend_must_be_different(legends):
    assert_result(check({**NEEKO_DECK, **legends}), "not_legal", "Each extra Legend must be different")


def test_any_legend_can_lead_a_deck_with_neeko():
    leader = DeckLine(edition("jinx"), 1, "jinx", False)
    result = check({**NEEKO_DECK, "jinx": 0, "lux": 1}, extra_lines=[leader])  # Lux comes first and can't lead it
    assert_result(result, "legal")


def test_a_legal_reading_wins_over_an_earlier_unknown_one():
    leader = DeckLine(edition("jinx"), 1, "jinx", False)
    result = check({**NEEKO_DECK, "jinx": 0, "lux": 1}, facts("lux", tags=None, domains=None), extra_lines=[leader])
    assert_result(result, "legal")


def test_only_as_many_legends_as_a_deck_may_have_are_tried_as_its_leader():
    leader = DeckLine(edition("jinx"), 1, "jinx", False)
    others = dict.fromkeys(["vi", "lux", "annie", "sett"], 1)
    assert_result(check({**NEEKO_DECK, "jinx": 0, **others}, extra_lines=[leader]), "not_legal", NO_CHAMPION,
                  "With Neeko, Blending In, a deck can have up to 3 extra Legends; this one has 4")


def test_when_no_legend_can_lead_the_reading_with_the_fewest_broken_rules_is_shown():
    leader = DeckLine(edition("jinx"), 1, "jinx", False)
    mind = facts("unit 2", domains=frozenset({"Mind"}))
    result = check({**NEEKO_DECK, "jinx": 0, "sett": 1}, mind, extra_lines=[leader])
    # Led by Sett it would also have no Chosen Champion.
    assert_result(result, "not_legal", "Mind isn't one of your Legend's Domains")


def test_a_tie_between_readings_goes_to_the_first_legend_in_the_deck_list():
    # Led by Jinx, Order and Body are outside. Led by Vi, Chaos and Body are.
    changes = main_deck(40, **{NEEKO: 1, "vi, brawler": 1})
    changed = {**facts("unit 2", domains=frozenset({"Body"})), **facts("unit 3", domains=frozenset({"Order"}))}
    jinx = DeckLine(edition("jinx"), 1, "jinx", False)
    body, order, chaos = (f"{domain} isn't one of your Legend's Domains" for domain in ("Body", "Order", "Chaos"))
    assert_result(check({**changes, "vi": 1}, changed), "not_legal", body, order)
    assert_result(check({**changes, "jinx": 0, "vi": 1}, changed, extra_lines=[jinx]), "not_legal", body, chaos)


def test_the_extra_legends_must_still_be_legal_and_not_banned():
    ban = replace(RULES.bans["scrapheap"], identity_key="lux")
    rules = replace(RULES, bans={"lux": ban})
    assert_result(check({**NEEKO_DECK, "lux": 1}, rules=rules), "not_legal", "Banned in Standard since March 31, 2026")
    unlisted = facts("lux", printings=(PrintingNumber(UNLISTED, "1/200"),))
    assert_result(check({**NEEKO_DECK, "lux": 1}, unlisted), "unknown", SET_GAP)


def test_a_held_neeko_leaves_a_second_legend_unknown_but_not_a_fifth():
    second = check({**NEEKO_DECK, "vi": 1}, held={NEEKO})
    assert second.status == "unknown"
    assert count_gap("Legends") in reasons(second)
    fifth = check({**NEEKO_DECK, "vi": 1, "lux": 1, "annie": 1, "sett": 1}, held={NEEKO})
    assert fifth.status == "not_legal"


def test_a_card_that_could_be_the_leading_legend_keeps_a_mismatch_unknown():
    mind = facts("unit 1", domains=frozenset({"Mind"}))
    mystery = {"mystery": replace(CARDS["lux"], card_types=None)}
    result = check({**NEEKO_DECK, "mystery": 1}, {**mind, **mystery})
    assert result.status == "unknown"
    assert LEGEND_GAP in reasons(result)
    # A Legend beyond the Deck's limit would break it anyway, so the mismatch stands without Neeko or with 4 Legends.
    assert check({"mystery": 1}, {**mind, **mystery}).status == "not_legal"
    four = {**NEEKO_DECK, "vi": 1, "annie": 1, "sett": 1, "mystery": 1}
    assert check(four, {**mind, **mystery}).status == "not_legal"


def test_a_held_neeko_cannot_be_the_leading_legend():
    result = check(NEEKO_DECK, facts("unit 1", domains=frozenset({"Mind"})), held={NEEKO})
    assert result.status == "not_legal"


# Dates and the result


def test_a_check_before_the_rules_start_is_unknown():
    assert_result(check({"jinx": 0}, on=date(2026, 11, 22)), "unknown", "We can only check from November 23, 2026")
    assert_result(check(on=date(2026, 11, 23)), "legal")


def test_one_broken_rule_outweighs_an_unknown():
    result = check({"fury rune": 6}, facts("unit 1", domains=None))
    assert result.status == "not_legal"
    assert [(issue.effect, issue.reason) for issue in result.issues] == [
        ("not_legal", "A Standard deck has exactly 12 Runes; this one has 11"), ("unknown", CARD_GAP)]


def test_an_empty_deck_list_is_not_legal():
    result = evaluate_format([], {}, RULES, TODAY)
    assert result.status == "not_legal"
    assert {issue.kind for issue in result.issues} == {"deck"}


# A card's Format Standing, which the Catalog and the card popup show (slice 6)

NOT_YET = "99001"
STANDING_RULES = replace(RULES, sets={**RULES.sets, NOT_YET: replace(RULES.sets[ORIGINS], legal_from=date(2027, 1, 29))})
BANNED_KEY, BAN = next(item for item in RULES.bans.items() if item[1].in_force(TODAY))
STANDING_CASES = list(product(
    ["Unit", "Champion Unit", "Signature Spell", "Rune", "Battlefield", "Legend", "Token", None],
    [None, frozenset(), frozenset({"Fury"}), frozenset({"Fury", "Chaos"})],
    [None, frozenset(), frozenset({"Jinx"})], [None, True, False],
    [((ORIGINS, "1/298"),), ((NOT_YET, "1/200"),), ((UNLISTED, "1/5"),), ((ORIGINS, "300/298"), (RADIANCE, None))],
    ["new card", BANNED_KEY], [False, True]))


def deck_with_one(key, card_type):
    """The legal Deck List above with one of its cards of this type given up for one copy of ``key``."""
    given_up = {"Rune": "chaos rune", "Battlefield": "field 3", "Legend": "jinx"}.get(card_type, "unit 13")
    return {given_up: LEGAL[given_up] - 1, key: 1}


def test_a_cards_standing_is_what_the_deck_check_says_about_one_copy_of_it():
    seen = set()
    for card_type, domains, tags, unique, printings, key, held in STANDING_CASES:
        if card_type == "Legend" and domains == {"Fury"}:
            continue  # The Deck's Chaos cards would break this Legend's Domain Identity, which says nothing about it.
        facts_ = CardFacts("New Card", frozenset({card_type}) if card_type else None, domains, tags, unique,
                           tuple(PrintingNumber(*printing) for printing in printings))
        standing = format_standing(key, facts_, held, STANDING_RULES, TODAY)
        result = check(deck_with_one(key, card_type), {key: facts_}, {key} if held else (), rules=STANDING_RULES)
        case = (card_type, domains, tags, unique, printings, key, held)
        assert standing.status == result.status, (case, reasons(result))
        assert set(standing.reasons) == {issue.reason for issue in result.issues if issue.effect == "not_legal"}, case
        assert bool(standing.reasons) == (standing.status == "not_legal"), case
        seen.add((card_type, standing.status))
    assert {status for _, status in seen} == {"legal", "not_legal", "unknown"}


def test_the_catalogs_kept_standing_is_the_one_its_facts_give_today():
    rules = format_rules("standard")
    for on in (rules.covers_from - timedelta(days=1), TODAY, TODAY):  # the second TODAY is answered from the kept ones
        for card_type, domains, tags, unique, printings, key, held in STANDING_CASES:
            facts_ = CardFacts("New Card", frozenset({card_type}) if card_type else None, domains, tags, unique,
                               tuple(PrintingNumber(*printing) for printing in printings))
            assert _standing(key, facts_, held, on) == format_standing(key, facts_, held, rules, on)


def test_a_banned_cards_standing_gives_the_date_and_a_held_one_says_nothing():
    since = f"Banned in Standard since {BAN.banned_from:%B} {BAN.banned_from.day}, {BAN.banned_from.year}"
    banned = card("Banned Card", "Unit", ["Fury"])
    assert format_standing(BANNED_KEY, banned, False, RULES, TODAY) == FormatStanding("not_legal", (since,))
    assert format_standing(BANNED_KEY, banned, True, RULES, TODAY) == FormatStanding("unknown", ())
    assert format_standing("gone", None, False, RULES, TODAY) == FormatStanding("unknown", ())


def test_a_legends_standing_is_its_standing_as_the_deck_s_leader():
    untagged = facts("lux", tags=frozenset())
    assert format_standing("lux", untagged["lux"], False, RULES, TODAY) == FormatStanding("unknown", ())
    # Neeko allows a second Legend, and then Jinx can lead instead.
    assert check({**NEEKO_DECK, "lux": 1}, untagged).status == "legal"


def test_a_standing_before_the_rules_start_is_unknown():
    before = RULES.covers_from - timedelta(days=1)
    assert format_standing("unit 1", CARDS["unit 1"], False, RULES, RULES.covers_from).status == "legal"
    assert format_standing("unit 1", CARDS["unit 1"], False, RULES, before) == FormatStanding("unknown", ())
