"""Generate the Riftbound price client from the Riftbound API's OpenAPI schema: Edition prices (#1008), the cost of a Deck
(#1010) and the cost of the Want List (#1011)."""
import client_generator as gen

TARGET = "web/src/games/riftbound/prices_generated.ts"
ROUTES = {"/api/prices/editions": {"post"}, "/api/decks/{deck_id}/cost": {"get"}, "/api/want-list/cost": {"get"}}
NAMES = ("PriceRow", "PricesResponse", "DeckCostFigures", "DeckCost", "WantListLineCost", "WantListSectionCost",
         "WantListRowCost", "WantListCost")
# The routes always serialize every field, so every field is present even where the model has a default.
STYLE = gen.TypeStyle(optional_marks=False)
CLASS_DOC = """/** A failed Riftbound price request. ``status`` is the HTTP status (401/403 denied, 404 unknown Deck, 413 body too
 * large, 422 invalid request); ``code`` is RIFTBOUND_PRICE_REQUEST_FAILED when the response carried none. */"""

BODY = """
export const MAX_PRICE_EDITIONS = %(max_editions)s;

%(error)s

/** The stored price of each Edition, at most MAX_PRICE_EDITIONS of them, in the order asked for. A row that is not a
 * ``quote`` has no amount, and ``withheld`` says that the prices could not be read. */
export async function getRiftboundEditionPrices(editionIds: string[], signal?: AbortSignal): Promise<PricesResponse> {
  const response = await fetch(`${RIFTBOUND_API_PREFIX}/prices/editions`, { method: 'POST', credentials: 'same-origin', signal,
    headers: { 'content-type': 'application/json' }, body: JSON.stringify({ edition_ids: editionIds }) });
%(failure)s
  return response.json() as Promise<PricesResponse>;
}

/** What one Deck costs: the cards in it, its Deck List, and the copies it still needs. The API prices and adds up every
 * copy. A figure that is ``incomplete`` has no amount and no coverage; one that is ``no_quotes`` has no priced copy. */
export async function getRiftboundDeckCost(deckId: string, signal?: AbortSignal): Promise<DeckCost> {
  const response = await fetch(`${RIFTBOUND_API_PREFIX}/decks/${encodeURIComponent(deckId)}/cost`, { credentials: 'same-origin', signal });
%(failure)s
  return response.json() as Promise<DeckCost>;
}

/** What the Want List costs: every Deck's, or one's. Show it only for the Want List whose setting, revisions and digest it
 * names; those are null when the Want List couldn't be read in time. */
export async function getRiftboundWantListCost(deckId?: string | null, signal?: AbortSignal): Promise<WantListCost> {
  const scope = deckId ? `?deck=${encodeURIComponent(deckId)}` : '';
  const response = await fetch(`${RIFTBOUND_API_PREFIX}/want-list/cost${scope}`, { credentials: 'same-origin', signal });
%(failure)s
  return response.json() as Promise<WantListCost>;
}
"""


def load_openapi():
    return gen.load_riftbound_openapi()


def render(openapi):
    assert openapi["info"]["title"] == "PrizeCheck Riftbound API"
    served = {path: set(operations) for path, operations in openapi["paths"].items()
              if path.startswith("/api/prices/") or (path.endswith("/cost") and not path.startswith("/api/public/"))}
    assert served == ROUTES, served
    from app.core.prices.edition_prices import MAX_EDITIONS  # noqa: E402

    body = BODY % {"max_editions": MAX_EDITIONS, "error": gen.error_class("RiftboundPriceError", doc=CLASS_DOC),
                   "failure": gen.failure_block("RiftboundPriceError", "RIFTBOUND_PRICE_REQUEST_FAILED")}
    return gen.assemble([gen.header("generate_riftbound_prices_client"),
                         gen.import_from(TARGET, "generate_riftbound_catalog_client", "import { RIFTBOUND_API_PREFIX }"),
                         *STYLE.aliases(openapi["components"]["schemas"], NAMES), body])


if __name__ == "__main__":
    gen.main(__name__)
