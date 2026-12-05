import { createContext, useContext, type ComponentType } from "react";
import type {
  ChangeCollectionImport,
  CollectionImportCard,
  CollectionImportChanges,
  CollectionImportRowFilter,
  CollectionImportRowsPage,
  CollectionImportSaveResult,
  CollectionImportSummary,
  SaveCollectionImport,
} from "../collection_import_generated";
import type { Places } from "../workspace/useStorageLeaves";

/** One game's Collection Import, as the import screens use it: the game's import routes (each answers the shared
 * import shapes, and a refusal is an Error with `status` and `code`), its Storage Leaves, its Catalog search and
 * finishes, and the words that differ by game. The screens read it from ImportPortContext and never name a game's
 * client, so a game's page passes its own and nothing else of another game is loaded. */
export type CollectionImportPort = {
  /** The draft lands in the Storage Leaf `locationId`; a new start replaces the open draft. */
  start: (locationId: string, file: Blob) => Promise<CollectionImportSummary>;
  startPaste: (
    locationId: string,
    text: string
  ) => Promise<CollectionImportSummary>;
  /** The open draft; a 404 refusal when there is none. */
  current: () => Promise<CollectionImportSummary>;
  rows: (
    importId: string,
    filter: CollectionImportRowFilter,
    cursor?: string | null
  ) => Promise<CollectionImportRowsPage>;
  change: (
    importId: string,
    body: ChangeCollectionImport
  ) => Promise<CollectionImportChanges>;
  save: (
    importId: string,
    body: SaveCollectionImport
  ) => Promise<CollectionImportSaveResult>;
  skippedHref: (importId: string) => string;
  /** Absent for a game that leaves no rows out. */
  leftOutHref?: (importId: string) => string;
  /** The collector's Storage Leaves. A hook: each screen calls it once, at its top. */
  usePlaces: (open: boolean) => Places;
  /** The Printings a Catalog search for `q` finds, in its order, each once. */
  search: (q: string, signal: AbortSignal) => Promise<CollectionImportCard[]>;
  /** A finish as the collector reads it, from an Edition's Variant Descriptor. */
  finishLabel: (descriptor: Record<string, unknown>) => string;
  /** The finishes Set finish… offers for a selection, as partial Variant Descriptors: each row takes the one of its
   * card's Editions that fits, and a row whose card has none (or several) keeps its own. */
  finishes: { label: string; descriptor: Record<string, unknown> }[];
  /** The largest start body the way to the API takes; a larger file or list is refused before it uploads. */
  maxBytes: number;
  text: {
    /** A larger file's and a larger list's refusal. */
    fileTooLarge: string;
    listTooLarge: string;
    /** IMPORT_UNREADABLE for a file. */
    unreadableFile: string;
    /** The paste field's help: what a line looks like. */
    pasteHelp: string;
    /** The resolver's Catalog search placeholder. */
    searchPlaceholder: string;
  };
  /** Opens the scanner, for a game with one: the source switch then offers Camera. */
  camera?: () => void;
  /** How do I export from my tracker?, for a game whose trackers PrizeCheck reads by name. An unreadable file opens
   * it. */
  ExportHelp?: ComponentType<{ open: boolean; onToggle: () => void }>;
};

export const ImportPortContext = createContext<CollectionImportPort | null>(
  null
);

export function useImportPort(): CollectionImportPort {
  const port = useContext(ImportPortContext);
  if (!port)
    throw new Error("Collection Import needs an ImportPortContext provider.");
  return port;
}

/** A refused import request's status and code, from any game's generated import client, or null for any other
 * failure (no answer, an unreadable one). */
export function importFailure(
  error: unknown
): { status: number; code: string } | null {
  if (!(error instanceof Error)) return null;
  const { status, code } = error as { status?: unknown; code?: unknown };
  return typeof status === "number" && typeof code === "string"
    ? { status, code }
    : null;
}
