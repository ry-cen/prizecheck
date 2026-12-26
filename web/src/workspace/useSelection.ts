import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { GalleryStatus, TileRef } from "./galleryModel";
import {
  addSpans,
  dropBorrowedSelection,
  followedKey,
  followMoved,
  EMPTY_SELECTION,
  isOnlyTile,
  isTileSelected,
  onlyHolding,
  onlyTile,
  reconcileSelection,
  setTile,
  summarizeSelection,
  toggleTile,
  type IndexSpans,
  type MovedCopies,
  type SelectableHolding,
  type Selection,
  type SelectionSummary,
} from "./selectionModel";

/** A tile gesture. `toggle` is Ctrl/Cmd, `range` is Shift. Space is its own gesture. */
export type TileGesture =
  { kind: "click"; toggle: boolean; range: boolean } | { kind: "space" };

/** A marquee drag from empty gallery space. `spans` are the tiles it covers now. */
export type MarqueeEvent = {
  phase: "start" | "move" | "end";
  additive: boolean;
  spans: IndexSpans;
};

/** A copy shown in the inspector or the details sheet. */
export type Inspected<H extends SelectableHolding> = {
  holding: H;
  ordinal: number;
};

type Options<H extends SelectableHolding> = {
  holdings: readonly H[];
  /** The listed Holdings by key. */
  byKey: ReadonlyMap<string, H>;
  status: GalleryStatus;
  /** What the page lists, sort order aside: the selection clears whenever this changes. */
  scope: string;
  /** The mobile layout: a tap opens details unless Select mode is on. */
  mobile: boolean;
  /** The Piles layout: a plain press on a pile opens its details at every width. */
  piles?: boolean;
  /** False while the app shell shows another page: Escape there leaves this selection alone. */
  active?: boolean;
  /** The Move the listing is the first to show, when copies could be picked on the one before it. */
  moved?: MovedCopies;
  routeDetails?: { key: string; ordinal: number } | null;
  onDetails?: (card: Inspected<H> | null) => void;
};

export type SelectionState<H extends SelectableHolding> = {
  selected: Selection;
  /** Narrow the selection to what a viewed card's action takes: that one copy, or in Piles the pile's selected copies.
   * Returns a cancellation restore. */
  selectForAction: (card: Inspected<H>) => () => void;
  summary: SelectionSummary;
  /** The inspector's card: the last clicked selected Holding, or nothing without a selection. */
  inspected: Inspected<H> | null;
  /** The details sheet's card (mobile, and Piles at every width), or null while it is closed. */
  details: Inspected<H> | null;
  selectMode: boolean;
  setSelectMode: (on: boolean) => void;
  clear: () => void;
  dropBorrowed: () => void;
  activate: (tile: TileRef<H>, gesture: TileGesture) => void;
  /** Selects this tile and nothing else. */
  selectOnly: (tile: TileRef<H>) => void;
  /** Selects or deselects `copies` of a Holding from `ordinal` on; the rest of the selection stays. */
  setCopies: (
    holding: H,
    ordinal: number,
    copies: number,
    selected: boolean
  ) => void;
  marquee: (event: MarqueeEvent) => void;
  /** Opens the details sheet for the inspected card (the mobile strip's Details). */
  openDetails: () => void;
  closeDetails: () => void;
};

/** Selection, inspection and Select mode for the workspace gallery (resolution 29), and for any listing of
 * SelectableHolding tiles (Riftbound's Collection page). Callbacks are stable, so memoized tiles don't re-render when
 * the selection changes elsewhere. */
export function useSelection<H extends SelectableHolding>({
  holdings,
  byKey,
  status,
  scope,
  mobile,
  piles = false,
  active = true,
  moved,
  routeDetails,
  onDetails,
}: Options<H>): SelectionState<H> {
  const [selected, setSelected] = useState<Selection>(EMPTY_SELECTION);
  // The last clicked Holding that is still selected.
  const [focus, setFocus] = useState<Inspected<H> | null>(null);
  const [details, setDetails] = useState<Inspected<H> | null>(null);
  const [selectMode, setSelectMode] = useState(false);
  // Shift-click ranges start here. A Holding key and ordinal, never a display index, so a sort keeps it valid.
  const detailsCallback = useRef(onDetails);
  detailsCallback.current = onDetails;
  const showDetails = useCallback((card: Inspected<H> | null) => {
    setDetails(card);
    detailsCallback.current?.(card);
  }, []);
  const anchor = useRef<{ key: string; ordinal: number } | null>(null);
  const marqueeBase = useRef<Selection>(EMPTY_SELECTION);
  const shown = useRef(active);
  shown.current = active;

  const latest = useRef({
    selected,
    holdings,
    byKey,
    mobile,
    selectMode,
    status,
    focus,
    moved,
  });
  latest.current = {
    ...latest.current,
    holdings,
    byKey,
    mobile,
    selectMode,
    status,
    moved,
  };

  const commit = useCallback((next: Selection, clicked?: Inspected<H>) => {
    const candidates = [clicked, latest.current.focus];
    // Keep a surviving inspected copy, otherwise use a surviving ordinal in its Holding.
    // Merely retaining the Holding key can leave focus beyond its new quantity after a refresh.
    const preferred =
      candidates.find(
        (card) => card && isTileSelected(next, card.holding.key, card.ordinal)
      ) ?? candidates.find((card) => card && next.has(card.holding.key));
    const entry = preferred
      ? next.get(preferred.holding.key)
      : Array.from(next.values()).pop();
    const holding =
      entry &&
      (latest.current.byKey.get(entry.key) ??
        (preferred?.holding.key === entry.key ? preferred.holding : undefined));
    const nextFocus =
      entry && holding
        ? {
            holding,
            ordinal:
              preferred && isTileSelected(next, entry.key, preferred.ordinal)
                ? preferred.ordinal
                : entry.runs[0][0],
          }
        : null;
    latest.current.selected = next;
    latest.current.focus = nextFocus;
    setSelected(next);
    setFocus(nextFocus);
  }, []);

  const clear = useCallback(() => {
    anchor.current = null;
    commit(EMPTY_SELECTION);
  }, [commit]);

  const selectOnly = useCallback(
    (tile: TileRef<H>) => {
      const { holding, ordinal, copies } = tile;
      anchor.current = { key: holding.key, ordinal };
      commit(onlyTile(holding, ordinal, copies), { holding, ordinal });
    },
    [commit]
  );
  const setCopies = useCallback(
    (holding: H, ordinal: number, copies: number, on: boolean) => {
      anchor.current = { key: holding.key, ordinal };
      commit(setTile(latest.current.selected, holding, ordinal, copies, on), {
        holding,
        ordinal,
      });
    },
    [commit]
  );

  const activate = useCallback(
    (tile: TileRef<H>, gesture: TileGesture) => {
      const {
        selected: current,
        mobile: onMobile,
        selectMode: selecting,
      } = latest.current;
      const clicked = { holding: tile.holding, ordinal: tile.ordinal };
      const key = tile.holding.key;
      const pile = tile.copies !== undefined;
      const plain =
        gesture.kind === "click" && !gesture.toggle && !gesture.range;
      if (onMobile ? !selecting : pile && plain) {
        showDetails(clicked);
        return;
      }
      if (gesture.kind === "space" || onMobile) {
        anchor.current = { key, ordinal: tile.ordinal };
        commit(
          toggleTile(current, tile.holding, tile.ordinal, tile.copies),
          clicked
        );
        return;
      }
      if (gesture.range && anchor.current) {
        const from = latest.current.byKey.get(anchor.current.key);
        if (from && anchor.current.ordinal < from.copies) {
          // Between piles a range takes both ends whole, also when it starts at a copy picked in Spread.
          const start = from.start + (pile ? 0 : anchor.current.ordinal);
          const end = pile ? start + from.copies - 1 : start;
          const base = gesture.toggle ? current : EMPTY_SELECTION;
          commit(
            addSpans(base, latest.current.holdings, [
              [
                Math.min(start, tile.index),
                Math.max(end, tile.index + (tile.copies ?? 1) - 1),
              ],
            ]),
            clicked
          );
          return;
        }
      }
      anchor.current = { key, ordinal: tile.ordinal };
      if (gesture.toggle)
        commit(
          toggleTile(current, tile.holding, tile.ordinal, tile.copies),
          clicked
        );
      else if (isOnlyTile(current, key, tile.ordinal, tile.copies))
        commit(EMPTY_SELECTION);
      else selectOnly(tile);
    },
    [commit, selectOnly]
  );

  const marquee = useCallback(
    (event: MarqueeEvent) => {
      if (event.phase === "start") {
        if (!event.additive) anchor.current = null;
        marqueeBase.current = event.additive
          ? latest.current.selected
          : EMPTY_SELECTION;
        commit(marqueeBase.current);
      } else if (event.phase === "move") {
        commit(
          addSpans(marqueeBase.current, latest.current.holdings, event.spans)
        );
      } else marqueeBase.current = EMPTY_SELECTION;
    },
    [commit]
  );

  // Changing what the gallery lists (Location, search, filters) clears the selection; sorting doesn't.
  useEffect(() => {
    clear();
    setDetails(null);
  }, [scope, clear]);

  // Once the listing is complete, drop selected copies it no longer has (another tab, a reload).
  // Not before: a re-sort empties the gallery while it reloads, and the selection must survive that.
  useEffect(() => {
    if (status !== "ready") return;
    const { selected: picked, moved: move, focus: card } = latest.current;
    if (!move) return commit(reconcileSelection(picked, byKey));
    /** The card where the Move took it. */
    const follow = (from: Inspected<H>): Inspected<H> => {
      const key = followedKey(from.holding.key, move, byKey);
      const holding = key !== from.holding.key && byKey.get(key);
      return holding ? { holding, ordinal: holding.copies - 1 } : from;
    };
    commit(
      reconcileSelection(followMoved(picked, move, byKey), byKey),
      card ? follow(card) : undefined
    );
    setDetails((open) => open && follow(open));
  }, [status, byKey, commit]);

  // Escape clears the selection unless a dialog, drawer or sheet is open (they handle Escape themselves).
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      if (!shown.current) return;
      if (document.querySelector("dialog[open], [aria-modal='true']")) return;
      if (latest.current.selected.size) clear();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [clear]);

  // On desktop Spread shows details in the inspector instead of a sheet.
  const sheet = mobile || piles;
  useEffect(() => {
    if (!sheet) setDetails(null);
  }, [sheet]);

  // Show the current listing's copy of a Holding (its quantity may have changed since it was picked).
  const fresh = (card: Inspected<H> | null): Inspected<H> | null =>
    card
      ? {
          holding: byKey.get(card.holding.key) ?? card.holding,
          ordinal: card.ordinal,
        }
      : null;
  const summary = useMemo(() => summarizeSelection(selected), [selected]);
  const openDetails = useCallback(() => {
    const card = latest.current.focus;
    if (card) showDetails(card);
  }, []);
  const closeDetails = useCallback(() => showDetails(null), [showDetails]);

  const routedHolding = routeDetails ? byKey.get(routeDetails.key) : undefined;
  const routedCard =
    routedHolding && routeDetails
      ? {
          holding: routedHolding,
          ordinal: Math.max(
            0,
            Math.min(routeDetails.ordinal, routedHolding.copies - 1)
          ),
        }
      : null;
  return {
    selected,
    selectForAction: (card) => {
      const previous = latest.current.selected;
      const previousFocus = latest.current.focus;
      commit(
        piles
          ? onlyHolding(previous, card.holding.key)
          : onlyTile(card.holding, card.ordinal),
        card
      );
      return () => {
        // An incomplete walk cannot disprove saved copies, even if an older complete
        // map exists. Restore exactly now; the ready-state effect reconciles once this walk finishes.
        const restored =
          latest.current.status === "ready"
            ? reconcileSelection(previous, latest.current.byKey)
            : previous;
        commit(restored, previousFocus ?? undefined);
      };
    },
    dropBorrowed: () => commit(dropBorrowedSelection(latest.current.selected)),
    summary,
    inspected:
      fresh(selected.size ? focus : null) ?? (!sheet ? routedCard : null),
    details:
      routeDetails !== undefined ? (sheet ? routedCard : null) : fresh(details),
    selectMode,
    setSelectMode,
    clear,
    activate,
    selectOnly,
    setCopies,
    marquee,
    openDetails,
    closeDetails,
  };
}
