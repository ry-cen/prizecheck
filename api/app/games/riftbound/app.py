"""The Riftbound app: the routers FastAPI mounts, in route order, and the startup and shutdown hooks (ADR 0023 amendment).

After its own Catalog and card picture routes it mounts the core routes of the capabilities its runtime declares."""
from app.core.inventory.capabilities import routers_for
from app.games.riftbound.art import router as art_router
from app.games.riftbound.catalog.browse import editions_router, router as catalog_browse_router
from app.games.riftbound.db import reuse
from app.games.riftbound.identity import require_key
from app.games.riftbound.runtime import RIFTBOUND

# FastAPI matches routes in registration order; keep this order.
ROUTERS = (editions_router, catalog_browse_router, art_router, *routers_for(RIFTBOUND))

# Start-up only refuses a missing or short key (#786) and turns connection reuse on, which opens nothing yet; no background
# work starts with the Riftbound app.
STARTUP_HOOKS: list = [require_key, reuse.start]
SHUTDOWN_HOOKS: list = [reuse.stop]
LIFESPAN_HOOKS = (STARTUP_HOOKS, SHUTDOWN_HOOKS)
