"""One Edition's price as every route shows it, and the bounded reads that produce it; game-free.

A game passes in what is its own: ``read`` (its database, tables and query, usually over ``read_rows``), ``view`` (which
rows have no price and why, over ``quote`` for the rest), the ``Lane`` its PostgreSQL reads run in, and the time limit
(a request's ``Budget``, or seconds on a write path). Nothing here opens a database or names a table, so one game can
never answer with another's prices.

Contract: docs/prices.md.
"""
from collections.abc import Callable, Iterable
from datetime import datetime, timedelta, timezone
from decimal import ROUND_HALF_UP, Decimal, localcontext
from typing import Any, Literal
from uuid import UUID

import psycopg
from pydantic import BaseModel

from app.core.inventory.bounded_work import Lane, Late
from app.core.prices import quote_contract
from app.core.prices.cost import IncompleteReason
from app.core.prices.price_budget import Budget

STALE_AFTER = timedelta(hours=48)

Status = Literal['quote', 'unavailable', 'failed', 'pending']
Reason = Literal['not_found', 'no_price', 'unverified', 'quarantined', 'unspecified_variant', 'deadline', 'store_unavailable',
                 'validation_unavailable']

_CENT = Decimal('0.01')


def now() -> datetime:
    """Module clock for provider-age arithmetic; tests patch this."""
    return datetime.fromtimestamp(quote_contract.wall_ms() / 1000, timezone.utc)


class QuoteView(BaseModel):
    status: Status
    reason: Reason | None = None
    amount: str | None = None            # Exact decimal text from the record; never a float.
    display_amount: str | None = None    # The only rounded form ("$0.44" or "<$0.01").
    currency: Literal['USD'] = 'USD'
    provider_updated_at: str | None = None
    checked_at: str | None = None
    age: Literal['known', 'unknown'] = 'unknown'
    stale: bool | None = None            # True only when the quote is strictly more than 48 h old.


def format_usd(amount: Decimal) -> str:
    """Display rounding, and the only place it happens: half-up to cents; positive sub-cent amounts show '<$0.01'."""
    with localcontext() as context:
        context.prec = 40
        if 0 < amount < _CENT:
            return '<$0.01'
        return f'${amount.quantize(_CENT, rounding=ROUND_HALF_UP):,.2f}'


def _text(moment: datetime) -> str:
    return moment.astimezone(timezone.utc).isoformat().replace('+00:00', 'Z')


def unavailable(reason: Reason) -> QuoteView:
    return QuoteView(status='unavailable', reason=reason)


def failed(keys: Iterable, reason: Reason) -> dict:
    return {key: QuoteView(status='failed', reason=reason) for key in keys}


def quote(amount: Decimal | None, source_updated_at: datetime | None, seen_at: datetime | None, at: datetime) -> QuoteView:
    """The view of a stored amount, aged at ``at``; ``no_price`` when there is none or the amount grammar refuses it."""
    text = None if amount is None else format(amount.normalize(), 'f')
    if quote_contract.parse_amount(text) is None:
        return unavailable('no_price')
    return QuoteView(status='quote', amount=text, display_amount=format_usd(amount),
                     provider_updated_at=_text(source_updated_at) if source_updated_at else None,
                     checked_at=_text(seen_at) if seen_at else None,
                     age='known' if source_updated_at else 'unknown',
                     stale=(at - source_updated_at) > STALE_AFTER if source_updated_at else None)


# --- Reading ---------------------------------------------------------------------------------------------------
Read = Callable[[list[UUID], int], dict[UUID, Any]]   # (Edition ids, timeout in ms) -> the game's row by Edition id
View = Callable[[Any, datetime], QuoteView]           # (the game's row or None, when it was read) -> its price view


def read_rows(connect, query: str, ids: list[UUID], timeout_ms: int) -> dict[UUID, Any]:
    """``query``'s rows by ``id`` in one REPEATABLE READ snapshot of ``connect``'s database. The ids are its only
    parameter. libpq raises a connect timeout below two seconds to two; the caller's lane bounds the wait."""
    with connect(connect_timeout=2) as conn:
        conn.isolation_level = psycopg.IsolationLevel.REPEATABLE_READ
        with conn.transaction():
            conn.execute(f'SET LOCAL statement_timeout = {int(timeout_ms)}')
            conn.execute(f'SET LOCAL lock_timeout = {int(timeout_ms)}')
            return {row['id']: row for row in conn.execute(query, (ids,))}


def edition_quotes(edition_ids: Iterable[UUID], budget: Budget, *, read: Read, view: View, lane: Lane) -> dict[UUID, QuoteView]:
    """Price view per Edition id, in request order, within ``budget``. A read that fails or runs out of time withholds
    every row."""
    ids = list(dict.fromkeys(edition_ids))
    if budget.wait_remaining() <= 0:
        return failed(ids, 'deadline')
    try:
        found = lane.run(lambda: read(ids, budget.pg_timeout_ms()), budget.wait_remaining())
    except Late:
        return failed(ids, 'deadline')
    except (psycopg.Error, OSError, KeyError):
        return failed(ids, 'deadline' if budget.wait_remaining() <= 0 else 'validation_unavailable')
    at = now()
    views = {edition_id: view(found.get(edition_id), at) for edition_id in ids}
    if budget.expired():
        return failed(ids, 'deadline')
    return views


def stored_quotes(edition_ids: Iterable[UUID], wait_seconds: float, *, read: Read, view: View,
                  lane: Lane) -> dict[UUID, QuoteView] | None:
    """The same rows and labels for a write path that chooses by price but displays none. Returns None when PostgreSQL
    could not answer inside ``wait_seconds``: the caller cannot tell "unpriced" from "unread" then."""
    ids = list(dict.fromkeys(edition_ids))
    if not ids:
        return {}
    try:
        found = lane.run(lambda: read(ids, max(1, int(wait_seconds * 1000))), wait_seconds)
    except (Late, psycopg.Error, OSError, KeyError):
        return None
    at = now()
    return {edition_id: view(found.get(edition_id), at) for edition_id in ids}


class Uncaptured(Exception):
    """The inventory capture a cost is made from could not be read; ``reason`` is why the cost is incomplete."""

    def __init__(self, reason: IncompleteReason):
        super().__init__(reason)
        self.reason = reason


def capture_within[T](budget: Budget, lane: Lane, capture: Callable[[int], T]) -> T:
    """``capture(timeout in ms)`` inside ``budget``, or ``Uncaptured``. What the capture itself refuses, such as a 404
    for a foreign Deck, passes through. The capture must commit before it returns, so that no inventory lock or
    connection is held during the price read."""
    if budget.wait_remaining() <= 0:
        raise Uncaptured('deadline')
    try:
        return lane.run(lambda: capture(budget.pg_timeout_ms()), budget.wait_remaining())
    except Late:
        raise Uncaptured('deadline') from None
    except (psycopg.Error, OSError):
        raise Uncaptured('inventory_unavailable') from None
