import type { TreeNode } from "../../location_generated";
import type { AddQueueSource } from "../../catalog/useStoredAddQueue";
import {
  indexLocations,
  inTreeOrder,
  isFolder,
} from "../../workspace/locationTree";
import type { CatalogReader, Edition } from "./catalog";
import type { CollectionReader } from "./collection";

/** The Locations copies can be added to: Storage Leaves and Decks with nothing under them. */
export function addLeaves<T extends TreeNode>(nodes: T[]): T[] {
  const index = indexLocations(nodes);
  return nodes.filter(
    (n) =>
      (n.kind === "storage_leaf" || n.kind === "deck") &&
      index.children(n.id).length === 0
  );
}

/** Where an Add goes until the collector chooses, as in Collection Import: the root Unsorted, else the first Storage
 * Leaf in tree order. Never a Deck, whose Deck List would grow. */
export function defaultLeaf<T extends TreeNode>(nodes: T[]): T | undefined {
  const leaves = inTreeOrder(indexLocations(nodes), { into: isFolder }).filter(
    (n) => n.kind === "storage_leaf"
  );
  return (
    leaves.find((n) => n.name === "Unsorted" && n.parent_id === null) ??
    leaves[0]
  );
}

/** Riftbound's Add queue readers: a reload finds each queued Edition in Riftbound's Catalog and the chosen Location
 * among the collector's Riftbound leaves, so it never calls Pokémon's Catalog or Locations. */
export function riftboundAddQueue(
  catalog: CatalogReader,
  collection: CollectionReader | undefined
): AddQueueSource<Edition> {
  return {
    game: "riftbound",
    async editions(items, signal) {
      const found = await Promise.all(
        items.map((item) => catalog.detail(item.editionId, signal))
      );
      return new Map(
        found.flatMap((edition) => (edition ? [[edition.id, edition]] : []))
      );
    },
    async destination(id, signal) {
      return (
        !!collection &&
        addLeaves((await collection.locations(signal)).nodes).some(
          (n) => n.id === id
        )
      );
    },
    printingId: (edition) => edition.printingId,
  };
}
