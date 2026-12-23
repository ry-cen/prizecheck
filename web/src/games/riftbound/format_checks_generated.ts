// Generated from FastAPI OpenAPI by scripts/generate_riftbound_format_checks_client.py. Do not edit.
import { RIFTBOUND_API_PREFIX } from './catalog_generated';
export type FormatIssue = { code: string; reason: string; kind: 'deck' | 'card'; effect: 'not_legal' | 'unknown'; lines: string[] };
export type DeckFormatCheck = { deck_list_revision: number; format: 'standard'; status: 'legal' | 'not_legal' | 'unknown'; issues: FormatIssue[]; evaluated_on: string; notes: string[]; disclaimer: string };

/** A failed Riftbound Format check. ``status`` is the HTTP status (401/403 denied, 404 unknown Deck, 422 invalid date);
 * ``code`` is RIFTBOUND_FORMAT_CHECK_REQUEST_FAILED when the response carried none. */
export class RiftboundFormatCheckError extends Error {
  constructor(public status: number, public code: string) { super(code); }
}

/** Whether a Deck's Deck List is legal in Standard on ``asOf`` (YYYY-MM-DD), or today. It is advice: no edit waits for it
 * or is refused because of it. ``deck_list_revision`` says which Deck List it is about. */
export async function getRiftboundFormatChecks(deckId: string, asOf?: string, signal?: AbortSignal): Promise<DeckFormatCheck> {
  const suffix = asOf ? `?as_of=${encodeURIComponent(asOf)}` : '';
  const response = await fetch(`${RIFTBOUND_API_PREFIX}/decks/${encodeURIComponent(deckId)}/format-checks${suffix}`,
    { method: 'GET', credentials: 'same-origin', signal });
  if (!response.ok) {
    const payload = await response.json().catch(() => ({}));
    throw new RiftboundFormatCheckError(response.status, payload?.detail?.code ?? 'RIFTBOUND_FORMAT_CHECK_REQUEST_FAILED');
  }
  return response.json() as Promise<DeckFormatCheck>;
}
