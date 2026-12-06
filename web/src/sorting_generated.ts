// Generated from FastAPI OpenAPI by scripts/generate_sorting_client.py. Do not edit.
export type StandingRequest = { location_id: string; cursor?: string | null };
export type EditionStanding = { edition_id: string; owned_outside: string; deck_need: string; price_cents: string | null };
export type SortingStanding = { location_id: string; owner_revision: number; editions: EditionStanding[]; next_cursor: string | null };

export class SortingError extends Error {
  constructor(public status: number, public code: string) { super(code); }
}
async function request<T>(path: string, method: string, body?: object, signal?: AbortSignal): Promise<T> {
  const response = await fetch(path, { method, credentials: 'same-origin', signal,
    headers: body ? { 'content-type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined });
  if (!response.ok) {
    const payload = await response.json().catch(() => ({}));
    throw new SortingError(response.status, payload?.detail?.code ?? 'SORTING_REQUEST_FAILED');
  }
  return response.json() as Promise<T>;
}
// One page of each Card Edition's standing in a Storage Leaf, for Sort Unsorted: copies owned outside it, the Deck need
// and the price in cents. A budgeted read. Pass the page's next_cursor for the next one; when pages name different
// owner revisions, read every page again.
export const getSortingStanding = (body: StandingRequest, signal?: AbortSignal) =>
  request<SortingStanding>('/api/sorting/standing', 'POST', body, signal);
