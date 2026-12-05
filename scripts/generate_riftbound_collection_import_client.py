"""Generate the Riftbound Collection Import client (M6 item 8 in #683) from the Riftbound API's OpenAPI schema: start a
draft from a file or a pasted list, read its summary and rows, change them, download the skipped rows and save it.

The routes are core's, so their types are Pokémon's import types. Riftbound leaves no row out by a filter, so its
summary's ``left_out`` is always empty and its left-out download always holds no rows; the client keeps both so a screen
can share Pokémon's. It covers exactly the import routes the Riftbound API serves: rendering fails when one is added or
gone.
"""
import json

import client_generator as gen

TARGET = "web/src/games/riftbound/collection_import_generated.ts"
NAMES = ("CollectionImportCounts", "CollectionImportSummary", "CollectionImportSource", "CollectionImportLeftOut",
         "CollectionImportGroup", "CollectionImportCard", "CollectionImportEdition", "CollectionImportRow",
         "CollectionImportRowsPage", "CollectionImportPick", "CollectionImportChange", "ChangeCollectionImport",
         "CollectionImportChangeResult", "CollectionImportChanges", "SaveCollectionImport",
         "CollectionImportSaveResult")
ROUTES = {"/api/collection-imports": {"post"}, "/api/collection-imports/current": {"get"},
          "/api/collection-imports/{import_id}/rows": {"get"}, "/api/collection-imports/{import_id}/changes": {"post"},
          "/api/collection-imports/{import_id}/skipped.csv": {"get"},
          "/api/collection-imports/{import_id}/left-out.csv": {"get"},
          "/api/collection-imports/{import_id}/save": {"post"}}
# ROWS_NEED_YOU names how many rows still need the collector.
ERROR = gen.error_class(
    "RiftboundCollectionImportError", "public count: string | null = null",
    doc="""/** A failed Riftbound Collection Import request. ``status`` is the HTTP status (401/403 denied, 404 no open draft,
 * 409 a stale draft revision or a review that changed, 422 an unreadable file or a refused change, 429 too many starts
 * today); ``code`` is RIFTBOUND_COLLECTION_IMPORT_REQUEST_FAILED when the response carried none. */""",
    constructor_doc="/** How many rows still need the collector, for ROWS_NEED_YOU. */")

BODY = """
%(error)s
async function send<T>(path: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(RIFTBOUND_API_PREFIX + path, { credentials: 'same-origin', ...init });
  if (!response.ok) {
    const payload = await response.json().catch(() => ({}));
    const detail = payload?.detail;
    throw new RiftboundCollectionImportError(response.status,
      typeof detail?.code === 'string' ? detail.code : 'RIFTBOUND_COLLECTION_IMPORT_REQUEST_FAILED',
      typeof detail?.count === 'string' ? detail.count : null);
  }
  return response.json() as Promise<T>;
}
const at = (id: string) => encodeURIComponent(id);
const json = (body: object): RequestInit =>
  ({ method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
/** Uploads the file's bytes as the body; the draft lands in the Storage Leaf `locationId`, replacing any open draft. */
export const startRiftboundCollectionImport = (locationId: string, file: Blob) =>
  send<CollectionImportSummary>(`/collection-imports?${new URLSearchParams({ location_id: locationId })}`,
    { method: 'POST', headers: { 'content-type': 'text/csv' }, body: file });
/** Starts an import from pasted text; the draft lands in the Storage Leaf `locationId`, replacing any open draft. */
export const startRiftboundCollectionImportPaste = (locationId: string, text: string) =>
  send<CollectionImportSummary>(`/collection-imports?${new URLSearchParams({ location_id: locationId })}`, json({ text }));
/** The open draft's summary; 404 IMPORT_NOT_FOUND when there is none. */
export const getCurrentRiftboundCollectionImport = () => send<CollectionImportSummary>('/collection-imports/current');
/** One page (100 rows) of the draft's rows by filter; ``cursor`` is the last page's ``next_cursor``. */
export const getRiftboundCollectionImportRows = (importId: string, filter: CollectionImportRowFilter,
  cursor?: string | null) => {
  const query = new URLSearchParams({ filter, ...(cursor ? { cursor } : {}) });
  return send<CollectionImportRowsPage>(`/collection-imports/${at(importId)}/rows?${query}`);
};
/** Applies `body.changes` in order at `body.draft_revision`; 409 STALE_DRAFT when the draft has moved on. */
export const changeRiftboundCollectionImport = (importId: string, body: ChangeCollectionImport) =>
  send<CollectionImportChanges>(`/collection-imports/${at(importId)}/changes`, json(body));
/** Adds the ready rows to the landing Storage Leaf in one step; a repeated `idempotency_key` answers the first result. */
export const saveRiftboundCollectionImport = (importId: string, body: SaveCollectionImport) =>
  send<CollectionImportSaveResult>(`/collection-imports/${at(importId)}/save`, json(body));
/** The skipped rows as a CSV file in the file's own columns (a pasted list's: its lines, as text), for a download
 * link. */
export const riftboundCollectionImportSkippedHref = (importId: string) =>
  `${RIFTBOUND_API_PREFIX}/collection-imports/${at(importId)}/skipped.csv`;
"""


def load_openapi():
    return gen.load_riftbound_openapi()


def render(openapi):
    assert openapi["info"]["title"] == "PrizeCheck Riftbound API"
    served = {path: set(operations) for path, operations in openapi["paths"].items()
              if path.startswith("/api/collection-imports")}
    assert served == ROUTES, served
    schemas = openapi["components"]["schemas"]
    # The rows route's filters, which a change's `filter` selects by too.
    filters = next(part["enum"] for part in schemas["CollectionImportChange"]["properties"]["filter"]["anyOf"]
                   if "enum" in part)
    lines = [gen.header("generate_riftbound_collection_import_client"),
             "import { RIFTBOUND_API_PREFIX } from './catalog_generated';", *gen.DOUBLE.aliases(schemas, NAMES),
             f"export type CollectionImportRowFilter = {' | '.join(json.dumps(name) for name in filters)};",
             BODY % {"error": ERROR}]
    return gen.assemble(lines)


if __name__ == "__main__":
    gen.main(__name__)
