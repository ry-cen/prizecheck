"""Riftbound's Collection listing: core's Holding listing with the Catalog's card filters.

``type``, ``domain`` and the cost bounds mean what they do in the Catalog (``catalog/browse.py``). A held card without a facts
row is listed while they are all off."""
from uuid import UUID

from fastapi import APIRouter, Depends, Query

from app.core.game_runtime import GameRuntime, game_runtime, verified_user
from app.core.inventory import collection as reads
from app.core.inventory.collection import CollectionHoldingPage, CollectionHoldingView, HoldingSort, views
from app.games.riftbound.catalog.browse import NO_NUL, CostBound
from app.games.riftbound.catalog.model import types_within

router = APIRouter(prefix='/api/collection', tags=['collection'])

FACET_JOINS = '  LEFT JOIN riftbound_card_facts f ON f.printing_id=p.id'


def facet_conditions(card_type, domain, energy_min, energy_max, power_min, power_max):
    conditions, params = '', []
    if card_type:
        conditions += ' AND f.card_types && %s::text[]'; params.append(list(types_within(card_type)))
    if domain:
        conditions += ' AND %s=ANY(f.domains)'; params.append(domain)
    for bound, condition in ((energy_min, 'f.energy_cost>=%s'), (energy_max, 'f.energy_cost<=%s'),
                             (power_min, 'f.power_cost>=%s'), (power_max, 'f.power_cost<=%s')):
        if bound is not None:
            conditions += f' AND {condition}'; params.append(bound)
    return conditions, params


@router.get('/holdings', response_model=CollectionHoldingPage)
def collection_holdings(location_id: UUID | None = None,
                        sort: HoldingSort = 'name-asc',
                        name: str = Query(default='', max_length=120),
                        set_id: str = Query(default='', max_length=80),
                        card_type: str = Query('', alias='type', max_length=80, pattern=NO_NUL),
                        domain: str = Query('', max_length=80, pattern=NO_NUL),
                        energy_min: CostBound = None, energy_max: CostBound = None,
                        power_min: CostBound = None, power_max: CostBound = None,
                        cursor: str | None = Query(default=None, max_length=4096),
                        user_id: str = Depends(verified_user),
                        game: GameRuntime = Depends(game_runtime)):
    facets = [card_type, domain, energy_min, energy_max, power_min, power_max]
    conditions, params = facet_conditions(*facets)
    page = reads.collection_holdings(location_id, sort, name, set_id, cursor, user_id,
                                     connect=game.connect, cursor_secret=game.cursor_secret,
                                     name_conditions=reads.spelled_name,
                                     facet_columns='', facet_joins=FACET_JOINS,
                                     facet_conditions=conditions, facet_params=params,
                                     facet_context=facets)
    return CollectionHoldingPage(**{**page, 'holdings': views(page['holdings'], CollectionHoldingView)})
