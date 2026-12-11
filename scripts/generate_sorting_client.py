"""Generate the scan sorting client module from the API OpenAPI schema (scan sorting #804)."""
import client_generator as gen

TARGET = "web/src/games/pokemon/sorting_generated.ts"
NAMES = ("StandingRequest", "EditionStanding", "SortingStanding")

BODY = """
%(error)s
%(request)s
// One page of each Card Edition's standing in a Storage Leaf, for Sort Unsorted: copies owned outside it, the Deck need
// and the price in cents. A budgeted read. Pass the page's next_cursor for the next one; when pages name different
// owner revisions, read every page again.
export const getSortingStanding = (body: StandingRequest, signal?: AbortSignal) =>
  request<SortingStanding>('/api/sorting/standing', 'POST', body, signal);
"""


def render(openapi):
    schemas = openapi["components"]["schemas"]
    body = BODY % {"error": gen.error_class("SortingError"),
                   "request": gen.simple_request("SortingError", "SORTING_REQUEST_FAILED", signal=True)}
    return gen.assemble([gen.header("generate_sorting_client"), *gen.SINGLE.aliases(schemas, NAMES), body])


if __name__ == "__main__":
    gen.main(__name__)
