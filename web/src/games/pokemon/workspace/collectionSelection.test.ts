import { expect, test } from "vitest";
import {
  addSpans,
  selectedGroups,
  summarizeSelection,
} from "../../../workspace/selectionModel";
import type { CollectionHoldingView } from "../collection_generated";
import {
  appendBorrowed,
  appendHoldings,
  type GalleryHolding,
} from "./collectionModel";
import { selectedBorrowed } from "./collectionSelection";

const row: CollectionHoldingView = {
  edition_id: "edition",
  location_id: "box",
  location_name: "Box",
  location_path: "Shelf / Box",
  quantity: "2",
  version: 4,
  printing_id: "printing",
  printing_name: "Iono",
  set_id: "sv02",
  set_name: "Paldea Evolved",
  set_code: "PAL",
  collector_number: "185",
  descriptor: {},
  image_url: null,
  category: "Trainer",
  elemental_types: [],
  trainer_type: "supporter",
};
function mixedRows(): GalleryHolding[] {
  const owned = appendHoldings([], 0, [row]);
  return appendBorrowed(owned.holdings, owned.loadedCopies, [
    { ...row, loan_id: "loan", lender: "Misty" },
  ]).holdings;
}
test("selection separates owned manifest items from borrowed rows", () => {
  const selected = addSpans(new Map(), mixedRows(), [[0, 3]]);
  expect(selectedGroups(selected)).toEqual([
    {
      source_id: "box",
      edition_id: "edition",
      quantity: "2",
      expected_version: 4,
    },
  ]);
  expect(selectedBorrowed(selected)).toEqual([
    {
      loan_id: "loan",
      edition_id: "edition",
      from_location_id: "box",
      quantity: "2",
    },
  ]);
  expect(summarizeSelection(selected)).toEqual({
    copies: 4,
    borrowed: 2,
    editions: 1,
    locations: 1,
  });
});
