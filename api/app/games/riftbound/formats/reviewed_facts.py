"""The card facts the owner has reviewed: ``rules/reviewed_facts.toml``, changed by commit (ADR 0029).

The catalog's source leaves some facts out and gets others wrong. An entry corrects one Card Identity. Its ``facts`` were
approved by the owner and win over the source. Its ``proposed`` facts wait for the owner and read as unknown: neither the
source nor the proposal counts until then.
"""
import tomllib
from collections.abc import Mapping
from dataclasses import dataclass, replace
from datetime import date
from functools import cache

from .format_evaluator import SECTION_OF_TYPE, CardFacts
from .format_rules import RULES_DIR, FormatRulesError, _date, _identity_key, _once, _table, _tables, _text

DOMAINS = frozenset({"Fury", "Calm", "Mind", "Body", "Chaos", "Order"})


@dataclass(frozen=True)
class ReviewedCard:
    identity_key: str
    evidence: str                   # the address of what shows the facts
    facts: Mapping[str, object]     # approved, by CardFacts field
    proposed: Mapping[str, object]  # waiting for the owner, by CardFacts field
    reviewed_on: date | None        # when the owner approved the facts

    def correct(self, card: CardFacts) -> CardFacts:
        return replace(card, **self.facts, **dict.fromkeys(self.proposed))


def _names(table, key, where, allowed=None, may_be_empty=False):
    value = table[key]
    if (not isinstance(value, list) or not (value or may_be_empty) or len(value) != len(set(map(str, value)))
            or not all(isinstance(name, str) and name and name == name.strip() for name in value)):
        raise FormatRulesError(f"{where}.{key}: expected a list of different names")
    if allowed is not None and (unknown := set(value) - allowed):
        raise FormatRulesError(f"{where}.{key}: unknown name {', '.join(sorted(unknown))}")
    return frozenset(value)


def _flag(table, key, where):
    if type(table[key]) is not bool:
        raise FormatRulesError(f"{where}.{key}: expected true or false")
    return table[key]


_READ = {
    "card_types": lambda *at: _names(*at, allowed=SECTION_OF_TYPE.keys()),
    "domains": lambda *at: _names(*at, allowed=DOMAINS, may_be_empty=True),
    "tags": lambda *at: _names(*at, may_be_empty=True),
    "unique": _flag,
}


def _facts(entry, key, where):
    if key not in entry:
        return {}
    where = f"{where}.{key}"
    table = _table(entry[key], where, frozenset(), _READ.keys())
    if not table:
        raise FormatRulesError(f"{where}: expected at least one fact")
    return {fact: _READ[fact](table, fact, where) for fact in table}


def load_reviewed_facts(data: bytes) -> Mapping[str, ReviewedCard]:
    """The entries by ``identity_key``. Anything outside the schema is refused."""
    try:
        raw = tomllib.loads(data.decode("utf-8"))
    except (UnicodeDecodeError, tomllib.TOMLDecodeError) as exc:
        raise FormatRulesError(f"not a TOML file: {exc}") from exc
    _table(raw, "reviewed facts", {"cards"})
    cards, seen = {}, set()
    for where, entry in _tables(raw["cards"], "cards", {"identity_key", "evidence"}, {"facts", "proposed", "reviewed_on"}):
        card = ReviewedCard(_identity_key(entry, where), _text(entry, "evidence", where), _facts(entry, "facts", where),
                            _facts(entry, "proposed", where),
                            _date(entry, "reviewed_on", where) if "reviewed_on" in entry else None)
        _once(entry, ("identity_key",), seen, where)
        if not card.evidence.startswith("https://"):
            raise FormatRulesError(f"{where}.evidence: expected an https address")
        if not card.facts and not card.proposed:
            raise FormatRulesError(f"{where}: expected facts or proposed")
        if both := card.facts.keys() & card.proposed.keys():
            raise FormatRulesError(f"{where}: {', '.join(sorted(both))} is both approved and proposed")
        if bool(card.facts) != (card.reviewed_on is not None):
            raise FormatRulesError(f"{where}: facts and reviewed_on go together")
        cards[card.identity_key] = card
    return cards


@cache
def reviewed_facts() -> Mapping[str, ReviewedCard]:
    """The committed entries."""
    return load_reviewed_facts((RULES_DIR / "reviewed_facts.toml").read_bytes())
