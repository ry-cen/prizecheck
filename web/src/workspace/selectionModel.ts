import type { GridLayout } from "./galleryModel";

/** What the selection reads of a listed Holding. Pokémon's GalleryHolding has this shape, and so does a Riftbound
 * Collection page's Holding (games/riftbound/collection.ts, pageTiles). */
export type SelectableHolding = {
  /** Unique per listed Holding; the selection is keyed by it. */
  key: string;
  /** Copy tiles listed for this Holding. */
  copies: number;
  /** Display index of this Holding's first tile. */
  start: number;
  holding: { location_id: string; edition_id: string; version: number };
  borrowed: { loanId: string } | null;
};

/** Selected ordinals of one Holding: sorted, disjoint, non-touching half-open runs [from, to).
 * A run covers any number of copies, so a selection never grows with the copies it holds. */
export type Runs = readonly (readonly [number, number])[];

/** One Holding's part of the selection. `count` is the selected quantity; `runs` only says which
 * of the Holding's tiles show as selected (copies are fungible, the server sees only `count`). */
export type SelectedHolding = {
  /** The listed Holding's SelectableHolding.key (Pokémon: `${location_id}:${edition_id}`). */
  key: string;
  loanId: string | null;
  locationId: string;
  editionId: string;
  /** The Holding's version when it was last added to; ticket 107 sends it as expected_version. */
  version: number;
  runs: Runs;
  count: number;
};

/** Holding key -> its selected part, in the order Holdings were first selected.
 * Holdings with nothing selected are never stored. */
export type Selection = ReadonlyMap<string, SelectedHolding>;
export const EMPTY_SELECTION: Selection = new Map();

/** One selected Holding as a multi-source manifest item (spec "Prototype-derived shapes").
 * Structurally the same as MoveItem in moves_generated.ts (ticket 106), so ticket 107 can stage it as is. */
export type SelectedGroup = {
  source_id: string;
  edition_id: string;
  /** Decimal string, as the manifest API expects. */
  quantity: string;
  expected_version: number;
};

export type SelectionSummary = {
  copies: number;
  editions: number;
  locations: number;
  borrowed: number;
};

/** Inclusive display-index spans, such as one per grid row of a marquee. */
export type IndexSpans = ReadonlyArray<readonly [number, number]>;

function runsHave(runs: Runs, ordinal: number): boolean {
  let low = 0;
  let high = runs.length - 1;
  while (low <= high) {
    const middle = (low + high) >> 1;
    const [from, to] = runs[middle];
    if (ordinal < from) high = middle - 1;
    else if (ordinal >= to) low = middle + 1;
    else return true;
  }
  return false;
}

type MutableRuns = Array<[number, number]>;

function addRun(runs: MutableRuns, from: number, to: number) {
  if (from >= to) return;
  const last = runs[runs.length - 1];
  // Fast path: gestures add runs in increasing order.
  if (!last || from > last[1]) {
    runs.push([from, to]);
    return;
  }
  let first = 0;
  while (first < runs.length && runs[first][1] < from) first++;
  let end = first;
  let low = from;
  let high = to;
  while (end < runs.length && runs[end][0] <= to) {
    low = Math.min(low, runs[end][0]);
    high = Math.max(high, runs[end][1]);
    end++;
  }
  runs.splice(first, end - first, [low, high]);
}

function removeRun(runs: MutableRuns, from: number, to: number) {
  const kept: MutableRuns = [];
  for (const [a, b] of runs) {
    if (b <= from || a >= to) kept.push([a, b]);
    else {
      if (a < from) kept.push([a, from]);
      if (b > to) kept.push([to, b]);
    }
  }
  runs.length = 0;
  for (const run of kept) runs.push(run);
}

/** Copy-on-write builder: clones the map once, and each touched Holding's runs once. */
class Draft {
  private readonly next: Map<string, SelectedHolding>;
  private readonly touched = new Map<
    string,
    { holding: SelectableHolding; runs: MutableRuns }
  >();

  constructor(base: Selection) {
    this.next = new Map(base);
  }

  private runs(holding: SelectableHolding): MutableRuns {
    let entry = this.touched.get(holding.key);
    if (!entry) {
      const current = this.next.get(holding.key)?.runs ?? [];
      entry = {
        holding,
        runs: current.map(([a, b]) => [a, b] as [number, number]),
      };
      this.touched.set(holding.key, entry);
    }
    return entry.runs;
  }

  add(holding: SelectableHolding, from: number, to: number) {
    addRun(this.runs(holding), Math.max(0, from), Math.min(holding.copies, to));
  }

  remove(holding: SelectableHolding, from: number, to: number) {
    removeRun(this.runs(holding), from, to);
  }

  done(): Selection {
    for (const [key, { holding, runs }] of this.touched) {
      const count = runs.reduce((sum, [a, b]) => sum + (b - a), 0);
      if (count === 0) {
        this.next.delete(key);
        continue;
      }
      this.next.set(key, {
        key,
        loanId: holding.borrowed?.loanId ?? null,
        locationId: holding.holding.location_id,
        editionId: holding.holding.edition_id,
        version: holding.holding.version,
        runs,
        count,
      });
    }
    return this.next.size ? this.next : EMPTY_SELECTION;
  }
}

export function isTileSelected(
  selection: Selection,
  key: string,
  ordinal: number
): boolean {
  const entry = selection.get(key);
  return !!entry && runsHave(entry.runs, ordinal);
}

// A tile stands for `copies` copies from `ordinal` on: one, or a pile's whole Holding.

/** True when this tile's copies are all selected and nothing else is. */
export function isOnlyTile(
  selection: Selection,
  key: string,
  ordinal: number,
  copies = 1
): boolean {
  if (selection.size !== 1) return false;
  const entry = selection.get(key);
  return !!entry && entry.count === copies && runsHave(entry.runs, ordinal);
}

export function onlyTile(
  holding: SelectableHolding,
  ordinal: number,
  copies = 1
): Selection {
  const draft = new Draft(EMPTY_SELECTION);
  draft.add(holding, ordinal, ordinal + copies);
  return draft.done();
}

/** Puts the tile's copies in the selection, or takes them out. */
export function setTile(
  selection: Selection,
  holding: SelectableHolding,
  ordinal: number,
  copies: number,
  selected: boolean
): Selection {
  const draft = new Draft(selection);
  draft[selected ? "add" : "remove"](holding, ordinal, ordinal + copies);
  return draft.done();
}

/** Selects the tile's copies, or takes them all out when every one is selected already. */
export function toggleTile(
  selection: Selection,
  holding: SelectableHolding,
  ordinal: number,
  copies = 1
): Selection {
  // Runs never touch, so copies that are all selected lie in one.
  const all = selection
    .get(holding.key)
    ?.runs.some(([from, to]) => from <= ordinal && ordinal + copies <= to);
  return setTile(selection, holding, ordinal, copies, !all);
}

/** Only this Holding's part of the selection. */
export function onlyHolding(selection: Selection, key: string): Selection {
  const entry = selection.get(key);
  return entry ? new Map([[key, entry]]) : EMPTY_SELECTION;
}

/** Index in `holdings` of the Holding that holds display index `index`, or -1. */
function holdingAt(
  holdings: readonly SelectableHolding[],
  index: number
): number {
  let low = 0;
  let high = holdings.length - 1;
  while (low <= high) {
    const middle = (low + high) >> 1;
    const candidate = holdings[middle];
    if (index < candidate.start) high = middle - 1;
    else if (index >= candidate.start + candidate.copies) low = middle + 1;
    else return middle;
  }
  return -1;
}

/** Adds every loaded tile in the spans. Indexes past the loaded tiles are ignored.
 * Work is per Holding touched, never per tile. */
export function addSpans(
  selection: Selection,
  holdings: readonly SelectableHolding[],
  spans: IndexSpans
): Selection {
  if (!spans.length || !holdings.length) return selection;
  const lastHolding = holdings[holdings.length - 1];
  const loaded = lastHolding.start + lastHolding.copies;
  const draft = new Draft(selection);
  for (const [a, b] of spans) {
    const first = Math.max(0, Math.min(a, b));
    const last = Math.min(loaded - 1, Math.max(a, b));
    if (first > last) continue;
    let position = holdingAt(holdings, first);
    for (
      ;
      position >= 0 &&
      position < holdings.length &&
      holdings[position].start <= last;
      position++
    ) {
      const holding = holdings[position];
      if (!holding.copies) continue;
      draft.add(
        holding,
        first - holding.start,
        Math.min(holding.copies, last - holding.start + 1)
      );
    }
  }
  return draft.done();
}

/** Fits the selection to a complete listing: drops Holdings no longer listed, drops selected copies
 * past a Holding's current quantity, and takes each Holding's current version (the collector now sees
 * that state, so ticket 107 stages against it). Returns the same object when nothing changes. */
export function reconcileSelection(
  selection: Selection,
  byKey: ReadonlyMap<string, SelectableHolding>
): Selection {
  let next: Map<string, SelectedHolding> | null = null;
  for (const [key, entry] of selection) {
    const holding = byKey.get(key);
    const copies = holding?.copies ?? 0;
    const version = holding?.holding.version ?? entry.version;
    const last = entry.runs[entry.runs.length - 1];
    if (last && last[1] <= copies && version === entry.version) continue;
    next ??= new Map(selection);
    const runs = entry.runs
      .filter(([a]) => a < copies)
      .map(([a, b]) => [a, Math.min(b, copies)] as const);
    const count = runs.reduce((sum, [a, b]) => sum + (b - a), 0);
    if (count) next.set(key, { ...entry, version, runs, count });
    else next.delete(key);
  }
  if (!next) return selection;
  return next.size ? next : EMPTY_SELECTION;
}

/** What a Move did, by the Holding its copies left: how many it sent, how many it left there, the Holding they are in
 * now and how many more copies that one has than before. */
export type MovedCopies = ReadonlyMap<
  string,
  { sent: number; left: number; to: string; arrived: number }
>;

/** The Holding a Move took all of `key`'s copies to, or `key` while it still has some. */
export function followedKey(
  key: string,
  moved: MovedCopies | undefined,
  byKey: ReadonlyMap<string, SelectableHolding>
): string {
  const move = moved?.get(key);
  return move && !move.left && move.arrived && !byKey.has(key) ? move.to : key;
}

/** Copies picked on a listing from before a Move, on the first one after it: the ones past those it left are the copies
 * it sent, and are picked where they arrived. Copies of a Holding are alike, so they are its last tiles listed. The rest
 * go when the selection is reconciled. */
export function followMoved(
  selection: Selection,
  moved: MovedCopies,
  byKey: ReadonlyMap<string, SelectableHolding>
): Selection {
  let next = selection;
  // Several Holdings of a Card Edition moved to one Location share the copies that arrived there.
  const taken = new Map<string, number>();
  for (const [key, entry] of selection) {
    const move = moved.get(key);
    const to = move && byKey.get(move.to);
    if (!to) continue;
    // More than the Move left are there when it was undone since.
    const left = Math.max(move.left, byKey.get(key)?.copies ?? 0);
    const gone = entry.runs.reduce(
      (sum, [a, b]) => sum + Math.max(0, b - Math.max(a, left)),
      0
    );
    const before = taken.get(to.key) ?? 0;
    const end = to.copies - before;
    const copies = Math.min(gone, move.sent, move.arrived - before, end);
    if (copies <= 0) continue;
    next = setTile(next, to, end - copies, copies, true);
    taken.set(to.key, before + copies);
  }
  return next;
}

export function summarizeSelection(selection: Selection): SelectionSummary {
  let copies = 0;
  let borrowed = 0;
  const editions = new Set<string>();
  const locations = new Set<string>();
  for (const entry of selection.values()) {
    copies += entry.count;
    if (entry.loanId) borrowed += entry.count;
    editions.add(entry.editionId);
    locations.add(entry.locationId);
  }
  return {
    copies,
    borrowed,
    editions: editions.size,
    locations: locations.size,
  };
}

/** The selection as manifest items, one per selected Holding (ticket 107 stages these). */
export function selectedGroups(selection: Selection): SelectedGroup[] {
  return Array.from(selection.values())
    .filter((entry) => !entry.loanId)
    .map((entry) => ({
      source_id: entry.locationId,
      edition_id: entry.editionId,
      quantity: String(entry.count),
      expected_version: entry.version,
    }));
}

/** A rectangle in grid coordinates (px from the grid's top-left corner). */
export type GridRect = {
  left: number;
  top: number;
  right: number;
  bottom: number;
};

/** The tiles a rectangle touches, as one inclusive display-index span per grid row.
 * Pure layout math, so it covers rows that aren't mounted. Gaps between tiles are misses. */
export function marqueeSpans(
  layout: GridLayout,
  rect: GridRect,
  tiles: number
): Array<[number, number]> {
  const spans: Array<[number, number]> = [];
  if (tiles <= 0 || layout.columns <= 0) return spans;
  const strideX = layout.tileWidth + layout.gapColumn;
  // Tile column c covers [c*strideX, c*strideX + tileWidth); row r covers [r*rowHeight, r*rowHeight + tileHeight).
  const firstColumn = Math.max(
    0,
    Math.floor((rect.left - layout.tileWidth) / strideX) + 1
  );
  const lastColumn = Math.min(
    layout.columns - 1,
    Math.ceil(rect.right / strideX) - 1
  );
  const rows = Math.ceil(tiles / layout.columns);
  const firstRow = Math.max(
    0,
    Math.floor((rect.top - layout.tileHeight) / layout.rowHeight) + 1
  );
  const lastRow = Math.min(
    rows - 1,
    Math.ceil(rect.bottom / layout.rowHeight) - 1
  );
  if (firstColumn > lastColumn) return spans;
  for (let row = firstRow; row <= lastRow; row++) {
    const first = row * layout.columns + firstColumn;
    const last = Math.min(tiles - 1, row * layout.columns + lastColumn);
    if (first <= last) spans.push([first, last]);
  }
  return spans;
}

/** Drop only Borrowed entries after their Move stage is confirmed. */
export function dropBorrowedSelection(selection: Selection): Selection {
  if (!Array.from(selection.values()).some((entry) => entry.loanId))
    return selection;
  return new Map(Array.from(selection).filter(([, entry]) => !entry.loanId));
}
