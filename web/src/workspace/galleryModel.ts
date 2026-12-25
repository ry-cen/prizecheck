/** Card size choice, remembered with the other preferences (accountPreferences.ts). */
export type CardSize = "small" | "medium";

/** Spread: one tile per copy. Piles: one pile per listed Holding, with its copy count (#999). */
export type GalleryLayout = "spread" | "piles";

/** Display preferences: presentation only (layout, size, names and prices). Sort, search and filters belong in the
 * game's listing query. `prices` shows each mounted tile's Card Edition price under it (ticket 111); it is off by
 * default. */
export type DisplayPrefs = {
  layout: GalleryLayout;
  size: CardSize;
  names: boolean;
  prices: boolean;
};
export const DEFAULT_DISPLAY: DisplayPrefs = {
  layout: "spread",
  size: "small",
  names: false,
  prices: false,
};

/** Sort choice: a key and a direction, sent to the listing as is. Name A–Z is the default. */
export type GallerySort =
  | "name-asc"
  | "name-desc"
  | "set-asc"
  | "set-desc"
  | "quantity-asc"
  | "quantity-desc";
export const DEFAULT_SORT: GallerySort = "name-asc";
export const SORT_OPTIONS: readonly { value: GallerySort; label: string }[] = [
  { value: "name-asc", label: "Name A–Z" },
  { value: "name-desc", label: "Name Z–A" },
  { value: "set-asc", label: "Set / Number ↑" },
  { value: "set-desc", label: "Set / Number ↓" },
  { value: "quantity-desc", label: "Quantity ↓" },
  { value: "quantity-asc", label: "Quantity ↑" },
];

/** loading: no page yet. partial: some pages shown, more loading or a later page failed. */
export type GalleryStatus = "loading" | "partial" | "ready" | "error";

export type TileRef<H> = {
  holding: H;
  /** 0-based ordinal within the Holding; the label shows ordinal + 1. */
  ordinal: number;
  /** The copy's place among every listed copy; in Spread, its display index. */
  index: number;
  /** Set on a pile's tile: it stands for this many copies, from `ordinal` on (piles.ts). */
  copies?: number;
};

/** Card art height divided by width; matches --tile-aspect (245 / 342) in tokens.css. */
export const ART_RATIO = 342 / 245;

/** Room right of and below a pile's top card for the edges of the cards under it (CopyTile's PileArt, pr-2 pb-2). */
const PILE_EDGES = 8;

/** Tile sizes and gaps, read from the CSS variables in tokens.css (they change on mobile). */
export type TileMetrics = {
  small: number;
  medium: number;
  gapRow: number;
  gapColumn: number;
  namesHeight: number;
  captionHeight: number;
  priceHeight: number;
  countHeight: number;
};

export function readTileMetrics(element: Element): TileMetrics {
  const style = getComputedStyle(element);
  const px = (name: string, fallback: number) => {
    const value = parseFloat(style.getPropertyValue(name));
    return Number.isFinite(value) ? value : fallback;
  };
  return {
    small: px("--tile-small", 110),
    medium: px("--tile-medium", 145),
    gapRow: px("--tile-gap-row", 20),
    gapColumn: px("--tile-gap-column", 12),
    namesHeight: px("--tile-names-height", 34),
    captionHeight: px("--tile-caption-height", 18),
    priceHeight: px("--tile-price-height", 18),
    countHeight: px("--tile-count-height", 20),
  };
}

/** The gallery's layout model. Ticket 105 hit-tests Shift-range and marquee against it, not the DOM. */
export type GridLayout = {
  columns: number;
  tileWidth: number;
  artHeight: number;
  tileHeight: number;
  /** Tile height plus the row gap. */
  rowHeight: number;
  gapColumn: number;
  rows: number;
  /** Total grid height in px for `tiles` tiles. */
  height: number;
};

/** Cards per row follow the width: as many minimum-size tiles as fit, then stretched to fill the row. */
export function computeLayout(
  width: number,
  tiles: number,
  display: DisplayPrefs,
  caption: boolean,
  metrics: TileMetrics
): GridLayout {
  const minimum = display.size === "medium" ? metrics.medium : metrics.small;
  const gap = metrics.gapColumn;
  const columns = Math.max(1, Math.floor((width + gap) / (minimum + gap)));
  const tileWidth = Math.max(minimum, (width - gap * (columns - 1)) / columns);
  const piles = display.layout === "piles";
  const artHeight = piles
    ? (tileWidth - PILE_EDGES) * ART_RATIO + PILE_EDGES
    : tileWidth * ART_RATIO;
  const tileHeight =
    artHeight +
    (piles ? metrics.countHeight : 0) +
    (display.names ? metrics.namesHeight : 0) +
    (display.prices ? metrics.priceHeight : 0) +
    (caption ? metrics.captionHeight : 0);
  const rowHeight = tileHeight + metrics.gapRow;
  const rows = Math.ceil(tiles / columns);
  return {
    columns,
    tileWidth,
    artHeight,
    tileHeight,
    rowHeight,
    gapColumn: gap,
    rows,
    height: rows ? rows * rowHeight - metrics.gapRow : 0,
  };
}

/** A tile's box relative to the grid's top-left corner. */
export function tileRect(layout: GridLayout, index: number) {
  const column = index % layout.columns;
  const row = Math.floor(index / layout.columns);
  return {
    x: column * (layout.tileWidth + layout.gapColumn),
    y: row * layout.rowHeight,
    width: layout.tileWidth,
    height: layout.tileHeight,
  };
}

const counts = new Intl.NumberFormat("en-US");

/** "1 copy", "2 copies", "25,000 copies". */
export const plural = (n: number | bigint, one: string, many: string) =>
  `${counts.format(n)} ${n === 1 || n === 1n ? one : many}`;
