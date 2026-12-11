"""The Want List's cost (decklist import #210; spec "The Want List", ``GET /api/want-list/cost``).

``GET /api/want-list/cost`` (optional ``deck=<id>``) prices what ``GET /api/want-list`` shows for the same scope: the
combined total, each Deck's section and each of their lines, and each combined row, every figure with Pricing Coverage.
It is a separate request so the page draws before prices arrive.

It is budgeted like Deck cost (``deck_cost``): one capture (``want_list_capture.capture_want_list`` under
``prices._bounded``, committed and unlocked before the price read), then one ``prices.private_edition_quotes`` call
over every distinct Edition the scope still needs: one PostgreSQL read of the stored prices (ADR 0019), inside the one
gateway budget of this request. Editions the Collection already covers are not read: only what is bought is priced.

Every figure is ``core.prices.cost.summarize`` over its own copies, so the arithmetic, the statuses and the labels are Deck
cost's: an unpriced copy is never $0, and a row that could not be read in time makes only the figures containing it
``incomplete``. The answer names the setting, the revisions and the Deck Lists digest it was captured at, exactly as the
Want List does, so the page shows a cost only for the answer it drew. Nothing is stored.

Cheaper versions (#794), only with ``cheaper=true`` (the Want List page asks; the Deck page's Want List panel does not):
one catalog read finds the playable versions of every Edition still needed (``cheaper_versions.read_playable``, on its own
share of the budget) and the one price read covers them too. Each section says what switching its copies
saves and which switches that takes, against its Deck's Deck List; the combined total says what switching its rows
saves.

Contract: docs/prices.md ("Want List cost").
"""
from uuid import UUID

import psycopg
from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import JSONResponse
from pydantic import BaseModel
from starlette.background import BackgroundTask

from app.games.pokemon.prices import prices
from app.core.prices.cost import (
    CheaperSaving, CheaperVersions, DeckCostFigures, Playable, cheaper_versions, summarize,
)
from app.games.pokemon.decks.cheaper_versions import read_playable
from app.identity import verified_user
from app.core.prices.price_budget import Budget, trusted_budget
from app.core.inventory.settings import WantListCounting
from app.core.decks.want_list import combined
from app.games.pokemon.decks.want_list_capture import capture_want_list

router = APIRouter(prefix='/api/want-list', tags=['want-list'])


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
    cheaper_versions: CheaperVersions | None     # Only when asked for.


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
    cheaper_total: CheaperSaving | None  # What switching the combined total's copies saves; only when asked for.


def _uncaptured(scope: UUID | None, reason: str, cheaper: bool) -> WantListCost:
    """Nothing was captured: the total is incomplete with no copy count and no coverage, and nothing else is answered."""
    return WantListCost(deck_id=scope, want_list_counting=None, settings_revision=None, owner_revision=None,
                        deck_lists_digest=None, total=DeckCostFigures(status='incomplete', reason=reason), sections=[],
                        combined=[],
                        cheaper_total=CheaperSaving(status='incomplete', reason=reason) if cheaper else None)


def want_list_cost(user_id: str, scope: UUID | None, budget: Budget, releases: list,
                   cheaper: bool = False) -> WantListCost:
    """The cost of the Want List in ``scope`` inside ``budget``, and with ``cheaper`` what cheaper versions save. Raises
    the capture's 404 for a scope that isn't one of the owner's Decks."""
    if budget.wait_remaining() <= 0:
        return _uncaptured(scope, 'deadline', cheaper)
    try:
        capture = prices._bounded(lambda: capture_want_list(user_id, scope, budget.pg_timeout_ms()),
                                  budget.wait_remaining())
    except prices._Late:
        return _uncaptured(scope, 'deadline', cheaper)
    except (psycopg.Error, OSError):
        return _uncaptured(scope, 'inventory_unavailable', cheaper)
    # The capture committed: no inventory lock or connection is held from here on.
    needs = {deck.id: capture.needs(deck.id) for deck in capture.shown()}
    total = combined(capture, needs)
    needed = {edition: need for edition, need, _ in total}
    playable = read_playable(needed, budget) if cheaper else Playable()
    versions = [version for found in playable.versions.values() for version in found]
    editions = list(dict.fromkeys([*needed, *versions]))
    # One read, one admission and at most one wait for every Edition still needed and its playable versions; none when
    # nothing is.
    views = prices.private_edition_quotes(editions, budget, releases) if editions else {}

    def figure(quantities: dict) -> DeckCostFigures:
        return DeckCostFigures(**summarize(quantities, {key: views[key] for key in quantities}))

    def listed(deck_id: UUID) -> dict:
        return {edition: line.quantity for (deck, edition), line in capture.allocation.lines.items() if deck == deck_id}

    def each(edition: UUID) -> str | None:
        view = views[edition]
        return view.display_amount if view.status == 'quote' else None

    sections = [WantListSectionCost(
        deck_id=deck.id, deck_list_revision=deck.deck_list_revision,
        cost=figure({line.edition_id: line.need for line in needs[deck.id]}),
        lines=[WantListLineCost(edition_id=line.edition_id, need=str(line.need), price_each=each(line.edition_id),
                                cost=figure({line.edition_id: line.need})) for line in needs[deck.id]],
        cheaper_versions=cheaper_versions({line.edition_id: line.need for line in needs[deck.id]}, views, playable,
                                          listed(deck.id)) if cheaper else None)
        for deck in capture.shown()]
    rows = [WantListRowCost(edition_id=edition, need=str(need), cost=figure({edition: need}))
            for edition, need, _ in total]
    return WantListCost(deck_id=capture.scope, want_list_counting=capture.counting,
                        settings_revision=capture.settings_revision, owner_revision=capture.owner_revision,
                        deck_lists_digest=capture.deck_lists_digest, total=figure(needed), sections=sections,
                        combined=rows,
                        cheaper_total=CheaperSaving(**cheaper_versions(needed, views, playable).model_dump(
                            exclude={'lines'})) if cheaper else None)


@router.get('/cost', response_model=WantListCost)
def want_list_cost_route(deck: UUID | None = None, cheaper: bool = False, user_id: str = Depends(verified_user),
                         budget: Budget = Depends(trusted_budget)):
    # A synchronous route on purpose: the HTTP record-store adapter refuses to run on an event loop. The budget signs the
    # path, not the query; ``deck`` is the caller's own scope, and a Deck that isn't theirs is 404 once the capture runs.
    # ``cheaper`` only adds figures.
    if budget.caller != f'user:{user_id}':
        raise HTTPException(401, 'Authentication required')
    releases: list = []
    try:
        cost = want_list_cost(user_id, deck, budget, releases, cheaper)
    except BaseException:
        prices._release_all(releases)
        raise
    return JSONResponse(cost.model_dump(mode='json'), headers={'cache-control': 'no-store'},
                        background=BackgroundTask(prices._release_all, releases))
