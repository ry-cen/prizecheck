"""Estimated Deck Cost and Pricing Coverage for one complete private Deck (ticket 09), with the Deck List cost and the
cost to complete it (Deck Lists 08).

One access is one consistent capture of the Deck's Holdings and Deck List (``deck_list_capture.capture_deck_list``,
committed and unlocked before the price read), then one ``prices.private_edition_quotes`` call over every distinct
Edition the Deck holds or lists: one PostgreSQL read of the stored prices (ADR 0019), inside the one gateway budget of
this request. The Deck is never split into 64-Edition requests and never priced per Edition.

Three figures share those views. The top-level fields are the Estimated Deck Cost of the Deck's Holdings, unchanged
for today's client. ``deck_list_cost`` covers every Deck List line and ``cost_to_complete`` only the copies each line
still needs under the account's Want List counting setting (``copy_allocation``, decklist import #208): copies the
setting counts as owned cost nothing there, since they would be moved in rather than bought. Each figure is folded from
its own rows only, so a failed row makes incomplete only the figures that contain it.

Arithmetic is exact: quantities are Python integers (base-10 strings on the wire) and quote amounts are integer
micro-dollars, so neither a bigint quantity nor a long sum can lose a digit. The only rounding is the final display.

Coverage is numeric only after every row was evaluated. A row whose cache could not be read or validated in time
(``deadline``, ``store_unavailable``, ``validation_unavailable``) makes the whole answer ``incomplete``: no subtotal and
no coverage, only the copy total. Refresh labels (``busy``, ``timeout``, ...) never make it incomplete: those rows keep
their labelled cached view and are counted like any other.

The fold (`summarize`, in `app.core.prices.cost`) is shared with the Want List, Trade value and Published Deck routes.

Cheaper versions (#794), only with ``cheaper=true`` (the deck builder asks; the Decks index, the Deck heading and the
Collection banner do not): between the capture and the price read, one catalog read finds the playable versions of every
Deck List line (``cheaper_versions.read_playable``, on its own share of the budget), and the one price read covers them
too. ``cheaper_versions`` is what switching ``cost_to_complete``'s copies to the cheapest priced version saves, so a line
owned in full saves nothing; ``cheapest_versions`` names every line's cheapest priced version, owned or not, for the copy
sheet's swap list.

Contract: docs/prices.md ("Deck cost").
"""
from uuid import UUID

import psycopg
from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import JSONResponse
from starlette.background import BackgroundTask

from app.core.prices.cost import (
    CheaperVersions, CheapestVersion, DeckCost, DeckCostFigures, Playable, cheaper_versions, cheapest_version,
    summarize,
)
from app.core.decks.deck_list_capture import capture_deck_list
from app.identity import verified_user
from app.games.pokemon.decks.cheaper_versions import read_playable
from app.games.pokemon.prices import prices
from app.core.prices.price_budget import Budget, trusted_budget

router = APIRouter(prefix='/api/decks', tags=['decks'])


def _uncaptured(deck_id: UUID, reason: str, cheaper: bool) -> DeckCost:
    """Nothing was captured: every figure is incomplete for the same reason, with no total and no coverage."""
    figures = DeckCostFigures(status='incomplete', reason=reason)
    return DeckCost(deck_id=deck_id, status='incomplete', reason=reason, deck_list_cost=figures,
                    cost_to_complete=figures,
                    cheaper_versions=CheaperVersions(status='incomplete', reason=reason) if cheaper else None)


def private_deck_cost(deck_id: UUID, user_id: str, budget: Budget, releases: list, cheaper: bool = False) -> DeckCost:
    """The cost of one private Deck's Holdings, its Deck List and its not-owned copies, inside ``budget``, and with
    ``cheaper`` what cheaper versions of those copies save. Raises the capture's 404 for a foreign Deck."""
    if budget.wait_remaining() <= 0:
        return _uncaptured(deck_id, 'deadline', cheaper)
    try:
        captured = prices._bounded(lambda: capture_deck_list(deck_id, user_id, budget.pg_timeout_ms()),
                                   budget.wait_remaining())
    except prices._Late:
        return _uncaptured(deck_id, 'deadline', cheaper)
    except (psycopg.Error, OSError):
        return _uncaptured(deck_id, 'inventory_unavailable', cheaper)
    # The capture committed: no inventory lock or connection is held from here on.
    held = captured.holdings
    listed = {line.edition_id: line.quantity for line in captured.lines}
    missing = {line.edition_id: line.need for line in captured.lines if line.need > 0}
    playable = read_playable(listed, budget) if cheaper else Playable()
    versions = [version for found in playable.versions.values() for version in found]
    editions = list(dict.fromkeys([*held, *listed, *versions]))
    # One read, one admission and at most one wait for every Edition the Deck holds or lists and their playable
    # versions; none for an empty Deck.
    views = prices.private_edition_quotes(editions, budget, releases) if editions else {}
    cheapest = {edition: cheapest_version(found, views) for edition, found in playable.versions.items()}

    def figures(quantities: dict) -> dict:
        return summarize(quantities, {key: views[key] for key in quantities})

    return DeckCost(deck_id=deck_id, owner_revision=captured.owner_revision,
                    deck_list_revision=captured.deck_list_revision, want_list_counting=captured.want_list_counting,
                    settings_revision=captured.settings_revision, **figures(held),
                    deck_list_cost=DeckCostFigures(**figures(listed)),
                    cost_to_complete=DeckCostFigures(**figures(missing)),
                    cheaper_versions=cheaper_versions(missing, views, playable, listed) if cheaper else None,
                    cheapest_versions=[CheapestVersion(edition_id=edition, cheapest_edition_id=found)
                                       for edition, found in cheapest.items() if found is not None])


@router.get('/{deck_id}/cost', response_model=DeckCost)
def deck_cost(deck_id: UUID, cheaper: bool = False, user_id: str = Depends(verified_user),
              budget: Budget = Depends(trusted_budget)):
    # A synchronous route on purpose: the HTTP record-store adapter refuses to run on an event loop. The budget signs
    # the path, not the query; ``cheaper`` only adds figures to the caller's own Deck.
    if budget.caller != f'user:{user_id}':
        raise HTTPException(401, 'Authentication required')
    releases: list = []
    try:
        cost = private_deck_cost(deck_id, user_id, budget, releases, cheaper)
    except BaseException:
        prices._release_all(releases)
        raise
    return JSONResponse(cost.model_dump(mode='json'), headers={'cache-control': 'no-store'},
                        background=BackgroundTask(prices._release_all, releases))
