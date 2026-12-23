"""The in-memory result of normalising one TCGCSV group (#534).

Nothing here is a schema, a `catalog_*` row or a database writer. Candidates apply the owner's approved
scope, finish, conditional version-matching and review rules. Unsupported cases keep their source data and
carry review flags. Confirmed exclusions are retained separately, without catalog identity proposals.
"""
from dataclasses import dataclass, field
from typing import Optional, Tuple

# Owner-approved grouping (2026-11-09): same name, or the same name plus an `(Alternate Art)` marker, is one Card
# Identity; same name with conflicting rules text goes to review and is never merged.
FLAG_IDENTITY_TEXT_CONFLICT = 'identity_text_conflict'

# Stable flag names describe cases held for review under approved policy, not unapproved policies. Incomplete
# scope evidence and unknown finishes need review; a version label needs the owner's approval; duplicate
# numbers hold only the affected products. Other delimiters remain open.
FLAG_CARD_SCOPE_PENDING = 'card_scope_pending'
FLAG_FINISH_POLICY_PENDING = 'finish_policy_pending'
FLAG_MARKER_GROUPING_PENDING = 'marker_grouping_pending'
FLAG_DUPLICATE_NUMBER_PENDING = 'duplicate_number_pending'
# A multi-value field with an apparent delimiter other than the verified one; the value is kept raw.
FLAG_MULTI_VALUE_UNPARSED = 'multi_value_delimiter_unrecognised'
# A price row for a product the group's product list does not have.
FLAG_PRICE_WITHOUT_PRODUCT = 'price_without_product'
# An extended field name that appears more than once on a product: every value is kept, none is chosen.
FLAG_EXTENDED_FIELD_REPEATED = 'extended_field_repeated'
# Apparent variants disagree on Domain, Tag, Card Type, costs or Might (not Rarity). They remain unmerged
# candidates pending review; this does not assert that they represent distinct underlying cards.
FLAG_PRINTING_DETAILS_DIFFER = 'printing_details_differ'

FLAGS = (FLAG_IDENTITY_TEXT_CONFLICT, FLAG_CARD_SCOPE_PENDING, FLAG_FINISH_POLICY_PENDING,
         FLAG_MARKER_GROUPING_PENDING, FLAG_DUPLICATE_NUMBER_PENDING, FLAG_MULTI_VALUE_UNPARSED,
         FLAG_PRICE_WITHOUT_PRODUCT, FLAG_EXTENDED_FIELD_REPEATED, FLAG_PRINTING_DETAILS_DIFFER)


@dataclass(frozen=True)
class PrintingKey:
    """The source product within its group (set). The same Number in two groups gives two keys."""
    group_id: int
    product_id: int


@dataclass(frozen=True)
class CardScope:
    """Observed scope evidence; `exclusion` is 'token' for an explicitly typed, unambiguous Token and 'sealed' for a product
    the source gives no card data."""
    has_number: bool
    has_card_type: bool
    card_types: Tuple[str, ...]
    card_type_unparsed: bool  # the Card Type had an unrecognised separator and was kept raw
    looks_sealed: bool  # neither a Number nor a Card Type, which alone excludes nothing
    looks_token: bool   # `Token` is one of the Card Type values
    exclusion: Optional[str] = None


@dataclass(frozen=True)
class PriceObservation:
    """One price row as the source gave it. Carried as data; it never decides whether an Edition exists."""
    low: Optional[float]
    mid: Optional[float]
    high: Optional[float]
    market: Optional[float]
    direct_low: Optional[float]


@dataclass(frozen=True)
class EditionCandidate:
    """A finish proposal or retained price observation. `finish=None` is an unknown subtype for review, not a
    proposed edition. An unpriced eligible card has `subtype=None`, `finish='unspecified'`, and no prices."""
    subtype: Optional[str]
    finish: Optional[str]
    prices: Tuple[PriceObservation, ...]  # one per price row with this subtype
    flags: Tuple[str, ...] = ()


@dataclass(frozen=True)
class PrintingCandidate:
    key: PrintingKey
    name: str
    clean_name: Optional[str]
    base_name: str            # name with a trailing parenthetical marker removed
    marker: Optional[str]     # the trailing parenthetical's text, if any
    identity_key: Optional[str]  # None while the product awaits review
    number: Optional[str]     # the source's form, e.g. `001/100`
    rarity: Optional[str]
    scope: CardScope
    card_types: Tuple[str, ...]
    domains: Tuple[str, ...]
    tags: Tuple[str, ...]
    energy_cost: Optional[str]
    power_cost: Optional[str]
    might: Optional[str]
    description_html: Optional[str]
    flavor_text_html: Optional[str]   # raw, with the source's HTML
    flavor_text_plain: Optional[str]
    image_url: Optional[str]
    modified_on: Optional[str]
    # The first value of each extended field name, raw. Convenience only; extended_entries has every entry.
    extended: dict = field(hash=False)
    extended_entries: Tuple[Tuple[str, Optional[str]], ...]  # every (name, value), in source order
    price_subtypes: Tuple[str, ...]   # observed, in source order, without repeats
    editions: Tuple[EditionCandidate, ...]
    flags: Tuple[str, ...] = ()


# The narrower Card Types a broad one takes in (owner decision, 2026-12-22, #883). Stored types stay exact, as the source
# writes them; every read that filters or groups by a broad type goes through this.
SUBTYPES = {'Unit': ('Champion Unit', 'Signature Unit'), 'Spell': ('Signature Spell',), 'Gear': ('Signature Gear',)}


def types_within(card_type: str) -> Tuple[str, ...]:
    """The stored Card Types that count as `card_type`: itself, and its subtypes when it is a broad one."""
    return (card_type, *SUBTYPES.get(card_type, ()))


@dataclass(frozen=True)
class CardFacts:
    """What a collector filters by, then what only the card popup shows (#947), then what only a Format check reads (#959).
    Values are sorted by code point, without repeats. None is not known: the source leaves it out or writes it in a way the
    loader can't read. For a cost, Might, rarity or rules text it can also mean that the card has none."""
    card_types: Tuple[str, ...]
    domains: Tuple[str, ...]
    energy_cost: Optional[int]
    power_cost: Optional[int]
    might: Optional[int]
    rarity: Optional[str]
    rules_source: Optional[str]  # the Description as the source writes it; rules_text.paragraphs makes it readable
    domains_recorded: bool              # whether `domains` is known; an empty one is then no Domain
    tags: Optional[Tuple[str, ...]]     # champion and region tags together
    is_unique: Optional[bool]           # has the Unique keyword


@dataclass(frozen=True)
class IdentityCandidate:
    """Group-local: `identity_key` is unique only within the group it came from. Matching an identity across
    groups, and conflicts between groups, are the writer's open problem."""
    identity_key: str
    display_name: str
    printings: Tuple[PrintingKey, ...]


@dataclass(frozen=True)
class ReviewItem:
    code: str          # one of FLAGS
    product_ids: Tuple[int, ...]
    detail: str


@dataclass(frozen=True)
class GroupResult:
    group_id: Optional[int]
    identities: Tuple[IdentityCandidate, ...]
    printings: Tuple[PrintingCandidate, ...]
    review: Tuple[ReviewItem, ...]
    counts: dict = field(default_factory=dict, hash=False)
    # Source-only records, excluded from catalog proposals. Price candidates here retain observations only.
    excluded: Tuple[PrintingCandidate, ...] = ()


@dataclass(frozen=True)
class GroupSnapshot:
    """Minimal accepted group state for pure lifecycle comparison: source keys, product data and editions.

    This is not a generation, persistence schema or identity assignment. A caller supplies the group ID even
    for an empty group, whose normaliser result cannot identify its group.
    """
    group_id: int
    printings: Tuple[PrintingCandidate, ...]


@dataclass(frozen=True)
class GroupDecision:
    """A pure comparison proposal, never a write or promotion. Non-`compared` decisions keep the exact snapshot.
    Held keys require review; there is no retirement/deletion instruction or reassignment of editions.
    """
    snapshot: GroupSnapshot
    status: str
    held_missing: Tuple[PrintingKey, ...] = ()
    held_review: Tuple[PrintingKey, ...] = ()
