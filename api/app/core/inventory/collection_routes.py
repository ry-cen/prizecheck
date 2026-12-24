"""Collection reads without a game's card facets: one Edition's Holdings, the owned sets and the owner revision. Each game
serves its own Holding listing, whose filters are its card facets, and Pokémon serves these from its own module too."""
from uuid import UUID

from fastapi import APIRouter, Depends

from app.core.game_runtime import GameRuntime, game_runtime, verified_user
from app.core.inventory import collection as reads
from app.core.inventory.collection import CollectionRevision, CollectionSetList, Distribution

router = APIRouter(prefix='/api/collection', tags=['collection'])


@router.get('/editions/{edition_id}', response_model=Distribution)
def distribution(edition_id: UUID, user_id: str = Depends(verified_user), game: GameRuntime = Depends(game_runtime)):
    return reads.distribution(edition_id, user_id, connect=game.connect)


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
