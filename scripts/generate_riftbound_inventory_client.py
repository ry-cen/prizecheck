"""Generate the Riftbound Collection and Location client (#662, WP-B and WP-C in #683) from the Riftbound API's OpenAPI
schema: the reads, batch Add, Move, sort and Inventory Removal with Inventory Undo, the Location commands, the Collection
preferences a collector's devices share (#793) and the account's Want List counting setting (#944).

The routes are core's, so their responses also carry the social fields Pokémon shows (lent and borrowed copies, Hidden
and For-trade Locations). Riftbound has no Friends, Loans or Trades yet and those fields always read empty, so its types
leave them out and no Riftbound screen can show them. A Put away is a Move out of one Deck whose Undo returns the copies
to it as surplus. The client covers exactly the inventory routes the Riftbound API serves: rendering fails when one is
added or gone. Nothing calls the public Published Deck routes (/api/public/) yet, so they have no client. The Deck and Want
List routes, Collection Import, publications and Edition prices have their own clients
(``generate_riftbound_decks_client.py``, ``generate_riftbound_collection_import_client.py``,
``generate_riftbound_publications_client.py``, ``generate_riftbound_prices_client.py``).
"""
import client_generator as gen

TARGET = "web/src/games/riftbound/inventory_generated.ts"
# Every field present in the answer: the routes serialize each one, defaults included.
ANSWERS = ("HoldingView", "CollectionHoldingView", "CollectionTotals", "CollectionHoldingPage", "Distribution",
           "CollectionSet", "CollectionSetList", "CollectionRevision", "TreeLocation", "TreeResponse", "TreeNode",
           "LocationCommandResult", "BatchLocation", "CreateLocationsResult", "DeleteLocationResult", "BatchAddResult",
           "MoveManifest", "MoveResult", "Preferences", "AccountSettings")
# Fields with a default may be left out of a request.
REQUESTS = ("BatchAddItem", "BatchAdd", "MoveItem", "SortItem", "CreateLocation", "NewLocation", "CreateLocations", "EditLocation",
            "DeleteLocation", "SetPreferences", "SetWantListCounting")
SOCIAL = {"CollectionHoldingPage": {"lent"},
          "TreeLocation": {"hidden", "hidden_by", "own_for_trade", "for_trade", "for_trade_by"},
          "TreeResponse": {"lent_copies", "borrowed_copies"}, "NewLocation": {"for_trade"}, "BatchLocation": {"for_trade"}}
ROUTES = {"/api/collection/holdings": {"get"}, "/api/collection/editions/{edition_id}": {"get"},
          "/api/collection/sets": {"get"}, "/api/collection/revision": {"get"},
          "/api/location-tree": {"get", "post"}, "/api/location-tree/batch": {"post"},
          "/api/location-tree/{location_id}": {"patch", "delete"},
          "/api/holdings/batch": {"post"}, "/api/moves/manifests": {"post"},
          "/api/moves/manifests/{manifest_id}": {"delete"}, "/api/moves/manifests/{manifest_id}/items": {"put"},
          "/api/moves/manifests/{manifest_id}/commit": {"post"}, "/api/moves/manifests/{manifest_id}/remove": {"post"},
          "/api/moves/sort": {"post"},
          "/api/moves/undo": {"get"}, "/api/moves/undo/{undo_id}": {"post", "delete"},
          "/api/settings/preferences": {"get", "put"}, "/api/settings": {"get"},
          "/api/settings/want-list-counting": {"put"}}
STYLE = gen.TypeStyle(optional_marks=False)
CLASS_DOC = """/** A failed Riftbound Collection or Location request. ``status`` is the HTTP status (401/403 denied, 404 unknown
 * Location, selection or Undo record, 409 a refused change or a cursor from before a change, 410 an expired selection
 * or Undo, 400 invalid cursor, 422 invalid request); ``code`` is RIFTBOUND_INVENTORY_REQUEST_FAILED when the response
 * carried none. ``detail`` names the source, Edition and destination a refusal names. */"""

BODY = """
export type HoldingSort = %(sort)s;
export type RiftboundHoldingQuery = { location_id?: string; sort?: HoldingSort; name?: string; set_id?: string;
  type?: string; domain?: string; energy_min?: number; energy_max?: number; power_min?: number; power_max?: number };
/** One Undo record, newest first. An "add" has no source: ``destination_id`` is where its copies went. A "sort" names
 * neither end. */
export type RiftboundUndoEntry = { id: string; action: 'move' | 'remove' | 'add' | 'sort'; source_id: string | null; destination_id: string | null; source_count: number; expires_at: string };
export type RiftboundRefusalDetail = { source_id?: string; edition_id?: string; destination_id?: string };

%(error)s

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

/** The collector's Location tree with each Location's copy count. */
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

/** Creates a Location. */
export function createRiftboundLocation(body: CreateLocation): Promise<LocationCommandResult> {
  return inventoryRequest<LocationCommandResult>('/location-tree', { method: 'POST', body });
}

/** Creates up to 100 Locations, all or none. A name an existing sibling has, ignoring case, uses that Location, so sending
 * a set again creates nothing and leaves the owner revision; a Deck's name is refused. */
export function createRiftboundLocations(body: CreateLocations): Promise<CreateLocationsResult> {
  return inventoryRequest<CreateLocationsResult>('/location-tree/batch', { method: 'POST', body });
}

/** Renames a Location, moves it under another parent, or both. */
export function editRiftboundLocation(locationId: string, body: EditLocation): Promise<LocationCommandResult> {
  return inventoryRequest<LocationCommandResult>(`/location-tree/${at(locationId)}`, { method: 'PATCH', body });
}

/** Deletes an empty Location, confirmed by its name. */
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
"""


def load_openapi():
    return gen.load_riftbound_openapi()


def render(openapi):
    assert openapi["info"]["title"] == "PrizeCheck Riftbound API"
    # An <img> loads /api/art/ by the address the reads give, so it has no client function.
    served = {path: set(operations) for path, operations in openapi["paths"].items()
              if not path.startswith(("/api/art/", "/api/catalog/", "/api/decks", "/api/want-list", "/api/collection-imports",
                                      "/api/prices/", "/api/public"))
              and path != "/api/health"}
    assert served == ROUTES, served
    schemas = openapi["components"]["schemas"]
    for name, fields in SOCIAL.items():
        assert fields <= set(schemas[name]["properties"]), (name, fields)  # a renamed field must not slip through
    types = [style.alias(name, schemas[name], only=lambda field, name=name: field not in SOCIAL.get(name, ()))
             for style, names in ((STYLE, ANSWERS), (gen.SINGLE, REQUESTS)) for name in names]
    sort = next(parameter for parameter in openapi["paths"]["/api/collection/holdings"]["get"]["parameters"]
                if parameter["name"] == "sort")
    body = BODY % {"sort": STYLE.ts_type(sort["schema"]),
                   "error": gen.error_class('RiftboundInventoryError', 'public detail: RiftboundRefusalDetail = {}',
                                            doc=CLASS_DOC)}
    return gen.assemble([gen.header("generate_riftbound_inventory_client"),
                         "import { RIFTBOUND_API_PREFIX } from './catalog_generated';", *types, body])


if __name__ == "__main__":
    gen.main(__name__)
