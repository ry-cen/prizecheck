import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { CollectionChanging } from "../../../workspace/sortLocation";
import type { CollectionHoldingView } from "../inventory_generated";
import { connectedSorter } from "./sorting";

type Call = { method: string; url: URL; body?: unknown };
type Reply = { status?: number; body?: unknown } | "network";
let calls: Call[];
let route: (call: Call) => Reply;
beforeEach(() => {
  calls = [];
  vi.stubGlobal(
    "fetch",
    async (url: string, init: { method: string; body?: string }) => {
      const call: Call = {
        method: init.method,
        url: new URL(url, "http://x"),
        ...(init.body ? { body: JSON.parse(init.body) } : {}),
      };
      calls.push(call);
      const reply = route(call);
      if (reply === "network") throw new TypeError("Failed to fetch");
      return new Response(JSON.stringify(reply.body ?? {}), {
        status: reply.status ?? 200,
      });
    }
  );
});
afterEach(() => vi.unstubAllGlobals());

const BOX = "00000000-0000-4000-8000-000000000001";
const holding = (name: string, quantity = "1"): CollectionHoldingView => ({
  edition_id: name,
  quantity,
  version: 3,
  printing_id: `printing-${name}`,
  printing_name: name,
  set_id: "origins",
  set_name: "Origins",
  set_code: "OGN",
  collector_number: "1",
  descriptor: { finish: "foil" },
  image_url: null,
  location_id: BOX,
  location_name: "Box",
  location_path: "Box",
});
const listed = (
  holdings: CollectionHoldingView[],
  owner_revision = 7,
  next_cursor: string | null = null
) => ({
  body: {
    snapshot: "1.1.1",
    holdings,
    owner_revision,
    catalog_revision: 1,
    next_cursor,
    totals: null,
  },
});
const asked = ({ url }: Call) => url.searchParams;
const sorter = () => connectedSorter("owner-a");

it("reads every page of the Location, with the first Pile each card's types reach", async () => {
  const typed: Record<string, string[]> = {
    // A Champion Unit is listed under Unit, and "both" under each of its types.
    Unit: ["champion", "both"],
    Gear: ["both"],
  };
  const huge = "9223372036854775807";
  route = (call) => {
    const type = asked(call).get("type");
    if (type) return listed((typed[type] ?? []).map((name) => holding(name)));
    return asked(call).get("cursor")
      ? listed([holding("champion", huge), holding("blank")])
      : listed([holding("both", "2")], 7, "page-2");
  };
  const { revision, cards } = await sorter().read(BOX);
  expect(revision).toBe(7);
  expect(
    cards.map(({ editionId, version, copies, facts }) => [
      editionId,
      version,
      copies,
      facts.type,
    ])
  ).toEqual([
    ["both", 3, 2n, "Unit"],
    ["champion", 3, 9223372036854775807n, "Unit"],
    ["blank", 3, 1n, null],
  ]);
  expect(calls.every((call) => asked(call).get("location_id") === BOX)).toBe(
    true
  );
});

it("starts again when a type is read at another revision than the Location", async () => {
  let changed = false;
  route = (call) => {
    if (asked(call).get("type") !== "Rune")
      return listed([holding("a")], changed ? 8 : 7);
    changed = true;
    return listed([], 8);
  };
  expect((await sorter().read(BOX)).revision).toBe(8);
});

it("starts again when the Collection changed between two pages", async () => {
  let refused = false;
  route = (call) => {
    if (asked(call).get("type")) return listed([]);
    if (!asked(call).get("cursor")) return listed([holding("a")], 7, "page-2");
    if (refused) return listed([holding("b")]);
    refused = true;
    return { status: 409, body: { detail: { code: "INVENTORY_CHANGED" } } };
  };
  const { cards } = await sorter().read(BOX);
  expect(cards.map((card) => card.editionId)).toEqual(["a", "b"]);
});

it("gives up when the Collection never holds still, and at once on any other failure", async () => {
  let revision = 1;
  route = () => listed([], revision++);
  await expect(sorter().read(BOX)).rejects.toBeInstanceOf(CollectionChanging);

  calls = [];
  route = () => ({ status: 500 });
  await expect(sorter().read(BOX)).rejects.not.toBeInstanceOf(
    CollectionChanging
  );
  expect(calls.filter((call) => !asked(call).get("type"))).toHaveLength(1);
});

it("sends one sort under the dialog's key and answers with its Undo", async () => {
  const items = [
    {
      edition_id: "a",
      expected_version: 3,
      quantity: "9223372036854775807",
      destination_id: "binder",
    },
  ];
  route = ({ url }) =>
    url.pathname.endsWith("/moves/sort")
      ? {
          body: {
            undo_id: "undo-1",
            owner_revision: 8,
            copy_count: "9223372036854775807",
            holdings: [],
          },
        }
      : {
          body: [
            {
              id: "undo-1",
              action: "sort",
              source_id: null,
              destination_id: null,
              source_count: 1,
              expires_at: "2026-12-25T00:00:00Z",
            },
          ],
        };
  const key = "11111111-1111-4111-8111-111111111111";
  const result = await sorter().sort(BOX, items, key);
  expect(calls[0]).toMatchObject({
    method: "POST",
    body: { source_id: BOX, items, idempotency_key: key },
  });
  expect(calls[0].url.pathname).toBe("/api/riftbound/moves/sort");
  expect(result).toMatchObject({
    ownerRevision: 8,
    copies: "9223372036854775807",
    undo: { id: "undo-1" },
  });
});

it("tells a refusal, which changed nothing, from an answer that never came", async () => {
  const refusal = async () => {
    try {
      await sorter().sort(BOX, [], "key");
    } catch (cause) {
      return sorter().refusalCode(cause);
    }
    return "sorted";
  };
  route = () => ({ status: 409, body: { detail: { code: "STALE_HOLDING" } } });
  expect(await refusal()).toBe("STALE_HOLDING");
  route = () => ({ status: 500, body: { detail: { code: "STALE_HOLDING" } } });
  expect(await refusal()).toBeNull();
  route = () => "network";
  expect(await refusal()).toBeNull();
});

it("remembers the setup apart from Pokémon's and from other collectors'", () => {
  const key = sorter().rememberedKey;
  expect(key).toContain("riftbound");
  expect(connectedSorter("owner-b").rememberedKey).not.toBe(key);
});
