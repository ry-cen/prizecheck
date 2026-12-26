"""Riftbound's Want List cost: ``GET /api/want-list/cost`` prices what ``GET /api/want-list`` shows for the same scope
(``deck=<id>``, or every Deck). The capture, the figures and the answer are ``app.core.decks``; this module binds them to
Riftbound's database and prices. Nothing is stored.

Contract: docs/prices.md ("Riftbound").
"""
from uuid import UUID

from fastapi import APIRouter, Depends
from fastapi.responses import JSONResponse

from app.core.decks import want_list_cost as core
from app.core.decks.want_list import capture_want_list, combined
from app.core.prices.price_budget import Budget
from app.core.prices.quotes import Uncaptured, capture_within
from app.games.riftbound import prices
from app.games.riftbound.identity import verified_user
from app.games.riftbound.runtime import RIFTBOUND

router = APIRouter(prefix='/api/want-list', tags=['want-list'])


def want_list_cost(user_id: str, scope: UUID | None, budget: Budget) -> core.WantListCost:
    """The cost of the Want List in ``scope`` inside ``budget``. Raises the capture's 404 for a scope that isn't one of the
    owner's Decks."""
    try:
        # The connect timeout ends an abandoned capture that no database answers, so it can't keep its place in the lane.
        capture = capture_within(budget, prices.POSTGRES_LANE, lambda timeout_ms: capture_want_list(
            user_id, scope, connect=lambda: RIFTBOUND.connect(connect_timeout=2),
            root_unsorted=RIFTBOUND.root_unsorted, timeout_ms=timeout_ms))
    except Uncaptured as late:
        return core.uncaptured_want_list_cost(scope, late.reason)
    # The capture committed: no inventory lock or connection is held from here on.
    needs = {deck.id: capture.needs(deck.id) for deck in capture.shown()}
    total = combined(capture, needs)
    views = prices.edition_quotes([edition for edition, _, _ in total], budget) if total else {}
    return core.want_list_cost(capture, needs, total, views)


@router.get('/cost', response_model=core.WantListCost)
def want_list_cost_route(deck: UUID | None = None, user_id: str = Depends(verified_user)):
    cost = want_list_cost(user_id, deck, prices.own_budget(user_id))
    return JSONResponse(cost.model_dump(mode='json'), headers={'cache-control': 'no-store'})
