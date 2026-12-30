"""Checks a Riftbound Deck List against one Format's rules on one date (ADR 0010, ADR 0029).

``evaluate_format`` is pure. Its caller supplies each Deck List line and one ``CardFacts`` per Card Identity, with
corrections already applied. A fact that is missing, or that a card's Printings disagree on, arrives as None.

A result is advisory. One broken rule makes it ``not_legal``. With none broken, one gap makes it ``unknown``. A gap is
reported only when the missing fact could change the answer, and a card held for review is always a gap.

A Deck List has no sections, so card type tells them apart, and Main Deck cards above the Main Deck's size count as the
sideboard. Copies of unknown type could belong to any section.
"""
import re
from collections import defaultdict
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from datetime import date
from enum import Enum
from typing import Literal
from uuid import UUID

from .format_rules import FormatRules

Status = Literal["legal", "not_legal", "unknown"]
IssueKind = Literal["deck", "card"]

# Stable issue codes. These make a result not_legal:
LEGEND_COUNT = "legend_count"
MAIN_DECK_SIZE = "main_deck_size"
RUNE_COUNT = "rune_count"
BATTLEFIELD_COUNT = "battlefield_count"
REPEATED_LEGEND = "repeated_legend"
REPEATED_BATTLEFIELD = "repeated_battlefield"
NO_CHOSEN_CHAMPION = "no_chosen_champion"
COPY_LIMIT = "copy_limit"
UNIQUE_LIMIT = "unique_limit"
SIGNATURE_LIMIT = "signature_limit"
SIGNATURE_MISMATCH = "signature_mismatch"
OUTSIDE_DOMAIN_IDENTITY = "outside_domain_identity"
SET_NOT_LEGAL = "set_not_legal"
BANNED = "banned"
# These make a result unknown:
CARD_UNKNOWN = "card_unknown"
COUNT_UNKNOWN = "count_unknown"
LEGEND_UNKNOWN = "legend_unknown"
SIDEBOARD_SIGNATURES_UNSETTLED = "sideboard_signatures_unsettled"
SET_LEGALITY_UNKNOWN = "set_legality_unknown"
BEFORE_RULES_COVERAGE = "before_rules_coverage"


@dataclass(frozen=True)
class PrintingNumber:
    set_id: str                 # the catalog's
    collector_number: str | None    # None: unknown, so it can't make the card legal or rule that out


@dataclass(frozen=True)
class CardFacts:
    """What the rules need to know about one Card Identity."""
    name: str
    card_types: frozenset[str] | None   # as the catalog spells them, such as "Champion Unit"
    domains: frozenset[str] | None      # empty: the card has no Domain
    tags: frozenset[str] | None         # champion and region tags together
    unique: bool | None
    printings: tuple[PrintingNumber, ...]   # every Printing with this name; one held for review now has no number


@dataclass(frozen=True)
class DeckLine:
    edition_id: UUID | str      # a Published Deck's line has a public reference
    quantity: int
    identity_key: str
    held: bool                  # the line's Printing is held for review now


@dataclass(frozen=True)
class FormatIssue:
    code: str
    reason: str
    kind: IssueKind
    effect: Literal["not_legal", "unknown"]
    lines: tuple[UUID | str, ...]   # the edition_id of each line it concerns, sorted


@dataclass(frozen=True)
class FormatResult:
    format: str
    status: Status
    issues: tuple[FormatIssue, ...]
    notes: tuple[str, ...]      # for the collector to know; they don't affect the status
    evaluated_on: date


@dataclass(frozen=True)
class FormatStanding:
    """Whether a card may be in a Deck at all: what the check says about one copy of it. A Legend is judged as the one that
    leads the Deck."""
    status: Status
    reasons: tuple[str, ...]    # why it isn't legal; empty for the other two


class Section(Enum):
    LEGENDS = "Legends"
    MAIN_DECK = "Main Deck"     # with the sideboard
    RUNES = "Runes"
    BATTLEFIELDS = "Battlefields"


CHAMPION_UNIT = "Champion Unit"
SIGNATURE_TYPES = frozenset({"Signature Unit", "Signature Gear", "Signature Spell"})
SECTION_OF_TYPE = {
    "Legend": Section.LEGENDS, "Rune": Section.RUNES, "Battlefield": Section.BATTLEFIELDS,
    **dict.fromkeys(("Unit", "Gear", "Spell", CHAMPION_UNIT, *SIGNATURE_TYPES), Section.MAIN_DECK),
}

_NORMAL_NUMBER = re.compile(r"([0-9]+)[a-z]?/([0-9]+)")


def section_of(card: CardFacts) -> Section | None:
    """The one section all of a card's types belong to. None when a type is missing or isn't one a Deck may hold, such
    as Token."""
    sections = {SECTION_OF_TYPE.get(card_type) for card_type in card.card_types or ()}
    return sections.pop() if len(sections) == 1 else None


def in_normal_numbering(collector_number: str) -> bool:
    """Whether a number is like 43/167 or 43a/167 and no higher than its set's size."""
    match = _NORMAL_NUMBER.fullmatch(collector_number)
    return match is not None and int(match[1]) <= int(match[2])


def set_legality(card: CardFacts, rules: FormatRules, on: date) -> Status:
    """A card is legal when any Printing of its name is in a legal set's normal numbering. It is not legal when its
    normally numbered Printings are all in sets the rules list and none is legal on the day. A Printing with no known
    number shows neither, though it could still make the card legal in a set that is."""
    outside, unsettled = False, False
    for printing in card.printings:
        set_rule, number = rules.sets.get(printing.set_id), printing.collector_number
        if number is not None and not in_normal_numbering(number):
            continue
        if set_rule is not None and not set_rule.legal_on(on):
            outside = outside or number is not None
        elif set_rule is None or number is None:
            unsettled = True
        else:
            return "legal"
    return "not_legal" if outside and not unsettled else "unknown"


def _day(day: date) -> str:
    return f"{day:%B} {day.day}, {day.year}"


def _times(count: int) -> str:
    return "twice" if count == 2 else f"{count} times"


def _copies(lines) -> int:
    return sum(line.quantity for line in lines)


class _Issues:
    """Issues under construction. Lines with the same code and reason share one issue."""

    def __init__(self):
        self._lines = defaultdict(set)

    def broken(self, code: str, reason: str, kind: IssueKind, lines):
        self._lines[code, reason, kind, "not_legal"].update(line.edition_id for line in lines)

    def gap(self, code: str, reason: str, kind: IssueKind, lines):
        self._lines[code, reason, kind, "unknown"].update(line.edition_id for line in lines)

    def card_unknown(self, lines):
        self.gap(CARD_UNKNOWN, "We can't check this card yet", "card", lines)

    def merge(self, other: "_Issues"):
        for key, lines in other._lines.items():
            self._lines[key] |= lines

    @property
    def broken_rules(self) -> int:
        return len({code for code, _, _, effect in self._lines if effect == "not_legal"})

    @property
    def status(self) -> Status:
        return "not_legal" if self.broken_rules else "unknown" if self._lines else "legal"

    def result(self, rules: FormatRules, on: date, notes: tuple[str, ...] = ()) -> FormatResult:
        ordered = sorted(self._lines.items(),
                         key=lambda item: (item[0][3] != "not_legal", item[0][2] != "deck", item[0][0], item[0][1]))
        issues = tuple(FormatIssue(code, reason, kind, effect, tuple(sorted(lines, key=str)))
                       for (code, reason, kind, effect), lines in ordered)
        return FormatResult(rules.format, self.status, issues, notes, on)


@dataclass(frozen=True)
class _Lead:
    """The Legend a Deck is compared with. ``tag`` or ``domains`` is None when it is unknown. Every Legend has both, so
    an empty one is unknown too."""
    tag: str | None
    domains: frozenset[str] | None
    lines: tuple[DeckLine, ...]


_UNKNOWN_LEAD = _Lead(None, None, ())


class _Deck:
    """One Deck List sorted into sections, with a method for each group of rules."""

    def __init__(self, lines: Sequence[DeckLine], cards: Mapping[str, CardFacts], rules: FormatRules, on: date):
        self.rules, self.on = rules, on
        self.held = [line for line in lines if line.held]
        self.known = [(line, cards[line.identity_key]) for line in lines if not line.held]
        self.sections = {section: [] for section in Section}
        self.untyped = []
        for line, card in self.known:
            section = section_of(card)
            (self.untyped if section is None else self.sections[section]).append((line, card))
        self.untyped_lines = [line for line, _ in self.untyped] + self.held
        extra_key = rules.extra_legends.identity_key
        self.extra_legends = any(line.identity_key == extra_key for line, _ in self.known)
        self.extra_legends_possible = any(line.identity_key == extra_key for line in lines)
        self.legend_may_be_hidden = any(line.identity_key != extra_key for line in self.untyped_lines)

    def lines(self, section: Section) -> list[DeckLine]:
        return [line for line, _ in self.sections[section]]

    def by_card(self, entries):
        """(card, its lines) for each Card Identity, in the Deck List's order."""
        grouped = {}
        for line, card in entries:
            grouped.setdefault(line.identity_key, (card, []))[1].append(line)
        return grouped.values()

    def check_types(self, issues):
        if self.untyped_lines:
            issues.card_unknown(self.untyped_lines)

    # R1, R2, R4, R5 and R6: section sizes and repeated names

    def _count(self, issues, section, code, smallest, largest, reason, possible_largest=None):
        """``reason`` words a broken size from the count and how exact it is. ``possible_largest`` is the size a held
        card might allow."""
        lines = self.lines(section)
        known, unsure = _copies(lines), _copies(self.untyped_lines)
        if known > (possible_largest or largest):
            issues.broken(code, reason(known, "at least " if unsure else ""), "deck", lines)
        elif known + unsure < smallest:
            issues.broken(code, reason(known + unsure, "at most " if unsure else ""), "deck", lines)
        elif known < smallest or known + unsure > largest:
            self._count_unknown(issues, section)

    def _count_unknown(self, issues, section):
        name = "Main Deck" if section is Section.MAIN_DECK else section.value
        issues.gap(COUNT_UNKNOWN, f"We can't count the {name} yet, because we can't check every card", "deck",
                   self.untyped_lines)

    def _exactly(self, size, one, many):
        def reason(count, exactness):
            return (f"A {self.rules.name} deck has exactly {size} {one if size == 1 else many}; this one has "
                    f"{exactness}{count or 'none'}")
        return reason

    def check_counts(self, issues):
        sizes, name = self.rules.sizes, self.rules.name

        def main_deck(count, exactness):
            if count < sizes.main_deck:
                return self._exactly(sizes.main_deck, "Main Deck card", "Main Deck cards")(count, exactness)
            return (f"A {name} deck has {sizes.main_deck} Main Deck cards and up to {sizes.sideboard} in the "
                    f"sideboard; this one has {exactness}{count}")

        self._count(issues, Section.MAIN_DECK, MAIN_DECK_SIZE, sizes.main_deck, sizes.main_deck + sizes.sideboard,
                    main_deck)
        self._count(issues, Section.RUNES, RUNE_COUNT, sizes.runes, sizes.runes,
                    self._exactly(sizes.runes, "Rune", "Runes"))
        self._count(issues, Section.BATTLEFIELDS, BATTLEFIELD_COUNT, sizes.battlefields, sizes.battlefields,
                    self._exactly(sizes.battlefields, "Battlefield", "Battlefields"))
        for card, lines in self.by_card(self.sections[Section.BATTLEFIELDS]):
            if _copies(lines) > 1:
                issues.broken(REPEATED_BATTLEFIELD, f"{card.name} is in the deck {_times(_copies(lines))}; each "
                                                    "Battlefield must be different", "card", lines)

    @property
    def possible_legends(self) -> int:
        """The most Legends this Deck may have, if every held card turns out in its favour."""
        extra = self.rules.extra_legends.up_to if self.extra_legends_possible else 0
        return self.rules.sizes.legends + extra

    def check_legends(self, issues):
        most, extra = self.rules.sizes.legends, self.rules.extra_legends

        def reason(count, exactness):
            if not self.extra_legends_possible or count < most:
                return self._exactly(most, "Legend", "Legends")(count, exactness)
            return (f"With {extra.name}, a deck can have up to {extra.up_to} extra Legends; this one has "
                    f"{exactness}{count - most}")

        self._count(issues, Section.LEGENDS, LEGEND_COUNT, most, most + (extra.up_to if self.extra_legends else 0),
                    reason, self.possible_legends)
        if self.extra_legends_possible:
            for _, lines in self.by_card(self.sections[Section.LEGENDS]):
                if _copies(lines) > 1:
                    issues.broken(REPEATED_LEGEND, "Each extra Legend must be different", "card", lines)

    # R7, R8 and the count in R9

    def check_copies(self, issues):
        limits = self.rules.limits
        for card, lines in self.by_card(self.known):
            count = _copies(lines)
            section = section_of(card)
            if card.unique and count > limits.unique_copies:
                copies = "copy" if limits.unique_copies == 1 else "copies"
                verb = "is" if limits.unique_copies == 1 else "are"
                issues.broken(UNIQUE_LIMIT, f"Only {limits.unique_copies} {copies} of {card.name} {verb} allowed "
                                            f"({count})", "card", lines)
            elif section is not Section.MAIN_DECK:
                continue  # No copy limit applies, and only Main Deck cards are expected to be Unique (CR 825.2).
            elif count > limits.copies:
                issues.broken(COPY_LIMIT, f"More than {limits.copies} copies of {card.name} ({count})", "card", lines)
            elif card.unique is None and count > limits.unique_copies:
                issues.card_unknown(lines)

    @property
    def signatures(self):
        return [(line, card) for line, card in self.sections[Section.MAIN_DECK] if card.card_types & SIGNATURE_TYPES]

    def check_signature_count(self, issues):
        """No rule says whether Signature cards in the sideboard count toward the limit, so a Deck is over it only when
        no choice of sideboard could bring the Main Deck within it."""
        limit, lines = self.rules.limits.signature_cards, [line for line, _ in self.signatures]
        count = _copies(lines)
        sideboard = max(0, _copies(self.lines(Section.MAIN_DECK)) - self.rules.sizes.main_deck)
        if count <= limit:
            return
        if count - sideboard <= limit:
            issues.gap(SIDEBOARD_SIGNATURES_UNSETTLED,
                       f"This deck has {count} Signature cards. The rules don't say whether the sideboard counts "
                       f"toward the limit of {limit}", "deck", lines)
        elif self.untyped_lines:
            self._count_unknown(issues, Section.MAIN_DECK)
        else:
            issues.broken(SIGNATURE_LIMIT, f"More than {limit} Signature cards ({count})", "deck", lines)

    # R11, R12 and R13

    def check_card_pool(self, issues):
        for card, lines in self.by_card(self.known):
            ban = self.rules.bans.get(lines[0].identity_key)
            if ban is not None and ban.in_force(self.on):
                issues.broken(BANNED, f"Banned in {self.rules.name} since {_day(ban.banned_from)}", "card", lines)
            legality = set_legality(card, self.rules, self.on)
            if legality == "not_legal":
                issues.broken(SET_NOT_LEGAL, f"This card isn't in a set that's legal in {self.rules.name}", "card",
                              lines)
            elif legality == "unknown":
                issues.gap(SET_LEGALITY_UNKNOWN,
                           f"We don't know yet whether this card is legal in {self.rules.name}", "card", lines)

    # R3, R4, R10 and the match in R9: each compares cards with the Legend

    def leads(self) -> list[_Lead]:
        """Every Legend that could lead the Deck, in the Deck List's order. Empty when the Deck has no clear Legend."""
        legends = self.sections[Section.LEGENDS]
        count = _copies(self.lines(Section.LEGENDS))
        if not legends:
            return [_UNKNOWN_LEAD] if self.legend_may_be_hidden else []
        if count > self.rules.sizes.legends and not self.extra_legends_possible:
            return []
        leads = [_Lead(next(iter(card.tags)) if card.tags and len(card.tags) == 1 else None, card.domains or None,
                       tuple(lines))
                 for card, lines in self.by_card(legends)][:self.possible_legends]
        if self.extra_legends_possible and self.legend_may_be_hidden and count < self.possible_legends:
            leads.append(_UNKNOWN_LEAD)
        return leads

    def compare_with(self, lead: _Lead) -> _Issues:
        issues = _Issues()
        self.check_lead(issues, lead)
        if lead.tag is not None:
            self._check_chosen_champion(issues, lead.tag)
            self.check_signatures_match(issues, lead.tag)
        if lead.domains is not None:
            self.check_domains(issues, lead.domains)
        return issues

    def check_lead(self, issues, lead):
        if lead.tag is None or lead.domains is None:
            issues.gap(LEGEND_UNKNOWN, "We can't check cards against your Legend yet", "deck", lead.lines)

    def _check_chosen_champion(self, issues, tag):
        champions = [(line, card) for line, card in self.sections[Section.MAIN_DECK]
                     if CHAMPION_UNIT in card.card_types]
        if any(tag in (card.tags or ()) for _, card in champions):
            return
        untagged = [line for line, card in champions if not card.tags]
        if untagged:
            issues.card_unknown(untagged)
        elif not self.held and not any(not card.tags or tag in card.tags for _, card in self.untyped):
            issues.broken(NO_CHOSEN_CHAMPION, "No Champion Unit matches your Legend", "deck", ())

    def check_signatures_match(self, issues, tag):
        for line, card in self.signatures:
            if not card.tags:
                issues.card_unknown([line])
            elif tag not in card.tags:
                issues.broken(SIGNATURE_MISMATCH, "This Signature card doesn't match your Legend", "card", [line])

    def check_domains(self, issues, identity):
        for section in (Section.MAIN_DECK, Section.RUNES, Section.BATTLEFIELDS):
            for line, card in self.sections[section]:
                if card.domains is None:
                    issues.card_unknown([line])
                    continue
                for domain in card.domains - identity:
                    issues.broken(OUTSIDE_DOMAIN_IDENTITY, f"{domain} isn't one of your Legend's Domains", "card",
                                  [line])

    def notes(self) -> tuple[str, ...]:
        sizes = self.rules.sizes
        over = _copies(self.lines(Section.MAIN_DECK)) - sizes.main_deck
        if self.untyped_lines or not 0 < over <= sizes.sideboard:
            return ()
        cards = "card over {} counts" if over == 1 else "cards over {} count"
        return (f"{over} {cards.format(sizes.main_deck)} as your sideboard",)


def _covered(issues, rules, on) -> bool:
    if on < rules.covers_from:
        issues.gap(BEFORE_RULES_COVERAGE, f"We can only check from {_day(rules.covers_from)}", "deck", ())
        return False
    return True


def format_standing(identity_key: str, card: CardFacts | None, held: bool, rules: FormatRules,
                    on: date) -> FormatStanding:
    """The Format Standing of one Printing of ``card``, by the checks a Deck List goes through. Its Legend is taken to fit,
    so what stays is about the card: legal when a Deck with one copy can be legal, and not legal or unknown when none can
    be better. ``held`` is whether that Printing is held for review now, and ``card`` is None when the Catalog doesn't have
    it."""
    issues = _Issues()
    if _covered(issues, rules, on):
        line = DeckLine(UUID(int=0), 1, identity_key, held or card is None)
        deck = _Deck([line], {identity_key: card}, rules, on)
        deck.check_types(issues)
        deck.check_card_pool(issues)
        if deck.sections[Section.LEGENDS]:
            deck.check_lead(issues, deck.leads()[0])
        elif not deck.held:
            deck.check_signatures_match(issues, next(iter(card.tags or ()), ""))
            deck.check_domains(issues, card.domains or frozenset())
    broken = [issue.reason for issue in issues.result(rules, on).issues if issue.effect == "not_legal"]
    return FormatStanding(issues.status, tuple(broken))


def evaluate_format(lines: Sequence[DeckLine], cards: Mapping[str, CardFacts], rules: FormatRules,
                    on: date) -> FormatResult:
    """Check a Deck List's ``lines``, in its order, against ``rules`` on ``on``. ``cards`` has the facts for every line
    that isn't held, by ``identity_key``."""
    issues = _Issues()
    if not _covered(issues, rules, on):
        return issues.result(rules, on)
    deck = _Deck(lines, cards, rules, on)
    deck.check_types(issues)
    deck.check_legends(issues)
    deck.check_counts(issues)
    deck.check_copies(issues)
    deck.check_signature_count(issues)
    deck.check_card_pool(issues)
    readings = [deck.compare_with(lead) for lead in deck.leads()]
    if readings:
        # A legal reading wins, then the one with the fewest broken rules, then the first in the Deck List.
        issues.merge(min(readings, key=lambda reading: (reading.broken_rules, reading.status != "legal")))
    return issues.result(rules, on, deck.notes())
