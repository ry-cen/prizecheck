import type { TreeNode } from "../../location_generated";
import {
  emptyQuery,
  type CatalogSet,
  type Edition,
  type Query,
} from "./catalog";
import type {
  Selection,
  SelectableHolding,
} from "../../workspace/selectionModel";
import { quantity, type Quantity } from "./quantity";
import type { HoldingSort } from "./inventory_generated";
import type { GalleryLayout } from "../../workspace/galleryModel";
import type { ReadRevision } from "../../workspace/useStaleCollection";
/** Tiles to a Collection page: copies, or in Piles whole Holdings. */
export const PAGE_TILES = 24;
export type HoldingRow = {
  edition: Edition;
  locationId: string;
  quantity: Quantity;
  version: number;
};
/** The listing's order, a key and a direction, as the Riftbound API reads it. Name A–Z is the default. */
export type CollectionSort = HoldingSort;
export type CollectionQuery = Pick<
  Query,
  "set" | "domain" | "type" | "energy" | "power"
> & {
  location: string;
  search: string;
  page: number;
  sort: CollectionSort;
  /** Piles pages whole Holdings, 24 to a page; without it a page is 24 copies. A display choice, never in the address. */
  layout?: GalleryLayout;
};
export type CollectionPage = {
  rows: (HoldingRow & { copies: { first: number; count: number } })[];
  totals: { copies: Quantity; editions: number };
  pages: number;
  collectionEmpty: boolean;
  /** The owner revision the page was read at. */
  ownerRevision: number;
};
export interface CollectionReader {
  readonly scope: "riftbound";
  readonly owner: string;
  locations(signal: AbortSignal): Promise<LocationTree>;
  list(query: CollectionQuery, signal: AbortSignal): Promise<CollectionPage>;
  holdings(editionId: string, signal: AbortSignal): Promise<HoldingRow[]>;
  /** The sets of the cards in the whole Collection, whatever the Location, search and filters. */
  sets(signal: AbortSignal): Promise<Pick<CatalogSet, "id" | "name">[]>;
  /** The owner revision alone. Only an entry whose tabs share one Collection has it, and with it the Collection and
   * the Decks notice changes made in another tab, window or device. */
  revision?: ReadRevision;
}
export const emptyCollectionQuery: CollectionQuery = {
  location: "all",
  search: "",
  set: emptyQuery.set,
  domain: emptyQuery.domain,
  type: emptyQuery.type,
  energy: emptyQuery.energy,
  power: emptyQuery.power,
  page: 1,
  sort: "name-asc",
};
export function collectionKey(owner: string, query: CollectionQuery): string {
  return JSON.stringify([
    "riftbound",
    "collection",
    owner,
    query.location,
    query.search,
    query.set,
    query.domain,
    query.type,
    query.energy,
    query.power,
    query.page,
    query.sort,
    query.layout ?? "spread",
  ]);
}
/** One Holding's copy tiles on a Collection page, in the shape the shared selection reads (workspace/selectionModel).
 * `copies` counts this page's tiles of the Holding (at most a page's 24), never its quantity, and `start` is the
 * display index of its first tile on the page. In Piles the page has the whole Holding, so `copies` is its quantity. */
export type PageHolding = SelectableHolding & {
  row: CollectionPage["rows"][number];
};

/** A page's Holdings as selectable tiles, in display order. */
export function pageTiles(rows: CollectionPage["rows"]): PageHolding[] {
  let start = 0;
  return rows.map((row) => {
    const tiles = {
      key: JSON.stringify([row.locationId, row.edition.id]),
      copies: row.copies.count,
      start,
      holding: {
        location_id: row.locationId,
        edition_id: row.edition.id,
        version: row.version,
      },
      borrowed: null,
      row,
    };
    start += row.copies.count;
    return tiles;
  });
}

/** Selected copies of one Holding, as a Move or Removal item with the Card Edition the dialog names. */
export type SelectedCopies = SelectionItem & { edition: Edition };

/** The selected copies, one item per selected Holding the page lists. A selected count is a count of tiles on one
 * page, or of piles' copies, which pilePage keeps a safe whole number. */
export function selectedCopies(
  selection: Selection,
  byKey: ReadonlyMap<string, PageHolding>
): SelectedCopies[] {
  return Array.from(selection.values()).flatMap((entry) => {
    const listed = byKey.get(entry.key);
    return listed
      ? [
          {
            edition: listed.row.edition,
            editionId: entry.editionId,
            sourceId: entry.locationId,
            quantity: quantity(entry.count),
            expectedVersion: entry.version,
          },
        ]
      : [];
  });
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

/** The copies of one pile the selection can count. A page's piles together stay a safe whole number, so every copy
 * index on the page is exact; the count shown is the Holding's own Quantity. */
const MAX_PILE = BigInt(Math.floor(Number.MAX_SAFE_INTEGER / PAGE_TILES));

/** One page of whole Holdings, for Piles. */
function pilePage(
  rows: HoldingRow[],
  pageNumber: number
): CollectionPage["rows"] {
  const first = (pageNumber - 1) * PAGE_TILES;
  return rows.slice(first, first + PAGE_TILES).map((row) => {
    const held = BigInt(row.quantity);
    return {
      ...row,
      copies: { first: 0, count: Number(held < MAX_PILE ? held : MAX_PILE) },
    };
  });
}

/** The page `query` asks for, cut from the listing's Holdings, and how many pages the whole listing makes. */
export function cutPage(
  rows: HoldingRow[],
  query: CollectionQuery,
  totals: { copies: Quantity; holdings: number }
): Pick<CollectionPage, "rows" | "pages"> {
  const piles = query.layout === "piles";
  const tiles = piles ? BigInt(totals.holdings) : BigInt(totals.copies);
  return {
    rows: piles ? pilePage(rows, query.page) : pageHoldings(rows, query.page),
    pages: Math.max(
      1,
      Number((tiles + BigInt(PAGE_TILES - 1)) / BigInt(PAGE_TILES))
    ),
  };
}

/** Takes a Quantity as well as a number; the shared one (workspace/galleryModel) takes only a number. */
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
  /** The one Location the copies left, or null when they left several or none. */
  sourceId: string | null;
  sourceCount: number;
  destinationId: string | null;
  expiresAt: string;
};
export type WriteResult = { ownerRevision: number };
/** A confirmed Add, Move or Removal, with its Undo record while Undo can reach it. */
export type SelectionResult = WriteResult & { undo?: UndoRecord };
export type AddResult = SelectionResult;
/** Copies of one Edition to add. */
export type AddItem = { editionId: string; quantity: Quantity };
export type LocationNode = TreeNode & { copyCount: Quantity };
/** The Location tree, with the owner revision it was read at. */
export type LocationTree = { nodes: LocationNode[]; ownerRevision: number };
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
/** Top-level Locations to create in one step. `key` names each one in the answer. */
export type CreateLocationsInput = {
  locations: readonly { key: string; name: string }[];
};
/** The Location each key stands for. `existed`: it was already there and is used as it is. */
export type LocationsResult = WriteResult & {
  locations: { key: string; location: TreeNode; existed: boolean }[];
};
export interface CollectionWriter {
  createLocation(
    input: CreateLocationInput,
    options: WriteOptions
  ): Promise<LocationResult>;
  /** Creates up to 100 Locations, all or none. A name an existing Location has, ignoring case, uses that one, and a
   * Deck's name is refused. Every refusal is a CollectionError; any other failure leaves the outcome unknown. */
  createLocations(
    input: CreateLocationsInput,
    options: WriteOptions
  ): Promise<LocationsResult>;
  editLocation(
    input: EditLocationInput,
    options: WriteOptions
  ): Promise<LocationResult>;
  deleteLocation(
    input: DeleteLocationInput,
    options: WriteOptions
  ): Promise<WriteResult & { deletedId: string }>;
  readonly owner: string;
  /** Adds copies of up to 200 Editions to one Location, all or none, as one change with one Undo record. */
  add(
    input: { locationId: string; items: AddItem[] },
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
  /** The Undo records left, newest first. */
  undoList(options: { signal: AbortSignal }): Promise<UndoRecord[]>;
  undo(id: string, options: WriteOptions): Promise<WriteResult>;
  /** Dismissal changes no Holding and no owner revision. */
  dismissUndo(id: string, options: { signal: AbortSignal }): Promise<void>;
}
const COLLECTION_ERROR_CODES = [
  "INVALID_LOCATION_NAME",
  "INVALID_LOCATION_BATCH",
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
  // A batch add's own refusals: nothing was added.
  "EDITION_UNAVAILABLE",
  "QUANTITY_OVERFLOW",
  "DUPLICATE_ADD_ITEM",
  "INVALID_QUANTITY",
  // The add under this key may have happened, and the API can no longer say.
  "REPLAY_OUTCOME_UNAVAILABLE",
  // A refusal with no code named here, as createLocations reports it: nothing was created.
  "REFUSED",
] as const;
export type CollectionErrorCode = (typeof COLLECTION_ERROR_CODES)[number];
export const isCollectionErrorCode = (
  code: string
): code is CollectionErrorCode =>
  (COLLECTION_ERROR_CODES as readonly string[]).includes(code);
export class CollectionError extends Error {
  constructor(
    readonly code: CollectionErrorCode,
    /** The Edition a refused add names, when it names one. */
    readonly editionId: string | null = null
  ) {
    super(code);
  }
}
