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
  ).toEqual({ moving: 2, alreadyThere: 3 });
});
