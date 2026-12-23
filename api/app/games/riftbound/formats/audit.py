"""The audit of Riftbound's Format rules against the Catalog (#959). scripts/riftbound_format_audit.py calls `main` and
documents what it prints and its exit codes. It only reads.
"""
import os

import psycopg
from psycopg.rows import tuple_row

from app.games.riftbound import db

from ..catalog.review import held_now
from .catalog_facts import read_card_facts
from .format_evaluator import CHAMPION_UNIT, SIGNATURE_TYPES, CardFacts, Section, in_normal_numbering, section_of
from .format_rules import FORMATS, FormatRules, format_rules
from .reviewed_facts import reviewed_facts

OK, UNREACHABLE, UNMATCHED, EMPTY = range(4)
_CATALOG = """
SELECT i.identity_key, gp.printing_id, gp.set_id, gp.set_name
FROM catalog_state s
JOIN catalog_generation_printing gp ON gp.generation_id = s.active_generation AND NOT gp.tombstoned
JOIN catalog_printing p ON p.id = gp.printing_id
JOIN catalog_identity i ON i.id = p.identity_id
WHERE s.singleton"""
_WORDS = {"card_types": "card type", "domains": "Domain", "tags": "champion tag", "unique": "whether it is Unique",
          "number": "a normal number in a set the rules list"}


def missing_facts(card: CardFacts, rules: FormatRules) -> list[str]:
    """The facts the check needs about a card and doesn't have: CardFacts fields, or ``number``."""
    section, types = section_of(card), card.card_types or frozenset()
    legend = section is Section.LEGENDS
    missing = {
        "card_types": section is None,
        # Every Legend has a Domain, and one tag, which is its champion tag.
        "domains": card.domains is None or legend and not card.domains,
        "tags": len(card.tags or ()) != 1 if legend else not card.tags and bool(types & {CHAMPION_UNIT, *SIGNATURE_TYPES}),
        "unique": card.unique is None and section is Section.MAIN_DECK,
        "number": not any(printing.set_id in rules.sets and printing.collector_number is not None
                          and in_normal_numbering(printing.collector_number) for printing in card.printings),
    }
    return [fact for fact, applies in missing.items() if applies]


def _section(title, lines):
    return [f"{title}: {len(lines) or 'none'}", *(f"  {line}" for line in lines)]


def audit(conn, rules: FormatRules, reviewed) -> tuple[list[str], int]:
    """(the lines to print, the exit code). Call it in a REPEATABLE READ transaction."""
    with conn.cursor(row_factory=tuple_row) as cur:
        catalog = cur.execute(_CATALOG).fetchall()
    if not catalog:
        return ["The Catalog has no cards"], EMPTY
    held = held_now(conn, [printing_id for _, printing_id, _, _ in catalog])
    checkable = {key for key, printing_id, _, _ in catalog if printing_id not in held}
    cards = read_card_facts(conn, reviewed=reviewed)

    def described(key, card):
        waiting = reviewed[key].proposed if key in reviewed else ()
        return ", ".join(_WORDS[fact] + (" (waiting for the owner's review)" if fact in waiting else "")
                         for fact in missing_facts(card, rules))

    listed_sets = {set_id: name for _, _, set_id, name in catalog}
    names = [f"{ban.name} ({key})" for key, ban in rules.bans.items() if key not in cards]
    if (extra := rules.extra_legends).identity_key not in cards:
        names.append(f"{extra.name} ({extra.identity_key}), which isn't a ban: it allows extra Legends")
    absent = [f"{rule.name} ({set_id})" for set_id, rule in rules.sets.items() if set_id not in listed_sets]
    lines = [f"{rules.name}, revision {rules.revision}: {len(cards)} cards checked"]
    lines += _section("Names in the rules with no card in the Catalog", names)
    lines += _section("Sets in the rules that the Catalog doesn't have", absent)
    lines += _section("Sets in the Catalog that the rules don't list",
                      [f"{name} ({set_id})" for set_id, name in sorted(listed_sets.items()) if set_id not in rules.sets])
    lines += _section("Cards held for review in every version",
                      [card.name for key, card in cards.items() if key not in checkable])
    lines += _section("Cards with reviewed facts that aren't in the Catalog", [key for key in reviewed if key not in cards])
    lines += _section("Cards missing a fact the check needs",
                      [f"{card.name}: {found}" for key, card in cards.items()
                       if key in checkable and (found := described(key, card))])
    return lines, UNMATCHED if names or absent else OK


def main():
    if not os.environ.get("RIFTBOUND_DATABASE_URL"):
        print("RIFTBOUND_DATABASE_URL is not set")
        return UNREACHABLE
    try:
        with db.connect(connect_timeout=10) as conn:
            conn.isolation_level, conn.read_only = psycopg.IsolationLevel.REPEATABLE_READ, True
            results = [audit(conn, format_rules(name), reviewed_facts()) for name in FORMATS]
    except psycopg.Error as error:
        print(f"The database is unreachable or failed ({type(error).__name__})")
        return UNREACHABLE
    print("\n".join(line for lines, _ in results for line in lines))
    return max(code for _, code in results)
