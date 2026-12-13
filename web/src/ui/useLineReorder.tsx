import {
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { flushSync } from "react-dom";
import {
  applyMoves,
  changingMove,
  movedText,
  stepMove,
  type GroupMove,
} from "../deckListOrder";
import {
  DRAG_THRESHOLD,
  setDraggingLook,
  swallowNextClick,
} from "./pointerDrag";

/** One Deck List line, as a reorder names it. */
export type ReorderLine = { id: string; name: string };

/** A card-type group's lines, in the order shown; a line moves only among them. A game without groups has one. */
export type ReorderGroup = { key: string; lines: readonly ReorderLine[] };

/** Where a drag starts: the grip (any pointer, touch included), or the line's own row, card or pile (mouse and pen
 * only, so a finger on a card still scrolls the page). */
export type ReorderHandle = "grip" | "line";

/** The line being dragged, once the press became a drag, and where it would land (null when nowhere new). */
export type ReorderDrag = { id: string; target: GroupMove | null };

/** The keys that move a focused row, card or pile one place within its group. */
export const REORDER_KEYS = "Alt+ArrowUp Alt+ArrowDown";

/** Near the top or bottom of the window a drag scrolls the page, so a long Deck List can be crossed on a phone. */
const EDGE = 48;

/**
 * Reordering Deck List lines by hand (#880), for both games' deck builders, in Rows, Spread and Piles.
 *
 * - **Drag.** From the grip with any pointer, or from the line itself with a mouse or pen, after 6 px. The line under
 *   the pointer shows where the dragged one would land, before or after it by which half the pointer is in (`look`);
 *   only lines of the same group take it. Escape cancels; the click after a drag is swallowed.
 * - **Keyboard.** Alt+↑ or Alt+↓ on a focused row, card or pile moves its line one place, and focus stays on it.
 * - Every move is said in the live region (`announcer`): "Moved Iono after Boss's Orders."
 *
 * The page shows the new order at once and saves it with `onMove`, through its Deck List edits, with the Undo toast.
 * A line element carries `data-reorder-line`, `data-reorder-group` and `data-reorder-axis` ("y" for a row, "x" for
 * a card or pile), and the list around a group's lines `data-reorder-list`; `lineAttributes` gives them.
 */
export function useLineReorder(
  onMove: (line: ReorderLine, move: GroupMove) => void
) {
  const [drag, setDrag] = useState<ReorderDrag | null>(null);
  // Each announcement differs from the last, so the same words twice are said twice.
  const [said, setSaid] = useState({ text: "", count: 0 });
  const live = useRef(onMove);
  live.current = onMove;
  const stopActive = useRef<(() => void) | null>(null);
  useEffect(() => () => stopActive.current?.(), []);

  const say = (text: string) =>
    setSaid((previous) => ({ text, count: previous.count + 1 }));

  /** Says and saves `move`. With `control` (the focused row, card or pile), the new order is drawn before this returns,
   * and focus goes back to the control if moving its element took it away. */
  function commit(
    group: ReorderGroup,
    line: ReorderLine,
    move: GroupMove,
    control?: HTMLElement
  ) {
    const names = new Map(group.lines.map((each) => [each.id, each.name]));
    const after = applyMoves(
      group.lines.map((each) => each.id),
      [{ edition_id: line.id, side: move.side, anchor_edition_id: move.anchor }]
    );
    say(movedText(after, line.id, (id) => names.get(id) ?? ""));
    if (!control) return live.current(line, move);
    flushSync(() => live.current(line, move));
    if (control.isConnected && document.activeElement !== control)
      control.focus();
  }

  /** Alt+↑ or Alt+↓ on a line's control: true when it handled the key. */
  function keyDown(
    event: KeyboardEvent<HTMLElement>,
    group: ReorderGroup,
    index: number
  ): boolean {
    const step =
      event.key === "ArrowUp" ? -1 : event.key === "ArrowDown" ? 1 : 0;
    if (
      !step ||
      !event.altKey ||
      event.ctrlKey ||
      event.metaKey ||
      event.shiftKey
    )
      return false;
    event.preventDefault();
    const line = group.lines[index];
    const move = stepMove(
      group.lines.map((each) => each.id),
      line.id,
      step
    );
    if (move) commit(group, line, move, event.currentTarget);
    else say(`${line.name} is already ${step < 0 ? "first" : "last"}.`);
    return true;
  }

  /** A press on the grip or the line that may become a drag. */
  function pointerDown(
    event: ReactPointerEvent<HTMLElement>,
    group: ReorderGroup,
    index: number,
    handle: ReorderHandle
  ) {
    if (
      event.button !== 0 ||
      stopActive.current ||
      (handle === "line" && event.pointerType === "touch")
    )
      return;
    const line = group.lines[index];
    const ids = group.lines.map((each) => each.id);
    const origin = event.currentTarget;
    const pointerId = event.pointerId;
    const startX = event.clientX;
    const startY = event.clientY;
    let pointer = { x: startX, y: startY };
    let begun = false;
    let cancelled = false;
    let target: GroupMove | null = null;
    let frame = 0;

    const show = (next: GroupMove | null) => {
      if (next?.side === target?.side && next?.anchor === target?.anchor)
        return;
      target = next;
      setDrag({ id: line.id, target });
    };
    // The line under the pointer, and which half of it; between two lines of the group the last target stays.
    const locate = () => {
      const under = document.elementFromPoint(pointer.x, pointer.y);
      const over = under?.closest<HTMLElement>("[data-reorder-line]");
      if (over && over.dataset.reorderGroup === group.key) {
        const box = over.getBoundingClientRect();
        const later =
          over.dataset.reorderAxis === "x"
            ? pointer.x > box.left + box.width / 2
            : pointer.y > box.top + box.height / 2;
        show(
          changingMove(ids, line.id, {
            side: later ? "after" : "before",
            anchor: over.dataset.reorderLine!,
          })
        );
      } else if (
        under?.closest<HTMLElement>("[data-reorder-list]")?.dataset
          .reorderList !== group.key
      )
        show(null);
    };
    const scroll = () => {
      frame = 0;
      const bottom = window.innerHeight - EDGE;
      const by =
        pointer.y < EDGE
          ? pointer.y - EDGE
          : pointer.y > bottom
            ? pointer.y - bottom
            : 0;
      if (!by || !begun || cancelled) return;
      window.scrollBy(0, Math.round(by / 3));
      locate();
      frame = window.requestAnimationFrame(scroll);
    };
    const onMove = (move: PointerEvent) => {
      if (move.pointerId !== pointerId || cancelled) return;
      pointer = { x: move.clientX, y: move.clientY };
      if (!begun) {
        if (Math.hypot(pointer.x - startX, pointer.y - startY) < DRAG_THRESHOLD)
          return;
        begun = true;
        setDraggingLook(true);
        setDrag({ id: line.id, target: null });
      }
      locate();
      if (!frame) frame = window.requestAnimationFrame(scroll);
    };
    const stop = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onCancel);
      window.removeEventListener("keydown", onKey, true);
      if (frame) window.cancelAnimationFrame(frame);
      frame = 0;
      if (begun) setDraggingLook(false);
      stopActive.current = null;
      setDrag(null);
    };
    const onUp = (up: PointerEvent) => {
      if (up.pointerId !== pointerId) return;
      const wasDrag = begun;
      const move = begun && !cancelled ? target : null;
      // A row or card that held focus keeps it after its element moves.
      const control = document.activeElement === origin ? origin : undefined;
      stop();
      if (!wasDrag) return; // No drag happened: the click goes through.
      swallowNextClick();
      if (move) commit(group, line, move, control);
    };
    const onCancel = (cancel: PointerEvent) => {
      if (cancel.pointerId === pointerId) stop();
    };
    const onKey = (key: globalThis.KeyboardEvent) => {
      if (key.key !== "Escape" || !begun || cancelled) return;
      key.preventDefault();
      key.stopPropagation();
      cancelled = true;
      setDraggingLook(false);
      setDrag(null);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onCancel);
    window.addEventListener("keydown", onKey, true);
    stopActive.current = stop;
  }

  return {
    drag,
    keyDown,
    pointerDown,
    /** The live region that says each move; render it once, near the Deck List. */
    announcer: (
      <p role="status" className="sr-only">
        {said.text}
        {said.count % 2 ? " " : ""}
      </p>
    ),
  };
}

export type LineReorder = ReturnType<typeof useLineReorder>;

/** The attributes a line's element carries for the drag to find it. */
export function lineAttributes(
  group: ReorderGroup,
  id: string,
  axis: "x" | "y"
) {
  return {
    "data-reorder-line": id,
    "data-reorder-group": group.key,
    "data-reorder-axis": axis,
  };
}

/** Where a dragged line would land, drawn on the line beside it: a gold bar along the edge it would go in at (above or
 * below a row, left or right of a card or pile, in the gap between them), and the dragged line faded. */
export function reorderLook(
  drag: ReorderDrag | null,
  id: string,
  axis: "x" | "y"
): string {
  if (!drag) return "";
  if (drag.id === id) return " opacity-40";
  if (drag.target?.anchor !== id) return "";
  return ` ${BAR[axis][drag.target.side]}`;
}

const BAR = {
  y: {
    before:
      "before:pointer-events-none before:absolute before:inset-x-0 before:-top-px before:z-2 before:h-0.5 before:bg-accent",
    after:
      "before:pointer-events-none before:absolute before:inset-x-0 before:-bottom-px before:z-2 before:h-0.5 before:bg-accent",
  },
  x: {
    before:
      "before:pointer-events-none before:absolute before:inset-y-0 before:-left-2 before:z-2 before:w-0.5 before:bg-accent",
    after:
      "before:pointer-events-none before:absolute before:inset-y-0 before:-right-2 before:z-2 before:w-0.5 before:bg-accent",
  },
} as const;

/** The grip at a row's leading edge: drag it (a finger too) to move the line. Shown while the row is hovered or holds
 * focus, and always on a touch screen. Pointer only: the keyboard moves the focused row with Alt+↑ and Alt+↓. It reaches
 * past its column, over the row's edge and image, to 26 px on a desktop and 46 px on a touch screen. */
export const GRIP_CLASS =
  "relative z-1 col-start-1 row-start-1 -mx-1.5 flex cursor-grab touch-none select-none items-center justify-center self-stretch text-caption leading-none text-text-subtle opacity-0 group-hover/line:opacity-100 group-focus-within/line:opacity-100 phone:-mx-4 phone:opacity-100 [@media(hover:none)]:-mx-4 [@media(hover:none)]:opacity-100";
