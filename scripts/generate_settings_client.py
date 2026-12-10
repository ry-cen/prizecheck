"""Generate the shared account settings types and error from the API OpenAPI schema."""
import client_generator as gen

TARGET = "web/src/settings_generated.ts"
NAMES = ("AccountSettings", "SetWantListCounting", "Preferences", "SetPreferences")

BODY = """export type WantListCounting = AccountSettings['want_list_counting'];

%(error)s
"""


def render(openapi):
    schemas = openapi["components"]["schemas"]
    body = BODY % {"error": gen.error_class("SettingsError")}
    return gen.assemble([gen.header("generate_settings_client"), *gen.SINGLE.aliases(schemas, NAMES), body])


if __name__ == "__main__":
    gen.main(__name__)
