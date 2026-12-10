"""Generate the shared Collection Import types and error from the API's OpenAPI schema."""
import json

import client_generator as gen

TARGET = "web/src/collection_import_generated.ts"
NAMES = ("CollectionImportCounts", "CollectionImportSummary", "CollectionImportSource", "CollectionImportLeftOut",
         "CollectionImportGroup", "CollectionImportCard",
         "CollectionImportEdition", "CollectionImportRow", "CollectionImportRowsPage", "CollectionImportPick",
         "CollectionImportChange",
         "ChangeCollectionImport", "CollectionImportChangeResult", "CollectionImportChanges", "SaveCollectionImport",
         "CollectionImportSaveResult")
# ROWS_NEED_YOU names how many rows still need the collector.
ERROR = gen.error_class(
    "CollectionImportError", "public count: string | null = null",
    constructor_doc="/** How many rows still need the collector, for ROWS_NEED_YOU. */")

BODY = """
%(error)s
"""


def render(openapi):
    schemas = openapi["components"]["schemas"]
    # The rows route's filters, which a change's `filter` selects by too (collection_import.RowFilter).
    filters = next(part["enum"] for part in schemas["CollectionImportChange"]["properties"]["filter"]["anyOf"]
                   if "enum" in part)
    lines = [gen.header("generate_collection_import_client"), *gen.DOUBLE.aliases(schemas, NAMES),
             f"export type CollectionImportRowFilter = {' | '.join(json.dumps(name) for name in filters)};",
             BODY % {"error": ERROR}]
    return gen.assemble(lines)


if __name__ == "__main__":
    gen.main(__name__)
