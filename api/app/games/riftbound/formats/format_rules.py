"""Riftbound's Format Rules files: one dated TOML file per Format in ``rules/``, changed by commit (ADR 0010, ADR 0029).

``load_rules`` parses one file and refuses anything outside the schema. ``format_rules`` reads a committed file once.
"""
import tomllib
from collections.abc import Mapping
from dataclasses import dataclass
from datetime import date
from functools import cache
from pathlib import Path

from ..catalog.normalize import fold

RULES_DIR = Path(__file__).resolve().parent / "rules"
FORMATS = ("standard",)


class FormatRulesError(ValueError):
    """A rules file that does not parse or breaks the schema."""


@dataclass(frozen=True)
class Sizes:
    legends: int
    main_deck: int
    sideboard: int
    runes: int
    battlefields: int


@dataclass(frozen=True)
class Limits:
    copies: int
    unique_copies: int
    signature_cards: int


@dataclass(frozen=True)
class ExtraLegends:
    """The card that lets a Deck have more Legends, and how many more."""
    name: str
    identity_key: str
    up_to: int


@dataclass(frozen=True)
class SetRule:
    set_id: str
    code: str
    name: str
    legal_from: date            # first legal day
    rotates_on: date | None     # first day no longer legal

    def legal_on(self, on: date) -> bool:
        return self.legal_from <= on and (self.rotates_on is None or on < self.rotates_on)


@dataclass(frozen=True)
class BanRule:
    name: str                   # the publisher's spelling
    identity_key: str           # the catalog's
    banned_from: date           # first banned day
    lifted_on: date | None      # first day legal again
    source: str

    def in_force(self, on: date) -> bool:
        return self.banned_from <= on and (self.lifted_on is None or on < self.lifted_on)


@dataclass(frozen=True)
class FormatRules:
    format: str
    name: str
    revision: int
    published: date
    covers_from: date
    sizes: Sizes
    limits: Limits
    extra_legends: ExtraLegends
    sets: Mapping[str, SetRule]     # by the catalog's set id
    bans: Mapping[str, BanRule]     # by identity_key


def _table(value, where, required, optional=frozenset()):
    if not isinstance(value, dict):
        raise FormatRulesError(f"{where}: expected a table")
    missing, unknown = required - value.keys(), value.keys() - required - optional
    if missing:
        raise FormatRulesError(f"{where}: missing {', '.join(sorted(missing))}")
    if unknown:
        raise FormatRulesError(f"{where}: unknown key {', '.join(sorted(unknown))}")
    return value


def _tables(value, where, required, optional=frozenset()):
    if not isinstance(value, list) or not value:
        raise FormatRulesError(f"{where}: expected at least one [[{where}]] entry")
    for index, entry in enumerate(value):
        yield f"{where}[{index}]", _table(entry, f"{where}[{index}]", required, optional)


def _date(table, key, where):
    if type(table[key]) is not date:  # tomllib returns datetime, a date subclass, for a date with a time
        raise FormatRulesError(f"{where}.{key}: expected a date such as 2026-11-23")
    return table[key]


def _end_date(table, key, start, where):
    """An optional date that ends what ``start`` began."""
    if key not in table:
        return None
    end = _date(table, key, where)
    if end <= start:
        raise FormatRulesError(f"{where}.{key}: not after {start}")
    return end


def _count(table, key, where):
    if type(table[key]) is not int or table[key] < 1:
        raise FormatRulesError(f"{where}.{key}: expected an integer of at least 1")
    return table[key]


def _counts(value, where, model):
    keys = model.__dataclass_fields__.keys()
    table = _table(value, where, keys)
    return model(**{key: _count(table, key, where) for key in keys})


def _text(table, key, where):
    value = table[key]
    if not isinstance(value, str) or not value or value != value.strip():
        raise FormatRulesError(f"{where}.{key}: expected text with no space around it")
    return value


def _identity_key(table, where):
    key = _text(table, "identity_key", where)
    if key != fold(key):
        raise FormatRulesError(f"{where}.identity_key: {key!r} is not a catalog key; expected {fold(key)!r}")
    return key


def _once(entry, keys, seen, where):
    for key in keys:
        if (key, entry[key]) in seen:
            raise FormatRulesError(f"{where}.{key}: {entry[key]} listed twice")
        seen.add((key, entry[key]))


def _sets(raw, covers_from):
    sets, seen = {}, set()
    for where, entry in _tables(raw, "sets", {"id", "code", "name", "legal_from"}, {"rotates_on"}):
        rule = SetRule(_text(entry, "id", where), _text(entry, "code", where), _text(entry, "name", where),
                       _date(entry, "legal_from", where),
                       _end_date(entry, "rotates_on", entry["legal_from"], where))
        _once(entry, ("id", "code", "name"), seen, where)
        if rule.legal_from < covers_from:
            raise FormatRulesError(f"{where}.legal_from: before covers_from (use covers_from)")
        sets[rule.set_id] = rule
    return sets


def _bans(raw):
    bans, seen = {}, set()
    for where, entry in _tables(raw, "bans", {"name", "identity_key", "banned_from", "source"}, {"lifted_on"}):
        ban = BanRule(_text(entry, "name", where), _identity_key(entry, where), _date(entry, "banned_from", where),
                      _end_date(entry, "lifted_on", entry["banned_from"], where), _text(entry, "source", where))
        _once(entry, ("name", "identity_key"), seen, where)
        if not ban.source.startswith("https://"):
            raise FormatRulesError(f"{where}.source: expected the announcement's https address")
        bans[ban.identity_key] = ban
    return bans


def load_rules(data: bytes) -> FormatRules:
    try:
        raw = tomllib.loads(data.decode("utf-8"))
    except (UnicodeDecodeError, tomllib.TOMLDecodeError) as exc:
        raise FormatRulesError(f"not a TOML file: {exc}") from exc
    _table(raw, "rules", FormatRules.__dataclass_fields__.keys())
    published, covers_from = _date(raw, "published", "rules"), _date(raw, "covers_from", "rules")
    if covers_from > published:
        raise FormatRulesError("rules.covers_from: later than published")
    extra = _table(raw["extra_legends"], "extra_legends", ExtraLegends.__dataclass_fields__.keys())
    return FormatRules(
        format=_text(raw, "format", "rules"), name=_text(raw, "name", "rules"),
        revision=_count(raw, "revision", "rules"), published=published, covers_from=covers_from,
        sizes=_counts(raw["sizes"], "sizes", Sizes), limits=_counts(raw["limits"], "limits", Limits),
        extra_legends=ExtraLegends(_text(extra, "name", "extra_legends"), _identity_key(extra, "extra_legends"),
                                   _count(extra, "up_to", "extra_legends")),
        sets=_sets(raw["sets"], covers_from), bans=_bans(raw["bans"]))


@cache
def format_rules(format_name: str) -> FormatRules:
    """The committed rules of one Format in ``FORMATS``."""
    if format_name not in FORMATS:
        raise KeyError(format_name)
    rules = load_rules((RULES_DIR / f"{format_name}.toml").read_bytes())
    if rules.format != format_name:
        raise FormatRulesError(f"{format_name}.toml: format is {rules.format!r}")
    return rules
