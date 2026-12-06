"""Standing for Sort Unsorted (scan sorting spec "Standing"): ``POST /api/sorting/standing {location_id, cursor}``.

Each page answers, for up to ``PAGE_SIZE`` Card Editions the collector holds in one of their Storage Leaves that isn't
a Deck, in Edition id order, the facts the web app's ``routeCopies`` needs: ``owned_outside`` and ``deck_need`` from
``core.decks.deck_need`` with that Location as the scope, and ``price_cents``.

It is budgeted like Want List cost (``want_list_cost``): one inventory read under the owner lock, bounded by the
request's ``Budget`` and committed before the price read, then one ``prices.private_edition_quotes`` call for the page's
Editions. A quote that is unpriced, or not read in time, is ``null``, and the answer never says why. An inventory read
that doesn't finish in time is 503 ``INVENTORY_TEMPORARILY_UNAVAILABLE``.

Each page carries ``owner_revision``. A cursor stays valid when the Collection changes: the web app compares the pages'
revisions and reads every page again when they differ. Read-only: nothing is stored.
"""
from dataclasses import dataclass
from decimal import ROUND_HALF_UP, Decimal
from uuid import UUID

import psycopg
from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict

from app.core.decks.deck_need import Standing, read_standing
from app.core.ops.api_errors import api_error
from app.core.prices.price_budget import Budget, trusted_budget
from app.db import connect
from app.games.pokemon.prices import prices
from app.identity import verified_user
from app.location_tree import owner_and_rows

router = APIRouter(prefix='/api/sorting', tags=['sorting'])

PAGE_SIZE = 100


class StandingRequest(BaseModel):
    model_config = ConfigDict(extra='forbid')
    location_id: UUID
    cursor: str | None = None        # ``next_cursor`` of the previous page; null for the first.


class EditionStanding(BaseModel):
    edition_id: UUID
    owned_outside: str               # Copies the collector owns outside the Location, Decks and lent copies included.
    deck_need: str                   # Copies the Decks are short that no Spare Copy outside the Location can fill,
                                     # at most the Location's copies no Loan or Trade promises.
    price_cents: str | None          # The price estimate in US cents, or null.


class SortingStanding(BaseModel):
    location_id: UUID
    owner_revision: int
    editions: list[EditionStanding]  # The Editions the Location holds, in Edition id order.
    next_cursor: str | None          # Null on the last page.


@dataclass(frozen=True)
class _Page:
    owner_revision: int
    editions: list[UUID]             # In Edition id order.
    standing: dict[UUID, Standing]
    next_cursor: str | None


def _after(cursor: str | None) -> UUID | None:
    if cursor is None:
        return None
    try:
        return UUID(cursor)
    except ValueError:
        api_error(400, 'INVALID_CURSOR')


def _read_page(user_id: str, location_id: UUID, after: UUID | None, timeout_ms: int) -> _Page:
    with connect() as conn, conn.transaction():
        conn.execute(f'SET LOCAL statement_timeout = {max(1, int(timeout_ms))}')
        conn.execute(f'SET LOCAL lock_timeout = {max(1, int(timeout_ms))}')
        revision, rows = owner_and_rows(conn, user_id)
        if location_id not in rows:
            api_error(404, 'LOCATION_NOT_FOUND')
        if rows[location_id]['kind'] != 'storage_leaf':
            api_error(409, 'NOT_STORAGE_LEAF')
        later = ' AND edition_id>%s' if after else ''
        editions = [row['edition_id'] for row in conn.execute(
            f'SELECT edition_id FROM holding WHERE owner_id=%s AND location_id=%s{later} ORDER BY edition_id LIMIT %s',
            (user_id, location_id, *([after] if after else []), PAGE_SIZE + 1))]
        more = len(editions) > PAGE_SIZE
        editions = editions[:PAGE_SIZE]
        return _Page(owner_revision=revision, editions=editions,
                     standing=read_standing(conn, user_id, editions, location_id),
                     next_cursor=str(editions[-1]) if more else None)


def _cents(view: prices.QuoteView) -> str | None:
    if view.status != 'quote' or view.amount is None:
        return None
    return str(int((Decimal(view.amount) * 100).quantize(Decimal(1), rounding=ROUND_HALF_UP)))


def sorting_standing(user_id: str, command: StandingRequest, budget: Budget) -> SortingStanding:
    after = _after(command.cursor)
    try:
        page = prices._bounded(lambda: _read_page(user_id, command.location_id, after, budget.pg_timeout_ms()),
                               budget.wait_remaining())
    except (prices._Late, psycopg.Error, OSError):
        api_error(503, 'INVENTORY_TEMPORARILY_UNAVAILABLE')
    # The read committed: no inventory lock or connection is held from here on.
    views = prices.private_edition_quotes(page.editions, budget) if page.editions else {}
    return SortingStanding(
        location_id=command.location_id, owner_revision=page.owner_revision, next_cursor=page.next_cursor,
        editions=[EditionStanding(edition_id=edition, owned_outside=str(page.standing[edition].owned_outside),
                                  deck_need=str(page.standing[edition].deck_need), price_cents=_cents(views[edition]))
                  for edition in page.editions])


@router.post('/standing', response_model=SortingStanding)
def sorting_standing_route(command: StandingRequest, user_id: str = Depends(verified_user),
                           budget: Budget = Depends(trusted_budget)):
    if budget.caller != f'user:{user_id}':
        raise HTTPException(401, 'Authentication required')
    return JSONResponse(sorting_standing(user_id, command, budget).model_dump(mode='json'),
                        headers={'cache-control': 'no-store'})
