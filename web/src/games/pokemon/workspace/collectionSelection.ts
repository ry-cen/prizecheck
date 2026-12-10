import type { BorrowedMoveItem } from "../collection_generated";
import type { Selection } from "../../../workspace/selectionModel";
import type { GalleryQuery } from "./collectionModel";

/** What decides whether the selection resets: the gallery query without its sort.
 * Changing search, filters or Location clears the selection; changing the sort keeps it.
 * Ticket 104 adds search and filter fields to GalleryQuery and must name its sort field `sort`. */
export function selectionScope(query: GalleryQuery): string {
  const { sort: _sort, ...listed } = query as GalleryQuery & {
    sort?: unknown;
  };
  return JSON.stringify(listed);
}

export function selectedBorrowed(selection: Selection): BorrowedMoveItem[] {
  return Array.from(selection.values()).flatMap((entry) =>
    entry.loanId
      ? [
          {
            loan_id: entry.loanId,
            edition_id: entry.editionId,
            from_location_id: entry.locationId,
            quantity: String(entry.count),
          },
        ]
      : []
  );
}
