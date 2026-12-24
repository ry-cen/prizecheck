import { describe, expect, it, vi } from "vitest";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { JSDOM } from "jsdom";
import {
  collectionKey,
  cutPage,
  emptyCollectionQuery,
  pageHoldings,
  pageTiles,
  plural,
  selectedCopies,
  type CollectionPage,
  type CollectionReader,
  type CollectionSort,
} from "./collection";
import { addSpans, toggleTile } from "../../workspace/selectionModel";
import {
  collectionFixtureReader,
  collectionFixtureStore,
  resetCollectionFixtures,
} from "./local/collectionFixtures";
import { parseQuantity, quantity } from "./quantity";
import { editions } from "./local/fixtures";
import { parseView, viewHash } from "./navigation";
import { CollectionView } from "./CollectionView";
import { RiftboundApp } from "./RiftboundApp";
import { fixtureReader } from "./local/fixtures";
import { useRead } from "./read";
const signal = () => new AbortController().signal;
/** The copy tiles a page shows. */
const tileCount = (rows: CollectionPage["rows"]) =>
  pageTiles(rows).reduce((tiles, holding) => tiles + holding.copies, 0);
async function flush<T>(pending: Promise<T>) {
  await vi.runAllTimersAsync();
  return pending;
}
describe("fixture Collection", () => {
  it("pluralizes copy and edition totals locally", () => {
    expect(plural(quantity(1), "copy", "copies")).toBe("1 copy");
    expect(plural(quantity(2), "copy", "copies")).toBe("2 copies");
    expect(plural(parseQuantity("9007199254740993")!, "copy", "copies")).toBe(
      "9007199254740993 copies"
    );
    expect(plural(1, "edition", "editions")).toBe("1 edition");
    expect(plural(2, "edition", "editions")).toBe("2 editions");
  });
  it("pages copy ranges without changing Holding quantities", () => {
    const before = {
      edition: editions[0],
      locationId: "1",
      quantity: quantity(23),
      version: 1,
    };
    const split = {
      edition: editions[1],
      locationId: "1",
      quantity: quantity(3),
      version: 1,
    };
    const first = pageHoldings([before, split], 1);
    const second = pageHoldings([before, split], 2);
    expect(first[1]).toEqual({ ...split, copies: { first: 0, count: 1 } });
    expect(second[0]).toEqual({ ...split, copies: { first: 1, count: 2 } });
    expect(tileCount(first)).toBe(24);
    // Page 2 opens on the split Holding's second copy: its tiles are display indexes 0 and 1.
    expect(
      pageTiles(second).map((h) => [h.start, h.copies, h.row.copies.first])
    ).toEqual([[0, 2, 1]]);
  });
  it("turns selected tiles from two Locations into one item per Holding, with exact quantities", () => {
    const binder = {
      edition: editions[0],
      locationId: "binder",
      quantity: quantity(3),
      version: 4,
    };
    const box = {
      edition: editions[1],
      locationId: "box",
      quantity: parseQuantity("9007199254740993")!,
      version: 7,
    };
    const tiles = pageTiles(pageHoldings([binder, box], 1));
    expect(tiles.map((h) => [h.start, h.copies])).toEqual([
      [0, 3],
      [3, 21],
    ]);
    const byKey = new Map(tiles.map((h) => [h.key, h]));
    // A marquee over the last two Binder copies and the first Box copy, then a toggle of one more Box copy.
    const selection = toggleTile(
      addSpans(new Map(), tiles, [[1, 3]]),
      tiles[1],
      5
    );
    expect(selectedCopies(selection, byKey)).toEqual([
      {
        edition: editions[0],
        editionId: editions[0].id,
        sourceId: "binder",
        quantity: "2",
        expectedVersion: 4,
      },
      {
        edition: editions[1],
        editionId: editions[1].id,
        sourceId: "box",
        quantity: "2",
        expectedVersion: 7,
      },
    ]);
  });
  it("pages a Holding above 2^53 copies without expanding it", () => {
    const huge = {
      edition: editions[0],
      locationId: "1",
      quantity: parseQuantity("9007199254740993")!,
      version: 1,
    };
    const next = { ...huge, edition: editions[1], quantity: quantity(2) };
    expect(pageHoldings([huge, next], 1)).toEqual([
      { ...huge, copies: { first: 0, count: 24 } },
    ]);
    expect(pageHoldings([huge, next], 3)).toEqual([
      { ...huge, copies: { first: 48, count: 24 } },
    ]);
  });
  it("pages whole Holdings in Piles, however many copies each holds", () => {
    const rows = Array.from({ length: 30 }, (_, index) => ({
      edition: { ...editions[0], id: `edition-${index}` },
      locationId: "1",
      quantity: index === 1 ? parseQuantity("9007199254740993")! : quantity(5),
      version: 1,
    }));
    const page = (number: number) =>
      cutPage(
        rows,
        { ...emptyCollectionQuery, page: number, layout: "piles" },
        { copies: parseQuantity("9007199254741138")!, holdings: 30 }
      );
    const first = page(1);
    expect(first.pages).toBe(2);
    expect(first.rows).toHaveLength(24);
    expect(first.rows[1].quantity).toBe("9007199254740993");
    expect(page(2).rows.map((row) => row.edition.id)).toEqual(
      [24, 25, 26, 27, 28, 29].map((index) => `edition-${index}`)
    );
    // A pile after a huge one still has exact copy indexes, so a range ending on it takes its five copies.
    const tiles = pageTiles(first.rows);
    const last = tiles[23];
    expect(Number.isSafeInteger(last.start + last.copies)).toBe(true);
    const selection = addSpans(new Map(), tiles, [
      [last.start, last.start + last.copies - 1],
    ]);
    expect(
      [...selection.values()].map(({ key, count }) => [key, count])
    ).toEqual([[last.key, 5]]);
  });
  it("expands copies, searches, pages, includes retained snapshots", async () => {
    vi.useFakeTimers();
    try {
      const reader = collectionFixtureReader("a");
      const read = (patch = {}) =>
        flush(reader.list({ ...emptyCollectionQuery, ...patch }, signal()));
      const all = await read();
      expect(tileCount(all.rows)).toBe(24);
      expect(all.totals).toEqual({ copies: "36", editions: 13 });
      expect(tileCount((await read({ page: 2 })).rows)).toBe(12);
      const scouts = await read({ search: "001" });
      expect(scouts.totals).toEqual({ copies: "7", editions: 2 });
      expect(new Set(scouts.rows.map((r) => r.edition.finish))).toEqual(
        new Set(["Standard", "Foil"])
      );
      expect((await read({ location: "3" })).totals.copies).toBe("30");
      expect((await read({ location: "2" })).rows).toEqual([]);
      const retained = await read({ search: "forgotten" });
      expect(retained.rows[0].edition.id).toBe("retained");
      expect(editions.some((e) => e.id === retained.rows[0].edition.id)).toBe(
        false
      );
      expect(
        (await read({ search: "moonlit" })).rows[0].edition.orientation
      ).toBe("landscape");
      const emptyLeaf = await read({ location: "5" });
      expect(emptyLeaf.rows).toEqual([]);
      expect(emptyLeaf.collectionEmpty).toBe(false);
      expect(
        (
          await flush(
            collectionFixtureReader("a", "empty").list(
              emptyCollectionQuery,
              signal()
            )
          )
        ).collectionEmpty
      ).toBe(true);
      const b = await flush(
        collectionFixtureReader("b").list(emptyCollectionQuery, signal())
      );
      expect(b.rows[0].edition.id).toBe(all.rows[0].edition.id);
      expect(b.rows[0].edition.name).toBe("Beacon Keeper");
      expect(b.totals.copies).toBe("2");
      expect(collectionKey("a", emptyCollectionQuery)).not.toBe(
        collectionKey("b", emptyCollectionQuery)
      );
    } finally {
      vi.useRealTimers();
    }
  });
  it("recovers independent tree and list failures and aborts timers", async () => {
    vi.useFakeTimers();
    try {
      const reader = collectionFixtureReader("a", "failure");
      const list = expect(
        reader.list(emptyCollectionQuery, signal())
      ).rejects.toThrow("Synthetic failure");
      const tree = expect(reader.locations(signal())).rejects.toThrow(
        "Synthetic failure"
      );
      await vi.runAllTimersAsync();
      await Promise.all([list, tree]);
      expect(
        (await flush(reader.list(emptyCollectionQuery, signal()))).rows.length
      ).toBeGreaterThan(0);
      expect((await flush(reader.locations(signal()))).nodes).toHaveLength(5);
      const controller = new AbortController();
      const aborted = expect(
        reader.locations(controller.signal)
      ).rejects.toMatchObject({ name: "AbortError" });
      controller.abort();
      await aborted;
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
  it("round trips Collection addresses and preserves old Catalog addresses exactly", () => {
    const old = parseView(
      "#riftbound:search=001&page=2&edition=1&view=catalog"
    );
    expect(old).toEqual({
      query: {
        search: "001",
        page: 2,
        set: "",
        legal: false,
        domain: "",
        type: "",
        energy: { min: null, max: null },
        power: { min: null, max: null },
        owned: false,
      },
      edition: "1",
      home: false,
    });
    const view = {
      ...old,
      section: "collection" as const,
      collection: {
        ...emptyCollectionQuery,
        location: "2",
        search: "001",
        page: 2,
        sort: "quantity-desc" as const,
      },
    };
    expect(parseView(viewHash(view))).toEqual(view);
    // A filter that is off is left out of the address.
    expect(viewHash(view)).not.toMatch(
      /collection(Set|Type|Domain|Energy|Power)/
    );
    const filtered = {
      ...view,
      collection: {
        ...view.collection,
        set: "1",
        type: "Champion Unit",
        domain: "Fury",
        energy: { min: 0, max: 5 },
        power: { min: null, max: 0 },
      },
    };
    expect(parseView(viewHash(filtered))).toEqual(filtered);
    for (const patch of [
      { location: "2" },
      { search: "x" },
      { set: "1" },
      { type: "Unit" },
      { domain: "Fury" },
      { energy: { min: 0, max: null } },
      { energy: { min: null, max: 0 } },
      { power: { min: 0, max: null } },
      { page: 2 },
      { sort: "set-asc" as const },
    ])
      expect(
        collectionKey("a", { ...emptyCollectionQuery, ...patch })
      ).not.toBe(collectionKey("a", emptyCollectionQuery));
    // An address from before sorting, or with an order the listing doesn't know, lists Name A–Z.
    for (const hash of [
      "#riftbound:section=collection&location=all&collectionPage=1",
      "#riftbound:section=collection&collectionSort=price-desc",
    ])
      expect(parseView(hash).collection?.sort).toBe("name-asc");
  });
  it("lists each sort order as the API does, keeping an Edition's copies together", async () => {
    resetCollectionFixtures();
    vi.useFakeTimers();
    try {
      const store = collectionFixtureStore("a", "empty");
      const card = (id: string, name: string, set: number, number: string) => ({
        ...editions[0],
        id,
        name,
        set: [editions[0].set, editions[4].set][set],
        number,
      });
      const [a, b, c, d] = [
        card("a", "Zephyr", 0, "002"),
        card("b", "Aster", 1, "P-7"),
        card("c", "Mire", 0, "010"),
        card("d", "Bramble", 1, "003"),
      ];
      store.rows = [
        { edition: a, locationId: "1", quantity: 2, version: 1 },
        { edition: a, locationId: "9", quantity: 3, version: 1 },
        { edition: b, locationId: "1", quantity: 4, version: 1 },
        { edition: c, locationId: "1", quantity: 1, version: 1 },
        { edition: d, locationId: "9", quantity: 1, version: 1 },
      ];
      const reader = collectionFixtureReader("a", "empty");
      const order = async (sort: CollectionSort) =>
        (
          await flush(reader.list({ ...emptyCollectionQuery, sort }, signal()))
        ).rows.map((r) => `${r.edition.id}${r.locationId}`);
      expect(await order("name-asc")).toEqual(["b1", "d9", "c1", "a1", "a9"]);
      expect(await order("name-desc")).toEqual(["a1", "a9", "c1", "d9", "b1"]);
      // Set name, then the collector number's digits; a number without digits ("P-7") comes last in its set.
      expect(await order("set-asc")).toEqual(["d9", "b1", "a1", "a9", "c1"]);
      expect(await order("set-desc")).toEqual(["c1", "a1", "a9", "b1", "d9"]);
      // Copies across Locations count together; equal counts read A–Z both ways.
      expect(await order("quantity-desc")).toEqual([
        "a1",
        "a9",
        "b1",
        "d9",
        "c1",
      ]);
      expect(await order("quantity-asc")).toEqual([
        "d9",
        "c1",
        "b1",
        "a1",
        "a9",
      ]);

      // Totals one apart above 2^53, which a JS number would round to the same value, still order exactly.
      store.rows = [
        { edition: b, locationId: "1", quantity: 9007199254740991, version: 1 },
        { edition: b, locationId: "9", quantity: 9007199254740989, version: 1 },
        { edition: a, locationId: "1", quantity: 9007199254740991, version: 1 },
        { edition: a, locationId: "9", quantity: 9007199254740990, version: 1 },
      ];
      expect((await order("quantity-desc"))[0]).toBe("a1");
      expect((await order("quantity-asc"))[0]).toBe("b1");
    } finally {
      vi.useRealTimers();
      resetCollectionFixtures();
    }
  });
  it("rejects a late Location response and rekeys a changed owner with colliding ids", async () => {
    const dom = new JSDOM('<div id="root"></div>');
    vi.stubGlobal("window", dom.window);
    vi.stubGlobal("document", dom.window.document);
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const root = createRoot(document.getElementById("root")!);
    let resolve!: (s: string) => void;
    const old = () =>
      new Promise<string>((r) => {
        resolve = r;
      });
    const current = () => Promise.resolve("Blue binder");
    const otherOwner = () => Promise.resolve("Beacon Keeper");
    function Probe({
      owner,
      location,
      load,
    }: {
      owner: string;
      location: string;
      load: (s: AbortSignal) => Promise<string>;
    }) {
      const value = useRead(
        collectionKey(owner, { ...emptyCollectionQuery, location }),
        load
      );
      return createElement("p", null, value.value ?? "loading");
    }
    try {
      await act(async () =>
        root.render(
          createElement(Probe, { owner: "a", location: "1", load: old })
        )
      );
      await act(async () =>
        root.render(
          createElement(Probe, { owner: "a", location: "3", load: current })
        )
      );
      expect(document.body.textContent).toBe("Blue binder");
      await act(async () => resolve("Unsorted"));
      expect(document.body.textContent).toBe("Blue binder");
      await act(async () =>
        root.render(
          createElement(Probe, { owner: "b", location: "3", load: otherOwner })
        )
      );
      expect(document.body.textContent).toBe("Beacon Keeper");
    } finally {
      await act(async () => root.unmount());
      dom.window.close();
      vi.unstubAllGlobals();
    }
  });
  it.each([1, 2])(
    "rekeys reads and selection when the owner changes on page %s",
    async (pageNumber) => {
      vi.useFakeTimers();
      const dom = new JSDOM('<div id="root"></div>', {
        url: `http://localhost/#riftbound:section=collection&collectionPage=${pageNumber}`,
      });
      Object.defineProperty(dom.window, "matchMedia", {
        value: () => ({
          matches: false,
          addEventListener() {},
          removeEventListener() {},
        }),
      });
      for (const [name, value] of Object.entries({
        window: dom.window,
        document: dom.window.document,
        location: dom.window.location,
        history: dom.window.history,
        HTMLElement: dom.window.HTMLElement,
        IS_REACT_ACT_ENVIRONMENT: true,
      }))
        vi.stubGlobal(name, value);
      const root = createRoot(document.getElementById("root")!);
      const reader = fixtureReader();
      try {
        await act(async () =>
          root.render(
            createElement(RiftboundApp, {
              reader,
              collection: collectionFixtureReader("a"),
            })
          )
        );
        await act(async () => {
          await vi.runAllTimersAsync();
        });
        const tile = document.querySelector<HTMLButtonElement>(
          'section[aria-label="Collection results"] li button'
        )!;
        expect(tile.getAttribute("aria-label")).toContain(
          pageNumber === 1 ? "Ember Scout" : "Shore Guardian"
        );
        await act(async () => tile.click());
        expect(
          document.querySelectorAll('li button[aria-pressed="true"]')
        ).toHaveLength(1);
        await act(async () =>
          root.render(
            createElement(RiftboundApp, {
              reader,
              collection: collectionFixtureReader("b"),
            })
          )
        );
        expect(document.body.textContent).not.toContain("Ember Scout");
        await act(async () => {
          await vi.runAllTimersAsync();
        });
        expect(document.body.textContent).not.toContain(
          "No cards in this Location."
        );
        // A smaller owner's invalid page resolves first; its replacement page is a second read.
        expect(
          new URLSearchParams(location.hash.slice(11)).get("collectionPage")
        ).toBe("1");
        await act(async () => {
          await vi.runAllTimersAsync();
        });
        const labels = [
          ...document.querySelectorAll(
            'section[aria-label="Collection results"] li button'
          ),
        ].map((e) => e.getAttribute("aria-label"));
        expect(labels).toHaveLength(2);
        expect(
          document.querySelector('aside[aria-label="Card details"] h2')
        ).toBeNull();
        expect(
          document.querySelectorAll('li button[aria-pressed="true"]')
        ).toHaveLength(0);
        expect(
          new URLSearchParams(location.hash.slice(11)).get("collectionPage")
        ).toBe("1");
        expect(document.body.textContent).not.toContain(
          "No cards in this Location."
        );
        expect(labels.every((label) => label?.includes("Beacon Keeper"))).toBe(
          true
        );
        expect(document.body.textContent).not.toContain("Ember Scout");
      } finally {
        await act(async () => root.unmount());
        dom.window.close();
        vi.unstubAllGlobals();
        vi.useRealTimers();
      }
    }
  );
  it("opens no revision channel for the fixture entry, and shows a newer revision from another tab with Reload", async () => {
    vi.useFakeTimers();
    const dom = new JSDOM('<div id="root"></div>');
    Object.defineProperty(dom.window, "matchMedia", {
      value: () => ({
        matches: false,
        addEventListener() {},
        removeEventListener() {},
      }),
    });
    const channels: {
      name: string;
      onmessage: ((e: unknown) => void) | null;
    }[] = [];
    class Channel {
      onmessage: ((e: unknown) => void) | null = null;
      constructor(readonly name: string) {
        channels.push(this);
      }
      postMessage() {}
      close() {}
    }
    vi.stubGlobal("window", dom.window);
    vi.stubGlobal("document", dom.window.document);
    vi.stubGlobal("BroadcastChannel", Channel);
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const root = createRoot(document.getElementById("root")!);
    const reload = vi.fn();
    const render = async (reader: CollectionReader) => {
      await act(async () =>
        root.render(
          createElement(CollectionView, {
            key: reader.revision ? "shared" : "fixture",
            reader,
            catalog: fixtureReader(),
            active: true,
            query: emptyCollectionQuery,
            onQuery: () => {},
            hrefFor: () => "#",
            onCatalog: () => {},
            onReload: reload,
          })
        )
      );
      await act(async () => {
        await vi.runAllTimersAsync();
      });
    };
    const text = () => document.body.textContent ?? "";
    const stale = "Your collection has changed since this view loaded.";
    try {
      resetCollectionFixtures();
      const fixture = collectionFixtureReader("a");
      await render(fixture);
      expect(
        document.querySelectorAll('section[aria-label="Collection results"] li')
      ).toHaveLength(24);
      expect(channels).toEqual([]);

      await render({
        ...fixture,
        revision: async () => ({ owner_revision: 1 }),
      });
      expect(channels.map((c) => c.name)).toEqual([
        "prizecheck:riftbound:owner-revision:a",
      ]);
      expect(text()).not.toContain(stale);
      // Another game's revision, or the revision the page was read at, changes nothing.
      await act(async () => {
        channels[0].onmessage?.({ data: { revision: 9, game: "pokemon" } });
        channels[0].onmessage?.({ data: { revision: 1, game: "riftbound" } });
      });
      expect(text()).not.toContain(stale);
      await act(async () => {
        channels[0].onmessage?.({ data: { revision: 2, game: "riftbound" } });
      });
      expect(text()).toContain(stale);
      const button = [...document.querySelectorAll("button")].find(
        (b) => b.textContent === "Reload"
      )!;
      await act(async () => button.click());
      expect(reload).toHaveBeenCalledTimes(1);
    } finally {
      await act(async () => root.unmount());
      dom.window.close();
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }
  });
  it("pauses Collection reads while inactive and keeps values on return", async () => {
    vi.useFakeTimers();
    const dom = new JSDOM('<div id="root"></div>');
    Object.defineProperty(dom.window, "matchMedia", {
      value: () => ({
        matches: false,
        addEventListener() {},
        removeEventListener() {},
      }),
    });
    vi.stubGlobal("window", dom.window);
    vi.stubGlobal("document", dom.window.document);
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const root = createRoot(document.getElementById("root")!);
    const reader = collectionFixtureReader("a");
    const tree = vi.spyOn(reader, "locations");
    const list = vi.spyOn(reader, "list");
    const noop = () => {};
    const render = (active: boolean) =>
      act(async () =>
        root.render(
          createElement(CollectionView, {
            reader,
            catalog: fixtureReader(),
            active,
            query: emptyCollectionQuery,
            onQuery: noop,
            hrefFor: () => "#",
            onCatalog: noop,
            onReload: noop,
          })
        )
      );
    try {
      await render(false);
      expect(tree).not.toHaveBeenCalled();
      expect(list).not.toHaveBeenCalled();
      await render(true);
      expect(tree).toHaveBeenCalledTimes(1);
      expect(list).toHaveBeenCalledTimes(1);
      await act(async () => {
        await vi.runAllTimersAsync();
      });
      expect(
        document.querySelectorAll('section[aria-label="Collection results"] li')
      ).toHaveLength(24);
      await render(false);
      await act(async () => {
        await vi.runAllTimersAsync();
      });
      expect(tree).toHaveBeenCalledTimes(1);
      expect(list).toHaveBeenCalledTimes(1);
      await render(true);
      expect(
        document.querySelectorAll('section[aria-label="Collection results"] li')
      ).toHaveLength(24);
      expect(tree).toHaveBeenCalledTimes(2);
      expect(list).toHaveBeenCalledTimes(2);
    } finally {
      await act(async () => root.unmount());
      dom.window.close();
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }
  });
});
