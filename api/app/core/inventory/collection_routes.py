"""Collection reads for a game with no card facets: the Holding listing, one Edition's Holdings, the owned sets and the
owner revision. Pokémon serves the same paths from its own module, whose listing adds its card facets."""
from uuid import UUID

from fastapi import APIRouter, Depends, Query

from app.core.game_runtime import GameRuntime, game_runtime, verified_user
from app.core.inventory import collection as reads
from app.core.inventory.collection import (CollectionHoldingPage, CollectionHoldingView, CollectionRevision,
                                           CollectionSetList, Distribution, HoldingSort, views)

router = APIRouter(prefix='/api/collection', tags=['collection'])


@router.get('/editions/{edition_id}', response_model=Distribution)
def distribution(edition_id: UUID, user_id: str = Depends(verified_user), game: GameRuntime = Depends(game_runtime)):
    return reads.distribution(edition_id, user_id, connect=game.connect)


@router.get('/holdings', response_model=CollectionHoldingPage)
def collection_holdings(location_id: UUID | None = None,
                        sort: HoldingSort = 'name-asc',
                        name: str = Query(default='', max_length=120),
                        set_id: str = Query(default='', max_length=80),
                        cursor: str | None = Query(default=None, max_length=4096),
                        user_id: str = Depends(verified_user),
                        game: GameRuntime = Depends(game_runtime)):
    page = reads.collection_holdings(location_id, sort, name, set_id, cursor, user_id,
                                     connect=game.connect, cursor_secret=game.cursor_secret,
                                     name_conditions=reads.spelled_name,
                                     facet_columns='', facet_joins='', facet_conditions='', facet_params=[],
                                     facet_context=[])
    return CollectionHoldingPage(**{**page, 'holdings': views(page['holdings'], CollectionHoldingView)})


@router.get('/sets', response_model=CollectionSetList)
def collection_sets(location_id: UUID | None = None, user_id: str = Depends(verified_user),
                    game: GameRuntime = Depends(game_runtime)):
    """The sets of the cards in All owned or one Storage Leaf, once each, for the workspace Set filter.
    Search and filters don't narrow it, so every choice stays offered."""
    return reads.collection_sets(location_id, user_id, connect=game.connect)


@router.get('/revision', response_model=CollectionRevision)
def collection_revision(user_id: str = Depends(verified_user), game: GameRuntime = Depends(game_runtime)):
    """The owner revision alone: one row, no lock. The workspace reads it when a tab regains focus to
    notice changes made elsewhere."""
    return reads.collection_revision(user_id, connect=game.connect)
