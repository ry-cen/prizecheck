"""The core routes behind each capability a game's runtime declares, so an app mounts exactly what it declares."""
from fastapi import APIRouter

from app import location_tree
from app.core.game_runtime import Capability, GameRuntime
from app.core.inventory import collection_routes
from app.core.routing import only

ROUTES: dict[Capability, APIRouter] = {
    Capability.COLLECTION_READS: collection_routes.router,
    Capability.LOCATION_TREE_READ: only(location_tree.router, 'tree'),
}


def routers_for(runtime: GameRuntime) -> tuple[APIRouter, ...]:
    """The routers of the capabilities ``runtime`` declares, in ``ROUTES`` order."""
    return tuple(router for capability, router in ROUTES.items() if capability in runtime.capabilities)
