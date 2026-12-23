"""Riftbound's committed Standard rules file, held to the approved spec (#959), and its strict loader.

No database: ``PYTHONPATH=api .venv/bin/pytest api/tests/test_riftbound_format_rules.py``.
"""
import hashlib
from datetime import date

import pytest

from app.games.riftbound.formats.format_rules import (FORMATS, RULES_DIR, ExtraLegends, FormatRulesError, Limits, Sizes,
                                                      format_rules, load_rules)

PINNED_RULES = {"standard": (1, "389e2f303d1ad9ddde36ec7b1c005215a04beb3a644ee7eb5b9d99cf0f149847")}
STANDARD = (RULES_DIR / "standard.toml").read_text(encoding="utf-8")


def test_every_rules_file_parses_and_is_pinned():
    assert sorted(path.stem for path in RULES_DIR.glob("*.toml")) == sorted([*FORMATS, "reviewed_facts"])
    for name in FORMATS:
        digest = hashlib.sha256((RULES_DIR / f"{name}.toml").read_bytes()).hexdigest()
        assert (format_rules(name).revision, digest) == PINNED_RULES[name], f"{name}.toml changed: raise and re-pin"


def test_standard_has_the_approved_sizes_limits_and_dates():
    rules = format_rules("standard")
    assert (rules.published, rules.covers_from) == (date(2026, 12, 22), date(2026, 11, 23))
    assert rules.sizes == Sizes(legends=1, main_deck=40, sideboard=10, runes=12, battlefields=3)
    assert rules.limits == Limits(copies=3, unique_copies=1, signature_cards=3)
    assert rules.extra_legends == ExtraLegends("Neeko, Blending In", "neeko, blending in", 3)


def test_standard_lists_the_six_legal_sets():
    sets = format_rules("standard").sets
    assert {set_id: (rule.code, rule.name) for set_id, rule in sets.items()} == {
        "24439": ("OGS", "Origins: Proving Grounds"), "24344": ("OGN", "Origins"), "24519": ("SFD", "Spiritforged"),
        "24560": ("UNL", "Unleashed"), "24698": ("VEN", "Vendetta"), "24819": ("RAD", "Radiance")}
    assert {(rule.legal_from, rule.rotates_on) for rule in sets.values()} == {(date(2026, 11, 23), None)}


def test_standard_bans_the_approved_15_cards_and_7_battlefields():
    bans = format_rules("standard").bans
    by_day = {}
    for key, ban in bans.items():
        by_day.setdefault(ban.banned_from, set()).add(key)
    assert by_day == {
        date(2026, 3, 31): {"called shot", "draven, vanquisher", "fight or flight", "scrapheap", "the dreaming tree",
                            "obelisk of power", "reaver's row"},
        date(2026, 7, 24): {"stealthy pursuer", "the arena's greatest", "aspirant's climb"},
        date(2026, 9, 18): {"ekko, recurrent", "stacked deck"},
        date(2026, 11, 23): {"riven, broken blade", "zhonya's hourglass", "stellacorn herder", "nocturne, horrifying",
                             "rhasa the sunderer", "brynhir thundersong", "dazzling aurora", "baited hook",
                             "emperor's dais", "star spring"}}
    assert len(bans) == 22
    assert {ban.lifted_on for ban in bans.values()} == {None}
    # The catalog's name differs from the publisher's for one card, apart from case and apostrophes.
    assert {ban.name: key for key, ban in bans.items() if ban.name.replace("’", "'").casefold() != key} == {
        "Dreaming Tree": "the dreaming tree"}


SCRAPHEAP = 'identity_key = "scrapheap"\nbanned_from = 2026-03-31\n'
RADIANCE = 'code = "RAD"\nname = "Radiance"\nlegal_from = 2026-11-23\n'


@pytest.mark.parametrize("old, new, message", [
    ('format = "standard"', 'format = standard', "not a TOML file"),
    ("revision = 1\n", "", "rules: missing revision"),
    ("revision = 1\n", "revision = 1\npool = 1\n", "rules: unknown key pool"),
    ("revision = 1\n", "revision = 0\n", "rules.revision: expected an integer"),
    ("published = 2026-12-22", 'published = "2026-12-22"', "rules.published: expected a date"),
    ("published = 2026-12-22", "published = 2026-12-22T00:00:00", "rules.published: expected a date"),
    ("published = 2026-12-22", "published = 2026-11-22", "rules.covers_from: later than published"),
    ("runes = 12 ", "runes = true ", "sizes.runes: expected an integer"),
    ("[limits]", "[[limits]]", "limits: expected a table"),
    ("runes = 12 ", "rune = 12 ", "sizes: missing runes"),
    ("copies = 3 ", "copies = 3.0 ", "limits.copies: expected an integer"),
    ("up_to = 3", "up_to = 0", "extra_legends.up_to: expected an integer"),
    ('identity_key = "neeko, blending in"', 'identity_key = "Neeko, Blending In"', "extra_legends.identity_key"),
    ('id = "24819"', 'id = "24344"', "sets[5].id: 24344 listed twice"),
    ('code = "RAD"', 'code = "OGN"', "sets[5].code: OGN listed twice"),
    ('name = "Radiance"', 'name = "Vendetta"', "sets[5].name: Vendetta listed twice"),
    ('code = "RAD"', 'code = " RAD"', "sets[5].code: expected text"),
    (RADIANCE, RADIANCE.replace("2026-11-23", "2026-10-23"), "sets[5].legal_from: before covers_from"),
    (RADIANCE, RADIANCE + "rotates_on = 2026-11-23\n", "sets[5].rotates_on: not after 2026-11-23"),
    (RADIANCE, RADIANCE + "rotates = 2028-01-01\n", "sets[5]: unknown key rotates"),
    (SCRAPHEAP, SCRAPHEAP.replace("scrapheap", "Scrapheap"), "is not a catalog key; expected 'scrapheap'"),
    (SCRAPHEAP, SCRAPHEAP.replace("scrapheap", "called shot"), "bans[3].identity_key: called shot listed twice"),
    ('name = "Scrapheap"', 'name = "Called Shot"', "bans[3].name: Called Shot listed twice"),
    (SCRAPHEAP, SCRAPHEAP.replace("2026-03-31", "2026-02-30"), "not a TOML file"),
    (SCRAPHEAP, SCRAPHEAP + "lifted_on = 2026-03-31\n", "bans[3].lifted_on: not after 2026-03-31"),
    (SCRAPHEAP, SCRAPHEAP + "until = 2027-01-01\n", "bans[3]: unknown key until"),
    (SCRAPHEAP, 'identity_key = "scrapheap"\n', "bans[3]: missing banned_from"),
    (SCRAPHEAP + 'source = "https://', SCRAPHEAP + 'source = "', "bans[3].source: expected the announcement's https"),
])
def test_the_loader_stops_on_a_bad_key_date_or_duplicate(old, new, message):
    assert STANDARD.count(old) == 1
    with pytest.raises(FormatRulesError) as stopped:
        load_rules(STANDARD.replace(old, new).encode())
    assert message in str(stopped.value)


@pytest.mark.parametrize("table", ["sets", "bans"])
def test_the_loader_stops_on_an_empty_list(table):
    start = STANDARD.index(f"[[{table}]]")
    end = STANDARD.index("[[bans]]") if table == "sets" else len(STANDARD)
    without = f"{table} = []\n" + STANDARD[:start] + STANDARD[end:]
    with pytest.raises(FormatRulesError, match=table):
        load_rules(without.encode())


def test_an_unknown_format_has_no_rules():
    with pytest.raises(KeyError):
        format_rules("expanded")
