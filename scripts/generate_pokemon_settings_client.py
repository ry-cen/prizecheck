"""Generate Pokémon's account settings requests; their types and error come from the shared settings client."""
import client_generator as gen

TARGET = "web/src/games/pokemon/settings_generated.ts"
IMPORT = ("import { SettingsError, type AccountSettings, type SetWantListCounting, type Preferences, "
          "type SetPreferences }")

BODY = """%(request)s
// The account's settings (decklist import #207): the Want List counting setting and the settings revision.
export const getSettings = () => request<AccountSettings>('/api/settings', 'GET');
// Changes the Want List counting setting: revision-checked (409 STALE_SETTINGS) and idempotent.
export const setWantListCounting = (body: SetWantListCounting) =>
  request<AccountSettings>('/api/settings/want-list-counting', 'PUT', body);
// The Collection preferences a collector's devices share (#793), each by name, with their revision.
export const getPreferences = () => request<Preferences>('/api/settings/preferences', 'GET');
// Changes the named preferences, last writer wins per preference; idempotent, and a stale revision merges.
export const setPreferences = (body: SetPreferences) => request<Preferences>('/api/settings/preferences', 'PUT', body);
"""


def render(openapi):
    return gen.assemble([gen.header("generate_pokemon_settings_client", source=False),
                         gen.import_from(TARGET, "generate_settings_client", IMPORT),
                         BODY % {"request": gen.simple_request("SettingsError", "SETTINGS_REQUEST_FAILED")}])


if __name__ == "__main__":
    gen.main(__name__)
