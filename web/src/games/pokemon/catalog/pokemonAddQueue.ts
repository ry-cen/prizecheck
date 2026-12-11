import {
  browseEditions,
  type BrowseEdition,
} from "../catalog_browse_generated";
import { getLocationTree } from "../../../location_generated";
import type { AddQueueSource } from "../../../catalog/useStoredAddQueue";
import { variantLabel } from "../../../ui/variantLabel";

/** Pokémon's Add queue readers: a queued Edition is found again by paging its printing's Editions, and the chosen
 * Location must still be a Storage Leaf or Deck. */
export const pokemonAddQueue: AddQueueSource<BrowseEdition> = {
  game: "pokemon",
  async editions(items) {
    const found = await Promise.all(
      items.map(async (item) => {
        let cursor: string | null = null;
        do {
          const page = await browseEditions(
            { printing_id: item.printingId },
            cursor
          );
          if (!page.available) throw Error();
          const edition = page.editions.find(
            (e) => e.edition_id === item.editionId
          );
          if (edition) return [item.editionId, edition] as const;
          cursor = page.next_cursor;
        } while (cursor);
        return null;
      })
    );
    return new Map(found.filter((entry) => entry !== null));
  },
  async destination(id) {
    const tree = await getLocationTree();
    return tree.locations.some(
      (l) => l.id === id && (l.kind === "storage_leaf" || l.kind === "deck")
    );
  },
  printingId: (edition) => edition.printing_id,
};

/** A Card Edition in a few words: "Bulbasaur MEG 001 Reverse Holo". */
export function editionWords(edition: BrowseEdition): string {
  return `${edition.name} ${edition.set_code} ${edition.collector_number} ${variantLabel(edition.descriptor)}`;
}
