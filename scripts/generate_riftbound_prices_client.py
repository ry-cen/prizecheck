"""Generate the Riftbound Edition price client (#1008) from the Riftbound API's OpenAPI schema."""
import client_generator as gen

TARGET = "web/src/games/riftbound/prices_generated.ts"
ROUTES = {"/api/prices/editions": {"post"}}
NAMES = ("PriceRow", "PricesResponse")
# The route always serializes every field, so every field is present even where the model has a default.
STYLE = gen.TypeStyle(optional_marks=False)
CLASS_DOC = """/** A failed Riftbound price request. ``status`` is the HTTP status (401/403 denied, 413 body too large, 422 invalid
 * request); ``code`` is RIFTBOUND_PRICE_REQUEST_FAILED when the response carried none. */"""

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
"""


def load_openapi():
    return gen.load_riftbound_openapi()


def render(openapi):
    assert openapi["info"]["title"] == "PrizeCheck Riftbound API"
    served = {path: set(operations) for path, operations in openapi["paths"].items() if path.startswith("/api/prices/")}
    assert served == ROUTES, served
    from app.core.prices.edition_prices import MAX_EDITIONS  # noqa: E402

    body = BODY % {"max_editions": MAX_EDITIONS, "error": gen.error_class("RiftboundPriceError", doc=CLASS_DOC),
                   "failure": gen.failure_block("RiftboundPriceError", "RIFTBOUND_PRICE_REQUEST_FAILED")}
    return gen.assemble([gen.header("generate_riftbound_prices_client"),
                         gen.import_from(TARGET, "generate_riftbound_catalog_client", "import { RIFTBOUND_API_PREFIX }"),
                         *STYLE.aliases(openapi["components"]["schemas"], NAMES), body])


if __name__ == "__main__":
    gen.main(__name__)
