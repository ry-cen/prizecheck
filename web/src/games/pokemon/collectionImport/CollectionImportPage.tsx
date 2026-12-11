import { usePlaces } from "../catalog/usePlaces";
import { browseEditions } from "../catalog_browse_generated";
import type { CollectionImportCard } from "../../../collection_import_generated";
import {
  changeCollectionImport,
  collectionImportLeftOutHref,
  collectionImportSkippedHref,
  getCollectionImportRows,
  getCurrentCollectionImport,
  saveCollectionImport,
  startCollectionImport,
  startCollectionImportPaste,
} from "../collection_import_generated";
import { openScanner } from "../../../shell/openScanner";
import { variantLabel } from "../variantLabel";
import { CollectionImport } from "../../../collectionImport/CollectionImport";
import { ExportHelp } from "./ExportHelp";
import type { CollectionImportPort } from "../../../collectionImport/importPort";

/** Pokémon's Collection Import: its own routes under /api/pokemon, the Location tree, the catalog's Edition search,
 * Pokémon's finishes, trackers read by name (How do I export from my tracker?) and the scanner. The start route takes
 * 5 MiB, the API's MAX_IMPORT_BYTES and the gateway's limit. */
const POKEMON_IMPORT: CollectionImportPort = {
  start: startCollectionImport,
  startPaste: startCollectionImportPaste,
  current: getCurrentCollectionImport,
  rows: getCollectionImportRows,
  change: changeCollectionImport,
  save: saveCollectionImport,
  skippedHref: collectionImportSkippedHref,
  leftOutHref: collectionImportLeftOutHref,
  usePlaces,
  search: async (q, signal) => {
    const page = await browseEditions({ q }, null, signal);
    const seen = new Set<string>();
    const cards: CollectionImportCard[] = [];
    for (const edition of page.editions) {
      if (seen.has(edition.printing_id)) continue;
      seen.add(edition.printing_id);
      cards.push({
        printing_id: edition.printing_id,
        name: edition.name,
        set_name: edition.set_name,
        collector_number: edition.collector_number,
      });
    }
    return cards;
  },
  finishLabel: variantLabel,
  finishes: [
    { label: "Normal", descriptor: { type: "normal" } },
    { label: "Holo", descriptor: { type: "holo" } },
    { label: "Reverse Holo", descriptor: { type: "reverse" } },
    { label: "1st Edition", descriptor: { stamp: ["1st-edition"] } },
    { label: "Cosmos Holo", descriptor: { foil: "cosmos" } },
    { label: "Poké Ball Pattern", descriptor: { foil: "pokeball" } },
    { label: "Master Ball Pattern", descriptor: { foil: "masterball" } },
  ],
  maxBytes: 5 * 1024 * 1024,
  text: {
    fileTooLarge:
      "This file is larger than 5 MB. Split it into two files and import each one.",
    listTooLarge:
      "This list is larger than 5 MB. Split it into two lists and import each one.",
    unreadableFile:
      "PrizeCheck can't read this file. Export it again with the steps under How do I export from my tracker?",
    pasteHelp:
      "One card per line, like 3 Pikachu SVI 25 or Charizard #4 Base Set. Rows copied from a spreadsheet work too, with their header row.",
    searchPlaceholder: "Name, or set code and number",
  },
  camera: openScanner,
  ExportHelp,
};

/** Collection Import (#226) at /collection/import, in Collection's place. */
export function CollectionImportPage(props: {
  onCancel: () => void;
  onLanded: (locationId: string) => void;
}) {
  return <CollectionImport port={POKEMON_IMPORT} {...props} />;
}
