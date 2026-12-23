"""Generate the Riftbound Format check client (#959) from the Riftbound API's OpenAPI schema."""
import client_generator as gen

TARGET = "web/src/games/riftbound/format_checks_generated.ts"
ROUTES = {"/api/decks/{deck_id}/format-checks": {"get"}}
NAMES = ("FormatIssue", "DeckFormatCheck")
STYLE = gen.TypeStyle()
CLASS_DOC = """/** A failed Riftbound Format check. ``status`` is the HTTP status (401/403 denied, 404 unknown Deck, 422 invalid date);
 * ``code`` is RIFTBOUND_FORMAT_CHECK_REQUEST_FAILED when the response carried none. */"""

BODY = """
%(error)s

/** Whether a Deck's Deck List is legal in Standard on ``asOf`` (YYYY-MM-DD), or today. It is advice: no edit waits for it
 * or is refused because of it. ``deck_list_revision`` says which Deck List it is about. */
export async function getRiftboundFormatChecks(deckId: string, asOf?: string, signal?: AbortSignal): Promise<DeckFormatCheck> {
  const suffix = asOf ? `?as_of=${encodeURIComponent(asOf)}` : '';
  const response = await fetch(`${RIFTBOUND_API_PREFIX}/decks/${encodeURIComponent(deckId)}/format-checks${suffix}`,
    { method: 'GET', credentials: 'same-origin', signal });
%(failure)s
  return response.json() as Promise<DeckFormatCheck>;
}
"""


def load_openapi():
    return gen.load_riftbound_openapi()


def render(openapi):
    assert openapi["info"]["title"] == "PrizeCheck Riftbound API"
    served = {path: set(openapi["paths"].get(path, ())) for path in ROUTES}
    assert served == ROUTES, served
    [operation] = [openapi["paths"][path]["get"] for path in ROUTES]
    queried = {p["name"] for p in operation["parameters"] if p["in"] == "query"}
    assert queried == {"as_of"}, queried
    body = BODY % {"error": gen.error_class("RiftboundFormatCheckError", doc=CLASS_DOC),
                   "failure": gen.failure_block("RiftboundFormatCheckError", "RIFTBOUND_FORMAT_CHECK_REQUEST_FAILED")}
    return gen.assemble([gen.header("generate_riftbound_format_checks_client"),
                         gen.import_from(TARGET, "generate_riftbound_catalog_client", "import { RIFTBOUND_API_PREFIX }"),
                         *STYLE.aliases(openapi["components"]["schemas"], NAMES), body])


if __name__ == "__main__":
    gen.main(__name__)
