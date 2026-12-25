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
export type TreeNode = { id: string; name: string; kind: string; parent_id: string | null; version: number; depth: number };
export type LocationCommandResult = { location: TreeNode; owner_revision: number };
export type BatchLocation = { key: string; location: TreeNode; existed: boolean };
export type CreateLocationsResult = { locations: BatchLocation[]; owner_revision: number };
export type DeleteLocationResult = { deleted_id: string; owner_revision: number };
export type BatchAddResult = { location_id: string; edition_count: number; copy_count: string; owner_revision: number; undo_id: string };
export type MoveManifest = { id: string; source_id: string | null; expires_at: string; item_count: number };
export type MoveResult = { edition_count: number; copy_count: string; owner_revision: number; source_count: number; already_at_destination_count: string; undo_id: string | null };
export type Preferences = { preferences: Record<string, unknown>; revision: number };
export type AccountSettings = { want_list_counting: 'all_at_once' | 'one_at_a_time'; revision: number };
export type BatchAddItem = { edition_id: string; quantity: string };
export type BatchAdd = { location_id: string; idempotency_key: string; items: BatchAddItem[] };
export type MoveItem = { edition_id: string; quantity: string; expected_version: number; source_id?: string | null };
export type SortItem = { edition_id: string; expected_version: number; quantity: string; destination_id: string };
export type CreateLocation = { name: string; parent_id?: string | null; parent_version?: number | null; conversion?: string | null; idempotency_key: string };
export type NewLocation = { key: string; name: string; parent_id?: string | null; parent_key?: string | null; parent_version?: number | null };
export type CreateLocations = { locations: NewLocation[]; idempotency_key: string };
export type EditLocation = { name?: string | null; parent_id?: string | null; parent_version?: number | null; conversion?: string | null; version: number; idempotency_key: string };
export type DeleteLocation = { name: string; version: number; idempotency_key: string };
export type SetPreferences = { changes: Record<string, unknown>; first_upload?: boolean; revision: number; idempotency_key: string };
export type SetWantListCounting = { want_list_counting: 'all_at_once' | 'one_at_a_time'; revision: number; idempotency_key: string };

export type HoldingSort = 'name-asc' | 'name-desc' | 'set-asc' | 'set-desc' | 'quantity-asc' | 'quantity-desc';
export type RiftboundHoldingQuery = { location_id?: string; sort?: HoldingSort; name?: string; set_id?: string;
  type?: string; domain?: string; energy_min?: number; energy_max?: number; power_min?: number; power_max?: number };
/** One Undo record, newest first. An "add" has no source: ``destination_id`` is where its copies went. A "sort" names
 * neither end. */
export type RiftboundUndoEntry = { id: string; action: 'move' | 'remove' | 'add' | 'sort'; source_id: string | null; destination_id: string | null; source_count: number; expires_at: string };
export type RiftboundRefusalDetail = { source_id?: string; edition_id?: string; destination_id?: string };

/** A failed Riftbound Collection or Location request. ``status`` is the HTTP status (401/403 denied, 404 unknown
 * Location, selection or Undo record, 409 a refused change or a cursor from before a change, 410 an expired selection
 * or Undo, 400 invalid cursor, 422 invalid request); ``code`` is RIFTBOUND_INVENTORY_REQUEST_FAILED when the response
 * carried none. ``detail`` names the source, Edition and destination a refusal names. */
export class RiftboundInventoryError extends Error {
  constructor(public status: number, public code: string, public detail: RiftboundRefusalDetail = {}) { super(code); }
}

async function inventoryRequest<T>(path: string, init: { method?: string; body?: object; signal?: AbortSignal } = {}): Promise<T> {
  const { method = 'GET', body, signal } = init;
  const response = await fetch(RIFTBOUND_API_PREFIX + path, { method, credentials: 'same-origin', signal,
    headers: body ? { 'content-type': 'application/json' } : undefined, body: body ? JSON.stringify(body) : undefined });
  if (!response.ok) {
    const failure = (await response.json().catch(() => ({})))?.detail;
    // A 422 validation answer carries a list here; only a refusal's object names Locations and Editions.
    const detail: RiftboundRefusalDetail = failure && typeof failure === 'object' && !Array.isArray(failure)
      ? { source_id: failure.source_id, edition_id: failure.edition_id, destination_id: failure.destination_id } : {};
    throw new RiftboundInventoryError(response.status, failure?.code ?? 'RIFTBOUND_INVENTORY_REQUEST_FAILED', detail);
  }
  return response.status === 204 ? (undefined as T) : (response.json() as Promise<T>);
}

function withQuery(path: string, values: Record<string, string | number | undefined>): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(values)) if (value || value === 0) params.set(key, String(value));
  const suffix = params.toString();
  return suffix ? `${path}?${suffix}` : path;
}

const at = (id: string) => encodeURIComponent(id);

/** One page of Holdings (500 per page), one row per Storage Leaf and Edition; ``cursor`` is the last page's ``next_cursor``. */
export function getRiftboundCollectionHoldings(query: RiftboundHoldingQuery = {}, cursor?: string, signal?: AbortSignal): Promise<CollectionHoldingPage> {
  return inventoryRequest<CollectionHoldingPage>(withQuery('/collection/holdings', { ...query, cursor }), { signal });
}

/** Every Holding of one Edition, across the collector's Locations. */
export function getRiftboundEditionDistribution(editionId: string, signal?: AbortSignal): Promise<Distribution> {
  return inventoryRequest<Distribution>(`/collection/editions/${at(editionId)}`, { signal });
}

/** The sets of the cards owned, in all Locations or one Storage Leaf, for the Set filter. */
export function getRiftboundCollectionSets(locationId?: string, signal?: AbortSignal): Promise<CollectionSetList> {
  return inventoryRequest<CollectionSetList>(withQuery('/collection/sets', { location_id: locationId }), { signal });
}

/** The owner revision alone, to notice changes made elsewhere. */
export function getRiftboundCollectionRevision(signal?: AbortSignal): Promise<CollectionRevision> {
  return inventoryRequest<CollectionRevision>('/collection/revision', { signal });
}

/** The collector's Location tree with each Location's copy count; the root Unsorted always exists. */
export function getRiftboundLocationTree(signal?: AbortSignal): Promise<TreeResponse> {
  return inventoryRequest<TreeResponse>('/location-tree', { signal });
}

/** Adds copies of up to 200 Editions to one Storage Leaf, all or none, as one change with one Undo record. */
export function batchAddRiftboundHoldings(body: BatchAdd): Promise<BatchAddResult> {
  return inventoryRequest<BatchAddResult>('/holdings/batch', { method: 'POST', body });
}

/** Starts a selection of copies to Move or Remove, replacing the collector's earlier one; ``sourceId`` is the source of
 * items staged without one. */
export function startRiftboundMove(sourceId?: string): Promise<MoveManifest> {
  return inventoryRequest<MoveManifest>('/moves/manifests', { method: 'POST', body: sourceId ? { source_id: sourceId } : {} });
}

/** Stages copies from one or more sources, each at the Holding version the collector saw. */
export function stageRiftboundMove(manifestId: string, items: MoveItem[]): Promise<MoveManifest> {
  return inventoryRequest<MoveManifest>(`/moves/manifests/${at(manifestId)}/items`, { method: 'PUT', body: { items } });
}

export function cancelRiftboundMove(manifestId: string): Promise<void> {
  return inventoryRequest<void>(`/moves/manifests/${at(manifestId)}`, { method: 'DELETE' });
}

/** Moves every staged copy to one Storage Leaf as one change with one Undo record. */
export function commitRiftboundMove(manifestId: string, destinationId: string, idempotencyKey: string): Promise<MoveResult> {
  return inventoryRequest<MoveResult>(`/moves/manifests/${at(manifestId)}/commit`, { method: 'POST',
    body: { destination_id: destinationId, idempotency_key: idempotencyKey } });
}

/** Puts every staged copy, all from one Deck, away in another Storage Leaf as one change with one Undo record; undoing it
 * returns the copies to the Deck beyond its Deck List, which it leaves alone. */
export function putAwayRiftboundCopies(manifestId: string, destinationId: string, idempotencyKey: string): Promise<MoveResult> {
  return inventoryRequest<MoveResult>(`/moves/manifests/${at(manifestId)}/commit`, { method: 'POST',
    body: { destination_id: destinationId, idempotency_key: idempotencyKey, put_away: true } });
}

/** Takes every staged copy out of the Collection (Inventory Removal) as one change with one Undo record. */
export function removeRiftboundInventory(manifestId: string, idempotencyKey: string): Promise<MoveResult> {
  return inventoryRequest<MoveResult>(`/moves/manifests/${at(manifestId)}/remove`, { method: 'POST',
    body: { idempotency_key: idempotencyKey } });
}

/** Moves copies from one Storage Leaf to several as one change with one Undo record: up to 300 items, all or none. A
 * retry with the same key and items answers the same result. */
export function sortRiftboundHoldings(sourceId: string, items: SortItem[], idempotencyKey: string): Promise<MoveResult> {
  return inventoryRequest<MoveResult>('/moves/sort', { method: 'POST',
    body: { source_id: sourceId, items, idempotency_key: idempotencyKey } });
}

export function listRiftboundUndo(signal?: AbortSignal): Promise<RiftboundUndoEntry[]> {
  return inventoryRequest<RiftboundUndoEntry[]>('/moves/undo', { signal });
}

/** Undoes the newest Undo record; a retry with the same key answers the same result. */
export function applyRiftboundUndo(undoId: string, idempotencyKey: string): Promise<MoveResult> {
  return inventoryRequest<MoveResult>(`/moves/undo/${at(undoId)}`, { method: 'POST', body: { idempotency_key: idempotencyKey } });
}

export function dismissRiftboundUndo(undoId: string): Promise<void> {
  return inventoryRequest<void>(`/moves/undo/${at(undoId)}`, { method: 'DELETE' });
}

/** Creates a Location; the root Unsorted is never a parent. */
export function createRiftboundLocation(body: CreateLocation): Promise<LocationCommandResult> {
  return inventoryRequest<LocationCommandResult>('/location-tree', { method: 'POST', body });
}

/** Creates up to 100 Locations, all or none. A name an existing sibling has, ignoring case, uses that Location, so sending
 * a set again creates nothing and leaves the owner revision; a Deck's name is refused. */
export function createRiftboundLocations(body: CreateLocations): Promise<CreateLocationsResult> {
  return inventoryRequest<CreateLocationsResult>('/location-tree/batch', { method: 'POST', body });
}

/** Renames a Location, moves it under another parent, or both; the root Unsorted is never changed. */
export function editRiftboundLocation(locationId: string, body: EditLocation): Promise<LocationCommandResult> {
  return inventoryRequest<LocationCommandResult>(`/location-tree/${at(locationId)}`, { method: 'PATCH', body });
}

/** Deletes an empty Location, confirmed by its name; the root Unsorted is never deleted. */
export function deleteRiftboundLocation(locationId: string, body: DeleteLocation): Promise<DeleteLocationResult> {
  return inventoryRequest<DeleteLocationResult>(`/location-tree/${at(locationId)}`, { method: 'DELETE', body });
}

/** The Collection preferences a collector's devices share, each by name, with their revision. */
export function getRiftboundPreferences(): Promise<Preferences> {
  return inventoryRequest<Preferences>('/settings/preferences');
}

/** Changes the named preferences, last writer wins per preference; idempotent, and a stale revision merges. */
export function setRiftboundPreferences(body: SetPreferences): Promise<Preferences> {
  return inventoryRequest<Preferences>('/settings/preferences', { method: 'PUT', body });
}

/** The account's settings: how the Want List counts Decks, with the settings revision. */
export function getRiftboundSettings(): Promise<AccountSettings> {
  return inventoryRequest<AccountSettings>('/settings');
}

/** Changes how the Want List counts Decks: revision-checked (409 STALE_SETTINGS) and idempotent. */
export function setRiftboundWantListCounting(body: SetWantListCounting): Promise<AccountSettings> {
  return inventoryRequest<AccountSettings>('/settings/want-list-counting', { method: 'PUT', body });
}
