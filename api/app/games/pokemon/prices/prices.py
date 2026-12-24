"""Exact-Edition prices, read from PostgreSQL only (ADR 0019).

One REPEATABLE READ query joins the reviewed Edition state, its price binding and the imported TCGCSV price row. Only the
market price is ever shown (``chosen_amount``). This module never writes PostgreSQL, never fetches a source and never
touches the record store. ``PRICE_READS=off`` (``price_reads.price_reads_enabled``) answers every row
unavailable/no_price without a query.

The bounded read and the quote itself are game-free (``app.core.prices.quotes``); this module gives them Pokémon's
database, query, row labels and lane.
"""
from datetime import datetime
from decimal import Decimal
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field, ValidationError

from app.core.inventory.bounded_work import Lane, Late
from .catalog_targets import is_unspecified
from app.core.prices import quotes
from app.core.prices.price_reads import price_reads_enabled
from app.db import connect
from app.identity import verified_user
from app.core.prices.price_budget import MAX_BODY_BYTES, Budget, trusted_budget
from app.core.prices.quotes import QuoteView
from app.core.prices.quote_contract import parse_amount  # noqa: F401  (moved; re-exported so `prices.parse_amount` keeps working)

router = APIRouter(prefix='/api/prices', tags=['prices'])

MAX_EDITIONS = 64


# --- Reading ---------------------------------------------------------------------------------------------------
_Late = Late  # Kept for cheaper_versions, standing: the same class as bounded_work.Late.
POSTGRES_LANE = Lane('price-postgres', 16)  # under anyio's 40 threads and PostgreSQL's connection limit; caps stall growth


def _bounded(call, timeout: float):
    """Run blocking PostgreSQL work so the caller's own clock, not libpq's two-second connect floor, bounds the wait,
    slot wait included. At most 16 PostgreSQL reads run at once in a process; an abandoned one ends on its own
    PostgreSQL timeouts."""
    return POSTGRES_LANE.run(call, timeout)


PRICE_QUERY = """SELECT e.id, e.descriptor, m.mapping_state, m.mapping_reason, m.product_id,
       b.sub_type_name, b.reason AS bind_reason,
       p.market_price, p.low_price, p.mid_price, p.source_updated_at, p.seen_at
FROM catalog_edition e
LEFT JOIN catalog_edition_metadata m ON m.edition_id = e.id
LEFT JOIN edition_price_binding b ON b.edition_id = e.id AND b.product_id = m.product_id
                                  AND b.mapping_revision = m.mapping_revision AND m.mapping_state = 'verified'
LEFT JOIN tcgplayer_price p ON p.product_id = b.product_id AND p.sub_type_name = b.sub_type_name
WHERE e.id = ANY(%s)"""


def _read_rows(ids: list[UUID], timeout_ms: int) -> dict:
    """One REPEATABLE READ snapshot: reviewed state, binding and price per Edition. Nothing else is read."""
    return quotes.read_rows(connect, PRICE_QUERY, ids, timeout_ms)


def chosen_amount(row) -> Decimal | None:
    """The only place that picks the figure shown: the market price, or None when it is null or not above zero.
    There is no fallback to mid or low (owner answer 1)."""
    value = row.get('market_price')
    return value if isinstance(value, Decimal) and value.is_finite() and value > 0 else None


def _row_view(row, now: datetime) -> QuoteView:
    if row is None:
        return quotes.unavailable('not_found')
    if is_unspecified(row['descriptor']):
        return quotes.unavailable('unspecified_variant')
    state = row['mapping_state']
    if state == 'quarantined':
        return quotes.unavailable('quarantined')
    if state != 'verified':
        return quotes.unavailable('unspecified_variant' if row['mapping_reason'] == 'unspecified_variant' else 'unverified')
    amount = chosen_amount(row) if row['sub_type_name'] and not row['bind_reason'] else None
    return quotes.quote(amount, row['source_updated_at'], row['seen_at'], now)


def _off(edition_ids) -> dict[UUID, QuoteView]:
    return {edition_id: quotes.unavailable('no_price') for edition_id in edition_ids}


def private_edition_quotes(edition_ids, budget: Budget, releases: list | None = None) -> dict[UUID, QuoteView]:
    """Price view per Edition id, in request order, within ``budget``. Reads PostgreSQL only: it never writes, never
    fetches a source and never touches the record store. ``releases`` is accepted for the callers' signature and unused."""
    if not price_reads_enabled():
        return _off(edition_ids)
    return quotes.edition_quotes(edition_ids, budget, read=_read_rows, view=_row_view, lane=POSTGRES_LANE)


# --- Stored prices on write paths --------------------------------------------------------------------------------
STORED_READ_SECONDS = 1.0  # Whole wait for a stored-price read on a write path.


def stored_edition_quotes(edition_ids, wait_seconds: float = STORED_READ_SECONDS) -> dict[UUID, QuoteView] | None:
    """What PostgreSQL holds now for each Edition, for write paths that choose by price but display none. The same rows and
    labels as ``private_edition_quotes``. Returns None when PostgreSQL could not answer inside ``wait_seconds``: the caller
    cannot tell "unpriced" from "unread" then."""
    if not price_reads_enabled():
        return _off(edition_ids)
    return quotes.stored_quotes(edition_ids, wait_seconds, read=_read_rows, view=_row_view, lane=POSTGRES_LANE)


# --- HTTP ------------------------------------------------------------------------------------------------------
class PriceRequest(BaseModel):
    model_config = ConfigDict(extra='forbid')
    edition_ids: list[UUID] = Field(min_length=1, max_length=MAX_EDITIONS)


class PriceRow(QuoteView):
    edition_id: UUID


class PricesResponse(BaseModel):
    prices: list[PriceRow]
    withheld: bool


async def bounded_body(request: Request) -> bytes:
    """413 by byte length, ahead of JSON and schema validation."""
    declared = request.headers.get('content-length')
    if declared and declared.isdigit() and int(declared) > MAX_BODY_BYTES:
        raise HTTPException(413, {'code': 'PAYLOAD_TOO_LARGE'})
    body = await request.body()
    if len(body) > MAX_BODY_BYTES:
        raise HTTPException(413, {'code': 'PAYLOAD_TOO_LARGE'})
    return body


@router.post('/editions', response_model=PricesResponse)
def edition_prices(body: bytes = Depends(bounded_body), user_id: str = Depends(verified_user),
                   budget: Budget = Depends(trusted_budget)):
    # A synchronous route on purpose: the HTTP record-store adapter refuses to run on an event loop.
    if budget.caller != f'user:{user_id}':
        raise HTTPException(401, 'Authentication required')
    try:
        command = PriceRequest.model_validate_json(body)
    except ValidationError:
        raise HTTPException(422, {'code': 'INVALID_REQUEST'}) from None
    views = private_edition_quotes(command.edition_ids, budget)
    rows = [PriceRow(edition_id=edition_id, **view.model_dump()) for edition_id, view in views.items()]
    withheld = any(view.reason in ('deadline', 'validation_unavailable') for view in views.values())
    return JSONResponse(PricesResponse(prices=rows, withheld=withheld).model_dump(mode='json'),
                        headers={'cache-control': 'no-store'})



def _release_all(releases: list) -> None:
    """Run the callbacks a caller collected. Reads no longer take an interactive permit, so the list stays empty; the Deck,
    Want List and Trade routes still pass one until their signatures are tidied (P9)."""
    for release in releases:
        release()
