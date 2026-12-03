// Generated from FastAPI OpenAPI by scripts/generate_riftbound_inventory_client.py. Do not edit.
import { RIFTBOUND_API_PREFIX } from './catalog_generated';
export type HoldingView = { edition_id: string; quantity: string; version: number; printing_id: string; printing_name: string; set_id: string; set_name: string; set_code: string; collector_number: string; descriptor: Record<string, unknown>; image_url: string | null; location_id: string; location_name: string };
export type CollectionHoldingView = { edition_id: string; quantity: string; version: number; printing_id: string; printing_name: string; set_id: string; set_name: string; set_code: string; collector_number: string; descriptor: Record<string, unknown>; image_url: string | null; location_id: string; location_name: string; location_path: string };
export type CollectionTotals = { holdings: number; editions: number; copies: string };
export type CollectionHoldingPage = { snapshot: string; holdings: CollectionHoldingView[]; owner_revision: number; catalog_revision: number; next_cursor: string | null; totals: CollectionTotals | null };
export type Distribution = { holdings: HoldingView[] };
export type CollectionSet = { set_id: string; set_name: string };
export type CollectionSetList = { sets: CollectionSet[]; owner_revision: number };
export type CollectionRevision = { owner_revision: number };
export type TreeLocation = { id: string; name: string; kind: string; parent_id: string | null; version: number; depth: number; copy_count: string };
export type TreeResponse = { locations: TreeLocation[]; owner_revision: number };

export type HoldingSort = 'name-asc' | 'name-desc' | 'set-asc' | 'set-desc' | 'quantity-asc' | 'quantity-desc';
export type RiftboundHoldingQuery = { location_id?: string; sort?: HoldingSort; name?: string; set_id?: string };

/** A failed Riftbound Collection or Location read. ``status`` is the HTTP status (401/403 denied, 404 unknown Location,
 * 409 not a Storage Leaf or a cursor from before a change, 400 invalid cursor, 422 invalid query); ``code`` is
 * RIFTBOUND_INVENTORY_REQUEST_FAILED when the response carried none. */
export class RiftboundInventoryError extends Error {
  constructor(public status: number, public code: string) { super(code); }
}

async function inventoryRequest<T>(path: string, signal?: AbortSignal): Promise<T> {
  const response = await fetch(RIFTBOUND_API_PREFIX + path, { method: 'GET', credentials: 'same-origin', signal });
  if (!response.ok) {
    const payload = await response.json().catch(() => ({}));
    throw new RiftboundInventoryError(response.status, payload?.detail?.code ?? 'RIFTBOUND_INVENTORY_REQUEST_FAILED');
  }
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
