"""Generate the shared Location types and error from FastAPI's OpenAPI models."""
import client_generator as gen

TARGET = "web/src/location_generated.ts"
NAMES = ("TreeNode", "TreeLocation", "TreeResponse", "LocationCommandResult", "CreateLocation", "NewLocation", "CreateLocations", "BatchLocation", "CreateLocationsResult", "EditLocation", "DeleteLocation", "DeleteLocationResult", "SetLocationHidden", "LocationHiddenResult", "SetLocationForTrade", "LocationForTradeResult")

BODY = """
%(error)s
"""


def render(openapi):
    schemas = openapi["components"]["schemas"]
    body = BODY % {"error": gen.error_class("LocationError")}
    return gen.assemble([gen.header("generate_location_client"), *gen.SINGLE.aliases(schemas, NAMES), body])


if __name__ == "__main__":
    gen.main(__name__)
