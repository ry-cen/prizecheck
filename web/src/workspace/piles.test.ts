import { expect, test } from "vitest";
import { pilePressed, pileSpans, pileTile } from "./piles";
import type { SelectableHolding } from "./selectionModel";

const listing = (...quantities: number[]): SelectableHolding[] => {
  let start = 0;
  return quantities.map((copies, index) => {
    const entry = {
      key: `box:${index}`,
      copies,
      start,
      holding: { location_id: "box", edition_id: `${index}`, version: 1 },
      borrowed: null,
    };
    start += copies;
    return entry;
  });
};

test("a marquee over piles covers every copy in each pile it touches, and nothing past the loaded ones", () => {
  const holdings = listing(4, 1, 3000, 2);
  // Pile 1 alone, then piles 2 and 3 with two placeholders after them.
  expect(
    pileSpans(holdings, [
      [1, 1],
      [2, 5],
    ])
  ).toEqual([
    [4, 4],
    [5, 3006],
  ]);
  expect(pileSpans(holdings, [[4, 6]])).toEqual([]);
  expect(pileSpans([], [[0, 3]])).toEqual([]);
});

test("a pile's tile stands for all of its Holding's copies", () => {
  const [, second] = listing(4, 3);
  expect(pileTile(second)).toEqual({
    holding: second,
    ordinal: 0,
    index: 4,
    copies: 3,
  });
});

test("a pile is pressed when all of its copies are selected, mixed when some are", () => {
  expect([0, 1, 3, 4].map((picked) => pilePressed(picked, 4))).toEqual([
    false,
    "mixed",
    "mixed",
    true,
  ]);
  expect(pilePressed(1, 1)).toBe(true);
});
