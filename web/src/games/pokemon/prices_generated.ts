// Generated from FastAPI OpenAPI by scripts/generate_prices_client.py. Do not edit.
export type PriceRow = { status: 'quote' | 'unavailable' | 'failed' | 'pending'; reason: 'not_found' | 'no_price' | 'unverified' | 'quarantined' | 'unspecified_variant' | 'deadline' | 'store_unavailable' | 'validation_unavailable' | null; amount: string | null; display_amount: string | null; currency: 'USD'; provider_updated_at: string | null; checked_at: string | null; age: 'known' | 'unknown'; stale: boolean | null; edition_id: string };
export type PricesResponse = { prices: PriceRow[]; withheld: boolean };
export type DeckCostFigures = { status: 'priced' | 'empty' | 'no_quotes' | 'incomplete'; reason: 'deadline' | 'store_unavailable' | 'validation_unavailable' | 'inventory_unavailable' | null; total_copies: string | null; priced_copies: string | null; stale_copies: string | null; unknown_age_copies: string | null; fallback_copies: string | null; amount: string | null; display_amount: string | null; currency: 'USD' };
export type CheaperEdition = { edition_id: string; name: string; set_name: string; collector_number: string; descriptor: Record<string, unknown>; price_each: string; listed: string };
export type CheaperLine = { named: CheaperEdition; cheaper: CheaperEdition; copies: string; saving: string; display_saving: string };
export type CheaperSaving = { status: 'priced' | 'incomplete'; reason: 'deadline' | 'store_unavailable' | 'validation_unavailable' | 'inventory_unavailable' | null; total_copies: string | null; priced_copies: string | null; amount: string | null; display_amount: string | null };
export type CheaperVersions = { status: 'priced' | 'incomplete'; reason: 'deadline' | 'store_unavailable' | 'validation_unavailable' | 'inventory_unavailable' | null; total_copies: string | null; priced_copies: string | null; amount: string | null; display_amount: string | null; lines: CheaperLine[] };
export type CheapestVersion = { edition_id: string; cheapest_edition_id: string };
export type DeckCost = { deck_id: string; status: 'priced' | 'empty' | 'no_quotes' | 'incomplete'; reason: 'deadline' | 'store_unavailable' | 'validation_unavailable' | 'inventory_unavailable' | null; owner_revision: number | null; total_copies: string | null; priced_copies: string | null; stale_copies: string | null; unknown_age_copies: string | null; fallback_copies: string | null; amount: string | null; display_amount: string | null; currency: 'USD'; deck_list_revision: number | null; deck_list_cost: DeckCostFigures; cost_to_complete: DeckCostFigures; want_list_counting: 'all_at_once' | 'one_at_a_time' | null; settings_revision: number | null; cheaper_versions: CheaperVersions | null; cheapest_versions: CheapestVersion[] };
export type PublishedEditionPrice = { edition_ref: string; amount: string | null };
export type PublishedDeckCost = { version: number; digest: string | null; status: 'priced' | 'empty' | 'no_quotes' | 'incomplete'; reason: 'deadline' | 'store_unavailable' | 'validation_unavailable' | 'inventory_unavailable' | null; total_copies: string | null; priced_copies: string | null; amount: string | null; display_amount: string | null; currency: 'USD'; editions: PublishedEditionPrice[] };

export const MAX_PRICE_EDITIONS = 64;

export class PriceError extends Error {
  constructor(public status: number, public code: string) { super(code); }
}
export async function getEditionPrices(editionIds: string[], signal?: AbortSignal): Promise<PricesResponse> {
  const response = await fetch('/api/pokemon/prices/editions', { method: 'POST', credentials: 'same-origin', signal,
    headers: { 'content-type': 'application/json' }, body: JSON.stringify({ edition_ids: editionIds }) });
  if (!response.ok) {
    const payload = await response.json().catch(() => ({}));
    throw new PriceError(response.status, payload?.detail?.code ?? 'PRICE_REQUEST_FAILED');
  }
  return response.json() as Promise<PricesResponse>;
}
// One access prices every copy of the Deck server-side; the browser never sums rows or pages. `cheaper` also asks what
// cheaper versions of the copies still needed save (#794), for the deck builder; other pages leave it off.
export async function getDeckCost(deckId: string, signal?: AbortSignal, cheaper = false): Promise<DeckCost> {
  const response = await fetch(`/api/decks/${encodeURIComponent(deckId)}/cost${cheaper ? '?cheaper=true' : ''}`, { method: 'GET', credentials: 'same-origin', signal });
  if (!response.ok) {
    const payload = await response.json().catch(() => ({}));
    throw new PriceError(response.status, payload?.detail?.code ?? 'PRICE_REQUEST_FAILED');
  }
  return response.json() as Promise<DeckCost>;
}
// One anonymous access prices every frozen copy of one Published Deck snapshot version. Only the token and the version
// are sent, and no cookie: the gateway treats every /api/public/ route as anonymous anyway.
export async function getPublishedDeckCost(token: string, version: number, signal?: AbortSignal): Promise<PublishedDeckCost> {
  const response = await fetch(`/api/public/decks/${encodeURIComponent(token)}/versions/${version}/cost`, { method: 'GET', credentials: 'omit', signal });
  if (!response.ok) {
    const payload = await response.json().catch(() => ({}));
    throw new PriceError(response.status, payload?.detail?.code ?? 'PRICE_REQUEST_FAILED');
  }
  return response.json() as Promise<PublishedDeckCost>;
}
