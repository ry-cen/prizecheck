"""The core routes behind each capability a game's runtime declares, so an app mounts exactly what it declares."""
from fastapi import APIRouter

from app.core.decks import deck_deletion, deck_pick_list
from app.core.inventory import location_tree
from app.core.decks import decklist_import, routes as decks, want_list
from app.core.game_runtime import Capability, GameRuntime
from app.core.imports import collection_import_routes
from app.core.inventory import collection_routes, holdings, moves, preferences, settings
from app.core.routing import only


def joined(*routers: APIRouter) -> APIRouter:
    """One router holding the routes of ``routers``, in order, as ``only`` holds the routes it picks."""
    router = APIRouter()
    for part in routers:
        router.routes.extend(part.routes)
    return router


ROUTES: dict[Capability, APIRouter] = {
    Capability.COLLECTION_READS: collection_routes.router,
    Capability.LOCATION_TREE_READ: only(location_tree.router, 'tree'),
    # The batch Add's Undo record is undone through the Moves routes, so they are one capability. No single Add and no
    # Move without Undo.
    Capability.COLLECTION_WRITES: joined(
        only(holdings.router, 'add_holdings'),
        only(moves.router, 'start_move', 'stage_items', 'cancel_move', 'commit_move', 'remove_inventory',
             'list_undo', 'dismiss_undo', 'undo_inventory')),
    # Not the Hidden or For trade routes: those need Friends and Trading. ``create_locations`` still stores a For trade
    # mark sent to it; no Riftbound screen sends one.
    Capability.LOCATION_COMMANDS: only(location_tree.router, 'create_location', 'create_locations', 'edit_location',
                                         'delete_location'),
    # Create, rename or move, index, detail, batch Deck List change, cover and delete to Unsorted. No Format, legality,
    # cost, publication or export route.
    Capability.DECKS: joined(decks.router, only(deck_deletion.router, 'delete_deck')),
    # Review a pasted list, create a Deck from it, and the Deck List as text. Replace saves through the Deck List batch.
    Capability.DECKLIST: decklist_import.router,
    # What the Decks still need from outside the Collection. No cost, export or Swap hint.
    Capability.WANT_LIST: want_list.router,
    # A Deck's Pick List and its confirmation (Gather), one Move with one Undo record undone through the Moves routes.
    Capability.DECK_PICK_LIST: deck_pick_list.router,
    # Start a draft from a file or a pasted list, review and fix its rows, download them, and save it into Holdings.
    Capability.COLLECTION_IMPORT: collection_import_routes.router,
    # The display and sort preferences a collector's devices share.
    Capability.PREFERENCES: preferences.router,
    # The Want List counting setting.
    Capability.ACCOUNT_SETTINGS: settings.router,
}


def routers_for(runtime: GameRuntime) -> tuple[APIRouter, ...]:
    """The routers of the capabilities ``runtime`` declares, in ``ROUTES`` order."""
    return tuple(router for capability, router in ROUTES.items() if capability in runtime.capabilities)
