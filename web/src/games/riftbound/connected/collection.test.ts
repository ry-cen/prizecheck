import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  connectedCollectionReader,
  connectedCollectionWriter,
  MAX_SEARCH,
  STAGE_ITEMS,
  UnreadableAnswer,
} from "./collection";
import {
  CollectionError,
  emptyCollectionQuery,
  type CollectionQuery,
} from "../collection";
import { ListingChanged } from "../listing";
import { quantity, type Quantity } from "../quantity";
import type { CollectionHoldingView, MoveItem } from "../inventory_generated";

type Call = { method: string; path: string; body?: unknown };
type Reply = { status: number; body?: unknown } | "network";
let calls: Call[];
let route: (call: Call) => Reply;
beforeEach(() => {
  calls = [];
  vi.stubGlobal(
    "fetch",
    async (url: string, init: { method: string; body?: string }) => {
      const call: Call = {
        method: init.method,
        path: url,
        ...(init.body ? { body: JSON.parse(init.body) } : {}),
      };
      calls.push(call);
      const reply = route(call);
      if (reply === "network") throw new TypeError("Failed to fetch");
      return new Response(
        reply.status === 204 ? null : JSON.stringify(reply.body ?? {}),
        { status: reply.status }
      );
    }
  );
});
afterEach(() => vi.unstubAllGlobals());
const signal = () => new AbortController().signal;
const options = (idempotencyKey = crypto.randomUUID()) => ({
  signal: signal(),
  idempotencyKey,
});
const UNSORTED = "00000000-0000-4000-8000-000000000001";
const BINDER = "00000000-0000-4000-8000-000000000002";
const holding = (
  name: string,
  count: string,
  location = UNSORTED
): CollectionHoldingView => ({
  edition_id: `edition-${name}`,
  quantity: count,
  version: 3,
  printing_id: `printing-${name}`,
  printing_name: name,
  set_id: "syn01",
  set_name: "Synthetic Set 900",
  set_code: "",
  collector_number: "001/100",
  descriptor: { finish: "foil" },
  image_url: `/api/riftbound/art/printing-${name}/small`,
  location_id: location,
  location_name: "Unsorted",
  location_path: "Unsorted",
});
const page = (
  holdings: CollectionHoldingView[],
  next: string | null,
  totals: { holdings: number; editions: number; copies: string } | null
) => ({
  snapshot: "1.1.1",
  holdings,
  owner_revision: 1,
  catalog_revision: 1,
  next_cursor: next,
  totals,
});
const query = (path: string) => new URL(path, "http://x").searchParams;

describe("connected Collection reads", () => {
  it("in Piles reads Holdings until there are 24 to a step, and goes on from the ones read ahead", async () => {
    const names = Array.from({ length: 40 }, (_, index) => `Card ${index}`);
    route = ({ path }) => {
      const from = Number(query(path).get("cursor") ?? 0);
      const rows = names
        .slice(from, from + 20)
        .map((name) => holding(name, "30"));
      const next = from + 20 < names.length ? String(from + 20) : null;
      return {
        status: 200,
        body: page(
          rows,
          next,
          from ? null : { holdings: 40, editions: 40, copies: "1200" }
        ),
      };
    };
    const reader = connectedCollectionReader("owner-a");
    const piles = { ...emptyCollectionQuery, layout: "piles" as const };
    const first = await reader.list(piles, signal());
    expect(calls).toHaveLength(2);
    expect(first.totals).toEqual({ copies: "1200", editions: 40 });
    expect(first.rows.map((row) => row.edition.name)).toEqual(
      names.slice(0, 24)
    );
    expect(first.rows[0].copies).toEqual({ first: 0, count: 30 });
    const second = await reader.list(piles, signal(), first.next!);
    expect(second.rows.map((row) => row.edition.name)).toEqual(names.slice(24));
    expect(second.next).toBeNull();
    expect(calls).toHaveLength(2);
    // The same listing in Spread is copies, 24 to a step.
    const copies = await reader.list(emptyCollectionQuery, signal());
    expect(copies.rows.map((row) => row.copies)).toEqual([
      { first: 0, count: 24 },
    ]);
  });
  it("reads Holdings only until they cover the step, exactly above 2^53, and shows each card's picture", async () => {
    const big = "9007199254740993";
    route = ({ path }) => {
      const cursor = query(path).get("cursor");
      if (!cursor)
        return {
          status: 200,
          body: page([holding("Dragon", "30")], "c1", {
            holdings: 3,
            editions: 3,
            copies: "9007199254741033",
          }),
        };
      if (cursor === "c1")
        return {
          status: 200,
          body: page([holding("Knight", big)], "c2", null),
        };
      return { status: 200, body: page([holding("Unit", "10")], null, null) };
    };
    const reader = connectedCollectionReader("owner-a");
    const sorted = { ...emptyCollectionQuery, sort: "quantity-desc" as const };
    const first = await reader.list(sorted, signal());
    expect(calls.map((c) => query(c.path).get("cursor"))).toEqual([null]);
    expect(first.totals).toEqual({ copies: "9007199254741033", editions: 3 });
    expect(first.collectionEmpty).toBe(false);
    expect(first.ownerRevision).toBe(1);
    expect(first.rows).toHaveLength(1);
    expect(first.rows[0].copies).toEqual({ first: 0, count: 24 });
    expect(first.rows[0].edition).toMatchObject({
      name: "Dragon",
      finish: "Foil",
      art: "/api/riftbound/art/printing-Dragon/small",
    });
    const second = await reader.list(sorted, signal(), first.next!);
    // Only the Holdings not read yet are asked for.
    expect(calls.map((c) => query(c.path).get("cursor"))).toEqual([null, "c1"]);
    // The API orders the Holdings; every read of the listing asks for the same order.
    expect(calls.map((c) => query(c.path).get("sort"))).toEqual([
      "quantity-desc",
      "quantity-desc",
    ]);
    expect(
      second.rows.map((r) => [r.edition.name, r.quantity, r.copies])
    ).toEqual([
      ["Dragon", "30", { first: 24, count: 6 }],
      ["Knight", big, { first: 0, count: 18 }],
    ]);
    expect([second.totals, second.ownerRevision]).toEqual([first.totals, 1]);
    // A pile of any size goes on step by step from what is already here.
    const third = await reader.list(sorted, signal(), second.next!);
    expect(third.rows.map((r) => r.copies)).toEqual([{ first: 18, count: 24 }]);
    expect(calls).toHaveLength(2);
    // The same step can be read again, as Retry does.
    expect(await reader.list(sorted, signal(), first.next!)).toEqual(second);
  });

  it.each([
    ["INVENTORY_CHANGED", "collection"],
    ["CATALOG_CHANGED", "catalog"],
  ])(
    "says that a later step no longer continues the listing on %s",
    async (code, what) => {
      let changed = false;
      route = ({ path }) =>
        !query(path).get("cursor")
          ? {
              status: 200,
              body: page([holding("Dragon", "24")], "c1", {
                holdings: 2,
                editions: 2,
                copies: "34",
              }),
            }
          : changed
            ? { status: 409, body: { detail: { code } } }
            : { status: 500 };
      const reader = connectedCollectionReader("owner-a");
      const { next } = await reader.list(emptyCollectionQuery, signal());
      const later = () => reader.list(emptyCollectionQuery, signal(), next!);
      // Any other failure is only a failed step.
      await expect(later()).rejects.not.toBeInstanceOf(ListingChanged);
      changed = true;
      await expect(later()).rejects.toMatchObject({
        name: "ListingChanged",
        what,
      });
      // The walk starts over, not this reader.
      expect(calls).toHaveLength(3);
    }
  );

  it("reads the owner revision alone, for the stale banner's checks", async () => {
    route = () => ({ status: 200, body: { owner_revision: 12 } });
    const reader = connectedCollectionReader("owner-a");
    expect(await reader.revision!()).toEqual({ owner_revision: 12 });
    expect(calls.map((c) => c.path)).toEqual([
      "/api/riftbound/collection/revision",
    ]);
  });

  it("starts the listing again when the Collection changes between pages, and gives up after three tries", async () => {
    let refusals = 1;
    route = ({ path }) => {
      if (query(path).get("cursor") && refusals-- > 0)
        return { status: 409, body: { detail: { code: "INVENTORY_CHANGED" } } };
      return query(path).get("cursor")
        ? { status: 200, body: page([holding("Knight", "30")], null, null) }
        : {
            status: 200,
            body: page([holding("Dragon", "1")], "c1", {
              holdings: 2,
              editions: 2,
              copies: "31",
            }),
          };
    };
    const reader = connectedCollectionReader("owner-a");
    const listed = await reader.list(emptyCollectionQuery, signal());
    expect(listed.rows.map((r) => r.edition.name)).toEqual([
      "Dragon",
      "Knight",
    ]);
    expect(calls).toHaveLength(4);
    refusals = 10;
    calls = [];
    await expect(
      reader.list(emptyCollectionQuery, signal())
    ).rejects.toMatchObject({ status: 409, code: "INVENTORY_CHANGED" });
    expect(calls).toHaveLength(6);
  });

  it("sends the Location and search, and tells an empty Collection from an empty filter", async () => {
    let owned = 1;
    route = ({ path }) => {
      const filtered =
        query(path).has("name") || query(path).has("location_id");
      const holdings = filtered ? 0 : owned;
      return {
        status: 200,
        body: page([], null, {
          holdings,
          editions: holdings,
          copies: String(holdings),
        }),
      };
    };
    const reader = connectedCollectionReader("owner-a");
    const filtered = await reader.list(
      { ...emptyCollectionQuery, location: BINDER, search: "  dragon " },
      signal()
    );
    expect(query(calls[0].path).get("location_id")).toBe(BINDER);
    expect(query(calls[0].path).get("name")).toBe("dragon");
    expect(filtered.collectionEmpty).toBe(false);
    owned = 0;
    expect(
      (await reader.list({ ...emptyCollectionQuery, search: "x" }, signal()))
        .collectionEmpty
    ).toBe(true);
    calls = [];
    const long = await reader.list(
      { ...emptyCollectionQuery, search: "x".repeat(MAX_SEARCH + 1) },
      signal()
    );
    expect(long.rows).toEqual([]);
    expect(calls.every((c) => !query(c.path).has("name"))).toBe(true);
  });

  it("sends every filter, a bound of 0 included, and none that is off or that the API would refuse", async () => {
    const listed = async (patch: Partial<CollectionQuery>) => {
      calls = [];
      const { collectionEmpty } = await connectedCollectionReader(
        "owner-a"
      ).list({ ...emptyCollectionQuery, ...patch }, signal());
      return [Object.fromEntries(query(calls[0].path)), collectionEmpty];
    };
    // Nothing matches a filter; the Collection itself has a card.
    route = ({ path }) => {
      const { sort: _, ...filters } = Object.fromEntries(query(path));
      const holdings = Object.keys(filters).length ? 0 : 1;
      return {
        status: 200,
        body: page([], null, { holdings, editions: holdings, copies: "0" }),
      };
    };
    const sort = "name-asc";
    expect(
      await listed({
        set: "syn01",
        type: "Champion Unit",
        domain: "Fury",
        energy: { min: 0, max: 5 },
        power: { min: 1, max: 0 },
      })
    ).toEqual([
      {
        sort,
        set_id: "syn01",
        type: "Champion Unit",
        domain: "Fury",
        energy_min: "0",
        energy_max: "5",
        power_min: "1",
        power_max: "0",
      },
      false,
    ]);
    expect(await listed({ power: { min: null, max: 0 } })).toEqual([
      { sort, power_max: "0" },
      false,
    ]);
    expect(await listed({ type: "x".repeat(81), domain: "\u0000" })).toEqual([
      { sort },
      false,
    ]);
  });

  it("reads the sets of the whole Collection", async () => {
    route = () => ({
      status: 200,
      body: {
        sets: [{ set_id: "syn01", set_name: "Synthetic Set 900" }],
        owner_revision: 1,
      },
    });
    expect(await connectedCollectionReader("owner-a").sets(signal())).toEqual([
      { id: "syn01", name: "Synthetic Set 900" },
    ]);
    expect(calls.map((c) => c.path)).toEqual([
      "/api/riftbound/collection/sets",
    ]);
  });

  it("refuses a quantity that isn't a whole number instead of showing it", async () => {
    route = () => ({
      status: 200,
      body: page([holding("Dragon", "1e3")], null, {
        holdings: 1,
        editions: 1,
        copies: "1000",
      }),
    });
    await expect(
      connectedCollectionReader("owner-a").list(emptyCollectionQuery, signal())
    ).rejects.toBeInstanceOf(UnreadableAnswer);
  });

  it("lists Locations in tree order with exact copy counts", async () => {
    const node = (
      id: string,
      name: string,
      parent: string | null,
      depth: number,
      copies: string
    ) => ({
      id,
      name,
      kind: "storage_leaf",
      parent_id: parent,
      version: 1,
      depth,
      copy_count: copies,
      hidden: false,
    });
    route = () => ({
      status: 200,
      body: {
        owner_revision: 7,
        locations: [
          node("a", "Binders", null, 1, "0"),
          node("u", "Unsorted", null, 1, "9007199254740993"),
          node("b", "Blue", "a", 2, "1"),
        ],
      },
    });
    const { nodes, ownerRevision } =
      await connectedCollectionReader("owner-a").locations(signal());
    expect(ownerRevision).toBe(7);
    expect(nodes.map((n) => [n.name, n.copyCount])).toEqual([
      ["Binders", "0"],
      ["Blue", "1"],
      ["Unsorted", "9007199254740993"],
    ]);
    expect(nodes[0]).not.toHaveProperty("hidden");
  });
});

const item = (n = 0, count: Quantity = quantity(1)) => ({
  editionId: `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`,
  sourceId: UNSORTED,
  quantity: count,
  expectedVersion: 3,
});
const undoEntry = (id: string, action = "move") => ({
  id,
  action,
  source_id: UNSORTED,
  destination_id: BINDER,
  source_count: 1,
  expires_at: "2026-12-03T12:10:00+00:00",
});
const moved = (undo: string | null = "undo-1") => ({
  edition_count: 1,
  copy_count: "1",
  owner_revision: 7,
  source_count: 1,
  already_at_destination_count: "0",
  undo_id: undo,
});

describe("connected Collection writes", () => {
  it("stages a Move in requests the gateway accepts and offers its Undo while it is the newest", async () => {
    let manifests = 0;
    let newest = "undo-1";
    route = ({ method, path }) => {
      if (method === "POST" && path.endsWith("/moves/manifests"))
        return {
          status: 201,
          body: {
            id: `m${++manifests}`,
            source_id: null,
            expires_at: "",
            item_count: 0,
          },
        };
      if (path.endsWith("/items")) return { status: 200, body: {} };
      if (path.endsWith("/commit")) return { status: 200, body: moved() };
      if (path.endsWith("/moves/undo"))
        return { status: 200, body: [undoEntry(newest)] };
      throw new Error(path);
    };
    const writer = connectedCollectionWriter("owner-a");
    const items = Array.from({ length: STAGE_ITEMS * 2 + 1 }, (_, n) =>
      item(n)
    );
    const result = await writer.move(
      { items, destinationId: BINDER },
      options()
    );
    expect(result).toEqual({
      ownerRevision: 7,
      undo: {
        id: "undo-1",
        action: "move",
        sourceId: UNSORTED,
        sourceCount: 1,
        destinationId: BINDER,
        expiresAt: "2026-12-03T12:10:00+00:00",
      },
    });
    const stages = calls.filter((c) => c.path.endsWith("/items"));
    expect(
      stages.map((c) => (c.body as { items: MoveItem[] }).items.length)
    ).toEqual([STAGE_ITEMS, STAGE_ITEMS, 1]);
    expect((stages[0].body as { items: MoveItem[] }).items[0]).toEqual({
      edition_id: items[0].editionId,
      source_id: UNSORTED,
      quantity: "1",
      expected_version: 3,
    });
    newest = "someone-elses";
    expect(
      (await writer.move({ items: [item()], destinationId: BINDER }, options()))
        .undo
    ).toBeUndefined();
  });

  it("keeps the largest staging request under the gateway's 16 KiB", () => {
    const largest = Array.from({ length: STAGE_ITEMS }, () => ({
      edition_id: crypto.randomUUID(),
      source_id: crypto.randomUUID(),
      quantity: String(2n ** 63n - 1n),
      expected_version: Number.MAX_SAFE_INTEGER,
    }));
    expect(
      new TextEncoder().encode(JSON.stringify({ items: largest })).length
    ).toBeLessThanOrEqual(16_384);
  });

  it("commits the same selection again after a lost answer, so the API replays it", async () => {
    let commits = 0;
    let manifests = 0;
    route = ({ method, path }) => {
      if (method === "POST" && path.endsWith("/moves/manifests"))
        return {
          status: 201,
          body: {
            id: `m${++manifests}`,
            source_id: null,
            expires_at: "",
            item_count: 0,
          },
        };
      if (path.endsWith("/items")) return { status: 200, body: {} };
      if (path.endsWith("/remove"))
        return ++commits === 1
          ? "network"
          : { status: 200, body: moved("undo-r") };
      if (path.endsWith("/moves/undo"))
        return { status: 200, body: [undoEntry("undo-r", "remove")] };
      throw new Error(path);
    };
    const writer = connectedCollectionWriter("owner-a");
    const attempt = options();
    await expect(
      writer.remove({ items: [item()] }, attempt)
    ).rejects.toBeInstanceOf(TypeError);
    const result = await writer.remove({ items: [item()] }, attempt);
    expect(result.undo?.action).toBe("remove");
    expect(manifests).toBe(1);
    const removals = calls.filter((c) => c.path.endsWith("/remove"));
    expect(removals.map((c) => c.path)).toEqual([
      "/api/riftbound/moves/manifests/m1/remove",
      "/api/riftbound/moves/manifests/m1/remove",
    ]);
    expect(removals[0].body).toEqual(removals[1].body);
  });

  it("stages again only when the API no longer has the selection", async () => {
    let manifests = 0;
    let commits = 0;
    route = ({ method, path }) => {
      if (method === "POST" && path.endsWith("/moves/manifests"))
        return {
          status: 201,
          body: {
            id: `m${++manifests}`,
            source_id: null,
            expires_at: "",
            item_count: 0,
          },
        };
      if (path.endsWith("/items")) return { status: 200, body: {} };
      if (path.endsWith("/commit")) {
        commits++;
        if (commits === 1) return "network";
        if (commits === 2)
          return {
            status: 404,
            body: { detail: { code: "MOVE_MANIFEST_NOT_FOUND" } },
          };
        return { status: 200, body: moved(null) };
      }
      throw new Error(path);
    };
    const writer = connectedCollectionWriter("owner-a");
    const attempt = options();
    await expect(
      writer.move({ items: [item()], destinationId: BINDER }, attempt)
    ).rejects.toBeInstanceOf(TypeError);
    const result = await writer.move(
      { items: [item()], destinationId: BINDER },
      attempt
    );
    expect(result).toEqual({ ownerRevision: 7, undo: undefined });
    expect(
      calls.filter((c) => c.path.endsWith("/commit")).map((c) => c.path)
    ).toEqual([
      "/api/riftbound/moves/manifests/m1/commit",
      "/api/riftbound/moves/manifests/m1/commit",
      "/api/riftbound/moves/manifests/m2/commit",
    ]);
  });

  it("turns the refusals the Collection names into its errors, and leaves the rest as failures", async () => {
    let refusal: Reply = {
      status: 409,
      body: { detail: { code: "STALE_HOLDING", source_id: UNSORTED } },
    };
    route = ({ method, path }) => {
      if (method === "POST" && path.endsWith("/moves/manifests"))
        return {
          status: 201,
          body: { id: "m1", source_id: null, expires_at: "", item_count: 0 },
        };
      if (path.endsWith("/items")) return { status: 200, body: {} };
      return refusal;
    };
    const writer = connectedCollectionWriter("owner-a");
    await expect(
      writer.move({ items: [item()], destinationId: BINDER }, options())
    ).rejects.toEqual(new CollectionError("STALE_HOLDING"));
    refusal = { status: 409, body: { detail: { code: "LOCATION_NOT_EMPTY" } } };
    await expect(
      writer.editLocation(
        { id: UNSORTED, name: "Inbox", version: 1 },
        options()
      )
    ).rejects.toEqual(new CollectionError("LOCATION_NOT_EMPTY"));
    refusal = { status: 500, body: {} };
    await expect(writer.undo("undo-1", options())).rejects.toMatchObject({
      status: 500,
      code: "RIFTBOUND_INVENTORY_REQUEST_FAILED",
    });
  });

  it("sends a batch Add's Editions in one request, and names the Edition a refused add names", async () => {
    let reply: Reply = {
      status: 422,
      body: { detail: { code: "EDITION_UNAVAILABLE", edition_id: "e2" } },
    };
    route = () => reply;
    const writer = connectedCollectionWriter("owner-a");
    const key = crypto.randomUUID();
    const input = {
      locationId: BINDER,
      items: [
        { editionId: "e1", quantity: quantity(2) },
        { editionId: "e2", quantity: quantity(999) },
      ],
    };
    const refused = await writer.add(input, options(key)).catch((e) => e);
    expect(refused).toBeInstanceOf(CollectionError);
    expect(refused).toMatchObject({
      code: "EDITION_UNAVAILABLE",
      editionId: "e2",
    });
    expect(calls).toEqual([
      {
        method: "POST",
        path: "/api/riftbound/holdings/batch",
        body: {
          location_id: BINDER,
          idempotency_key: key,
          items: [
            { edition_id: "e1", quantity: "2" },
            { edition_id: "e2", quantity: "999" },
          ],
        },
      },
    ]);
    reply = {
      status: 409,
      body: { detail: { code: "REPLAY_OUTCOME_UNAVAILABLE" } },
    };
    await expect(writer.add(input, options(key))).rejects.toMatchObject({
      code: "REPLAY_OUTCOME_UNAVAILABLE",
      editionId: null,
    });
  });

  it("adds through the batch Add with its Undo, and sends Location commands as the API reads them", async () => {
    route = ({ method, path }) => {
      if (path.endsWith("/holdings/batch"))
        return {
          status: 200,
          body: {
            location_id: UNSORTED,
            edition_count: 1,
            copy_count: "3",
            owner_revision: 2,
            undo_id: "add-1",
          },
        };
      if (path.endsWith("/moves/undo") && method === "GET")
        return { status: 200, body: [undoEntry("add-1", "add")] };
      if (method === "DELETE" && path.includes("/moves/undo/"))
        return { status: 204 };
      if (path.endsWith("/location-tree") && method === "POST")
        return {
          status: 201,
          body: {
            location: {
              id: BINDER,
              name: "Binder",
              kind: "storage_leaf",
              parent_id: null,
              version: 1,
              depth: 1,
            },
            owner_revision: 3,
          },
        };
      if (method === "PATCH")
        return {
          status: 200,
          body: {
            location: {
              id: BINDER,
              name: "Binder",
              kind: "storage_leaf",
              parent_id: null,
              version: 2,
              depth: 1,
            },
            owner_revision: 4,
          },
        };
      if (method === "DELETE")
        return { status: 200, body: { deleted_id: BINDER, owner_revision: 5 } };
      throw new Error(path);
    };
    const writer = connectedCollectionWriter("owner-a");
    const key = crypto.randomUUID();
    const added = await writer.add(
      {
        locationId: UNSORTED,
        items: [{ editionId: "e1", quantity: quantity(3) }],
      },
      options(key)
    );
    expect(added).toEqual({
      ownerRevision: 2,
      undo: {
        id: "add-1",
        action: "add",
        sourceId: UNSORTED,
        sourceCount: 1,
        destinationId: BINDER,
        expiresAt: "2026-12-03T12:10:00+00:00",
      },
    });
    expect(calls[0].body).toEqual({
      location_id: UNSORTED,
      idempotency_key: key,
      items: [{ edition_id: "e1", quantity: "3" }],
    });
    await writer.dismissUndo("add-1", { signal: signal() });
    calls = [];
    await writer.createLocation(
      { name: "Binder", parentId: null },
      options(key)
    );
    await writer.editLocation(
      { id: BINDER, parentId: null, version: 1 },
      options(key)
    );
    await writer.editLocation(
      { id: BINDER, name: "Box", version: 2 },
      options(key)
    );
    const deleted = await writer.deleteLocation(
      { id: BINDER, confirmName: "Box", version: 3 },
      options(key)
    );
    expect(deleted).toEqual({ ownerRevision: 5, deletedId: BINDER });
    expect(calls.map((c) => [c.method, c.body])).toEqual([
      ["POST", { name: "Binder", parent_id: null, idempotency_key: key }],
      ["PATCH", { parent_id: null, version: 1, idempotency_key: key }],
      ["PATCH", { name: "Box", version: 2, idempotency_key: key }],
      ["DELETE", { name: "Box", version: 3, idempotency_key: key }],
    ]);
  });

  it("moves a Deck through the Deck edit, and turns its refusals into the Collection's errors", async () => {
    let reply: Reply = {
      status: 200,
      body: {
        location: {
          id: "deck-1",
          name: "Burn",
          kind: "deck",
          parent_id: BINDER,
          version: 5,
          depth: 2,
        },
        owner_revision: 7,
      },
    };
    route = () => reply;
    const writer = connectedCollectionWriter("owner-a");
    const key = crypto.randomUUID();
    const move = {
      id: "deck-1",
      version: 4,
      parentId: BINDER,
      parentVersion: 2,
      conversion: "create_unsorted_child" as const,
    };
    await expect(writer.moveDeck(move, options(key))).resolves.toMatchObject({
      ownerRevision: 7,
      location: { id: "deck-1", parent_id: BINDER },
    });
    await writer.moveDeck(
      { id: "deck-1", version: 5, parentId: null },
      options(key)
    );
    expect(calls).toEqual([
      {
        method: "PATCH",
        path: "/api/riftbound/decks/deck-1",
        body: {
          parent_id: BINDER,
          parent_version: 2,
          conversion: "create_unsorted_child",
          version: 4,
          idempotency_key: key,
        },
      },
      {
        method: "PATCH",
        path: "/api/riftbound/decks/deck-1",
        body: { parent_id: null, version: 5, idempotency_key: key },
      },
    ]);
    for (const code of [
      "DECK_NOT_FOUND",
      "STALE_LOCATION",
      "LOCATION_NAME_CONFLICT",
      "STOCKED_LOCATION_REQUIRES_CONVERSION",
    ] as const) {
      reply = { status: 409, body: { detail: { code } } };
      await expect(writer.moveDeck(move, options())).rejects.toEqual(
        new CollectionError(code)
      );
    }
    // No refusal: the move may have been saved.
    reply = { status: 502, body: {} };
    await expect(writer.moveDeck(move, options())).rejects.not.toBeInstanceOf(
      CollectionError
    );
  });

  it("creates several Locations in one request, by name alone, and answers which existed", async () => {
    const location = (id: string, name: string) => ({
      id,
      name,
      kind: "storage_leaf",
      parent_id: null,
      version: 1,
      depth: 1,
    });
    const answer = [
      { key: "binder", location: location(BINDER, "BINDER"), existed: true },
      { key: "runes", location: location("runes-id", "Runes"), existed: false },
    ];
    route = () => ({
      status: 201,
      body: { locations: answer, owner_revision: 4 },
    });
    const key = crypto.randomUUID();
    // The review's rows carry Pokémon's For trade mark, which Riftbound never sends.
    const locations = [
      { key: "binder", name: "Binder", for_trade: false },
      { key: "runes", name: "Runes", for_trade: false },
    ];
    expect(
      await connectedCollectionWriter("owner-a").createLocations(
        { locations },
        options(key)
      )
    ).toEqual({ ownerRevision: 4, locations: answer });
    expect(calls).toEqual([
      {
        method: "POST",
        path: "/api/riftbound/location-tree/batch",
        body: {
          locations: [
            { key: "binder", name: "Binder" },
            { key: "runes", name: "Runes" },
          ],
          idempotency_key: key,
        },
      },
    ]);
  });

  it("tells a refused set of Locations, which created nothing, from an answer that never came", async () => {
    let reply: Reply = "network";
    route = () => reply;
    const writer = connectedCollectionWriter("owner-a");
    const create = () =>
      writer.createLocations(
        { locations: [{ key: "a", name: "A" }] },
        options()
      );
    for (const lost of ["network", { status: 502 }] as Reply[]) {
      reply = lost;
      await expect(create()).rejects.not.toBeInstanceOf(CollectionError);
    }
    for (const [status, code] of [
      [409, "LOCATION_NAME_CONFLICT"],
      [422, "INVALID_LOCATION_BATCH"],
      [422, "INVALID_LOCATION_NAME"],
    ] as const) {
      reply = { status, body: { detail: { code } } };
      await expect(create()).rejects.toEqual(new CollectionError(code));
    }
    // Signed out, or refused by validation: no code the Collection names, and still nothing created.
    for (const status of [401, 422]) {
      reply = { status, body: { detail: [] } };
      await expect(create()).rejects.toEqual(new CollectionError("REFUSED"));
    }
  });
});
