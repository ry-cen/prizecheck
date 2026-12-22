import { expect, it } from "vitest";
import { FOLLOWED, REFUSED } from "../../../auth/tests/support/next-cases";
import { safeNext } from "./nextPath";

it("follows a path inside PrizeCheck", () => {
  for (const [next, lands] of FOLLOWED)
    expect(safeNext(next), next).toBe(lands);
});

it("sends anything else to Collection", () => {
  for (const next of REFUSED) expect(safeNext(next), next).toBe("/collection");
});
