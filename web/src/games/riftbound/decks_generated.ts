// Generated from FastAPI OpenAPI by scripts/generate_riftbound_decks_client.py. Do not edit.
import { RIFTBOUND_API_PREFIX } from './catalog_generated';
import type { LocationCommandResult, TreeNode } from './inventory_generated';
export type DeckCover = { edition_id: string; name: string; image_url: string | null };
export type DeckIndexEntry = { id: string; name: string; kind: string; parent_id: string | null; version: number; depth: number; deck_list_total: string; in_deck: string; cover: DeckCover | null };
export type DeckIndexPage = { decks: DeckIndexEntry[]; owner_revision: number; next_cursor: string | null };
export type DeckListLineView = { edition_id: string; quantity: string; in_deck: string; printing_id: string; printing_name: string; set_id: string; set_name: string; set_code: string; collector_number: string; descriptor: Record<string, unknown>; image_url: string | null; card_types: string[] };
export type DeckListView = { revision: number; lines: DeckListLineView[] };
export type ElsewhereLocation = { location_id: string; name: string; kind: string; quantity: string };
export type LineOwnership = { edition_id: string; quantity: string; in_deck: string; elsewhere: string; not_owned: string; locations: ElsewhereLocation[] };
export type DeckView = { deck: TreeNode; owner_revision: number; deck_list: DeckListView; ownership: LineOwnership[]; cover_edition_id: string | null };
export type DeckListChangeResult = { deck_id: string; deck_list: DeckListView; ownership: LineOwnership[] };
export type DeckCoverResult = { deck_id: string; cover_edition_id: string | null };
export type DeleteDeckResult = { deleted_id: string; unsorted_id: string | null; edition_count: number; copy_count: string; owner_revision: number };
export type WantListDeck = { id: string; name: string };
export type CountedFromDeck = { deck_id: string; quantity: string };
export type OwnedVersion = { edition_id: string; name: string; set_name: string; collector_number: string; descriptor: Record<string, unknown>; image_url: string | null; count: string; listed: string };
export type WantListLine = { edition_id: string; name: string; set_id: string; set_name: string; collector_number: string; descriptor: Record<string, unknown>; image_url: string | null; quantity: string; held: string; spare: string; other_decks: string; counted_from: CountedFromDeck[]; owned: string; need: string; versions: OwnedVersion[] };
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
export type DecklistCard = { printing_id: string; name: string; set_code: string; set_name: string; collector_number: string };
export type DecklistEdition = { edition_id: string; descriptor: Record<string, unknown> };
export type DecklistLine = { line: number; text: string; section: string | null; quantity: string; name: string; set_code: string | null; number: string | null; status: 'matched' | 'by_name' | 'picked' | 'ambiguous' | 'not_found' | 'dropped'; card: DecklistCard | null; candidates: DecklistCard[]; editions: DecklistEdition[]; edition_id: string | null };
export type DecklistIgnoredLine = { line: number; text: string };
export type DecklistEntry = { edition_id: string; quantity: string };
export type DecklistTotals = { card_lines: number; cards: string; ignored: number; to_resolve: number };
export type DecklistReplace = { deck_id: string; name: string; deck_list_revision: number; current: DecklistEntry[]; changes: DecklistEntry[] };
export type DecklistReview = { lines: DecklistLine[]; ignored: DecklistIgnoredLine[]; deck_list: DecklistEntry[]; totals: DecklistTotals; catalog_revision: number; replace: DecklistReplace | null };
export type DecklistImportResult = { location: TreeNode; owner_revision: number; deck_list: DeckListView; ownership: LineOwnership[] };
export type DecklistExport = { text: string; total_copies: string; deck_list_revision: number };
export type MassEntryLineView = { quantity: string; text: string; less_specific: boolean };
export type MassEntryListView = { status: 'link' | 'text' | 'empty'; url: string | null; fallback_reason: 'missing_mapping' | 'encoded_length' | 'quantity_unsupported' | null; text: string | null; inline: boolean; byte_length: number; lines: MassEntryLineView[]; line_count: number; less_specific_count: number; total_copies: string };
export type MassEntryView = { status: 'link' | 'text' | 'empty'; url: string | null; fallback_reason: 'missing_mapping' | 'encoded_length' | 'quantity_unsupported' | null; text: string | null; inline: boolean; byte_length: number; lines: MassEntryLineView[]; line_count: number; less_specific_count: number; total_copies: string; scope: 'not_owned' | 'deck_list'; owner_revision: number; deck_list_revision: number | null; catalog_revision: number; want_list_counting: 'all_at_once' | 'one_at_a_time' | null; settings_revision: number | null; foil: MassEntryListView | null };
export type WantListMassEntryView = { status: 'link' | 'text' | 'empty'; url: string | null; fallback_reason: 'missing_mapping' | 'encoded_length' | 'quantity_unsupported' | null; text: string | null; inline: boolean; byte_length: number; lines: MassEntryLineView[]; line_count: number; less_specific_count: number; total_copies: string; deck_id: string | null; want_list_counting: 'all_at_once' | 'one_at_a_time'; settings_revision: number; owner_revision: number; deck_lists_digest: string; foil: MassEntryListView | null };
export type CreateDeck = { name: string; idempotency_key: string };
export type EditDeck = { name?: string | null; parent_id?: string | null; parent_version?: number | null; conversion?: string | null; version: number; idempotency_key: string };
export type DeckListChange = { edition_id: string; quantity: string };
export type DeckListMove = { edition_id: string; side: 'before' | 'after'; anchor_edition_id: string };
export type ChangeDeckList = { revision: number; idempotency_key: string; changes: DeckListChange[]; moves?: DeckListMove[] };
export type SetDeckCover = { edition_id: string | null; expected_edition_id: string | null; idempotency_key: string };
export type DeleteDeck = { name: string; version: number; idempotency_key: string };
export type PickItem = { source_id: string; edition_id: string; quantity: string; expected_version: number };
export type ConfirmPicks = { items: PickItem[]; deck_list_revision: number; idempotency_key: string };
export type DecklistFix = { line: number; drop?: boolean; printing_id?: string | null; edition_id?: string | null };
export type ReviewDecklist = { text: string; fixes?: DecklistFix[]; deck_id?: string | null };
export type ImportDecklist = { name: string; lines: DecklistEntry[]; idempotency_key: string };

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

/** Sets the Deck's cover card, or clears the pick with a null ``edition_id``, checked against the pick the collector saw. */
export function setRiftboundDeckCover(deckId: string, body: SetDeckCover, signal?: AbortSignal): Promise<DeckCoverResult> {
  return deckRequest<DeckCoverResult>(`/decks/${at(deckId)}/cover`, { method: 'PUT', body, signal });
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

/** Reads a pasted list and says what each line becomes, with the collector's fixes so far; with ``deck_id``, as that
 * Deck's new Deck List. Read-only: post it again after every fix. */
export function reviewRiftboundDecklist(body: ReviewDecklist, signal?: AbortSignal): Promise<DecklistReview> {
  return deckRequest<DecklistReview>('/decks/import/review', { method: 'POST', body, signal });
}

/** Creates a Deck with its Deck List lines in one step; a retry with the same key answers the same result. */
export function importRiftboundDecklist(body: ImportDecklist, signal?: AbortSignal): Promise<DecklistImportResult> {
  return deckRequest<DecklistImportResult>('/decks/import', { method: 'POST', body, signal });
}

/** The Deck List as text, one line per card with its exact quantity. */
export function exportRiftboundDecklist(deckId: string, signal?: AbortSignal): Promise<DecklistExport> {
  return deckRequest<DecklistExport>(`/decks/${at(deckId)}/text-export`, { signal });
}

/** Which list a text download is: the main one, or the Foil copies of cards that also come in Normal. */
export type MassEntryBuyList = 'main' | 'foil';

/** A Deck's TCGplayer Mass Entry lists: the copies it still needs, or its whole Deck List. */
export function getRiftboundDeckMassEntry(deckId: string, scope: MassEntryView['scope'], signal?: AbortSignal): Promise<MassEntryView> {
  return deckRequest<MassEntryView>(`/decks/${at(deckId)}/exports/tcgplayer?scope=${scope}`, { signal });
}

/** One of those lists as a text file, pinned to the answer it was prepared with (409 once a revision has moved). */
export const riftboundDeckMassEntryHref = (deckId: string, view: MassEntryView, list: MassEntryBuyList) =>
  `${RIFTBOUND_API_PREFIX}/decks/${at(deckId)}/exports/tcgplayer.txt?owner_revision=${view.owner_revision}&scope=${view.scope}&deck_list_revision=${view.deck_list_revision}&settings_revision=${view.settings_revision}&list=${list}`;

/** The TCGplayer Mass Entry lists of exactly what the Want List shows; ``deckId`` scopes them to one Deck. */
export function getRiftboundWantListMassEntry(deckId?: string | null, signal?: AbortSignal): Promise<WantListMassEntryView> {
  return deckRequest<WantListMassEntryView>(`/want-list/exports/tcgplayer${deckId ? `?deck=${at(deckId)}` : ''}`, { signal });
}

/** One of those lists as a text file, pinned to the Want List answer it was prepared with. */
export const riftboundWantListMassEntryHref = (view: WantListMassEntryView, list: MassEntryBuyList) =>
  `${RIFTBOUND_API_PREFIX}/want-list/exports/tcgplayer.txt?${view.deck_id ? `deck=${at(view.deck_id)}&` : ''}owner_revision=${view.owner_revision}&settings_revision=${view.settings_revision}&deck_lists=${view.deck_lists_digest}&list=${list}`;
