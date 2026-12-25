import { expect, test } from "vitest";
import { movePreview } from "./movePreview";

test("Move preview includes stayed borrowed copies", () => {
  expect(
    movePreview(
      [
        {
          source_id: "other",
          edition_id: "edition",
          quantity: "2",
          expected_version: 1,
        },
      ],
      "box",
      [{ from_location_id: "box", quantity: "3" }]
    )
  ).toEqual({ moving: 2n, alreadyThere: 3n });
});

test("Move preview adds copies above 2^53 exactly", () => {
  const group = (source_id: string, quantity: string) => ({
    source_id,
    edition_id: "edition",
    quantity,
    expected_version: 1,
  });
  expect(
    movePreview(
      [group("deck", "9007199254740993"), group("other", "2")],
      "box",
      [{ from_location_id: "box", quantity: "9007199254740993" }]
    )
  ).toEqual({ moving: 9007199254740995n, alreadyThere: 9007199254740993n });
});
