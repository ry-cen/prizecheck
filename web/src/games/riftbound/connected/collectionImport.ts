import type { CollectionImportPort } from "../../../collectionImport/importPort";
import { useStorageLeaves } from "../../../workspace/useStorageLeaves";
import { emptyQuery, type CatalogReader } from "../catalog";
import type { CollectionReader } from "../collection";
import {
  changeRiftboundCollectionImport,
  getCurrentRiftboundCollectionImport,
  getRiftboundCollectionImportRows,
  riftboundCollectionImportSkippedHref,
  saveRiftboundCollectionImport,
  startRiftboundCollectionImport,
  startRiftboundCollectionImportPaste,
} from "../collection_import_generated";
import { finishLabel } from "./reader";

/** The most bytes the Riftbound gateway takes in one request body (auth/src/server.ts); a larger start is refused
 * before it uploads. */
export const RIFTBOUND_IMPORT_BYTES = 16 * 1024;

/** A Variant Descriptor's finish as the Riftbound Catalog names it; the Unspecified Variant has none. */
function descriptorFinish(descriptor: Record<string, unknown>): string {
  const finish = descriptor.finish;
  return typeof finish === "string" && finish ? finish : "unspecified";
}

/** Riftbound's Collection Import on the signed-in collector's routes, Locations and Catalog. Riftbound reads a CSV
 * file by its header and a pasted card list, so no tracker is named, and leaves no rows out. Its gateway takes 16 KiB
 * a request, so a larger file or list is refused with a clear line. */
export function riftboundImport(
  collection: CollectionReader,
  catalog: CatalogReader
): CollectionImportPort {
  const readLocations = async () =>
    (await collection.locations(new AbortController().signal)).nodes;
  return {
    start: startRiftboundCollectionImport,
    startPaste: startRiftboundCollectionImportPaste,
    current: getCurrentRiftboundCollectionImport,
    rows: getRiftboundCollectionImportRows,
    change: changeRiftboundCollectionImport,
    save: saveRiftboundCollectionImport,
    skippedHref: riftboundCollectionImportSkippedHref,
    usePlaces: (open) => useStorageLeaves(readLocations, open),
    search: async (q, signal) => {
      const page = await catalog.list({ ...emptyQuery, search: q }, signal);
      const seen = new Set<string>();
      return page.editions.flatMap((edition) => {
        if (seen.has(edition.printingId)) return [];
        seen.add(edition.printingId);
        return [
          {
            printing_id: edition.printingId,
            name: edition.name,
            set_name: edition.set.name,
            collector_number: edition.number,
          },
        ];
      });
    },
    finishLabel: (descriptor) => finishLabel(descriptorFinish(descriptor)),
    finishes: [
      { label: "Normal", descriptor: { finish: "normal" } },
      { label: "Foil", descriptor: { finish: "foil" } },
    ],
    maxBytes: RIFTBOUND_IMPORT_BYTES,
    text: {
      fileTooLarge:
        "This file is larger than 16 KB, the most PrizeCheck can import at once. Split it into smaller files and import each one.",
      listTooLarge:
        "This list is larger than 16 KB, the most PrizeCheck can import at once. Split it into shorter lists and import each one.",
      unreadableFile:
        "PrizeCheck can't read this file. Use a CSV file with a header row and a column for each card's name, or for its set and number.",
      pasteHelp:
        "One card per line, like 3 Jinx or 2 Jinx OGN 27. Rows copied from a spreadsheet work too, with their header row.",
      searchPlaceholder: "Name or collector number",
    },
  };
}
