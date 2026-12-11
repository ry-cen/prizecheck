import { expect, test } from "vitest";
import {
  addSpans,
  dropBorrowedSelection,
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
