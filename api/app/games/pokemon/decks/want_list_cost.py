"""The Want List's cost (decklist import #210; spec "The Want List", ``GET /api/want-list/cost``).

``GET /api/want-list/cost`` (optional ``deck=<id>``) prices what ``GET /api/want-list`` shows for the same scope: the
combined total, each Deck's section and each of their lines, and each combined row, every figure with Pricing Coverage.
It is a separate request so the page draws before prices arrive.

It is budgeted like Deck cost (``deck_cost``): one capture (``want_list_capture.capture_want_list`` under
``quotes.capture_within``, committed and unlocked before the price read), then one ``prices.private_edition_quotes`` call
over every distinct Edition the scope still needs: one PostgreSQL read of the stored prices (ADR 0019), inside the one
gateway budget of this request. Editions the Collection already covers are not read: only what is bought is priced.

The game-free figures and answer are ``app.core.decks.want_list_cost``; this module binds them to Pokémon's capture and
prices and adds what only Pokémon has. Nothing is stored.

Cheaper versions (#794), only with ``cheaper=true`` (the Want List page asks; the Deck page's Want List panel does not):
one catalog read finds the playable versions of every Edition still needed (``cheaper_versions.read_playable``, on its own
share of the budget) and the one price read covers them too. Each section says what switching its copies
saves and which switches that takes, against its Deck's Deck List; the combined total says what switching its rows
saves.

Contract: docs/prices.md ("Want List cost").
"""
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import JSONResponse
from starlette.background import BackgroundTask

from app.games.pokemon.prices import prices
from app.core.prices.cost import CheaperSaving, CheaperVersions, Playable, cheaper_versions
from app.games.pokemon.decks.cheaper_versions import read_playable
from app.identity import verified_user
from app.core.prices.price_budget import Budget, trusted_budget
from app.core.prices.quotes import Uncaptured, capture_within
from app.core.decks import want_list_cost as core
from app.core.decks.want_list import combined
from app.games.pokemon.decks.want_list_capture import capture_want_list

router = APIRouter(prefix='/api/want-list', tags=['want-list'])


class WantListSectionCost(core.WantListSectionCost):
    cheaper_versions: CheaperVersions | None     # Only when asked for.


class WantListCost(core.WantListCost):
    sections: list[WantListSectionCost]
    cheaper_total: CheaperSaving | None  # What switching the combined total's copies saves; only when asked for.


def want_list_cost(user_id: str, scope: UUID | None, budget: Budget, releases: list,
                   cheaper: bool = False) -> WantListCost:
    """The cost of the Want List in ``scope`` inside ``budget``, and with ``cheaper`` what cheaper versions save. Raises
    the capture's 404 for a scope that isn't one of the owner's Decks."""
    try:
        capture = capture_within(budget, prices.POSTGRES_LANE,
                                 lambda timeout_ms: capture_want_list(user_id, scope, timeout_ms))
    except Uncaptured as late:
        return core.uncaptured_want_list_cost(
            scope, late.reason, answer=WantListCost,
            cheaper_total=CheaperSaving(status='incomplete', reason=late.reason) if cheaper else None)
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

    def section_extra(deck_id: UUID) -> dict:
        if not cheaper:
            return {'cheaper_versions': None}
        listed = {edition: line.quantity for (deck, edition), line in capture.allocation.lines.items() if deck == deck_id}
        return {'cheaper_versions': cheaper_versions({line.edition_id: line.need for line in needs[deck_id]}, views,
                                                     playable, listed)}

    return core.want_list_cost(
        capture, needs, total, views, section=WantListSectionCost, answer=WantListCost, section_extra=section_extra,
        cheaper_total=CheaperSaving(**cheaper_versions(needed, views, playable).model_dump(exclude={'lines'}))
        if cheaper else None)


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
