"""Generate the Riftbound Decks client (#663, WP-E1 in #683) from the Riftbound API's OpenAPI schema: create, rename or
move, the index, the detail, the batch Deck List change, the cover and delete to Unsorted, and (M6 in #683) the Want List, a Deck's
Pick List and its confirmation (Gather), Decklist Import and the Deck List's text export, and the TCGplayer Mass Entry
lists of a Deck and of the Want List (#1013).

It covers exactly the Deck and Want List routes the Riftbound API serves, except the Format check, which
generate_riftbound_format_checks_client.py covers, a Deck's publication, which generate_riftbound_publications_client.py
covers, and the costs of a Deck and of the Want List, which generate_riftbound_prices_client.py covers. Rendering fails when
a route is added or gone.
The ownership and Want List lines also carry the copies lent to Friends and the Borrowed Copies, which Riftbound, with no
Loans, always reads as 0, so their types leave those fields out.
"""
import client_generator as gen
import generate_riftbound_format_checks_client as format_checks
import generate_riftbound_prices_client as prices
import generate_riftbound_publications_client as publications

TARGET = "web/src/games/riftbound/decks_generated.ts"
# Every field present in the answer: the routes serialize each one, defaults included.
ANSWERS = ("DeckCover", "DeckIndexEntry", "DeckIndexPage", "DeckListLineView", "DeckListView", "ElsewhereLocation", "LineOwnership",
           "DeckView", "DeckListChangeResult", "DeckCoverResult", "DeleteDeckResult", "WantListDeck", "CountedFromDeck", "OwnedVersion",
           "WantListLine", "WantListSection", "CombinedDeckNeed", "CombinedRow", "WantList", "PickWarning", "PickSource", "PickRow",
           "PutAwayHolding", "CompetingDeck", "CompetitionWarning", "PickList", "PickConfirmResult", "DecklistCard",
           "DecklistEdition", "DecklistLine", "DecklistIgnoredLine", "DecklistEntry", "DecklistTotals", "DecklistReplace",
           "DecklistReview", "DecklistImportResult", "DecklistExport", "MassEntryLineView", "MassEntryListView", "MassEntryView",
           "WantListMassEntryView")
# Fields with a default may be left out of a request.
REQUESTS = ("CreateDeck", "EditDeck", "DeckListChange", "DeckListMove", "ChangeDeckList", "SetDeckCover", "DeleteDeck", "PickItem", "ConfirmPicks",
            "DecklistFix", "ReviewDecklist", "ImportDecklist")
SOCIAL = {"LineOwnership": {"lent"}, "WantListLine": {"lent", "borrowed"}}
ROUTES = {"/api/decks": {"get", "post"}, "/api/decks/{deck_id}": {"get", "patch", "delete"},
          "/api/decks/{deck_id}/deck-list/changes": {"post"}, "/api/decks/{deck_id}/cover": {"put"},
          "/api/decks/{deck_id}/pick-list": {"get"},
          "/api/decks/{deck_id}/pick-list/confirm": {"post"}, "/api/want-list": {"get"},
          "/api/decks/import/review": {"post"}, "/api/decks/import": {"post"}, "/api/decks/{deck_id}/text-export": {"get"},
          "/api/decks/{deck_id}/exports/tcgplayer": {"get"}, "/api/decks/{deck_id}/exports/tcgplayer.txt": {"get"},
          "/api/want-list/exports/tcgplayer": {"get"}, "/api/want-list/exports/tcgplayer.txt": {"get"}}
STYLE = gen.TypeStyle(optional_marks=False)
CLASS_DOC = """/** A failed Riftbound Deck request. ``status`` is the HTTP status (401/403 denied, 404 unknown Deck, 409 a refused
 * change such as a stale Deck List revision or Deck version, or a cursor from before a change, 400 invalid cursor, 422
 * invalid request or an unavailable Edition); ``code`` is RIFTBOUND_DECK_REQUEST_FAILED when the response carried none. */"""

BODY = """
%(error)s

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
"""


def load_openapi():
    return gen.load_riftbound_openapi()


def render(openapi):
    assert openapi["info"]["title"] == "PrizeCheck Riftbound API"
    elsewhere = {**format_checks.ROUTES, **prices.ROUTES, **publications.ROUTES}
    served = {path: set(operations) for path, operations in openapi["paths"].items()
              if path.startswith(("/api/decks", "/api/want-list")) and path not in elsewhere}
    assert served == ROUTES, served
    schemas = openapi["components"]["schemas"]
    for name, fields in SOCIAL.items():
        assert fields <= set(schemas[name]["properties"]), (name, fields)  # a renamed field must not slip through
    types = [STYLE.alias(name, schemas[name], only=lambda field, name=name: field not in SOCIAL.get(name, ()))
             for name in ANSWERS]
    types += gen.SINGLE.aliases(schemas, REQUESTS)
    body = BODY % {"error": gen.error_class("RiftboundDeckError", doc=CLASS_DOC)}
    return gen.assemble([gen.header("generate_riftbound_decks_client"),
                         gen.import_from(TARGET, "generate_riftbound_catalog_client", "import { RIFTBOUND_API_PREFIX }"),
                         gen.import_from(TARGET, "generate_riftbound_inventory_client",
                                         "import type { LocationCommandResult, TreeNode }"),
                         *types, body])


if __name__ == "__main__":
    gen.main(__name__)
