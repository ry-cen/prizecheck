import type { SelectedGroup } from "./selectionModel";

/** Borrowed Copies of one card in one Location, which a Move takes along with the collector's own. */
export type BorrowedGroup = { from_location_id: string; quantity: string };

/** The spec's MovePreview: copies that move, and copies already at the destination that stay. */
export function movePreview(
  groups: SelectedGroup[],
  destinationId: string,
  borrowed: readonly BorrowedGroup[] = []
) {
  let moving = 0n;
  let alreadyThere = 0n;
  for (const group of [
    ...groups,
    ...borrowed.map((item) => ({
      source_id: item.from_location_id,
      quantity: item.quantity,
    })),
  ]) {
    const copies = BigInt(group.quantity);
    if (group.source_id === destinationId) alreadyThere += copies;
    else moving += copies;
  }
  return { moving, alreadyThere };
}
