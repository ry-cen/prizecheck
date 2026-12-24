import type { TileRef } from "./galleryModel";
import type { IndexSpans, SelectableHolding } from "./selectionModel";

/** The Collection's Piles layout (#999) draws each listed Holding once, so a display index there is the Holding's
 * position in the listing. The selection still counts copies: a pile's tile stands for all of its Holding's. */
export const pileTile = <H extends SelectableHolding>(
  holding: H
): TileRef<H> => ({
  holding,
  ordinal: 0,
  index: holding.start,
  copies: holding.copies,
});

/** Spans of piles as the spans of the copies in them. Piles past the loaded ones are ignored. */
export function pileSpans(
  holdings: readonly SelectableHolding[],
  spans: IndexSpans
): IndexSpans {
  return spans.flatMap(([a, b]) => {
    const first = holdings[Math.max(0, a)];
    const last = holdings[Math.min(holdings.length - 1, b)];
    return first && last
      ? [[first.start, last.start + last.copies - 1] as const]
      : [];
  });
}

/** How a pile shows as pressed: all of its copies selected, some of them, or none. */
export const pilePressed = (picked: number, copies: number) =>
  picked > 0 && picked < copies ? "mixed" : picked > 0;
