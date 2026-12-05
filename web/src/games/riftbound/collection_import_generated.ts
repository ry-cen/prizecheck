// Generated from FastAPI OpenAPI by scripts/generate_riftbound_collection_import_client.py. Do not edit.
import { RIFTBOUND_API_PREFIX } from './catalog_generated';
export type CollectionImportCounts = { rows: number; needs_you: number; ready: number; finish_unknown: number; by_name: number; skipped: number };
export type CollectionImportSummary = { id: string; draft_revision: number; location_id: string; location_name: string | null; counts: CollectionImportCounts; cards_to_add: string; expires_at: string; left_out: CollectionImportLeftOut[]; groups: CollectionImportGroup[]; already_held: string; lines: boolean };
export type CollectionImportSource = { quantity: string; name: string; set_name: string; number: string; finish: string };
export type CollectionImportLeftOut = { reason: "watchlist" | "other_game" | "not_english" | "sealed"; rows: number; examples: CollectionImportSource[] };
export type CollectionImportGroup = { name: string; rows: number; included: boolean };
export type CollectionImportCard = { printing_id: string; name: string; set_name: string; collector_number: string };
export type CollectionImportEdition = { edition_id: string; descriptor: Record<string, unknown> };
export type CollectionImportRow = { row_number: number; status: "matched" | "finish_unknown" | "by_name" | "ambiguous" | "not_found" | "unreadable"; needs_you: boolean; quantity: string | null; source: CollectionImportSource; skipped: boolean; card: CollectionImportCard | null; edition: CollectionImportEdition | null; editions: CollectionImportEdition[]; candidates: CollectionImportCard[]; picked: boolean; by_name: boolean; group: string | null; held: string };
export type CollectionImportRowsPage = { rows: CollectionImportRow[]; next_cursor: string | null; draft_revision: number };
export type CollectionImportPick = { printing_id?: string | null; edition_id?: string | null };
export type CollectionImportChange = { rows?: number[] | null; filter?: "needs" | "finish" | "name" | "all" | "skipped" | null; pick?: CollectionImportPick | null; finish?: Record<string, unknown> | null; skip?: boolean; restore?: boolean; group?: string | null; include?: boolean | null; location_id?: string | null };
export type ChangeCollectionImport = { draft_revision: number; changes: CollectionImportChange[] };
export type CollectionImportChangeResult = { applied: number; not_applied: number[] };
export type CollectionImportChanges = { summary: CollectionImportSummary; results: CollectionImportChangeResult[] };
export type SaveCollectionImport = { draft_revision: number; idempotency_key: string };
export type CollectionImportSaveResult = { import_id: string; location_id: string; edition_count: number; copy_count: string; owner_revision: number };
export type CollectionImportRowFilter = "needs" | "finish" | "name" | "all" | "skipped";

/** A failed Riftbound Collection Import request. ``status`` is the HTTP status (401/403 denied, 404 no open draft,
 * 409 a stale draft revision or a review that changed, 422 an unreadable file or a refused change, 429 too many starts
 * today); ``code`` is RIFTBOUND_COLLECTION_IMPORT_REQUEST_FAILED when the response carried none. */
export class RiftboundCollectionImportError extends Error {
  /** How many rows still need the collector, for ROWS_NEED_YOU. */
  constructor(public status: number, public code: string, public count: string | null = null) { super(code); }
}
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
