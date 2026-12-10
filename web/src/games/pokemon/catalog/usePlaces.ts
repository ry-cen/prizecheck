import { getLocationTree } from "../../../location_generated";
import { useStorageLeaves } from "../../../workspace/useStorageLeaves";

export type { Place, Places } from "../../../workspace/useStorageLeaves";

const readTree = () => getLocationTree().then((tree) => tree.locations);

/**
 * The collector's Locations for the popup's Add rows, read from the Location tree (GET /api/location-tree) each time
 * the popup opens, so a Location made meanwhile is offered.
 */
export function usePlaces(open: boolean) {
  return useStorageLeaves(readTree, open);
}
