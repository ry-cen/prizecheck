import { expect, test } from "vitest";
import {
  addSpans,
  dropBorrowedSelection,
  followMoved,
  reconcileSelection,
  type SelectableHolding,
} from "./selectionModel";

const holding = { location_id: "box", edition_id: "edition", version: 4 };
const mixedRows: SelectableHolding[] = [
  { key: "box:edition", copies: 2, start: 0, holding, borrowed: null },
  {
    key: "borrowed:loan:box:edition",
    copies: 2,
    start: 2,
    holding,
    borrowed: { loanId: "loan" },
  },
];
test("dropping borrowed selection preserves owned entries and leaves empty or owned-only selections unchanged", () => {
  const selected = addSpans(new Map(), mixedRows, [[0, 3]]);
  const owned = dropBorrowedSelection(selected);
  expect([...owned.keys()]).toEqual(["box:edition"]);
  expect(owned.get("box:edition")).toBe(selected.get("box:edition"));
  expect(dropBorrowedSelection(owned)).toBe(owned);
  const empty = new Map();
  expect(dropBorrowedSelection(empty)).toBe(empty);
});

const pileOf = (location: string, copies: number): SelectableHolding => ({
  key: `${location}:edition`,
  copies,
  start: 0,
  holding: { location_id: location, edition_id: "edition", version: 1 },
  borrowed: null,
});
const listing = (...holdings: SelectableHolding[]) =>
  new Map(holdings.map((row) => [row.key, row]));
const picks = (selection: ReturnType<typeof addSpans>) =>
  Object.fromEntries([...selection].map(([key, { runs }]) => [key, runs]));
/** Copies `from` to `to` of `box`, picked before a Move to `tin`, once the listing after it is read. */
const after = (
  [from, to]: [number, number],
  copies: number,
  move: { sent: number; left: number; arrived: number },
  ...rows: SelectableHolding[]
) => {
  const picked = addSpans(new Map(), [pileOf("box", copies)], [[from, to]]);
  const byKey = listing(...rows);
  const moved = new Map([["box:edition", { ...move, to: "tin:edition" }]]);
  return picks(reconcileSelection(followMoved(picked, moved, byKey), byKey));
};

test("copies picked on the listing before a Move are picked where the Move brought them", () => {
  // The whole Holding moved, onto two copies already there.
  const whole = { sent: 1, left: 0, arrived: 1 };
  expect(after([0, 0], 1, whole, pileOf("tin", 3))).toEqual({
    "tin:edition": [[2, 3]],
  });
  // One of three moved: a copy the Holding still has stays, and the one past its end is the moved one.
  const one = { sent: 1, left: 2, arrived: 1 };
  const parted = [pileOf("box", 2), pileOf("tin", 1)];
  expect(after([0, 0], 3, one, ...parted)).toEqual({ "box:edition": [[0, 1]] });
  expect(after([0, 2], 3, one, ...parted)).toEqual({
    "box:edition": [[0, 2]],
    "tin:edition": [[0, 1]],
  });
});

test("copies picked before a Move are dropped when it did not send them or they have gone since", () => {
  // The Holding still has the picked copy, past the tiles loaded.
  const one = { sent: 1, left: 4, arrived: 1 };
  expect(after([0, 0], 1, one, pileOf("tin", 2))).toEqual({});
  // Two of three went elsewhere, while others joined the one sent.
  expect(
    after([0, 2], 3, { sent: 1, left: 2, arrived: 3 }, pileOf("tin", 3))
  ).toEqual({ "tin:edition": [[2, 3]] });
  // The moved copy was removed elsewhere, so the copies there are the ones from before.
  const removed = { sent: 1, left: 0, arrived: 0 };
  expect(after([0, 0], 1, removed, pileOf("tin", 2))).toEqual({});
  expect(after([0, 0], 1, removed)).toEqual({});
  // The Move was undone.
  expect(after([0, 0], 1, removed, pileOf("box", 1))).toEqual({
    "box:edition": [[0, 1]],
  });
});

test("copies moved out of two Holdings to one are each picked once", () => {
  const rows = [pileOf("box", 1), { ...pileOf("bag", 2), start: 1 }];
  const picked = addSpans(new Map(), rows, [[0, 2]]);
  const byKey = listing(pileOf("tin", 4));
  const to = { left: 0, to: "tin:edition", arrived: 3 };
  const moved = new Map([
    ["box:edition", { ...to, sent: 1 }],
    ["bag:edition", { ...to, sent: 2 }],
  ]);
  expect(
    picks(reconcileSelection(followMoved(picked, moved, byKey), byKey))
  ).toEqual({ "tin:edition": [[1, 4]] });
});
