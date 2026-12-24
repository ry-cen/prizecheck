import React, {
  memo,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { HoverArt } from "./HoverArt";
import { MOBILE_QUERY } from "../../../workspace/media";
import { EditionPrice } from "../EditionPrice";
import { Button } from "../../../ui/Button";
import { CopyTile } from "../../../ui/CopyTile";
import { variantLabel } from "../variantLabel";
import {
  computeLayout,
  readTileMetrics,
  tileRect,
  type DisplayPrefs,
  type GridLayout,
  type TileMetrics,
  type TileRef,
} from "../../../workspace/galleryModel";
import {
  pileFacts,
  tileAt,
  tileLabel,
  tileTitle,
  type GalleryData,
  type GalleryHolding,
} from "./collectionModel";
import { pilePressed, pileSpans, pileTile } from "../../../workspace/piles";
import {
  isTileSelected,
  marqueeSpans,
  type IndexSpans,
  type Selection,
} from "../../../workspace/selectionModel";
import type {
  MarqueeEvent,
  TileGesture,
} from "../../../workspace/useSelection";

// The tile's price line: the existing EditionPrice component's compact form, on one line cut with an ellipsis,
// in the tile's colours. EditionPrice has no stylesheet of its own (#184), so these are its only rules here.
export const TILE_PRICE =
  "block [&_.edition-price]:block [&_.edition-price]:truncate [&_.edition-price]:text-text-subtle [&_.edition-price_strong]:font-semibold [&_.edition-price_strong]:text-text";

type Props = {
  marqueeArea: React.RefObject<HTMLElement | null>;
  data: GalleryData;
  display: DisplayPrefs;
  /** True in All owned: each tile shows its source Location's name. */
  caption: boolean;
  /** The Location's own name, or undefined when the tree doesn't know it. */
  locationName: (id: string) => string | undefined;
  emptyMessage: string;
  /** A control under the empty message (Collection's Import from another tracker, #226), or nothing. */
  emptyAction?: React.ReactNode;
  onRetry: () => void;
  /** Jump from the focused selected copy to the portalled Actions button. */
  onSelectionActions?: () => void;
  /** Ticket 105: the selection, mobile Select mode and the gestures that change them (see useSelection). */
  selected: Selection;
  selectMode: boolean;
  onTile: (tile: TileRef<GalleryHolding>, gesture: TileGesture) => void;
  onMarquee: (event: MarqueeEvent) => void;
  /** Ticket 107: a press on a tile that may become a drag (see useTileDrag). Must be stable. */
  onTilePointerDown?: (
    tile: TileRef<GalleryHolding>,
    event: React.PointerEvent<HTMLElement>
  ) => void;
};

/** Rows mounted beyond the viewport, as a fraction of the viewport height, above and below. */
const OVERSCAN_VIEWPORTS = 1;

/** A card-shaped placeholder: before the first page, and for tiles whose page hasn't arrived. */
const PLACEHOLDER =
  "absolute rounded-card bg-[linear-gradient(135deg,var(--color-art-start),var(--color-art-end))]";

/** A marquee starts selecting once the pointer has moved this far, so a click on empty space only clears. */
const MARQUEE_THRESHOLD_PX = 4;
/** While a marquee is held this close to the viewport's top or bottom edge, the window scrolls. */
const AUTOSCROLL_EDGE_PX = 48;
const AUTOSCROLL_MAX_STEP_PX = 24;
/** Tiles, controls and explicitly excluded workspace regions keep their own pointer gestures. */
const NO_MARQUEE =
  "button, a, input, select, textarea, label, [data-no-marquee]";

/** The card gallery: one tile per copy, or in Piles one per listed Holding, virtualized against the window's scroll position.
 * Only rows near the viewport are mounted; positions come from the layout model. */
export function Gallery({
  marqueeArea,
  data,
  display,
  caption,
  locationName,
  emptyMessage,
  emptyAction,
  onRetry,
  onSelectionActions,
  selected,
  selectMode,
  onTile,
  onMarquee,
  onTilePointerDown,
}: Props) {
  const sectionRef = useRef<HTMLElement>(null);
  const gridRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [metrics, setMetrics] = useState<TileMetrics | null>(null);
  const [rows, setRows] = useState({ first: 0, last: -1 });

  const [preview, setPreview] = useState<{
    small: string;
    box: DOMRect;
  } | null>(null);
  const previewTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hoveredTile = useRef<Element | null>(null);
  const clearPreview = useCallback(() => {
    if (previewTimer.current) clearTimeout(previewTimer.current);
    previewTimer.current = null;
    hoveredTile.current = null;
    setPreview(null);
  }, []);
  useEffect(() => {
    clearPreview();
    window.addEventListener("scroll", clearPreview, true);
    window.addEventListener("pointerdown", clearPreview, true);
    window.addEventListener("resize", clearPreview);
    return () => {
      if (previewTimer.current) clearTimeout(previewTimer.current);
      window.removeEventListener("scroll", clearPreview, true);
      window.removeEventListener("pointerdown", clearPreview, true);
      window.removeEventListener("resize", clearPreview);
    };
  }, [data.holdings, clearPreview]);

  // The grid is always rendered, so its width and the CSS tile variables can be measured.
  useLayoutEffect(() => {
    const grid = gridRef.current;
    if (!grid) return;
    const measure = () => {
      // A hidden page (the app shell keeps Collection mounted under `hidden` while another page shows)
      // measures 0 wide. Keep the last layout, so coming back shows the same grid at the same height.
      if (!grid.getClientRects().length) return;
      setWidth(grid.clientWidth);
      const next = readTileMetrics(grid);
      setMetrics((previous) =>
        previous && JSON.stringify(previous) === JSON.stringify(next)
          ? previous
          : next
      );
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(grid);
    return () => observer.disconnect();
  }, []);

  const loading = data.status === "loading";
  // Display indexes: one per copy, or in Piles one per listed Holding. Placeholders hold the owned ones still to load;
  // Borrowed Copies' piles come with the last page.
  const piles = display.layout === "piles";
  const { tiles, loadedTiles } = useMemo(() => {
    if (!piles)
      return {
        tiles: (data.totals?.copies ?? 0) + (data.totals?.borrowed ?? 0),
        loadedTiles: data.loadedCopies,
      };
    const owned = data.holdings.filter((entry) => !entry.borrowed).length;
    return {
      tiles:
        data.holdings.length +
        Math.max(0, (data.totals?.holdings ?? 0) - owned),
      loadedTiles: data.holdings.length,
    };
  }, [piles, data.holdings, data.loadedCopies, data.totals]);
  const tileFor = (index: number): TileRef<GalleryHolding> | null => {
    if (index >= loadedTiles) return null;
    return piles
      ? pileTile(data.holdings[index])
      : tileAt(data.holdings, index);
  };
  // Ticket 121: the grid's height when it last showed a listing (0 after an error). While the next one
  // loads, the grid keeps at least that height, so the page doesn't shrink to one viewport of
  // placeholders and grow back; it changes once, when the new totals arrive.
  const settledHeight = useRef(0);
  const layout: GridLayout | null = useMemo(() => {
    if (!metrics || width <= 0) return null;
    const base = computeLayout(width, 0, display, caption, metrics);
    // Before the first page: enough placeholder rows to fill the viewport.
    const cells = loading
      ? base.columns *
        Math.max(2, Math.ceil(window.innerHeight / base.rowHeight))
      : tiles;
    return computeLayout(width, cells, display, caption, metrics);
  }, [metrics, width, display, caption, loading, tiles]);
  useEffect(() => {
    if (layout && !loading)
      settledHeight.current = data.status === "error" ? 0 : layout.height;
  }, [layout, loading, data.status]);
  const gridHeight =
    !layout || data.status === "error"
      ? 0
      : loading
        ? Math.max(layout.height, settledHeight.current)
        : layout.height;

  // Mount only the rows within one viewport above and below the visible part of the grid.
  useLayoutEffect(() => {
    if (!layout) return;
    let frame = 0;
    const update = () => {
      frame = 0;
      const grid = gridRef.current;
      // Hidden (see measure above): keep the mounted rows for when the page is shown again.
      if (!grid || !grid.getClientRects().length) return;
      const top = grid.getBoundingClientRect().top;
      const viewport = window.innerHeight;
      const overscan = viewport * OVERSCAN_VIEWPORTS;
      const first = Math.max(
        0,
        Math.floor((-top - overscan) / layout.rowHeight)
      );
      const last = Math.min(
        layout.rows - 1,
        Math.floor((-top + viewport + overscan) / layout.rowHeight)
      );
      setRows((previous) =>
        previous.first === first && previous.last === last
          ? previous
          : { first, last }
      );
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(update);
    };
    update();
    window.addEventListener("scroll", schedule, { passive: true });
    window.addEventListener("resize", schedule);
    return () => {
      window.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
      if (frame) cancelAnimationFrame(frame);
    };
  }, [layout]);

  // Marquee: hit-tested against the layout model, so it reaches rows that aren't mounted. The window
  // can scroll during the drag (wheel or edge auto-scroll); each scroll re-tests with the last pointer position.
  const [band, setBand] = useState<{
    left: number;
    top: number;
    width: number;
    height: number;
  } | null>(null);
  const marquee = useRef<{
    pointerId: number;
    additive: boolean;
    /** Start point in grid coordinates. */
    x: number;
    y: number;
    clientX: number;
    clientY: number;
    moved: boolean;
    frame: number;
    stop: () => void;
  } | null>(null);
  const hitTest = {
    layout,
    loadedTiles,
    // Piles under the marquee, as the copies in them.
    toCopies: (spans: IndexSpans) =>
      piles ? pileSpans(data.holdings, spans) : spans,
    onMarquee,
  };
  const live = useRef(hitTest);
  live.current = hitTest;

  function updateMarquee() {
    const active = marquee.current;
    const grid = gridRef.current;
    const section = sectionRef.current;
    const { layout: model, loadedTiles, toCopies } = live.current;
    if (!active || !grid || !section || !model) return;
    const gridBox = grid.getBoundingClientRect();
    const mainBox = marqueeArea.current?.getBoundingClientRect();
    if (!mainBox) return;
    const area = {
      left: mainBox.left,
      right: mainBox.right,
      top: section.getBoundingClientRect().top,
      bottom: mainBox.bottom,
    };
    // The band stays inside the gallery area, so it never makes the page wider or taller.
    const clientX = Math.min(Math.max(active.clientX, area.left), area.right);
    const clientY = Math.min(Math.max(active.clientY, area.top), area.bottom);
    // Hit-testing keeps the full content rect, including coordinates outside the grid.
    const x = active.clientX - gridBox.left;
    const y = active.clientY - gridBox.top;
    if (
      !active.moved &&
      Math.hypot(x - active.x, y - active.y) < MARQUEE_THRESHOLD_PX
    )
      return;
    active.moved = true;
    const rect = {
      left: Math.min(active.x, x),
      top: Math.min(active.y, y),
      right: Math.max(active.x, x),
      bottom: Math.max(active.y, y),
    };
    const left = Math.min(
      Math.max(active.x + gridBox.left, area.left),
      area.right
    );
    const top = Math.min(
      Math.max(active.y + gridBox.top, area.top),
      area.bottom
    );
    setBand({
      left: Math.min(left, clientX),
      top: Math.min(top, clientY),
      width: Math.abs(clientX - left),
      height: Math.abs(clientY - top),
    });
    live.current.onMarquee({
      phase: "move",
      additive: active.additive,
      spans: toCopies(marqueeSpans(model, rect, loadedTiles)),
    });
  }

  function endMarquee(event: PointerEvent) {
    const active = marquee.current;
    if (!active || event.pointerId !== active.pointerId) return;
    marquee.current = null;
    active.stop();
    setBand(null);
    live.current.onMarquee({
      phase: "end",
      additive: active.additive,
      spans: [],
    });
  }

  function startMarquee(event: PointerEvent) {
    // Touch scrolls the page; only a mouse or pen draws a marquee.
    if (
      event.button !== 0 ||
      !event.isPrimary ||
      (event.pointerType !== "mouse" && event.pointerType !== "pen") ||
      window.matchMedia(MOBILE_QUERY).matches
    )
      return;
    if ((event.target as Element).closest(NO_MARQUEE)) return;
    const grid = gridRef.current;
    const section = marqueeArea.current;
    const gallery = sectionRef.current;
    if (
      !grid ||
      !section ||
      !gallery ||
      !live.current.layout ||
      marquee.current
    )
      return;
    // Everything above the gallery (heading, toolbar, filters and notices) is excluded.
    // The Inspector opts out across its whole column, including the blank space below it.
    const area = section.getBoundingClientRect();
    if (
      event.clientY < gallery.getBoundingClientRect().top ||
      event.clientY > area.bottom ||
      event.clientX < area.left ||
      event.clientX > area.right
    )
      return;
    const gridBox = grid.getBoundingClientRect();
    const additive = event.ctrlKey || event.metaKey;
    const pointerId = event.pointerId;
    section.setPointerCapture(pointerId);
    event.preventDefault();
    const tick = () => {
      const active = marquee.current;
      if (!active) return;
      const fromTop = active.clientY;
      const fromBottom = window.innerHeight - active.clientY;
      const step =
        fromTop < AUTOSCROLL_EDGE_PX
          ? -Math.ceil(
              ((AUTOSCROLL_EDGE_PX - fromTop) / AUTOSCROLL_EDGE_PX) *
                AUTOSCROLL_MAX_STEP_PX
            )
          : fromBottom < AUTOSCROLL_EDGE_PX
            ? Math.ceil(
                ((AUTOSCROLL_EDGE_PX - fromBottom) / AUTOSCROLL_EDGE_PX) *
                  AUTOSCROLL_MAX_STEP_PX
              )
            : 0;
      if (step && active.moved) window.scrollBy(0, step);
      active.frame = requestAnimationFrame(tick);
    };
    const onScroll = () => updateMarquee();
    window.addEventListener("scroll", onScroll, { passive: true });
    const state = {
      pointerId,
      additive,
      x: event.clientX - gridBox.left,
      y: event.clientY - gridBox.top,
      clientX: event.clientX,
      clientY: event.clientY,
      moved: false,
      frame: 0,
      stop: () => {
        window.removeEventListener("scroll", onScroll);
        cancelAnimationFrame(state.frame);
        if (section.hasPointerCapture(pointerId))
          section.releasePointerCapture(pointerId);
      },
    };
    marquee.current = state;
    state.frame = requestAnimationFrame(tick);
    live.current.onMarquee({ phase: "start", additive, spans: [] });
  }

  useEffect(() => {
    const area = marqueeArea.current;
    if (!area) return;
    const move = (event: PointerEvent) => {
      const active = marquee.current;
      if (!active || event.pointerId !== active.pointerId) return;
      active.clientX = event.clientX;
      active.clientY = event.clientY;
      updateMarquee();
    };
    area.addEventListener("pointerdown", startMarquee);
    area.addEventListener("pointermove", move);
    area.addEventListener("pointerup", endMarquee);
    area.addEventListener("pointercancel", endMarquee);
    area.addEventListener("lostpointercapture", endMarquee);
    return () => {
      area.removeEventListener("pointerdown", startMarquee);
      area.removeEventListener("pointermove", move);
      area.removeEventListener("pointerup", endMarquee);
      area.removeEventListener("pointercancel", endMarquee);
      area.removeEventListener("lostpointercapture", endMarquee);
    };
  }, [marqueeArea]);

  // Stop a marquee (and its listeners) if the gallery unmounts mid-drag.
  useEffect(
    () => () => {
      const active = marquee.current;
      marquee.current = null;
      active?.stop();
    },
    []
  );

  // The tile that has keyboard focus stays mounted even when scrolled out of the window, so focus
  // isn't lost and Space still reaches it. Tracked by display index and Holding key.
  const [focused, setFocused] = useState<{ index: number; key: string } | null>(
    null
  );
  const focusTile = useCallback(
    (index: number, key: string) => setFocused({ index, key }),
    []
  );
  const blurTile = useCallback(
    (index: number, next: EventTarget | null = null) => {
      // Keep the tile pinned while its adjacent skip link has focus.
      if (next instanceof Element && next.hasAttribute("data-selection-jump"))
        return;
      setFocused((current) => (current?.index === index ? null : current));
    },
    []
  );
  const focusedTile =
    focused && layout && !loading ? tileFor(focused.index) : null;
  const focusRenderable =
    !!focused &&
    !!focusedTile &&
    focusedTile.holding.key === focused.key &&
    focused.index < tiles;
  // A reload or view change can remove the focused copy; the browser doesn't blur an unmounted tile.
  useEffect(() => {
    if (focused && !focusRenderable) {
      setFocused(null);
    }
  }, [focused, focusRenderable]);

  const renderCell = (index: number, layout: GridLayout) => {
    const rect = tileRect(layout, index);
    const tile = tileFor(index);
    if (!tile) {
      return (
        <div
          key={`pending-${index}`}
          className={PLACEHOLDER}
          aria-hidden="true"
          style={{
            left: rect.x,
            top: rect.y,
            width: rect.width,
            height: layout.artHeight,
          }}
        />
      );
    }
    const { holding } = tile.holding;
    const picked = piles
      ? (selected.get(tile.holding.key)?.count ?? 0)
      : Number(isTileSelected(selected, tile.holding.key, tile.ordinal));
    return (
      <React.Fragment
        key={`${tile.holding.key}:${piles ? "pile" : tile.ordinal}`}
      >
        <Tile
          entry={tile.holding}
          ordinal={tile.ordinal}
          index={index}
          pile={piles}
          picked={picked}
          onTile={onTile}
          onPointerDown={onTilePointerDown}
          onFocusTile={focusTile}
          onBlurTile={blurTile}
          left={rect.x}
          top={rect.y}
          width={rect.width}
          names={display.names}
          prices={display.prices}
          caption={
            caption
              ? (locationName(holding.location_id) ?? holding.location_name)
              : null
          }
          path={holding.location_path}
          selectMode={selectMode}
        />
        {onSelectionActions && focused?.index === index && picked > 0 && (
          <a
            data-selection-jump=""
            href="#ws-dock"
            className="fixed top-2 left-2 z-(--layer-modal) box-border inline-flex min-h-tap -translate-y-[calc(100%+var(--space-4))] items-center rounded-control border border-control-outline bg-surface-raised px-3 py-2 text-body font-semibold text-text no-underline focus:translate-y-0"
            onBlur={() => blurTile(index)}
            onClick={(event) => {
              event.preventDefault();
              onSelectionActions();
            }}
          >
            Go to Selection Actions
          </a>
        )}
      </React.Fragment>
    );
  };

  const cells: React.ReactNode[] = [];
  if (layout && !loading) {
    const start = rows.first * layout.columns;
    const end = Math.min(tiles, (rows.last + 1) * layout.columns);
    const pinned = focusRenderable ? focused.index : -1;
    if (pinned >= 0 && pinned < start) cells.push(renderCell(pinned, layout));
    for (let index = start; index < end; index++)
      cells.push(renderCell(index, layout));
    if (pinned >= end) cells.push(renderCell(pinned, layout));
  }

  const empty =
    data.status === "ready" &&
    (data.totals?.copies ?? 0) + (data.totals?.borrowed ?? 0) === 0;
  return (
    <section
      ref={sectionRef}
      className="mt-6 min-h-12 select-none"
      aria-label="Cards"
      aria-busy={loading}
      onPointerOver={(event) => {
        if (
          event.pointerType !== "mouse" ||
          event.buttons ||
          window.matchMedia(MOBILE_QUERY).matches
        )
          return;
        const tile = (event.target as Element).closest("[data-gallery-tile]");
        if (tile === hoveredTile.current) return;
        clearPreview();
        if (!tile) return;
        const image = tile.querySelector("img");
        if (!image?.src) return;
        hoveredTile.current = tile;
        previewTimer.current = setTimeout(() => {
          previewTimer.current = null;
          if (tile.isConnected)
            setPreview({
              small: image.getAttribute("src")!,
              box: tile.getBoundingClientRect(),
            });
        }, 250);
      }}
      onPointerOut={(event) => {
        if (!hoveredTile.current?.contains(event.relatedTarget as Node | null))
          clearPreview();
      }}
    >
      {preview && <HoverArt key={preview.small} {...preview} />}
      {data.error && (
        <div
          className="flex flex-col items-center gap-3 px-3 py-10 text-center text-text-muted"
          role="alert"
        >
          <p className="m-0">{data.error}</p>
          <Button onClick={onRetry}>Retry</Button>
        </div>
      )}
      {empty && (
        <p className="m-0 px-3 py-10 text-center text-text-muted">
          {emptyMessage}
        </p>
      )}
      {empty && emptyAction && (
        <div className="-mt-6 mb-10 flex flex-wrap justify-center gap-2">
          {emptyAction}
        </div>
      )}
      <div ref={gridRef} className="relative" style={{ height: gridHeight }}>
        {loading && layout && (
          <div
            className="absolute inset-0"
            role="status"
            aria-label="Loading cards"
          >
            {Array.from(
              { length: layout.rows * layout.columns },
              (_, index) => {
                const rect = tileRect(layout, index);
                return (
                  <div
                    key={index}
                    className={PLACEHOLDER}
                    aria-hidden="true"
                    style={{
                      left: rect.x,
                      top: rect.y,
                      width: rect.width,
                      height: layout.artHeight,
                    }}
                  />
                );
              }
            )}
          </div>
        )}
        {cells}
        {band && (
          <div
            data-marquee-band
            className="pointer-events-none fixed z-1 box-border border border-solid border-accent bg-accent-wash"
            aria-hidden="true"
            style={band}
          />
        )}
      </div>
    </section>
  );
}

type TileProps = {
  entry: GalleryHolding;
  ordinal: number;
  /** Display index. */
  index: number;
  /** Draw the whole Holding as one pile. */
  pile: boolean;
  /** How many of the tile's copies are selected. */
  picked: number;
  onTile: (tile: TileRef<GalleryHolding>, gesture: TileGesture) => void;
  onPointerDown?: (
    tile: TileRef<GalleryHolding>,
    event: React.PointerEvent<HTMLElement>
  ) => void;
  /** Keyboard focus entered or left this tile (display index, Holding key). */
  onFocusTile: (index: number, key: string) => void;
  onBlurTile: (index: number, next?: EventTarget | null) => void;
  left: number;
  top: number;
  width: number;
  names: boolean;
  /** Ticket 111: show the Card Edition's price under the tile. Only mounted tiles render it, so only they request it. */
  prices: boolean;
  /** The source Location's name in All owned; null inside a Storage Leaf. */
  caption: string | null;
  path: string;
  /** Ticket 105: mobile Select mode, where a tap toggles; the page still scrolls vertically and zooms. */
  selectMode: boolean;
};

/** One copy, or one pile: the kit's CopyTile as a toggle button (#164). Selected tiles show a dark gap, an accent
 * ring and a check badge. */
const Tile = memo(function Tile({
  entry,
  ordinal,
  index,
  pile,
  picked,
  onTile,
  onPointerDown,
  onFocusTile,
  onBlurTile,
  left,
  top,
  width,
  names,
  prices,
  caption,
  path,
  selectMode,
}: TileProps) {
  const { holding } = entry;
  const priceId = useId();
  const ref = (): TileRef<GalleryHolding> =>
    pile ? pileTile(entry) : { holding: entry, ordinal, index };
  const facts = pile ? pileFacts(entry, picked, path) : null;
  return (
    <CopyTile
      absolute
      data-gallery-tile=""
      className={
        selectMode
          ? "touch-manipulation [-webkit-touch-callout:none]"
          : undefined
      }
      style={{ left, top, width }}
      borrowedFrom={entry.borrowed?.lender}
      label={
        facts?.join(", ") ??
        tileLabel(holding, ordinal, path, entry.borrowed?.lender)
      }
      title={
        facts?.join(" · ") ??
        tileTitle(holding, ordinal, path, entry.borrowed?.lender)
      }
      name={holding.printing_name}
      setName={holding.set_name}
      setCode={holding.set_code}
      collectorNumber={holding.collector_number}
      variant={variantLabel(holding.descriptor)}
      imageUrl={holding.image_url}
      names={names}
      selected={pile ? pilePressed(picked, entry.copies) : picked > 0}
      pile={
        pile
          ? { copies: entry.copies, quantity: String(entry.copies), picked }
          : undefined
      }
      aria-haspopup={pile ? "dialog" : undefined}
      price={
        prices ? (
          <span className={TILE_PRICE}>
            <EditionPrice
              editionId={holding.edition_id}
              each={pile && entry.copies > 1}
            />
          </span>
        ) : undefined
      }
      priceId={priceId}
      caption={caption}
      aria-describedby={prices ? priceId : undefined}
      onClick={(event) => {
        // WebKit doesn't focus a clicked button, and focus returns here from the pile's sheet.
        if (pile) event.currentTarget.focus({ preventScroll: true });
        onTile(ref(), {
          kind: "click",
          toggle: event.ctrlKey || event.metaKey,
          range: event.shiftKey,
        });
      }}
      onKeyDown={(event) => {
        // Space toggles; stop the button's own Space click, which would select this tile only.
        if (event.key !== " ") return;
        event.preventDefault();
        if (!event.repeat) onTile(ref(), { kind: "space" });
      }}
      onKeyUp={(event) => {
        if (event.key === " ") event.preventDefault();
      }}
      onPointerDown={(event) => onPointerDown?.(ref(), event)}
      onFocus={() => {
        onFocusTile(index, entry.key);
      }}
      onBlur={(event) => {
        onBlurTile(index, event.relatedTarget);
      }}
    />
  );
});
