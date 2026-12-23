// Generated from FastAPI OpenAPI by scripts/generate_riftbound_catalog_client.py. Do not edit.
export type CatalogSet = { id: string; name: string; code: string };
export type FormatStandingView = { status: 'legal' | 'not_legal' | 'unknown'; reasons: string[] };
export type CardStandings = { standard: FormatStandingView };
export type CatalogEdition = { id: string; printing_id: string; name: string; set: CatalogSet; number: string; finish: string; art: string | null; card_types: string[]; domains: string[]; energy_cost: number | null; power_cost: number | null };
export type CatalogCardEdition = { id: string; printing_id: string; name: string; set: CatalogSet; number: string; finish: string; art: string | null; card_types: string[]; domains: string[]; energy_cost: number | null; power_cost: number | null; rarity: string | null; owned: string; standing: CardStandings };
export type CatalogEditionDetail = { id: string; printing_id: string; name: string; set: CatalogSet; number: string; finish: string; art: string | null; card_types: string[]; domains: string[]; energy_cost: number | null; power_cost: number | null; rarity: string | null; owned: string; standing: CardStandings; might: number | null; rules_text: string[]; editions: CatalogCardEdition[] };
export type CatalogEditionPage = { editions: CatalogEdition[]; total: number; pages: number; catalog_empty: boolean };
export type CostLimits = { min: number; max: number };
export type CatalogFacets = { card_types: string[]; domains: string[]; energy_cost: CostLimits | null; power_cost: CostLimits | null };

export const RIFTBOUND_API_PREFIX = '/api/riftbound';
export type RiftboundEditionQuery = {
  q?: string; set?: string; page?: number; owned?: boolean; type?: string; domain?: string;
  energy_min?: number; energy_max?: number; power_min?: number; power_max?: number; legal_in?: 'standard';
};

/** A failed Riftbound Catalog request. ``status`` is the HTTP status (401/403 denied, 404 unknown Edition, 422 invalid
 * query); ``code`` is RIFTBOUND_CATALOG_REQUEST_FAILED when the response carried none. */
export class RiftboundCatalogError extends Error {
  constructor(public status: number, public code: string) { super(code); }
}

async function catalogRequest<T>(path: string, signal?: AbortSignal): Promise<T> {
  const response = await fetch(RIFTBOUND_API_PREFIX + path, { method: 'GET', credentials: 'same-origin', signal });
  if (!response.ok) {
    const payload = await response.json().catch(() => ({}));
    throw new RiftboundCatalogError(response.status, payload?.detail?.code ?? 'RIFTBOUND_CATALOG_REQUEST_FAILED');
  }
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
