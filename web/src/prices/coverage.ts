import type { DeckCostFigures } from "./useDeckCost";

/** How many copies of a figure have no price: "0" when every copy has one. */
export const unpricedCopies = (
  figure: Pick<DeckCostFigures, "total_copies" | "priced_copies">
): string =>
  (
    BigInt(figure.total_copies ?? "0") - BigInt(figure.priced_copies ?? "0")
  ).toString();

/** "1 card without a price", "3 cards without a price". */
export const withoutPrice = (copies: string) =>
  `${copies} card${copies === "1" ? "" : "s"} without a price`;
