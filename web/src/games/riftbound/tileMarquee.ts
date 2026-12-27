import { useEffect, useRef, useState, type RefObject } from "react";
import { MOBILE_QUERY } from "../../workspace/media";
import type { IndexSpans } from "../../workspace/selectionModel";
import type { MarqueeEvent } from "../../workspace/useSelection";

/** A marquee starts selecting once the pointer has moved this far, so a click on empty space only clears. */
const THRESHOLD_PX = 4;
/** Tiles and controls keep their own pointer gestures, and text marked data-no-marquee can be selected. */
const NO_MARQUEE =
  "button, a, input, select, textarea, label, [data-no-marquee]";

export type MarqueeBand = {
  left: number;
  top: number;
  width: number;
  height: number;
};

/** The grid's children a viewport rectangle touches, as inclusive display-index spans. Every loaded tile is mounted, so
 * this hit-tests the tiles themselves; gaps between them are misses. */
function touched(
  grid: HTMLElement,
  rect: { left: number; top: number; right: number; bottom: number }
): IndexSpans {
  const spans: Array<[number, number]> = [];
  Array.from(grid.children).forEach((tile, index) => {
    const box = tile.getBoundingClientRect();
    if (
      box.right < rect.left ||
      box.left > rect.right ||
      box.bottom < rect.top ||
      box.top > rect.bottom
    )
      return;
    const last = spans[spans.length - 1];
    if (last && last[1] === index - 1) last[1] = index;
    else spans.push([index, index]);
  });
  return spans;
}

/** A desktop marquee over the Collection's tiles: a mouse or pen drag from empty space in `area` selects the tiles in
 * `grid` its band touches, Ctrl or Cmd adding to the selection. Returns the band to draw while a drag is on. */
export function useTileMarquee(
  area: RefObject<HTMLElement | null>,
  grid: RefObject<HTMLElement | null>,
  onMarquee: (event: MarqueeEvent) => void
): MarqueeBand | null {
  const [band, setBand] = useState<MarqueeBand | null>(null);
  const report = useRef(onMarquee);
  report.current = onMarquee;
  useEffect(() => {
    const element = area.current;
    if (!element) return;
    let drag: {
      pointerId: number;
      additive: boolean;
      /** The start point in document coordinates, so scrolling during the drag keeps it in place. */
      x: number;
      y: number;
      clientX: number;
      clientY: number;
      moved: boolean;
    } | null = null;
    const update = () => {
      const tiles = grid.current;
      if (!drag || !tiles) return;
      const left = drag.x - window.scrollX;
      const top = drag.y - window.scrollY;
      if (
        !drag.moved &&
        Math.hypot(drag.clientX - left, drag.clientY - top) < THRESHOLD_PX
      )
        return;
      drag.moved = true;
      const rect = {
        left: Math.min(left, drag.clientX),
        top: Math.min(top, drag.clientY),
        right: Math.max(left, drag.clientX),
        bottom: Math.max(top, drag.clientY),
      };
      setBand({
        left: rect.left,
        top: rect.top,
        width: rect.right - rect.left,
        height: rect.bottom - rect.top,
      });
      report.current({
        phase: "move",
        additive: drag.additive,
        spans: touched(tiles, rect),
      });
    };
    const end = (event: PointerEvent) => {
      if (!drag || event.pointerId !== drag.pointerId) return;
      const { additive, pointerId } = drag;
      drag = null;
      window.removeEventListener("scroll", update);
      if (element.hasPointerCapture(pointerId))
        element.releasePointerCapture(pointerId);
      setBand(null);
      report.current({ phase: "end", additive, spans: [] });
    };
    const start = (event: PointerEvent) => {
      // Touch scrolls the page; only a mouse or pen draws a marquee, and only on desktop.
      if (
        drag ||
        event.button !== 0 ||
        !event.isPrimary ||
        (event.pointerType !== "mouse" && event.pointerType !== "pen") ||
        window.matchMedia(MOBILE_QUERY).matches ||
        (event.target as Element).closest(NO_MARQUEE) ||
        !grid.current
      )
        return;
      event.preventDefault();
      element.setPointerCapture(event.pointerId);
      drag = {
        pointerId: event.pointerId,
        additive: event.ctrlKey || event.metaKey,
        x: event.clientX + window.scrollX,
        y: event.clientY + window.scrollY,
        clientX: event.clientX,
        clientY: event.clientY,
        moved: false,
      };
      window.addEventListener("scroll", update, { passive: true });
      report.current({ phase: "start", additive: drag.additive, spans: [] });
    };
    const move = (event: PointerEvent) => {
      if (!drag || event.pointerId !== drag.pointerId) return;
      drag.clientX = event.clientX;
      drag.clientY = event.clientY;
      update();
    };
    element.addEventListener("pointerdown", start);
    element.addEventListener("pointermove", move);
    element.addEventListener("pointerup", end);
    element.addEventListener("pointercancel", end);
    element.addEventListener("lostpointercapture", end);
    return () => {
      element.removeEventListener("pointerdown", start);
      element.removeEventListener("pointermove", move);
      element.removeEventListener("pointerup", end);
      element.removeEventListener("pointercancel", end);
      element.removeEventListener("lostpointercapture", end);
      window.removeEventListener("scroll", update);
    };
  }, [area, grid]);
  return band;
}
