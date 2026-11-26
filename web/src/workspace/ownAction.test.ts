import { expect, test } from "vitest";
import { readOwnAction, settleOwnAction, type OwnAction } from "./ownAction";
import type { Committed } from "./useInventoryActions";

// The desktop link names this card; the collector's own Move or Removal took its selected copies, or tried to.
const ownedCard = {
  status: "pending",
  key: "binder:e1",
  entry: { locationId: "binder", editionId: "e1", loanId: null },
} as const;
const borrowedCard = {
  status: "pending",
  key: "binder:e2",
  entry: { locationId: "binder", editionId: "e2", loanId: "loan" },
} as const;
const ownedStage = (revision: number): Committed["owned"] => ({
  items: [
    {
      source_id: "binder",
      edition_id: "e1",
      quantity: "1",
      expected_version: 3,
    },
  ],
  revision,
});
const borrowedStage = (revision: number): Committed["borrowed"] => ({
  items: [
    {
      loan_id: "loan",
      edition_id: "e2",
      from_location_id: "binder",
      quantity: "1",
    },
  ],
  revision,
});

/** The listing reads that land, in order, each with the linked card missing; what each one does with it. */
function missingAt(own: OwnAction | null, ...revisions: number[]) {
  const seen: string[] = [];
  for (const revision of revisions) {
    const read = readOwnAction(own, revision);
    seen.push(read.missing);
    own = read.next;
  }
  return { seen, own };
}

test("a Move refused because another tab removed the card shows the notice", () => {
  // Confirm, then the failure's own reload lands before the outcome reaches Collection: it waits.
  expect(readOwnAction(ownedCard, 5)).toEqual({
    next: ownedCard,
    missing: "defer",
  });
  const settled = settleOwnAction(ownedCard, {});
  expect(settled).toBeNull();
  expect(missingAt(settled, 5).seen).toEqual(["notice"]);
});

test("an unrelated listing read while a successful Move is out neither shows the notice nor spends the marker", () => {
  // Another tab's change lands first, then the Move commits at revision 7 and its own reload follows.
  let own: OwnAction | null = ownedCard;
  const early = readOwnAction(own, 6);
  expect(early.missing).toBe("defer");
  own = settleOwnAction(early.next as typeof ownedCard, {
    owned: ownedStage(7),
  });
  expect(own).toEqual({ status: "armed", key: "binder:e1", revision: 7 });
  // A slower read from before the commit still shows the notice for a card gone then; the Move's own read is silent.
  expect(readOwnAction(own, 6).next).toBe(own);
  expect(missingAt(own, 7)).toEqual({ seen: ["silent"], own: null });
});

test("a partial Move whose committed borrowed stage took the linked card stays silent", () => {
  const own = settleOwnAction(borrowedCard, { borrowed: borrowedStage(8) });
  expect(missingAt(own, 8).seen).toEqual(["silent"]);
});

test("a partial Move whose committed stage left the linked card alone shows the notice", () => {
  // The owned card's stage was refused; only another card's borrowed copies moved.
  expect(settleOwnAction(ownedCard, { borrowed: borrowedStage(8) })).toBeNull();
  expect(settleOwnAction(borrowedCard, { owned: ownedStage(8) })).toBeNull();
});

test("a Removal that committed is silent and a refused one shows the notice", () => {
  const removed = settleOwnAction(ownedCard, { owned: ownedStage(3) });
  expect(missingAt(removed, 2, 3).seen).toEqual(["notice", "silent"]);
  expect(missingAt(settleOwnAction(ownedCard, {}), 3).seen).toEqual(["notice"]);
});

test("the marker is spent by the first listing that reflects the action, even when the card survived it", () => {
  const own = settleOwnAction(ownedCard, { owned: ownedStage(4) });
  // The card was still there at 4 (copies stayed); a later removal elsewhere at 5 is not the collector's.
  const kept = readOwnAction(own, 4);
  expect(kept.next).toBeNull();
  expect(readOwnAction(kept.next, 5).missing).toBe("notice");
});
