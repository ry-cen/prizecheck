"""The Want List's cost, from its capture and its Editions' prices; game-free.

Every figure is ``app.core.prices.cost.summarize`` over its own copies, so the arithmetic, the statuses and the labels are
Deck cost's: an unpriced copy is never $0, and a row that could not be read in time makes only the figures containing it
``incomplete``. The answer names the setting, the revisions and the Deck Lists digest it was captured at, exactly as the
Want List does, so the page shows a cost only for the answer it drew.

A game captures the Want List (``want_list.capture_want_list`` under ``quotes.capture_within``), reads its own prices for
the combined total's Editions, and folds both here. It may pass its own subclasses of the answer and its sections with the
fields they add.

Contract: docs/prices.md ("Want List cost").
"""
from collections.abc import Callable
from uuid import UUID

from pydantic import BaseModel

from app.core.decks.copy_allocation import LineCount
from app.core.decks.want_list import WantListCapture
from app.core.inventory.settings import WantListCounting
from app.core.prices.cost import DeckCostFigures, IncompleteReason, summarize


class WantListLineCost(BaseModel):
    """One section line: its ``need`` copies at the Edition's price."""
    edition_id: UUID
    need: str
    price_each: str | None          # The per-copy display price of a priced Edition ("$0.25", "<$0.01"); else null.
    cost: DeckCostFigures


class WantListSectionCost(BaseModel):
    deck_id: UUID
    deck_list_revision: int
    cost: DeckCostFigures            # Every copy the Deck still needs; ``empty`` ($0.00) when it needs nothing.
    lines: list[WantListLineCost]    # One per line that still needs copies.


class WantListRowCost(BaseModel):
    """One combined-total row: the card's need across the shown Decks (the sum, or the largest need)."""
    edition_id: UUID
    need: str
    cost: DeckCostFigures


class WantListCost(BaseModel):
    deck_id: UUID | None             # The scope asked for, or null for All Decks.
    # What the figures were captured at, as ``GET /api/want-list`` names them; all null when nothing was captured.
    want_list_counting: WantListCounting | None
    settings_revision: int | None
    owner_revision: int | None
    deck_lists_digest: str | None
    total: DeckCostFigures           # The combined total (the scoped Deck's needs when scoped).
    sections: list[WantListSectionCost]
    combined: list[WantListRowCost]


def want_list_cost[Answer: WantListCost](
        capture: WantListCapture, needs: dict[UUID, list[LineCount]], total: list[tuple[UUID, int, list[LineCount]]],
        views: dict, *, section: type[WantListSectionCost] = WantListSectionCost, answer: type[Answer] = WantListCost,
        section_extra: Callable[[UUID], dict] = lambda deck: {}, **extra) -> Answer:
    """The cost of ``capture``: ``needs`` holds each shown Deck's lines, ``total`` is ``want_list.combined`` of them, and
    ``views`` prices every Edition in it. ``section_extra(deck)`` gives the fields a game's ``section`` adds."""
    def figure(quantities: dict) -> DeckCostFigures:
        return DeckCostFigures(**summarize(quantities, {key: views[key] for key in quantities}))

    def each(edition: UUID) -> str | None:
        view = views[edition]
        return view.display_amount if view.status == 'quote' else None

    sections = [section(
        deck_id=deck.id, deck_list_revision=deck.deck_list_revision,
        cost=figure({line.edition_id: line.need for line in needs[deck.id]}),
        lines=[WantListLineCost(edition_id=line.edition_id, need=str(line.need), price_each=each(line.edition_id),
                                cost=figure({line.edition_id: line.need})) for line in needs[deck.id]],
        **section_extra(deck.id)) for deck in capture.shown()]
    rows = [WantListRowCost(edition_id=edition, need=str(need), cost=figure({edition: need}))
            for edition, need, _ in total]
    return answer(deck_id=capture.scope, want_list_counting=capture.counting,
                  settings_revision=capture.settings_revision, owner_revision=capture.owner_revision,
                  deck_lists_digest=capture.deck_lists_digest,
                  total=figure({edition: need for edition, need, _ in total}), sections=sections, combined=rows, **extra)


def uncaptured_want_list_cost[Answer: WantListCost](scope: UUID | None, reason: IncompleteReason, *,
                                                    answer: type[Answer] = WantListCost, **extra) -> Answer:
    """Nothing was captured: the total is incomplete with no copy count and no coverage, and nothing else is answered."""
    return answer(deck_id=scope, want_list_counting=None, settings_revision=None, owner_revision=None,
                  deck_lists_digest=None, total=DeckCostFigures(status='incomplete', reason=reason), sections=[],
                  combined=[], **extra)
