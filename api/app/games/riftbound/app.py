"""The Riftbound app: the routers FastAPI mounts, in route order, and the startup and shutdown hooks (ADR 0023 amendment).

After its own Catalog routes it mounts the core routes of the capabilities its runtime declares."""
from app.core.inventory.capabilities import routers_for
from app.games.riftbound.catalog.browse import router as catalog_browse_router
from app.games.riftbound.runtime import RIFTBOUND

# FastAPI matches routes in registration order; keep this order.
ROUTERS = (catalog_browse_router, *routers_for(RIFTBOUND))

# No background work starts with the Riftbound app.
STARTUP_HOOKS: list = []
SHUTDOWN_HOOKS: list = []
LIFESPAN_HOOKS = (STARTUP_HOOKS, SHUTDOWN_HOOKS)
