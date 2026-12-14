import {
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { flushSync } from "react-dom";
import { Button } from "./Button";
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

/** Near the top or bottom of the visible page a drag scrolls it, so a long Deck List can be crossed on a phone. */
const EDGE = 48;

/** The window's part the shell's bars leave visible, around `list`: below the sticky desktop header
 * (`--layout-sticky-top`, which a page may set for its own part) and above the phone tab bar, a fixed `nav` along the
 * window's bottom edge, while it shows. */
function visibleArea(list: Element | null) {
  const top = parseFloat(
    getComputedStyle(list ?? document.documentElement).getPropertyValue(
      "--layout-sticky-top"
    )
  );
  let bottom = window.innerHeight;
  for (const bar of document.querySelectorAll("nav")) {
    if (getComputedStyle(bar).position !== "fixed") continue;
    const box = bar.getBoundingClientRect();
    if (box.height > 0 && box.bottom >= window.innerHeight - 1)
      bottom = Math.min(bottom, box.top);
  }
  return { top: Number.isFinite(top) ? top : 0, bottom };
}

/**
 * Reordering Deck List lines by hand (#880), for both games' deck builders, in Rows, Spread and Piles.
 *
 * - **Drag.** From the grip with any pointer, or from the line itself with a mouse or pen, after 6 px. The line under
 *   the pointer shows where the dragged one would land, before or after it by which half the pointer is in (`look`);
 *   only lines of the same group take it. Escape cancels; the click after a drag is swallowed.
 * - **Keyboard.** Alt+↑ or Alt+↓ on a focused row, card or pile moves its line one place, and focus stays on it.
 * - **One tap.** The copy sheet's Move earlier and Move later (`MoveButtons`), for a finger, a screen reader or a
 *   switch, where a drag isn't possible.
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

  /** Moves the line at `index` one place earlier (-1) or later (1) in its group, or says it is already first or
   * last. Focus ends on `control`. */
  function step(
    group: ReorderGroup,
    index: number,
    by: -1 | 1,
    control?: HTMLElement
  ) {
    const line = group.lines[index];
    const move = stepMove(
      group.lines.map((each) => each.id),
      line.id,
      by
    );
    if (move) commit(group, line, move, control);
    else say(`${line.name} is already ${by < 0 ? "first" : "last"}.`);
  }

  /** Alt+↑ or Alt+↓ on a line's control: true when it handled the key. */
  function keyDown(
    event: KeyboardEvent<HTMLElement>,
    group: ReorderGroup,
    index: number
  ): boolean {
    const by = reorderStep(event);
    if (!by) return false;
    event.preventDefault();
    step(group, index, by, event.currentTarget);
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
    const area = visibleArea(origin.closest("[data-reorder-list]"));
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
    // How far into the scrolling band at the top (negative) or bottom (positive) of the visible page the pointer is.
    const edge = () =>
      pointer.y < area.top + EDGE
        ? Math.max(pointer.y - area.top - EDGE, -EDGE)
        : pointer.y > area.bottom - EDGE
          ? Math.min(pointer.y - area.bottom + EDGE, EDGE)
          : 0;
    // The line under the pointer, and which half of it. Between two lines of the group, and in a scrolling band (over
    // the header or the tab bar too), the last target stays.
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
        !edge() &&
        under?.closest<HTMLElement>("[data-reorder-list]")?.dataset
          .reorderList !== group.key
      )
        show(null);
    };
    const scroll = () => {
      frame = 0;
      const by = edge();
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
    step,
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

/** -1 for Alt+↑, 1 for Alt+↓, else 0. */
function reorderStep(event: KeyboardEvent<HTMLElement>): -1 | 0 | 1 {
  if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey)
    return 0;
  return event.key === "ArrowUp" ? -1 : event.key === "ArrowDown" ? 1 : 0;
}

/**
 * Move earlier and Move later for the line `id` in its group, in the copy sheet: the drag's one-tap equivalent (#880),
 * each showing its key. Each moves the line one place as Alt+↑ and Alt+↓ do, said in the sheet's own live region (the
 * page behind it is inert). A button is off at its edge of the group, and focus then goes to the other one; both are
 * off while `disabled` (a line on its way off the Deck List, whose move the save would drop). The key shows only where
 * there is a keyboard to press it on, not on a phone or touch screen. Nothing shows for a line alone in its group.
 */
export function MoveButtons({
  reorder,
  group,
  id,
  disabled = false,
}: {
  reorder: LineReorder;
  group: ReorderGroup;
  id: string;
  disabled?: boolean;
}) {
  const earlier = useRef<HTMLButtonElement>(null);
  const later = useRef<HTMLButtonElement>(null);
  const index = group.lines.findIndex((line) => line.id === id);
  if (index < 0 || group.lines.length < 2) return null;
  const last = group.lines.length - 1;
  const press = (by: -1 | 1) => {
    const to = index + by;
    if (to < 0 || to > last) return;
    // At the edge the pressed button turns off: focus goes to the other one.
    const control = (
      to === 0 ? later : to === last ? earlier : by < 0 ? earlier : later
    ).current;
    reorder.step(group, index, by, control ?? undefined);
  };
  const keyDown = (event: KeyboardEvent<HTMLElement>) => {
    const by = reorderStep(event);
    if (!by) return;
    event.preventDefault();
    press(by);
  };
  return (
    <div className="flex flex-col gap-1">
      <div className="flex flex-wrap gap-2">
        {(
          [
            [-1, "Move earlier", "↑", "Alt+ArrowUp", earlier, index === 0],
            [1, "Move later", "↓", "Alt+ArrowDown", later, index === last],
          ] as const
        ).map(([by, label, arrow, keys, ref, edge]) => (
          <Button
            key={label}
            ref={ref}
            disabled={disabled || edge}
            aria-keyshortcuts={keys}
            onClick={() => press(by)}
            onKeyDown={keyDown}
          >
            {label}
            <kbd
              aria-hidden="true"
              className="font-sans text-meta text-text-muted phone:hidden [@media(hover:none)]:hidden"
            >
              Alt {arrow}
            </kbd>
          </Button>
        ))}
      </div>
      {reorder.announcer}
    </div>
  );
}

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
 * focus, and always on a touch screen. Pointer only: the keyboard moves the focused row with Alt+↑ and Alt+↓, and the
 * copy sheet has Move earlier and Move later. On a desktop it reaches 6 px past each side of its 14 px column; on a
 * touch screen the row's column is wide enough for a finger (`GRIP_ROW_CLASS`). */
export const GRIP_CLASS =
  "relative z-1 col-start-1 row-start-1 -mx-1.5 flex cursor-grab touch-none select-none items-center justify-center self-stretch text-caption leading-none text-text-subtle opacity-0 group-hover/line:opacity-100 group-focus-within/line:opacity-100 phone:mx-0 phone:opacity-100 [@media(hover:none)]:mx-0 [@media(hover:none)]:opacity-100";

/** A row with a grip, on a phone or a touch screen: its leading column is 46 px, a finger's width. */
export const GRIP_ROW_CLASS =
  " phone:grid-cols-[2.875rem_minmax(0,1fr)_auto] [@media(hover:none)]:grid-cols-[2.875rem_minmax(0,1fr)_auto]";
