"""Generate the Riftbound Collection and Location reads client (#662, WP-B in #683) from the Riftbound API's OpenAPI schema.

The routes are core's, so their responses also carry the social fields Pokémon shows (lent and borrowed copies, Hidden
and For-trade Locations). Riftbound has no Friends, Loans or Trades yet and those fields always read empty, so its types
leave them out and no Riftbound screen can show them.
"""
import client_generator as gen

TARGET = "web/src/games/riftbound/inventory_generated.ts"
NAMES = ("HoldingView", "CollectionHoldingView", "CollectionTotals", "CollectionHoldingPage", "Distribution",
         "CollectionSet", "CollectionSetList", "CollectionRevision", "TreeLocation", "TreeResponse")
SOCIAL = {"CollectionHoldingPage": {"lent"},
          "TreeLocation": {"hidden", "hidden_by", "own_for_trade", "for_trade", "for_trade_by"},
          "TreeResponse": {"lent_copies", "borrowed_copies"}}
PATHS = ("/api/collection/holdings", "/api/collection/editions/{edition_id}", "/api/collection/sets",
         "/api/collection/revision", "/api/location-tree")
# The routes always serialize every field, so every field is present even where the model has a default.
STYLE = gen.TypeStyle(optional_marks=False)
CLASS_DOC = """/** A failed Riftbound Collection or Location read. ``status`` is the HTTP status (401/403 denied, 404 unknown Location,
 * 409 not a Storage Leaf or a cursor from before a change, 400 invalid cursor, 422 invalid query); ``code`` is
 * RIFTBOUND_INVENTORY_REQUEST_FAILED when the response carried none. */"""

BODY = """
export type HoldingSort = %(sort)s;
export type RiftboundHoldingQuery = { location_id?: string; sort?: HoldingSort; name?: string; set_id?: string };

%(error)s

async function inventoryRequest<T>(path: string, signal?: AbortSignal): Promise<T> {
  const response = await fetch(RIFTBOUND_API_PREFIX + path, { method: 'GET', credentials: 'same-origin', signal });
%(f0)s
  return response.json() as Promise<T>;
}

function withQuery(path: string, values: Record<string, string | undefined>): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(values)) if (value) params.set(key, value);
  const suffix = params.toString();
  return suffix ? `${path}?${suffix}` : path;
}

/** One page of Holdings (500 per page), one row per Storage Leaf and Edition; ``cursor`` is the last page's ``next_cursor``. */
export function getRiftboundCollectionHoldings(query: RiftboundHoldingQuery = {}, cursor?: string, signal?: AbortSignal): Promise<CollectionHoldingPage> {
  return inventoryRequest<CollectionHoldingPage>(withQuery('/collection/holdings', { ...query, cursor }), signal);
}

/** Every Holding of one Edition, across the collector's Locations. */
export function getRiftboundEditionDistribution(editionId: string, signal?: AbortSignal): Promise<Distribution> {
  return inventoryRequest<Distribution>(`/collection/editions/${encodeURIComponent(editionId)}`, signal);
}

/** The sets of the cards owned, in all Locations or one Storage Leaf, for the Set filter. */
export function getRiftboundCollectionSets(locationId?: string, signal?: AbortSignal): Promise<CollectionSetList> {
  return inventoryRequest<CollectionSetList>(withQuery('/collection/sets', { location_id: locationId }), signal);
}

/** The owner revision alone, to notice changes made elsewhere. */
export function getRiftboundCollectionRevision(signal?: AbortSignal): Promise<CollectionRevision> {
  return inventoryRequest<CollectionRevision>('/collection/revision', signal);
}

/** The collector's Location tree with each Location's copy count; the root Unsorted always exists. */
export function getRiftboundLocationTree(signal?: AbortSignal): Promise<TreeResponse> {
  return inventoryRequest<TreeResponse>('/location-tree', signal);
}
"""


def load_openapi():
    return gen.load_riftbound_openapi()


def render(openapi):
    assert openapi["info"]["title"] == "PrizeCheck Riftbound API"
    for path in PATHS:
        assert set(openapi["paths"][path]) == {"get"}, path
    schemas = openapi["components"]["schemas"]
    for name, fields in SOCIAL.items():
        assert fields <= set(schemas[name]["properties"]), (name, fields)  # a renamed field must not slip through
    types = [STYLE.alias(name, schemas[name], only=lambda field, name=name: field not in SOCIAL.get(name, ()))
             for name in NAMES]
    sort = next(parameter for parameter in openapi["paths"]["/api/collection/holdings"]["get"]["parameters"]
                if parameter["name"] == "sort")
    body = BODY % {"sort": STYLE.ts_type(sort["schema"]),
                   "error": gen.error_class('RiftboundInventoryError', doc=CLASS_DOC),
                   "f0": gen.failure_block('RiftboundInventoryError', 'RIFTBOUND_INVENTORY_REQUEST_FAILED')}
    return gen.assemble([gen.header("generate_riftbound_inventory_client"),
                         "import { RIFTBOUND_API_PREFIX } from './catalog_generated';", *types, body])


if __name__ == "__main__":
    gen.main(__name__)
