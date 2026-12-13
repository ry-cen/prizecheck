/**
 * Where a Deck List line's −1 and +1 sit: in a row's last column, or over the first card of a tile or pile.
 *
 * Both show the pair while the line (the `group/line` around it) is hovered or holds focus; opacity keeps the pair in
 * keyboard order after the line's controls, and focus-within reveals it before a Tab reaches it. Without hover (a phone
 * or a touch screen) a row shows the pair at full tap size, beside the row's Edition; over a card it would cover the
 * art, so there it stays hidden and the copy sheet's −1 and +1 serve instead.
 */
export type LineStepsPlace = "row" | "over";

const REVEAL =
  "pointer-events-none flex gap-1 opacity-0 group-hover/line:pointer-events-auto group-hover/line:opacity-100 group-focus-within/line:pointer-events-auto group-focus-within/line:opacity-100";

const UNHOVERED: Record<LineStepsPlace, string> = {
  row: "phone:pointer-events-auto phone:opacity-100 [@media(hover:none)]:pointer-events-auto [@media(hover:none)]:opacity-100",
  over: "phone:hidden [@media(hover:none)]:hidden",
};

/** The pair's own classes; the caller adds where it is placed. */
export function lineStepsClass(place: LineStepsPlace): string {
  return `${REVEAL} ${UNHOVERED[place]}`;
}

/** One −1 or +1: 26 px on a desktop, a 44 px tap target in a row without hover. */
export function lineStepClass(place: LineStepsPlace): string {
  return `m-0 inline-flex size-quick cursor-pointer items-center justify-center rounded-control border border-border-strong bg-surface-raised p-0 text-text hover:border-control-outline hover:bg-surface-selected${
    place === "row" ? " phone:size-tap [@media(hover:none)]:size-tap" : ""
  }`;
}
