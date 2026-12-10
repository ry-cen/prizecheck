"""Generate Pokémon's Location requests; their types and error come from the shared Location client."""
import client_generator as gen

TARGET = "web/src/games/pokemon/location_generated.ts"
IMPORT = ("import { LocationError, type TreeResponse, type LocationCommandResult, type CreateLocation, "
          "type CreateLocations, type CreateLocationsResult, type EditLocation, type DeleteLocation, "
          "type DeleteLocationResult, type SetLocationHidden, type LocationHiddenResult, "
          "type SetLocationForTrade, type LocationForTradeResult }")

BODY = """async function locationRequest<T>(path: string, method = 'GET', body?: object): Promise<T> {
  const response = await fetch(path, { method, credentials: 'same-origin', headers: body ? { 'content-type': 'application/json' } : undefined, body: body ? JSON.stringify(body) : undefined });
%(failure)s
  return response.json() as Promise<T>;
}
export const getLocationTree = () => locationRequest<TreeResponse>('/api/location-tree');
export const createLocation = (body: CreateLocation) => locationRequest<LocationCommandResult>('/api/location-tree', 'POST', body);
export const createLocations = (body: CreateLocations) => locationRequest<CreateLocationsResult>('/api/location-tree/batch', 'POST', body);
export const editLocation = (id: string, body: EditLocation) => locationRequest<LocationCommandResult>(`/api/location-tree/${id}`, 'PATCH', body);
export const deleteLocation = (id: string, body: DeleteLocation) => locationRequest<DeleteLocationResult>(`/api/location-tree/${id}`, 'DELETE', body);
export const setLocationHidden = (id: string, body: SetLocationHidden) => locationRequest<LocationHiddenResult>(`/api/location-tree/${id}/hidden`, 'PUT', body);
export const setLocationForTrade = (id: string, body: SetLocationForTrade) => locationRequest<LocationForTradeResult>(`/api/location-tree/${id}/for-trade`, 'PUT', body);
"""


def render(openapi):
    return gen.assemble([gen.header("generate_pokemon_location_client", source=False),
                         gen.import_from(TARGET, "generate_location_client", IMPORT),
                         BODY % {"failure": gen.failure_block("LocationError", "LOCATION_REQUEST_FAILED")}])


if __name__ == "__main__":
    gen.main(__name__)
