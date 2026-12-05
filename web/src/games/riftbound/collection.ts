import type { TreeNode } from "../../location_generated";
import type { Edition } from "./catalog";
import type { Quantity } from "./quantity";
export type HoldingRow = {
  edition: Edition;
  locationId: string;
  quantity: Quantity;
  version: number;
};
export type CollectionQuery = {
  location: string;
  search: string;
  page: number;
};
export type CollectionPage = {
  rows: (HoldingRow & { copies: { first: number; count: number } })[];
  totals: { copies: Quantity; editions: number };
  pages: number;
  collectionEmpty: boolean;
};
export interface CollectionReader {
  readonly scope: "riftbound";
  readonly owner: string;
  locations(signal: AbortSignal): Promise<LocationNode[]>;
  list(query: CollectionQuery, signal: AbortSignal): Promise<CollectionPage>;
  holdings(editionId: string, signal: AbortSignal): Promise<HoldingRow[]>;
}
export const emptyCollectionQuery: CollectionQuery = {
  location: "all",
  search: "",
  page: 1,
};
export function collectionKey(owner: string, query: CollectionQuery): string {
  return JSON.stringify([
    "riftbound",
    "collection",
    owner,
    query.location,
    query.search,
    query.page,
  ]);
}
/** Expansion stays game-local: shared galleryModel also carries Pokémon runtime labels. */
export function expandCopies(rows: CollectionPage["rows"]) {
  return rows.flatMap((row) =>
    Array.from({ length: row.copies.count }, (_, copy) => ({
      ...row,
      copy: copy + row.copies.first,
      key: JSON.stringify([
        row.locationId,
        row.edition.id,
        copy + row.copies.first,
      ]),
    }))
  );
}

/** The copy tiles of one page, as a window over each Holding's copies, so a Holding of any size is never expanded. */
export function pageHoldings(
  rows: HoldingRow[],
  pageNumber: number
): CollectionPage["rows"] {
  let skip = BigInt(pageNumber - 1) * 24n;
  let room = 24n;
  const page: CollectionPage["rows"] = [];
  for (const row of rows) {
    if (!room) break;
    const held = BigInt(row.quantity);
    if (skip >= held) {
      skip -= held;
      continue;
    }
    const count = held - skip < room ? held - skip : room;
    // Both fit a number: skip is at most this page's offset and count at most 24.
    page.push({
      ...row,
      copies: { first: Number(skip), count: Number(count) },
    });
    room -= count;
    skip = 0n;
  }
  return page;
}

/** Local copy only: shared galleryModel contains game-specific runtime labels. */
export function plural(
  count: Quantity | number,
  singular: string,
  multiple: string
): string {
  return `${count} ${String(count) === "1" ? singular : multiple}`;
}

/** Provisional game-owned command seam; #534 owns the unverified Riftbound HTTP shapes. `idempotencyKey` is a UUID, one
 * per attempt: the Riftbound API refuses any other key, and a retry of the attempt sends it again. */
export type WriteOptions = { signal: AbortSignal; idempotencyKey: string };
export type SelectionItem = {
  editionId: string;
  sourceId: string;
  quantity: Quantity;
  expectedVersion: number;
};
export type UndoRecord = {
  id: string;
  action: "move" | "remove" | "add";
  expiresAt: string;
};
export type WriteResult = { ownerRevision: number };
/** A confirmed Add, Move or Removal, with its Undo record while Undo can reach it. */
export type SelectionResult = WriteResult & { undo?: UndoRecord };
export type AddResult = SelectionResult;
export type LocationNode = TreeNode & { copyCount: Quantity };
export type CreateLocationInput = {
  name: string;
  parentId: string | null;
  parentVersion?: number;
  conversion?: "move_holdings_to_child";
};
export type EditLocationInput = {
  id: string;
  name?: string;
  parentId?: string | null;
  parentVersion?: number;
  version: number;
};
export type DeleteLocationInput = {
  id: string;
  confirmName: string;
  version: number;
};
export type LocationResult = WriteResult & { location: TreeNode };
export interface CollectionWriter {
  createLocation(
    input: CreateLocationInput,
    options: WriteOptions
  ): Promise<LocationResult>;
  editLocation(
    input: EditLocationInput,
    options: WriteOptions
  ): Promise<LocationResult>;
  deleteLocation(
    input: DeleteLocationInput,
    options: WriteOptions
  ): Promise<WriteResult & { deletedId: string }>;
  readonly owner: string;
  add(
    input: { editionId: string; locationId: string; quantity: Quantity },
    options: WriteOptions
  ): Promise<AddResult>;
  move(
    input: { items: SelectionItem[]; destinationId: string },
    options: WriteOptions
  ): Promise<SelectionResult>;
  remove(
    input: { items: SelectionItem[] },
    options: WriteOptions
  ): Promise<SelectionResult>;
  undoList(options: WriteOptions): Promise<UndoRecord[]>;
  undo(id: string, options: WriteOptions): Promise<WriteResult>;
  /** Dismissal changes no Holding and no owner revision. */
  dismissUndo(id: string, options: { signal: AbortSignal }): Promise<void>;
}
const COLLECTION_ERROR_CODES = [
  "INVALID_LOCATION_NAME",
  "LOCATION_NAME_CONFLICT",
  "LOCATION_DEPTH_LIMIT",
  "STOCKED_LOCATION_REQUIRES_CONVERSION",
  "INVALID_LOCATION_CONVERSION",
  "LOCATION_CYCLE",
  "STALE_LOCATION",
  "LOCATION_NAME_CONFIRMATION_MISMATCH",
  "LOCATION_NOT_EMPTY",
  "LOCATION_NOT_FOUND",
  "INVALID_LOCATION_TREE",
  "DECK_CANNOT_HAVE_CHILDREN",
  "DECK_REQUIRES_DECK_COMMAND",
  "EMPTY_LOCATION_EDIT",
  "UNSORTED_FIXED",
  "STALE_HOLDING",
  "INSUFFICIENT_QUANTITY",
  "SAME_LOCATION",
  "UNDO_NOT_NEWEST",
  "UNDO_EXPIRED",
  "UNDO_NOT_FOUND",
  "UNDO_INCOMPATIBLE",
  "IDEMPOTENCY_KEY_REUSED",
] as const;
export type CollectionErrorCode = (typeof COLLECTION_ERROR_CODES)[number];
export const isCollectionErrorCode = (
  code: string
): code is CollectionErrorCode =>
  (COLLECTION_ERROR_CODES as readonly string[]).includes(code);
export class CollectionError extends Error {
  constructor(readonly code: CollectionErrorCode) {
    super(code);
  }
}
