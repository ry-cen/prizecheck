"""The Riftbound app: the routers FastAPI mounts, in route order, and the startup and shutdown hooks (ADR 0023 amendment).

After its own Catalog, card picture and Collection listing routes it mounts the core routes of the capabilities its runtime
declares, then its own Want List, Format check of a Deck, publications, public Published Deck reads, Edition prices,
Estimated Deck Cost, TCGplayer exports and Want List cost."""
from app.core.inventory.capabilities import routers_for
from app.games.riftbound.art import router as art_router
from app.games.riftbound.catalog.browse import editions_router, router as catalog_browse_router
from app.games.riftbound.collection import router as collection_router
from app.games.riftbound.db import reuse
from app.games.riftbound.decks.cost import router as deck_cost_router
from app.games.riftbound.decks.want_list import router as want_list_router
from app.games.riftbound.decks.want_list_cost import router as want_list_cost_router
from app.games.riftbound.exports.deck_mass_entry import router as deck_mass_entry_router
from app.games.riftbound.exports.want_list_mass_entry import router as want_list_mass_entry_router
from app.games.riftbound.formats.deck_format_checks import router as deck_format_checks_router
from app.games.riftbound.identity import require_key
from app.games.riftbound.prices import router as prices_router
from app.games.riftbound.publications.public_deck import router as public_deck_router
from app.games.riftbound.publications.publications import router as publications_router
from app.games.riftbound.runtime import RIFTBOUND

# FastAPI matches routes in registration order; keep this order.
ROUTERS = (editions_router, catalog_browse_router, art_router, collection_router, *routers_for(RIFTBOUND), want_list_router,
           deck_format_checks_router, publications_router, public_deck_router, prices_router, deck_cost_router,
           deck_mass_entry_router, want_list_mass_entry_router, want_list_cost_router)

# Start-up only refuses a missing or short key (#786) and turns connection reuse on, which opens nothing yet; no background
# work starts with the Riftbound app.
STARTUP_HOOKS: list = [require_key, reuse.start]
SHUTDOWN_HOOKS: list = [reuse.stop]
LIFESPAN_HOOKS = (STARTUP_HOOKS, SHUTDOWN_HOOKS)
