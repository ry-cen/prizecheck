"""Estimated Deck Cost and Pricing Coverage of one private Deck, from its capture and its Editions' prices; game-free.

The answer holds three figures over the same price views. The top-level fields are the Estimated Deck Cost of the
Deck's Holdings. ``deck_list_cost`` covers every Deck List line, and ``cost_to_complete`` only the copies each line still
needs under the account's Want List counting setting. Each is folded from its own rows only
(``app.core.prices.cost.summarize``), so a failed row makes incomplete only the figures that contain it.

A game captures the Deck (``deck_list_capture`` under ``quotes.capture_within``), reads its own prices for
``DeckCopies``' Editions, and folds both here. It may pass its own subclass of ``DeckCost`` and that model's extra fields.

Contract: docs/prices.md ("Deck cost").
"""
from dataclasses import dataclass
from typing import Literal
from uuid import UUID

from pydantic import BaseModel

from app.core.decks.deck_list_capture import DeckListCapture
from app.core.inventory.settings import WantListCounting
from app.core.prices.cost import CostStatus, DeckCostFigures, IncompleteReason, summarize


class DeckCost(BaseModel):
    deck_id: UUID
    status: CostStatus
    reason: IncompleteReason | None = None
    owner_revision: int | None = None        # The inventory revision the cost belongs to; None when nothing was captured.
    total_copies: str | None = None          # Every copy in the Deck (base-10 integer); None only when the capture failed.
    priced_copies: str | None = None         # The coverage numerator; None unless every row was evaluated.
    stale_copies: str | None = None          # Priced copies whose provider quote is over 48 hours old.
    unknown_age_copies: str | None = None    # Priced copies whose provider quote time is unknown.
    fallback_copies: str | None = None       # Always "0" now that no read refreshes (ADR 0019); kept for the clients.
    amount: str | None = None                # Exact decimal subtotal of the priced copies.
    display_amount: str | None = None        # The only rounded form.
    currency: Literal['USD'] = 'USD'
    # Deck Lists 08. The fields above stay the cost of the Deck's Holdings for today's client; the planned UI overhaul
    # moves to these and retires them.
    deck_list_revision: int | None = None    # The Deck List revision the figures belong to; None when nothing was captured.
    deck_list_cost: DeckCostFigures          # Every Deck List line at its full quantity.
    cost_to_complete: DeckCostFigures        # Only the copies still needed; ``empty`` ($0.00) when nothing needs buying.
    # Decklist import #208: the Want List counting setting ``cost_to_complete`` follows and the settings revision it was
    # read at (the setting moves neither revision above); None when nothing was captured.
    want_list_counting: WantListCounting | None = None
    settings_revision: int | None = None


@dataclass(frozen=True)
class DeckCopies:
    """The copies each figure prices, by Edition."""
    held: dict[UUID, int]
    listed: dict[UUID, int]
    missing: dict[UUID, int]    # Only the Editions with a copy still needed.


def deck_copies(captured: DeckListCapture) -> DeckCopies:
    return DeckCopies(held=captured.holdings, listed={line.edition_id: line.quantity for line in captured.lines},
                      missing={line.edition_id: line.need for line in captured.lines if line.need > 0})


def deck_cost[Answer: DeckCost](deck_id: UUID, captured: DeckListCapture, copies: DeckCopies, views: dict, *,
                                answer: type[Answer] = DeckCost, **extra) -> Answer:
    """The cost of ``captured``, whose ``copies`` are priced by ``views`` (which hold every Edition in them)."""
    def figures(quantities: dict) -> dict:
        return summarize(quantities, {key: views[key] for key in quantities})

    return answer(deck_id=deck_id, owner_revision=captured.owner_revision,
                  deck_list_revision=captured.deck_list_revision, want_list_counting=captured.want_list_counting,
                  settings_revision=captured.settings_revision, **figures(copies.held),
                  deck_list_cost=DeckCostFigures(**figures(copies.listed)),
                  cost_to_complete=DeckCostFigures(**figures(copies.missing)), **extra)


def uncaptured_deck_cost[Answer: DeckCost](deck_id: UUID, reason: IncompleteReason, *,
                                           answer: type[Answer] = DeckCost, **extra) -> Answer:
    """Nothing was captured: every figure is incomplete for the same reason, with no total and no coverage."""
    figures = DeckCostFigures(status='incomplete', reason=reason)
    return answer(deck_id=deck_id, status='incomplete', reason=reason, deck_list_cost=figures,
                  cost_to_complete=figures, **extra)
