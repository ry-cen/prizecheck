// Generated from FastAPI OpenAPI by scripts/generate_riftbound_prices_client.py. Do not edit.
import { RIFTBOUND_API_PREFIX } from './catalog_generated';
export type PriceRow = { status: 'quote' | 'unavailable' | 'failed' | 'pending'; reason: 'not_found' | 'no_price' | 'unverified' | 'quarantined' | 'unspecified_variant' | 'deadline' | 'store_unavailable' | 'validation_unavailable' | null; amount: string | null; display_amount: string | null; currency: 'USD'; provider_updated_at: string | null; checked_at: string | null; age: 'known' | 'unknown'; stale: boolean | null; edition_id: string };
export type PricesResponse = { prices: PriceRow[]; withheld: boolean };

export const MAX_PRICE_EDITIONS = 64;

/** A failed Riftbound price request. ``status`` is the HTTP status (401/403 denied, 413 body too large, 422 invalid
 * request); ``code`` is RIFTBOUND_PRICE_REQUEST_FAILED when the response carried none. */
export class RiftboundPriceError extends Error {
  constructor(public status: number, public code: string) { super(code); }
}

/** The stored price of each Edition, at most MAX_PRICE_EDITIONS of them, in the order asked for. A row that is not a
 * ``quote`` has no amount, and ``withheld`` says that the prices could not be read. */
export async function getRiftboundEditionPrices(editionIds: string[], signal?: AbortSignal): Promise<PricesResponse> {
  const response = await fetch(`${RIFTBOUND_API_PREFIX}/prices/editions`, { method: 'POST', credentials: 'same-origin', signal,
    headers: { 'content-type': 'application/json' }, body: JSON.stringify({ edition_ids: editionIds }) });
  if (!response.ok) {
    const payload = await response.json().catch(() => ({}));
    throw new RiftboundPriceError(response.status, payload?.detail?.code ?? 'RIFTBOUND_PRICE_REQUEST_FAILED');
  }
  return response.json() as Promise<PricesResponse>;
}
