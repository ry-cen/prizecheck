"""Catalog facts about Card Editions as the social reads, Loans, Trades and the Trade List show them, and card order.

``card_facts`` reads what a card shows, its Printing and Card Identity, and its name as Catalog's name search compares it,
in one query keyed by Edition ids. ``sort_facts`` reads only what finds and orders a card. ``number_order`` is the
collector number order the Want List, Trade Wants and the Friend reads sort by (``SortCard.order``).
"""
import re
from dataclasses import dataclass
from functools import lru_cache
from uuid import UUID

from app.core.connection_reuse import keep_plan, kept

# What a card shows, its Printing and Card Identity, and its name as Catalog's name search compares it.
CARD_FACTS = """SELECT e.id AS edition_id, e.printing_id, p.identity_id,
  coalesce(pd.display_name, ci.display_name) AS name, psc.set_code AS set_code,
  coalesce(pd.set_name, '') AS set_name, coalesce(pd.collector_number, '') AS collector_number, e.descriptor,
  art.small_art_url AS image_url, replace(catalog_search_words(coalesce(pd.display_name, ci.display_name)), ' ', '') AS search_key
  FROM catalog_edition e
  JOIN catalog_printing p ON p.id = e.printing_id
  JOIN catalog_identity ci ON ci.id = p.identity_id
  JOIN catalog_printing_set_code psc ON psc.printing_id = p.id
  LEFT JOIN catalog_printing_display pd ON pd.printing_id = p.id
  LEFT JOIN catalog_edition_art art ON art.edition_id = e.id
  WHERE e.id = ANY(%s)"""
CARD_FACTS_KEPT = kept(CARD_FACTS)

# The part of CARD_FACTS that finds and orders a card. Reading a card's picture takes longer than all the rest.
SORT_FACTS = """SELECT e.id AS edition_id, p.identity_id, coalesce(pd.display_name, ci.display_name) AS name,
  coalesce(pd.set_name, '') AS set_name, coalesce(pd.collector_number, '') AS collector_number,
  replace(catalog_search_words(coalesce(pd.display_name, ci.display_name)), ' ', '') AS search_key
  FROM catalog_edition e
  JOIN catalog_printing p ON p.id = e.printing_id
  JOIN catalog_identity ci ON ci.id = p.identity_id
  LEFT JOIN catalog_printing_display pd ON pd.printing_id = p.id
  WHERE e.id = ANY(%s)"""
SORT_FACTS_KEPT = kept(SORT_FACTS)

NUMBER_PARTS = re.compile(r'^([a-z]*)(\d*)(.*)$', re.DOTALL)


@lru_cache(maxsize=32768)  # a Catalog page orders thousands of cards by it, the same ones every time
def number_order(number: str) -> tuple:
    """A collector number in natural order, compared the way catalog search compares it (``catalog_browse.NUMBER_KEY``:
    zeros after a number's letters don't count, so 097 reads as 97): plain numbers by value (2 before 10), a letter
    suffix after its number, numbers with a letter prefix after the plain ones. The raw text breaks a tie."""
    key = re.sub(r'^([a-z]*)0*([0-9])', r'\1\2', number.lower())
    prefix, digits, rest = NUMBER_PARTS.match(key).groups()
    return prefix != '', prefix, int(digits) if digits else -1, rest, number


@dataclass(frozen=True)
class SortCard:
    """What finds and orders one Card Edition (``SORT_FACTS``)."""
    edition_id: UUID
    identity_id: UUID
    name: str
    set_name: str
    collector_number: str
    search_key: str

    def order(self):
        """Card order, as the Want List reads: name, set, collector number, then the Edition id."""
        return self.name.casefold(), self.set_name, number_order(self.collector_number), self.edition_id


@dataclass(frozen=True)
class Card(SortCard):
    """Catalog facts about one Card Edition (``CARD_FACTS``)."""
    printing_id: UUID
    set_code: str
    descriptor: dict
    image_url: str | None


def sort_facts(conn, edition_ids) -> dict[UUID, SortCard]:
    """What ``card_facts`` answers, less what only a card on the page shows: for finding the page's cards among many."""
    ids = sorted(set(edition_ids))
    if not ids:
        return {}
    keep = keep_plan(ids)
    return {row['edition_id']: SortCard(
        edition_id=row['edition_id'], identity_id=row['identity_id'], name=row['name'], set_name=row['set_name'],
        collector_number=row['collector_number'], search_key=row['search_key'] or '')
        for row in conn.execute(SORT_FACTS_KEPT if keep else SORT_FACTS, (ids,), prepare=keep)}


def card_facts(conn, edition_ids) -> dict[UUID, Card]:
    ids = sorted(set(edition_ids))
    if not ids:
        return {}
    keep = keep_plan(ids)
    return {row['edition_id']: Card(
        edition_id=row['edition_id'], printing_id=row['printing_id'], identity_id=row['identity_id'], name=row['name'],
        set_code=row['set_code'], set_name=row['set_name'],
        collector_number=row['collector_number'], descriptor=row['descriptor'],
        image_url=row['image_url'], search_key=row['search_key'] or '')
        for row in conn.execute(CARD_FACTS_KEPT if keep else CARD_FACTS, (ids,), prepare=keep)}
