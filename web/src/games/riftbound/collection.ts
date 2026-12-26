import type { TreeNode } from "../../location_generated";
import {
  emptyQuery,
  type CatalogSet,
  type Edition,
  type Query,
} from "./catalog";
import {
  followMoved,
  onlyHolding,
  reconcileSelection,
  type MovedCopies,
  type SelectableHolding,
  type Selection,
} from "../../workspace/selectionModel";
import { compare, quantity, ZERO, type Quantity } from "./quantity";
import type { HoldingSort } from "./inventory_generated";
import type { GalleryLayout } from "../../workspace/galleryModel";
import type { LocationConversion } from "../../workspace/StockedParent";
import type { ReadRevision } from "../../workspace/useStaleCollection";
import type { Cursor } from "./listing";
/** Tiles to a step of the Collection: copies, or in Piles whole Holdings. */
export const STEP_TILES = 24;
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
  sort: CollectionSort;
  /** Piles steps through whole Holdings; without it a step is copies. A display choice, never in the address. */
  layout?: GalleryLayout;
};
/** A Holding with the copies of it one step shows, or in Piles all of them. */
export type ListedHolding = HoldingRow & {
  copies: { first: number; count: number };
};
/** The next tiles of a Collection listing. */
export type CollectionStep = {
  /** A Holding with copies left over continues in the next step. */
  rows: ListedHolding[];
  totals: { copies: Quantity; editions: number };
  collectionEmpty: boolean;
  /** The owner revision the listing was read at. */
  ownerRevision: number;
  next: Cursor | null;
};
export interface CollectionReader {
  readonly scope: "riftbound";
  readonly owner: string;
  locations(signal: AbortSignal): Promise<LocationTree>;
  /** The step after `after`, or the first. Throws ListingChanged when it doesn't continue the same listing. */
  list(
    query: CollectionQuery,
    signal: AbortSignal,
    after?: Cursor
  ): Promise<CollectionStep>;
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
    query.sort,
    query.layout ?? "spread",
  ]);
}
/** One Holding's tiles in the gallery, in the shape the shared selection reads (workspace/selectionModel). `copies` counts
 * the tiles loaded of the Holding, never its quantity, and `start` is the display index of its first. In Piles the
 * whole Holding is loaded, so `copies` is its quantity. */
export type LoadedHolding = SelectableHolding & { row: ListedHolding };

const holdingKey = (locationId: string, editionId: string) =>
  JSON.stringify([locationId, editionId]);

/** The loaded Holdings as selectable tiles, in display order. A Holding that goes on from one step to the next is one
 * entry, so its tiles keep their places as it grows. */
export function loadedTiles(rows: ListedHolding[]): LoadedHolding[] {
  let start = 0;
  const loaded: LoadedHolding[] = [];
  for (const row of rows) {
    const key = holdingKey(row.locationId, row.edition.id);
    const { count } = row.copies;
    const last = loaded[loaded.length - 1];
    if (last?.key === key) last.copies += count;
    else
      loaded.push({
        key,
        copies: count,
        start,
        holding: {
          location_id: row.locationId,
          edition_id: row.edition.id,
          version: row.version,
        },
        borrowed: null,
        row,
      });
    start += count;
  }
  return loaded;
}

/** Selected copies of one Holding, as a Move or Removal item with the Card Edition the dialog names. */
export type SelectedCopies = SelectionItem & { edition: Edition };

/** The selected copies, one item per selected Holding the gallery lists. A selected count is a count of tiles, or of
 * piles' copies, which takeTiles keeps a safe whole number. */
export function selectedCopies(
  selection: Selection,
  byKey: ReadonlyMap<string, LoadedHolding>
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

/** A confirmed Move: the copies sent, where they went, and the owner revision it made. */
export type Move = WriteResult & {
  copies: SelectedCopies[];
  destinationId: string;
};

/** What a Move did to each Holding it took copies from, by the tiles from `before` it and the first ones `after`. */
export function movedCopies(
  { copies, destinationId }: Move,
  before: ReadonlyMap<string, LoadedHolding>,
  after: ReadonlyMap<string, LoadedHolding>
): MovedCopies {
  const held = (tiles: ReadonlyMap<string, LoadedHolding>, key: string) =>
    BigInt(tiles.get(key)?.row.quantity ?? ZERO);
  const atLeastZero = (n: bigint) => Number(n < 0n ? 0n : n);
  return new Map(
    copies.map(({ sourceId, editionId, quantity: sent }) => {
      const from = holdingKey(sourceId, editionId);
      const to = holdingKey(destinationId, editionId);
      return [
        from,
        {
          sent: Number(sent),
          left: atLeastZero(held(before, from) - BigInt(sent)),
          to,
          arrived: atLeastZero(held(after, to) - held(before, to)),
        },
      ];
    })
  );
}

/** The selected copies a Move or Removal takes from the listing as it now reads: all of them, or from a pile's sheet the
 * ones picked in `pile`, wherever a Move just took them. */
export function copiesToAct(
  selection: Selection,
  byKey: ReadonlyMap<string, LoadedHolding>,
  moved?: MovedCopies,
  pile?: string
): SelectedCopies[] {
  // Narrowed first: the pile the copies went to can have copies of its own selected.
  const picked = pile ? onlyHolding(selection, pile) : selection;
  const followed = moved ? followMoved(picked, moved, byKey) : picked;
  return selectedCopies(reconcileSelection(followed, byKey), byKey);
}

/** Copies picked before the listing was read again, as the Move can take them now: at the version read, and no more than
 * are left, whichever tiles they were, since copies of a Holding are alike. One the listing no longer has stays as it
 * was picked, for the API to refuse rather than the page to drop. */
export function currentCopies(
  copies: SelectedCopies[],
  rows: HoldingRow[]
): SelectedCopies[] {
  return copies.map((picked) => {
    const row = rows.find(
      (r) =>
        r.locationId === picked.sourceId && r.edition.id === picked.editionId
    );
    if (!row) return picked;
    return {
      ...picked,
      quantity:
        compare(picked.quantity, row.quantity) > 0
          ? row.quantity
          : picked.quantity,
      expectedVersion: row.version,
    };
  });
}

/** The copies of one pile the selection can count, so that every copy index stays a safe whole number past more piles
 * than anyone scrolls through. The count shown is the Holding's own Quantity. */
const MAX_PILE = BigInt(Math.floor(Number.MAX_SAFE_INTEGER / 2 ** 16));

/** Holdings read and not all shown yet, with how many copies of the first already are. */
export type Unshown = { rows: HoldingRow[]; shown: bigint };

/** The tiles `unshown` still has. */
export const tilesLeft = (
  { rows, shown }: Unshown,
  layout: GalleryLayout | undefined
): bigint =>
  layout === "piles"
    ? BigInt(rows.length)
    : rows.reduce((total, row) => total + BigInt(row.quantity), -shown);

/** One step's tiles from the front of `unshown`, and what is left: a window over each Holding's copies, so a Holding of
 * any size is never expanded. */
export function takeTiles(
  { rows, shown }: Unshown,
  layout: GalleryLayout | undefined
): { rows: ListedHolding[]; rest: Unshown } {
  if (layout === "piles")
    return {
      rows: rows.slice(0, STEP_TILES).map((row) => {
        const held = BigInt(row.quantity);
        const count = Number(held < MAX_PILE ? held : MAX_PILE);
        return { ...row, copies: { first: 0, count } };
      }),
      rest: { rows: rows.slice(STEP_TILES), shown: 0n },
    };
  const taken: ListedHolding[] = [];
  let room = BigInt(STEP_TILES);
  let at = 0;
  for (; room && at < rows.length; at++) {
    const left = BigInt(rows[at].quantity) - shown;
    const count = left < room ? left : room;
    // `shown` counts tiles already drawn and `count` is at most a step's, so both fit a number.
    taken.push({
      ...rows[at],
      copies: { first: Number(shown), count: Number(count) },
    });
    room -= count;
    if (count < left) {
      shown += count;
      break;
    }
    shown = 0n;
  }
  return { rows: taken, rest: { rows: rows.slice(at), shown } };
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
  action: "move" | "remove" | "add" | "sort";
  /** The one Location the copies left, or null when they left several or none, or were sorted. */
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
  /** Where a stocked parent's cards go; required then, refused otherwise. */
  conversion?: LocationConversion;
};
export type EditLocationInput = {
  id: string;
  name?: string;
  parentId?: string | null;
  parentVersion?: number;
  /** Required when the new parent is a Storage Leaf holding cards, refused otherwise. */
  conversion?: "create_unsorted_child";
  version: number;
};
export type MoveDeckInput = Omit<EditLocationInput, "name" | "parentId"> & {
  parentId: string | null;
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
  /** Moves a Deck under another Location or to the Top Level, by the Location edit's rules. */
  moveDeck(
    input: MoveDeckInput,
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
  "DECK_NOT_FOUND",
  "DECK_REQUIRES_DECK_COMMAND",
  "EMPTY_LOCATION_EDIT",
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
