import type {
  BorrowedGalleryView,
  CardCategory,
  CollectionHoldingQuery,
  CollectionHoldingView,
  ElementalType,
  TrainerType,
} from "../collection_generated";
import type { HoldingView } from "../../../holdings_generated";
import { variantLabel } from "../variantLabel";
import {
  plural,
  type GallerySort,
  type GalleryStatus,
  type TileRef,
} from "../../../workspace/galleryModel";
import { pilePressed } from "../../../workspace/piles";
import type { WorkspaceView } from "../../../workspace/LocationNav";

/** Each card kind's name, as the inspector shows it. */
export const CATEGORY_LABELS: Record<CardCategory, string> = {
  Pokemon: "Pokémon",
  Trainer: "Trainer",
  Energy: "Energy",
};

/** Each Trainer Type's name (CONTEXT.md, Trainer Type). */
export const TRAINER_TYPE_LABELS: Record<TrainerType, string> = {
  supporter: "Supporter",
  item: "Item",
  tool: "Pokémon Tool",
  stadium: "Stadium",
};

/** The Category filter's values: a card kind, or a Trainer Type, which lists only Trainers of that type. Both read
 * the effective card attributes (spec "Card type: one source"), so a Trainer whose Trainer Type is unknown is listed
 * by "Trainer: any type" and by no Trainer Type. */
export type CategoryFilter =
  CardCategory | "Supporter" | "Item" | "Tool" | "Stadium";

/** The Trainer Type each Trainer Type choice of the Category filter sends. */
const TRAINER_TYPE_FILTERS: Partial<Record<CategoryFilter, TrainerType>> = {
  Supporter: "supporter",
  Item: "item",
  Tool: "tool",
  Stadium: "stadium",
};

export const CATEGORY_OPTIONS: readonly {
  value: CategoryFilter;
  label: string;
}[] = [
  { value: "Pokemon", label: "Pokémon" },
  { value: "Trainer", label: "Trainer: Any Type" },
  { value: "Supporter", label: "Trainer: Supporter" },
  { value: "Item", label: "Trainer: Item" },
  { value: "Tool", label: "Trainer: Pokémon Tool" },
  { value: "Stadium", label: "Trainer: Stadium" },
  { value: "Energy", label: "Energy" },
];

/** The game's elemental types, in the order the game lists them. The filter lists Pokémon of the type: in the card
 * attributes, Trainer and Energy cards have no type. */
export const ELEMENTAL_TYPES: readonly ElementalType[] = [
  "Grass",
  "Fire",
  "Water",
  "Lightning",
  "Psychic",
  "Fighting",
  "Darkness",
  "Metal",
  "Fairy",
  "Dragon",
  "Colorless",
];

/** Filter values; "" means any. Each filter narrows independently of the others. */
export type GalleryFilters = {
  set: string;
  category: CategoryFilter | "";
  type: ElementalType | "";
};
export const NO_FILTERS: GalleryFilters = { set: "", category: "", type: "" };

/** How many filters are narrowing the gallery. */
export const activeFilterCount = (filters: GalleryFilters) =>
  [filters.set, filters.category, filters.type].filter(Boolean).length;

/** What the gallery lists. Map every field in `queryToParams`, so a change refetches. */
export type GalleryQuery = {
  view: WorkspaceView;
  /** Card name search text, as typed (already debounced). */
  search: string;
  filters: GalleryFilters;
  sort: GallerySort;
};

/** The listing request parameters for a query, in a fixed field order. The gallery refetches whenever this changes. */
export function queryToParams(query: GalleryQuery): CollectionHoldingQuery {
  const params: CollectionHoldingQuery = {};
  if (query.view !== "all") params.location_id = query.view;
  params.sort = query.sort;
  const search = query.search.trim();
  if (search) params.name = search;
  if (query.filters.set) params.set_id = query.filters.set;
  const category = query.filters.category;
  if (category) {
    const trainerType = TRAINER_TYPE_FILTERS[category];
    if (trainerType) params.trainer_type = trainerType;
    else params.category = category as CardCategory;
  }
  if (query.filters.type) params.elemental_type = query.filters.type;
  return params;
}

/** One Holding in display order. A tile is (Holding, ordinal); no per-copy records exist anywhere. */
export type GalleryHolding = {
  /** `${location_id}:${edition_id}`. Ticket 105 keys selected counts by this. */
  key: string;
  holding: CollectionHoldingView;
  borrowed: { loanId: string; lender: string } | null;
  /** The Holding's quantity: one tile per copy. */
  copies: number;
  /** Display index of this Holding's first tile (running sum of earlier copies). */
  start: number;
};

export type GalleryTotals = {
  holdings: number;
  editions: number;
  copies: number;
  /** All owned, unfiltered: copies lent to Friends (social network #253), still the collector's but in no Location,
   * so in no tile. 0 for any other view. */
  lent: number;
  borrowed: number;
};

export type GalleryData = {
  holdings: GalleryHolding[];
  /** The loaded Holdings by key. One Map per walk, extended in place as pages arrive, so a page costs only its
   * own rows; its identity changes only when a new walk (a query change or a reload) starts. Read it, never write it. */
  byKey: ReadonlyMap<string, GalleryHolding>;
  /** Tiles covered by the loaded Holdings. Indexes at or past this render placeholders. */
  loadedCopies: number;
  /** From the first page; null until it arrives. */
  totals: GalleryTotals | null;
  snapshot: string | null;
  ownerRevision: number | null;
  catalogRevision: number | null;
  status: GalleryStatus;
  /** Inline error text, or null. */
  error: string | null;
};

export const EMPTY_GALLERY: GalleryData = {
  holdings: [],
  byKey: new Map(),
  loadedCopies: 0,
  totals: null,
  snapshot: null,
  ownerRevision: null,
  catalogRevision: null,
  status: "loading",
  error: null,
};

/** Two complete listings show the same thing: equal revisions and totals, and the same Holdings in the same
 * order with the same fields. Equal revisions alone don't prove it: a metadata review changes a Printing's
 * category or types without moving the catalog revision. */
export function sameListing(a: GalleryData, b: GalleryData): boolean {
  if (
    a.snapshot !== b.snapshot ||
    a.totals?.borrowed !== b.totals?.borrowed ||
    a.totals?.lent !== b.totals?.lent ||
    a.totals?.holdings !== b.totals?.holdings ||
    a.totals?.editions !== b.totals?.editions ||
    a.totals?.copies !== b.totals?.copies ||
    a.holdings.length !== b.holdings.length
  )
    return false;
  return a.holdings.every(
    (entry, index) =>
      JSON.stringify(entry.borrowed) ===
        JSON.stringify(b.holdings[index].borrowed) &&
      JSON.stringify(entry.holding) ===
        JSON.stringify(b.holdings[index].holding)
  );
}

export const holdingKey = (locationId: string, editionId: string) =>
  `${locationId}:${editionId}`;

/** A tile's identity: Storage Leaf, Card Edition and ordinal within that Holding's quantity. */
export const tileKey = (
  locationId: string,
  editionId: string,
  ordinal: number
) => `${locationId}:${editionId}:${ordinal}`;

/** Appends one page of Holdings after `previous`, continuing the running tile index. Only the page's rows are
 * processed (earlier entries are copied by reference); `byKey`, when given, gains each new entry. */
export function appendHoldings(
  previous: GalleryHolding[],
  loadedCopies: number,
  rows: CollectionHoldingView[],
  byKey?: Map<string, GalleryHolding>
): { holdings: GalleryHolding[]; loadedCopies: number } {
  const holdings = previous.slice();
  let start = loadedCopies;
  for (const holding of rows) {
    const copies = Math.max(0, Number(holding.quantity) || 0);
    const entry: GalleryHolding = {
      key: holdingKey(holding.location_id, holding.edition_id),
      holding,
      borrowed: null,
      copies,
      start,
    };
    holdings.push(entry);
    byKey?.set(entry.key, entry);
    start += copies;
  }
  return { holdings, loadedCopies: start };
}

export const borrowedKey = (
  loanId: string,
  locationId: string,
  editionId: string
) => `borrowed:${loanId}:${locationId}:${editionId}`;

export function appendBorrowed(
  previous: GalleryHolding[],
  loadedCopies: number,
  rows: BorrowedGalleryView[],
  byKey?: Map<string, GalleryHolding>
) {
  const holdings = previous.slice();
  let start = loadedCopies;
  for (const row of rows) {
    const { loan_id, lender, ...fields } = row;
    const entry: GalleryHolding = {
      key: borrowedKey(loan_id, row.location_id, row.edition_id),
      // A projection, never an owned Holding: version 0 is never staged in the general Move.
      holding: { ...fields, version: 0 },
      borrowed: { loanId: loan_id, lender },
      copies: Number(row.quantity),
      start,
    };
    holdings.push(entry);
    byKey?.set(entry.key, entry);
    start += entry.copies;
  }
  return { holdings, loadedCopies: start };
}

/** How many leading entries of `next` were already in `previous`: all of them when `next` is `previous` plus
 * later pages of the same walk (appendHoldings keeps each earlier entry object), otherwise 0. Per-page work
 * then touches only the new rows. */
export function appendedFrom(
  previous: readonly GalleryHolding[],
  next: readonly GalleryHolding[]
): number {
  const count = previous.length;
  return count > 0 &&
    next.length >= count &&
    next[0] === previous[0] &&
    next[count - 1] === previous[count - 1]
    ? count
    : 0;
}

/** How many piles the whole listing makes, right from its first page: the loaded ones and the owned Holdings still to
 * load. Borrowed Copies' piles come with the last page. */
export function pileCount({
  holdings,
  totals,
}: Pick<GalleryData, "holdings" | "totals">): number {
  const owned = holdings.filter((entry) => !entry.borrowed).length;
  return holdings.length + Math.max(0, (totals?.holdings ?? 0) - owned);
}

/** The tile at a display index, or null past the loaded tiles. Binary search over Holdings. */
export function tileAt(
  holdings: GalleryHolding[],
  index: number
): TileRef<GalleryHolding> | null {
  let low = 0;
  let high = holdings.length - 1;
  while (low <= high) {
    const middle = (low + high) >> 1;
    const candidate = holdings[middle];
    if (index < candidate.start) high = middle - 1;
    else if (index >= candidate.start + candidate.copies) low = middle + 1;
    else return { holding: candidate, ordinal: index - candidate.start, index };
  }
  return null;
}

/** A tile's facts in order: the card, set and number, Variant, which copies, any lender, and the Location. */
const tileFacts = (
  holding: HoldingView,
  which: string,
  path: string,
  lender?: string
) => [
  holding.printing_name,
  `${holding.set_name} ${holding.collector_number}`,
  variantLabel(holding.descriptor),
  which,
  ...(lender ? [`borrowed from ${lender}`] : []),
  path,
];

/** "Pikachu, Base Set 25, Reverse Holo, copy 2, Shelf / Binder 2". The Variant Descriptor (or "Unspecified
 * Variant") is always in the name, whether or not the Names line is drawn (#164). */
export const tileLabel = (
  holding: HoldingView,
  ordinal: number,
  path: string,
  lender?: string
) => tileFacts(holding, `copy ${ordinal + 1}`, path, lender).join(", ");

/** "Pikachu · Base Set 25 · Reverse Holo · copy 2 · Shelf / Binder 2" */
export const tileTitle = (
  holding: HoldingView,
  ordinal: number,
  path: string,
  lender?: string
) => tileFacts(holding, `copy ${ordinal + 1}`, path, lender).join(" · ");

/** "Pikachu, Base Set 25, Reverse Holo, 4 copies, Shelf / Binder 2", with ", 2 selected" while only some are. */
export function pileFacts(
  entry: GalleryHolding,
  picked: number,
  path: string
): string[] {
  const { holding, copies, borrowed } = entry;
  return [
    ...tileFacts(
      holding,
      plural(copies, "copy", "copies"),
      path,
      borrowed?.lender
    ),
    ...(pilePressed(picked, copies) === "mixed" ? [`${picked} selected`] : []),
  ];
}
