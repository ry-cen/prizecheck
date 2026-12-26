import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  DRAG_THRESHOLD,
  setDraggingLook,
  swallowNextClick,
} from "../ui/pointerDrag";
import { plural, type TileRef } from "./galleryModel";
import type { DropTargets } from "./LocationNav";
import { isFolder, type LocationIndex } from "./locationTree";
import {
  isTileSelected,
  onlyTile,
  summarizeSelection,
  type SelectableHolding,
  type Selection,
} from "./selectionModel";
import type { SelectionState } from "./useSelection";

/** The badge sits just below and right of the pointer. */
const BADGE_OFFSET_X = 14;
const BADGE_OFFSET_Y = 10;

type Options<H extends SelectableHolding> = {
  /** Desktop only, and not while an action runs. */
  enabled: boolean;
  index: LocationIndex;
  selection: Pick<SelectionState<H>, "selected" | "selectOnly">;
  /** A drop on a valid Storage Leaf: move these copies there now. */
  onDrop: (destinationId: string, carried: Selection) => void;
};

type Dragging = {
  valid: ReadonlySet<string>;
  over: string | null;
  x: number;
  y: number;
  text: string;
};

/** A Storage Leaf is a valid drop when at least one carried copy isn't already there. */
function dropTargets(
  index: LocationIndex,
  carried: Selection
): ReadonlySet<string> {
  const sources = new Set(
    Array.from(carried.values(), (entry) => entry.locationId)
  );
  return new Set(
    Array.from(index.byId.values())
      .filter(
        (node) => !isFolder(node) && (sources.size > 1 || !sources.has(node.id))
      )
      .map((node) => node.id)
  );
}

/** Desktop tile drag with pointer events (resolution 29). A selected tile carries the whole selection;
 * an unselected tile replaces the selection with itself and carries only its copy, or a pile's copies. A count badge
 * follows the pointer, valid sidebar Storage Leaves are highlighted, and a drop on one moves at once.
 * Listeners sit on window, so a tile that the virtualized gallery unmounts mid-drag doesn't end it.
 * Escape cancels. */
export function useTileDrag<H extends SelectableHolding>({
  enabled,
  index,
  selection,
  onDrop,
}: Options<H>) {
  const [dragging, setDragging] = useState<Dragging | null>(null);
  const live = useRef({ enabled, index, selection, onDrop });
  live.current = { enabled, index, selection, onDrop };
  const stopActive = useRef<(() => void) | null>(null);
  useEffect(() => () => stopActive.current?.(), []);

  const start = useCallback(
    (tile: TileRef<H>, event: React.PointerEvent<HTMLElement>) => {
      if (
        !live.current.enabled ||
        event.button !== 0 ||
        event.pointerType === "touch" ||
        stopActive.current
      )
        return;
      const pointerId = event.pointerId;
      const startX = event.clientX;
      const startY = event.clientY;
      let carried: Selection | null = null;
      let tree = live.current.index;
      let valid: ReadonlySet<string> = new Set();
      let over: string | null = null;
      let text = "";
      let cancelled = false;
      // The badge follows the pointer through its element, not React state: state changes only when
      // the drag begins or the target under the pointer changes.
      let shown = false;
      let frame = 0;
      let pointer = { x: startX, y: startY };
      const placeBadge = () => {
        frame = 0;
        const badge = document.querySelector<HTMLElement>("[data-drag-badge]");
        if (!badge) return;
        badge.style.left = `${pointer.x + BADGE_OFFSET_X}px`;
        badge.style.top = `${pointer.y + BADGE_OFFSET_Y}px`;
      };
      const stopBadge = () => {
        if (frame) window.cancelAnimationFrame(frame);
        frame = 0;
      };

      const begin = () => {
        const { selection: current } = live.current;
        const { holding, ordinal, copies } = tile;
        // A pile stands for its whole Holding, so any selected copy makes it a selected tile.
        const picked = copies
          ? current.selected.has(holding.key)
          : isTileSelected(current.selected, holding.key, ordinal);
        if (!picked) current.selectOnly(tile);
        const taken = picked
          ? current.selected
          : onlyTile(holding, ordinal, copies);
        const summary = summarizeSelection(taken);
        text = `${plural(summary.copies, "copy", "copies")} · ${plural(summary.editions, "edition", "editions")}`;
        tree = live.current.index;
        valid = dropTargets(tree, taken);
        setDraggingLook(true);
        return taken;
      };
      const onMove = (move: PointerEvent) => {
        if (move.pointerId !== pointerId || cancelled) return;
        if (!carried) {
          if (
            Math.hypot(move.clientX - startX, move.clientY - startY) <
            DRAG_THRESHOLD
          )
            return;
          carried = begin();
        }
        // The tree can be read again during a drag, as it is after the Move before it.
        const reread = tree !== live.current.index;
        if (reread) {
          tree = live.current.index;
          valid = dropTargets(tree, carried);
        }
        const row = document
          .elementFromPoint(move.clientX, move.clientY)
          ?.closest<HTMLElement>("[data-drop-target]");
        const id = row?.dataset.dropTarget ?? null;
        const next = id && valid.has(id) ? id : null;
        pointer = { x: move.clientX, y: move.clientY };
        if (!shown || reread || next !== over) {
          shown = true;
          over = next;
          stopBadge();
          setDragging({ valid, over, x: pointer.x, y: pointer.y, text });
        } else if (!frame) frame = window.requestAnimationFrame(placeBadge);
      };
      const stop = () => {
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        window.removeEventListener("pointercancel", onCancel);
        window.removeEventListener("keydown", onKey, true);
        setDraggingLook(false);
        stopBadge();
        stopActive.current = null;
        setDragging(null);
      };
      const onUp = (up: PointerEvent) => {
        if (up.pointerId !== pointerId) return;
        const taken = carried;
        const target = cancelled ? null : over;
        stop();
        if (!taken) return; // No drag happened: the click goes through.
        swallowNextClick();
        if (target) live.current.onDrop(target, taken);
      };
      const onCancel = (cancel: PointerEvent) => {
        if (cancel.pointerId === pointerId) stop();
      };
      const onKey = (key: KeyboardEvent) => {
        if (key.key !== "Escape" || !carried || cancelled) return;
        // Escape drops the drag, not the selection.
        key.preventDefault();
        cancelled = true;
        setDraggingLook(false);
        stopBadge();
        setDragging(null);
      };
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
      window.addEventListener("pointercancel", onCancel);
      window.addEventListener("keydown", onKey, true);
      stopActive.current = stop;
    },
    []
  );

  const drop: DropTargets | null = dragging
    ? { valid: dragging.valid, over: dragging.over }
    : null;
  return { start, drop, badge: dragging };
}

/** The compact copy and Card Edition count that follows the pointer while tiles are dragged. */
export function DragBadge({
  badge,
}: {
  badge: { x: number; y: number; text: string } | null;
}) {
  if (!badge) return null;
  return (
    <div
      data-drag-badge=""
      className="pointer-events-none fixed z-(--layer-toast) box-border rounded-round border border-accent-border bg-surface-raised px-3 py-1 font-sans text-meta font-semibold whitespace-nowrap text-text tabular-nums"
      aria-hidden="true"
      style={{ left: badge.x + BADGE_OFFSET_X, top: badge.y + BADGE_OFFSET_Y }}
    >
      {badge.text}
    </div>
  );
}
