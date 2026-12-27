"""Riftbound's Edition prices, read from what the daily card load stored (#1008, ADR 0030).

A Card Printing is one TCGplayer product, so its product id and an Edition's finish name the price row. The source prices a
Metal card as Normal or Foil, so a Metal Edition takes its product's newest price whichever finish that names. One query
reads the Editions, their prices and the off switch (scripts/riftbound_prices.py). A card that left the Catalog keeps its
price. Pokémon's PRICE_READS setting means nothing here.
"""
import time
from collections.abc import Iterable
from datetime import datetime
from uuid import UUID

from fastapi import APIRouter, Depends

from app.core.inventory.bounded_work import Lane
from app.core.prices import quotes
from app.core.prices.edition_prices import PricesResponse, bounded_body, edition_prices_answer
from app.core.prices.price_budget import HARD_SECONDS, Budget
from app.core.prices.quotes import QuoteView
from app.games.riftbound.db import connect
from app.games.riftbound.identity import verified_user

router = APIRouter(prefix='/api/prices', tags=['prices'])

POSTGRES_LANE = Lane('riftbound-price-postgres', 16)

# One row for each id asked for. Only the rows of the product's newest publish count: after the source renames a finish, the
# old name's row stays stored. Two amounts left mean no price, because nothing says which one is right.
PRICE_QUERY = """SELECT asked.id, e.descriptor, COALESCE((SELECT enabled FROM riftbound_price_state), false) AS prices_on,
       priced.market_price, priced.source_updated_at, priced.seen_at
FROM unnest(%s::uuid[]) AS asked(id)
LEFT JOIN catalog_edition e ON e.id = asked.id
LEFT JOIN catalog_printing p ON p.id = e.printing_id
LEFT JOIN LATERAL (
  SELECT max(market_price) AS market_price, max(source_updated_at) AS source_updated_at, max(seen_at) AS seen_at
  FROM (SELECT r.market_price, r.source_updated_at, r.seen_at FROM riftbound_price r
        WHERE p.source = 'tcgcsv' AND r.source_id = p.source_id
          AND (e.descriptor = jsonb_build_object('finish', r.finish) OR e.descriptor = '{"finish": "metal"}')
        ORDER BY r.source_updated_at DESC FETCH FIRST ROW WITH TIES) newest
  WHERE market_price IS NOT NULL
  HAVING count(*) = 1
) priced ON true"""


def _read_rows(ids: list[UUID], timeout_ms: int) -> dict:
    return quotes.read_rows(connect, PRICE_QUERY, ids, timeout_ms)


def price_view(row, now: datetime) -> QuoteView:
    if not row['prices_on']:
        return quotes.unavailable('no_price')
    if row['descriptor'] is None:
        return quotes.unavailable('not_found')
    if row['descriptor'].get('kind') == 'unspecified':
        return quotes.unavailable('unspecified_variant')
    return quotes.quote(row['market_price'], row['source_updated_at'], row['seen_at'], now)


def own_budget(user_id: str) -> Budget:
    """A price route's own three seconds, from here: the gateway's budget is signed with Pokémon's key, which this process
    never holds."""
    return Budget(hard=time.monotonic() + HARD_SECONDS, caller=f'user:{user_id}')


def edition_quotes(edition_ids: Iterable[UUID], budget: Budget) -> dict[UUID, QuoteView]:
    """The price view of each Edition, however many there are, from one read inside ``budget``."""
    return quotes.edition_quotes(edition_ids, budget, read=_read_rows, view=price_view, lane=POSTGRES_LANE)


@router.post('/editions', response_model=PricesResponse)
def edition_prices(body: bytes = Depends(bounded_body), user_id: str = Depends(verified_user)):
    budget = own_budget(user_id)
    return edition_prices_answer(body, lambda edition_ids: edition_quotes(edition_ids, budget))
