// Generated from FastAPI OpenAPI by scripts/generate_riftbound_decks_client.py. Do not edit.
import { RIFTBOUND_API_PREFIX } from './catalog_generated';
import type { LocationCommandResult, TreeNode } from './inventory_generated';
export type DeckIndexRow = { id: string; name: string; kind: string; parent_id: string | null; version: number; depth: number; deck_list_total: string; in_deck: string };
export type DeckIndexPage = { decks: DeckIndexRow[]; owner_revision: number; next_cursor: string | null };
export type DeckListLineView = { edition_id: string; quantity: string; in_deck: string; printing_id: string; printing_name: string; set_id: string; set_name: string; set_code: string; collector_number: string; descriptor: Record<string, unknown>; image_url: string | null };
export type DeckListView = { revision: number; lines: DeckListLineView[] };
export type ElsewhereLocation = { location_id: string; name: string; kind: string; quantity: string };
export type LineOwnership = { edition_id: string; quantity: string; in_deck: string; elsewhere: string; not_owned: string; locations: ElsewhereLocation[] };
export type DeckView = { deck: TreeNode; owner_revision: number; deck_list: DeckListView; ownership: LineOwnership[] };
export type DeckListChangeResult = { deck_id: string; deck_list: DeckListView; ownership: LineOwnership[] };
export type DeleteDeckResult = { deleted_id: string; unsorted_id: string | null; edition_count: number; copy_count: string; owner_revision: number };
export type WantListDeck = { id: string; name: string };
export type CountedFromDeck = { deck_id: string; quantity: string };
export type WantListLine = { edition_id: string; name: string; set_id: string; set_name: string; collector_number: string; descriptor: Record<string, unknown>; image_url: string | null; quantity: string; held: string; spare: string; other_decks: string; counted_from: CountedFromDeck[]; owned: string; need: string };
export type WantListSection = { deck_id: string; name: string; deck_list_revision: number; to_get: string; lines: WantListLine[] };
export type CombinedDeckNeed = { deck_id: string; need: string };
export type CombinedRow = { edition_id: string; name: string; set_id: string; set_name: string; collector_number: string; descriptor: Record<string, unknown>; image_url: string | null; need: string; decks: CombinedDeckNeed[] };
export type WantList = { want_list_counting: 'all_at_once' | 'one_at_a_time'; settings_revision: number; owner_revision: number; deck_lists_digest: string; deck_id: string | null; decks: WantListDeck[]; sections: WantListSection[]; combined: CombinedRow[]; to_get: string };
export type PickWarning = { deck_id: string; name: string; short_by: string };
export type PickSource = { location_id: string; name: string; path: string; kind: string; available: string; committed: string; version: number; suggested: string; warning: PickWarning | null };
export type PickRow = { edition_id: string; quantity: string; in_deck: string; elsewhere: string; not_owned: string; sources: PickSource[] };
export type PutAwayHolding = { edition_id: string; quantity: string; version: number };
export type CompetingDeck = { deck_id: string; name: string; in_deck: string; elsewhere: string };
export type CompetitionWarning = { edition_id: string; spare: string; counted_elsewhere: string; decks: CompetingDeck[] };
export type PickList = { deck_id: string; deck_list_revision: number; owner_revision: number; rows: PickRow[]; put_away: PutAwayHolding[]; competition: CompetitionWarning[] };
export type PickConfirmResult = { edition_count: number; copy_count: string; owner_revision: number; source_count: number; undo_id: string };
export type CreateDeck = { name: string; idempotency_key: string };
export type EditDeck = { name?: string | null; parent_id?: string | null; parent_version?: number | null; conversion?: string | null; version: number; idempotency_key: string };
export type DeckListChange = { edition_id: string; quantity: string };
export type ChangeDeckList = { revision: number; idempotency_key: string; changes: DeckListChange[] };
export type DeleteDeck = { name: string; version: number; idempotency_key: string };
export type PickItem = { source_id: string; edition_id: string; quantity: string; expected_version: number };
export type ConfirmPicks = { items: PickItem[]; deck_list_revision: number; idempotency_key: string };

/** A failed Riftbound Deck request. ``status`` is the HTTP status (401/403 denied, 404 unknown Deck, 409 a refused
 * change such as a stale Deck List revision or Deck version, or a cursor from before a change, 400 invalid cursor, 422
 * invalid request or an unavailable Edition); ``code`` is RIFTBOUND_DECK_REQUEST_FAILED when the response carried none. */
export class RiftboundDeckError extends Error {
  constructor(public status: number, public code: string) { super(code); }
}

async function deckRequest<T>(path: string, init: { method?: string; body?: object; signal?: AbortSignal } = {}): Promise<T> {
  const { method = 'GET', body, signal } = init;
  const response = await fetch(RIFTBOUND_API_PREFIX + path, { method, credentials: 'same-origin', signal,
    headers: body ? { 'content-type': 'application/json' } : undefined, body: body ? JSON.stringify(body) : undefined });
  if (!response.ok) {
    const failure = (await response.json().catch(() => ({})))?.detail;
    throw new RiftboundDeckError(response.status, failure?.code ?? 'RIFTBOUND_DECK_REQUEST_FAILED');
  }
  return response.json() as Promise<T>;
}

const at = (id: string) => encodeURIComponent(id);

/** One page of the collector's Decks (30 per page) by name; ``cursor`` is the last page's ``next_cursor``. */
export function listRiftboundDecks(cursor?: string, signal?: AbortSignal): Promise<DeckIndexPage> {
  return deckRequest<DeckIndexPage>(cursor ? `/decks?cursor=${at(cursor)}` : '/decks', { signal });
}

/** One Deck: its place in the tree, its Deck List with each line's card, and each line's ownership. */
export function getRiftboundDeck(deckId: string, signal?: AbortSignal): Promise<DeckView> {
  return deckRequest<DeckView>(`/decks/${at(deckId)}`, { signal });
}

/** Creates an empty Deck at the root. */
export function createRiftboundDeck(body: CreateDeck, signal?: AbortSignal): Promise<LocationCommandResult> {
  return deckRequest<LocationCommandResult>('/decks', { method: 'POST', body, signal });
}

/** Renames a Deck, moves it under another Location, or both. */
export function editRiftboundDeck(deckId: string, body: EditDeck, signal?: AbortSignal): Promise<LocationCommandResult> {
  return deckRequest<LocationCommandResult>(`/decks/${at(deckId)}`, { method: 'PATCH', body, signal });
}

/** Sets several Deck List lines at once, all or none, at the Deck List revision the collector saw; 0 removes a line. */
export function changeRiftboundDeckList(deckId: string, body: ChangeDeckList, signal?: AbortSignal): Promise<DeckListChangeResult> {
  return deckRequest<DeckListChangeResult>(`/decks/${at(deckId)}/deck-list/changes`, { method: 'POST', body, signal });
}

/** Deletes a Deck, confirmed by its name; the cards in it go to the root Unsorted. */
export function deleteRiftboundDeck(deckId: string, body: DeleteDeck, signal?: AbortSignal): Promise<DeleteDeckResult> {
  return deckRequest<DeleteDeckResult>(`/decks/${at(deckId)}`, { method: 'DELETE', body, signal });
}

/** What the collector's Decks still need from outside the Collection, oldest Deck first, with a combined total;
 * ``deckId`` scopes it to one Deck. */
export function getRiftboundWantList(deckId?: string, signal?: AbortSignal): Promise<WantList> {
  return deckRequest<WantList>(deckId ? `/want-list?deck=${at(deckId)}` : '/want-list', { signal });
}

/** Where the copies a Deck's lines are short of sit elsewhere in the Collection, each with a suggested source, and the
 * Deck's copies beyond its Deck List (``put_away``) with their Holding versions. */
export function getRiftboundPickList(deckId: string, signal?: AbortSignal): Promise<PickList> {
  return deckRequest<PickList>(`/decks/${at(deckId)}/pick-list`, { signal });
}

/** Gathers the chosen copies into the Deck as one Move with one Undo record (``undo_id``), all or none, at the Deck List
 * revision and Holding versions the collector saw; a retry with the same key answers the same result. */
export function gatherRiftboundPicks(deckId: string, body: ConfirmPicks, signal?: AbortSignal): Promise<PickConfirmResult> {
  return deckRequest<PickConfirmResult>(`/decks/${at(deckId)}/pick-list/confirm`, { method: 'POST', body, signal });
}
