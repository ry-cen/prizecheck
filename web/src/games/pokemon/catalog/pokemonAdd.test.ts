import { beforeEach, expect, test, vi } from "vitest";
import type { AddCommand } from "../../../catalog/cardActions";
import { HoldingError } from "../../../holdings_generated";
import { batchAddHoldings } from "../holdings_generated";
import { addCards, addToCollection } from "./pokemonAdd";
vi.mock("../holdings_generated", async (orig) => ({
  ...(await orig<typeof import("../holdings_generated")>()),
  batchAddHoldings: vi.fn(),
}));
const send = vi.mocked(batchAddHoldings);
const response = {
  location_id: "box",
  edition_count: 2,
  copy_count: "3",
  owner_revision: 1,
  undo_id: "undo",
};
const pending = (): { current: AddCommand | null } => ({ current: null });
beforeEach(() => send.mockReset());

test("addCards sends the command's key and its items in order, and reads the counts out of the answer", async () => {
  send.mockResolvedValueOnce(response);
  const items = [
    { editionId: "one", quantity: 2 },
    { editionId: "two", quantity: 1 },
  ];
  let key = "";
  const outcome = await addCards("box", "Box", items, pending(), (_, sent) => {
    key = sent.key;
  });
  expect(key).not.toBe("");
  expect(send.mock.calls).toEqual([
    [
      {
        location_id: "box",
        idempotency_key: key,
        items: [
          { edition_id: "one", quantity: "2" },
          { edition_id: "two", quantity: "1" },
        ],
      },
    ],
  ]);
  expect(outcome).toEqual({
    ok: true,
    locationId: "box",
    path: "Box",
    items,
    settledEarlier: false,
    copies: 3,
    editions: 2,
    ownerRevision: 1,
    undoId: "undo",
  });
});

test("addToCollection sends one Card Edition as a batch of one", async () => {
  send.mockResolvedValueOnce(response);
  await addToCollection("box", "Box", "one", 4, pending());
  expect(send.mock.calls[0][0].items).toEqual([
    { edition_id: "one", quantity: "4" },
  ]);
});

test("a refusal names its code and Card Edition; a lost answer names neither and keeps the command", async () => {
  send.mockRejectedValueOnce(
    new HoldingError(422, "EDITION_UNAVAILABLE", "one")
  );
  const refused = pending();
  expect(await addToCollection("box", "Box", "one", 1, refused)).toEqual({
    ok: false,
    code: "EDITION_UNAVAILABLE",
    editionId: "one",
    retry: false,
  });
  expect(refused.current).toBe(null);
  send.mockRejectedValueOnce(new TypeError("fetch"));
  const lost = pending();
  expect(await addToCollection("box", "Box", "one", 1, lost)).toEqual({
    ok: false,
    code: "",
    editionId: null,
    retry: true,
  });
  expect(lost.current?.items).toEqual([{ editionId: "one", quantity: 1 }]);
});
