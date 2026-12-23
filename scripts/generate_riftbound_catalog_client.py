"""Generate the Riftbound Catalog client module (#661) from the Riftbound API's OpenAPI schema."""
import client_generator as gen

TARGET = "web/src/games/riftbound/catalog_generated.ts"
NAMES = ("CatalogSet", "FormatStandingView", "CardStandings", "CatalogEdition", "CatalogCardEdition", "CatalogEditionDetail", "CatalogEditionPage", "CostLimits", "CatalogFacets")
# The routes always serialize every field, so every field is present even where the model has a default.
STYLE = gen.TypeStyle(optional_marks=False)
CLASS_DOC = """/** A failed Riftbound Catalog request. ``status`` is the HTTP status (401/403 denied, 404 unknown Edition, 422 invalid
 * query); ``code`` is RIFTBOUND_CATALOG_REQUEST_FAILED when the response carried none. */"""

BODY = """
export const RIFTBOUND_API_PREFIX = '/api/riftbound';
export type RiftboundEditionQuery = {
  q?: string; set?: string; page?: number; owned?: boolean; type?: string; domain?: string;
  energy_min?: number; energy_max?: number; power_min?: number; power_max?: number; legal_in?: 'standard';
};

%(error)s

async function catalogRequest<T>(path: string, signal?: AbortSignal): Promise<T> {
  const response = await fetch(RIFTBOUND_API_PREFIX + path, { method: 'GET', credentials: 'same-origin', signal });
%(f0)s
  return response.json() as Promise<T>;
}

/** Every set in the active Riftbound catalog, for the set picker. */
export function getRiftboundCatalogSets(signal?: AbortSignal): Promise<CatalogSet[]> {
  return catalogRequest<CatalogSet[]>('/catalog/sets', signal);
}

/** The Card Types, Domains and lowest and highest costs in the active Riftbound catalog, for the filters. */
export function getRiftboundCatalogFacets(signal?: AbortSignal): Promise<CatalogFacets> {
  return catalogRequest<CatalogFacets>('/catalog/facets', signal);
}

/** One page of Riftbound Editions (24 per page); ``owned`` keeps only Editions the signed-in collector holds. A cost bound
 * hides Editions without that cost; ``legal_in`` keeps only cards that are legal in that Format today. */
export function listRiftboundEditions(query: RiftboundEditionQuery, signal?: AbortSignal): Promise<CatalogEditionPage> {
  const params = new URLSearchParams();
  if (query.q) params.set('q', query.q);
  if (query.set) params.set('set', query.set);
  if (query.page) params.set('page', String(query.page));
  if (query.owned) params.set('owned', 'true');
  if (query.type) params.set('type', query.type);
  if (query.domain) params.set('domain', query.domain);
  if (query.legal_in) params.set('legal_in', query.legal_in);
  for (const bound of ['energy_min', 'energy_max', 'power_min', 'power_max'] as const) {
    const value = query[bound];
    if (value != null) params.set(bound, String(value));
  }
  const suffix = params.toString() ? '?' + params.toString() : '';
  return catalogRequest<CatalogEditionPage>(`/catalog/editions${suffix}`, signal);
}

/** One Riftbound Edition by id, with its card's details and every Edition of that card, each with the copies the signed-in
 * collector owns; a 404 means it is not in the active catalog. */
export function getRiftboundEdition(id: string, signal?: AbortSignal): Promise<CatalogEditionDetail> {
  return catalogRequest<CatalogEditionDetail>(`/catalog/editions/${encodeURIComponent(id)}`, signal);
}
"""


def load_openapi():
    return gen.load_riftbound_openapi()


def render(openapi):
    assert openapi["info"]["title"] == "PrizeCheck Riftbound API"
    for path in ("/api/catalog/sets", "/api/catalog/facets", "/api/catalog/editions", "/api/catalog/editions/{edition_id}"):
        assert path in openapi["paths"], path
    queried = {p["name"] for p in openapi["paths"]["/api/catalog/editions"]["get"]["parameters"] if p["in"] == "query"}
    assert queried == {"q", "set", "page", "owned", "type", "domain",
                       "energy_min", "energy_max", "power_min", "power_max", "legal_in"}, queried
    schemas = openapi["components"]["schemas"]
    body = BODY % {"error": gen.error_class('RiftboundCatalogError', doc=CLASS_DOC),
                   "f0": gen.failure_block('RiftboundCatalogError', 'RIFTBOUND_CATALOG_REQUEST_FAILED')}
    return gen.assemble([gen.header("generate_riftbound_catalog_client"), *STYLE.aliases(schemas, NAMES), body])


if __name__ == "__main__":
    gen.main(__name__)
