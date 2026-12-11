"""Generate the shared Move types and error from the API OpenAPI schema."""
import client_generator as gen

TARGET = "web/src/moves_generated.ts"
NAMES = ("MoveItem", "MoveManifest", "MoveResult", "SortItem")

BODY = """
export type MoveErrorDetail = { source_id?: string; edition_id?: string; destination_id?: string };
%(error)s
"""


def render(openapi):
    schemas = openapi["components"]["schemas"]
    body = BODY % {"error": gen.error_class("MoveError", "public detail: MoveErrorDetail = {}")}
    return gen.assemble([gen.header("generate_moves_client"), *gen.SINGLE.aliases(schemas, NAMES), body])


if __name__ == "__main__":
    gen.main(__name__)
