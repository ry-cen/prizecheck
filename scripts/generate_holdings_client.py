"""Generate the shared Holding types and error from the API's OpenAPI schema."""
import client_generator as gen

TARGET = "web/src/holdings_generated.ts"
NAMES = ("HoldingView", "LeafHoldings", "AddResult", "AddHolding", "BatchAddItem", "BatchAdd", "BatchAddResult")

# A batch add's refusal can name the Card Edition it refused, so this error carries it.
ERROR = gen.error_class(
    "HoldingError", "public editionId: string | null = null",
    constructor_doc="/** The Card Edition a batch add refused (EDITION_UNAVAILABLE, QUANTITY_OVERFLOW), when the API names one. */")

BODY = """
%(error)s
"""


def render(openapi):
    schemas = openapi["components"]["schemas"]
    body = BODY % {"error": ERROR}
    return gen.assemble([gen.header("generate_holdings_client"), *gen.SINGLE.aliases(schemas, NAMES), body])


if __name__ == "__main__":
    gen.main(__name__)
