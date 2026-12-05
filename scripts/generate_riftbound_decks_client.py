"""Generate the Riftbound Decks client (#663, WP-E1 in #683) from the Riftbound API's OpenAPI schema: create, rename or
move, the index, the detail, the batch Deck List change and delete to Unsorted.

A Riftbound Deck has no Format, cover, cost, publication or export, so the client has no such call; it covers exactly the
Deck routes the Riftbound API serves, and rendering fails when one is added or gone. The ownership lines also carry the
copies lent to Friends, which Riftbound, with no Loans, always reads as 0, so its type leaves the field out.
"""
import client_generator as gen

TARGET = "web/src/games/riftbound/decks_generated.ts"
# Every field present in the answer: the routes serialize each one, defaults included.
ANSWERS = ("DeckIndexRow", "DeckIndexPage", "DeckListLineView", "DeckListView", "ElsewhereLocation", "LineOwnership",
           "DeckView", "DeckListChangeResult", "DeleteDeckResult")
# Fields with a default may be left out of a request.
REQUESTS = ("CreateDeck", "EditDeck", "DeckListChange", "ChangeDeckList", "DeleteDeck")
SOCIAL = {"LineOwnership": {"lent"}}
ROUTES = {"/api/decks": {"get", "post"}, "/api/decks/{deck_id}": {"get", "patch", "delete"},
          "/api/decks/{deck_id}/deck-list/changes": {"post"}}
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

/** Deletes a Deck, confirmed by its name; the cards in it go to the root Unsorted. */
export function deleteRiftboundDeck(deckId: string, body: DeleteDeck, signal?: AbortSignal): Promise<DeleteDeckResult> {
  return deckRequest<DeleteDeckResult>(`/decks/${at(deckId)}`, { method: 'DELETE', body, signal });
}
"""


def load_openapi():
    return gen.load_riftbound_openapi()


def render(openapi):
    assert openapi["info"]["title"] == "PrizeCheck Riftbound API"
    served = {path: set(operations) for path, operations in openapi["paths"].items() if path.startswith("/api/decks")}
    assert served == ROUTES, served
    schemas = openapi["components"]["schemas"]
    for name, fields in SOCIAL.items():
        assert fields <= set(schemas[name]["properties"]), (name, fields)  # a renamed field must not slip through
    types = [STYLE.alias(name, schemas[name], only=lambda field, name=name: field not in SOCIAL.get(name, ()))
             for name in ANSWERS]
    types += gen.SINGLE.aliases(schemas, REQUESTS)
    body = BODY % {"error": gen.error_class("RiftboundDeckError", doc=CLASS_DOC)}
    return gen.assemble([gen.header("generate_riftbound_decks_client"),
                         "import { RIFTBOUND_API_PREFIX } from './catalog_generated';",
                         "import type { LocationCommandResult, TreeNode } from './inventory_generated';", *types, body])


if __name__ == "__main__":
    gen.main(__name__)
