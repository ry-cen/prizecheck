"""Riftbound's Estimated Deck Cost and Pricing Coverage of one private Deck, with its Deck List cost and the cost to
complete it (#1010).

The figures and the answer are ``app.core.decks.deck_cost``; this module binds them to Riftbound's database and prices. One
request captures the Deck, commits, and then reads every price it needs in one query, all inside the route's own three
seconds.

Contract: docs/prices.md ("Riftbound").
"""
from uuid import UUID

from fastapi import APIRouter, Depends
from fastapi.responses import JSONResponse

from app.core.decks import deck_cost as core
from app.core.decks.deck_list_capture import capture_deck_list
from app.core.prices.price_budget import Budget
from app.core.prices.quotes import Uncaptured, capture_within
from app.games.riftbound import prices
from app.games.riftbound.identity import verified_user
from app.games.riftbound.runtime import RIFTBOUND

router = APIRouter(prefix='/api/decks', tags=['decks'])


def private_deck_cost(deck_id: UUID, user_id: str, budget: Budget) -> core.DeckCost:
    """The cost of one private Deck inside ``budget``. Raises the capture's 404 for a foreign Deck."""
    try:
        # The connect timeout ends an abandoned capture that no database answers, so it can't keep its place in the lane.
        captured = capture_within(budget, prices.POSTGRES_LANE, lambda timeout_ms: capture_deck_list(
            deck_id, user_id, connect=lambda: RIFTBOUND.connect(connect_timeout=2),
            root_unsorted=RIFTBOUND.root_unsorted, timeout_ms=timeout_ms))
    except Uncaptured as late:
        return core.uncaptured_deck_cost(deck_id, late.reason)
    # The capture committed: no inventory lock or connection is held from here on.
    copies = core.deck_copies(captured)
    editions = list(dict.fromkeys([*copies.held, *copies.listed]))
    views = prices.edition_quotes(editions, budget) if editions else {}
    return core.deck_cost(deck_id, captured, copies, views)


@router.get('/{deck_id}/cost', response_model=core.DeckCost)
def deck_cost(deck_id: UUID, user_id: str = Depends(verified_user)):
    cost = private_deck_cost(deck_id, user_id, prices.own_budget(user_id))
    return JSONResponse(cost.model_dump(mode='json'), headers={'cache-control': 'no-store'})
