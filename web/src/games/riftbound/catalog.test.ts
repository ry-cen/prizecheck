import { describe, it, expect, vi } from "vitest";
import { createElement, act } from "react";
import { createRoot } from "react-dom/client";
import { JSDOM } from "jsdom";
import { emptyQuery, listKey } from "./catalog";
import type { Cursor } from "./listing";
import { ONE } from "./quantity";
import { fixtureReader } from "./local/fixtures";
import { parseView, viewHash } from "./navigation";
import { useRead } from "./read";

describe("Riftbound local read contract", () => {
  it("separates finishes and printings, filters by set, card type and domain, and goes on from a step", async () => {
    vi.useFakeTimers();
    try {
      const reader = fixtureReader();
      const read = async (q = emptyQuery, after?: Cursor) => {
        const pending = reader.list(q, new AbortController().signal, after);
        await vi.runAllTimersAsync();
        return pending;
      };
      const first = await read();
      expect(first.editions).toHaveLength(8);
      expect(first.total).toBe(14);
      const second = await read(emptyQuery, first.next!);
      expect(second.editions).toHaveLength(6);
      expect(second.next).toBeNull();
      expect(
        new Set([...first.editions, ...second.editions].map((e) => e.id)).size
      ).toBe(14);
      const scout = await read({ ...emptyQuery, search: "ember" });
      expect(scout.editions.map((e) => [e.printingId, e.finish])).toEqual([
        ["1", "Standard"],
        ["1", "Foil"],
        ["4", "Showcase"],
      ]);
      expect(
        (await read({ ...emptyQuery, search: "001" })).editions
      ).toHaveLength(2);
      expect(
        (await read({ ...emptyQuery, type: "Battlefield" })).editions[0]
          .orientation
      ).toBe("landscape");
      expect(
        (await read({ ...emptyQuery, domain: "Fury", set: "2" })).total
      ).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });
  it("filters by cost, hiding a card with no cost only while an end is chosen, and reads its choices from its cards", async () => {
    vi.useFakeTimers();
    try {
      const reader = fixtureReader();
      const settled = async <T>(pending: Promise<T>) => {
        await vi.runAllTimersAsync();
        return pending;
      };
      const names = async (patch: Partial<typeof emptyQuery>) =>
        (
          await settled(
            reader.list(
              { ...emptyQuery, ...patch },
              new AbortController().signal
            )
          )
        ).editions.map((e) => e.name);
      expect(await names({ set: "1" })).toContain("Moonlit Crossing");
      expect(await names({ energy: { min: null, max: 1 } })).toEqual([
        "Quiet Resolve",
        "Shore Guardian 1",
      ]);
      expect(await names({ energy: { min: 8, max: null } })).toEqual([
        "Shore Guardian 8",
        "Shore Guardian 9",
      ]);
      expect(
        await names({
          energy: { min: 2, max: 3 },
          power: { min: 1, max: 1 },
          domain: "Calm",
        })
      ).toEqual(["Ember Scout", "Shore Guardian 2"]);
      expect(
        await settled(reader.facets(new AbortController().signal))
      ).toEqual({
        types: ["Battlefield", "Spell", "Unit"],
        domains: ["Calm", "Fury"],
        energy: { min: 1, max: 9 },
        power: { min: 0, max: 2 },
      });
      expect(
        await settled(
          fixtureReader("empty").facets(new AbortController().signal)
        )
      ).toEqual({ types: [], domains: [], energy: null, power: null });
    } finally {
      vi.useRealTimers();
    }
  });
  it("narrows to the Editions the Collection holds when it is read, and goes on from a step", async () => {
    vi.useFakeTimers();
    try {
      const held = new Map(
        ["2", "5", "6", "7", "8", "9", "10", "11", "12"].map((id) => [id, ONE])
      );
      const reader = fixtureReader("normal", () => held);
      const read = async (q = emptyQuery, after?: Cursor) => {
        const pending = reader.list(q, new AbortController().signal, after);
        await vi.runAllTimersAsync();
        return pending;
      };
      const owned = { ...emptyQuery, owned: true };
      const first = await read(owned);
      expect([first.total, first.editions.length]).toEqual([9, 8]);
      const second = await read(owned, first.next!);
      expect(second.editions.map((e) => e.id)).toEqual(["12"]);
      expect(second.next).toBeNull();
      expect(
        (await read({ ...owned, search: "ember" })).editions.map((e) => e.id)
      ).toEqual(["2", "5"]);
      expect((await read()).total).toBe(14);
      held.clear();
      const none = await read(owned);
      expect([none.total, none.catalogEmpty]).toEqual([0, false]);
    } finally {
      vi.useRealTimers();
    }
  });
  it("round trips game-owned history with overlapping IDs and no preference writes", () => {
    const view = {
      query: { ...emptyQuery, search: "001" },
      edition: "1",
      home: false,
    };
    expect(parseView(viewHash(view))).toEqual(view);
    const owned = { ...view, query: { ...view.query, owned: true } };
    expect(viewHash(owned)).toContain("owned=1");
    expect(viewHash(view)).not.toContain("owned");
    expect(parseView(viewHash(owned))).toEqual(owned);
    expect(listKey(owned.query)).not.toBe(listKey(view.query));
    for (const cost of ["energy", "power"])
      expect(
        listKey({ ...view.query, [cost]: { min: 1, max: null } })
      ).not.toBe(listKey(view.query));
    expect(listKey(emptyQuery)).toContain("riftbound");
    expect(parseView("#pokemon:edition=1").edition).toBe("");
    // A link from when the Catalog had pages opens it from the start.
    expect(parseView("#riftbound:search=001&page=2").query).toEqual({
      ...emptyQuery,
      search: "001",
    });
  });
  it.each(["success", "failure"] as const)(
    "ignores late %s after selection changes and leaving and returning, even when abort is ignored",
    async (outcome) => {
      const dom = new JSDOM('<div id="root"></div>');
      vi.stubGlobal("window", dom.window);
      vi.stubGlobal("document", dom.window.document);
      vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
      let resolveOld!: (v: string) => void;
      let rejectOld!: (e: Error) => void;
      const old = () =>
        new Promise<string>((resolve, reject) => {
          resolveOld = resolve;
          rejectOld = reject;
        });
      const settleOld = () =>
        outcome === "success"
          ? resolveOld("old")
          : rejectOld(new Error("late"));
      const current = () => Promise.resolve("new");
      const root = createRoot(document.getElementById("root")!);
      function Probe({
        id,
        active,
        load,
      }: {
        id: string;
        active: boolean;
        load: (s: AbortSignal) => Promise<string>;
      }) {
        const result = useRead(id, load, active);
        return createElement(
          "p",
          null,
          result.failed ? "failed" : (result.value ?? "loading")
        );
      }
      try {
        await act(async () =>
          root.render(
            createElement(Probe, { id: "riftbound:1", active: true, load: old })
          )
        );
        await act(async () =>
          root.render(
            createElement(Probe, {
              id: "riftbound:2",
              active: true,
              load: current,
            })
          )
        );
        expect(document.body.textContent).toBe("new");
        await act(async () => settleOld());
        expect(document.body.textContent).toBe("new");
        expect(document.body.textContent).not.toContain("failed");
        await act(async () =>
          root.render(
            createElement(Probe, { id: "riftbound:1", active: true, load: old })
          )
        );
        await act(async () =>
          root.render(
            createElement(Probe, {
              id: "riftbound:1",
              active: false,
              load: old,
            })
          )
        );
        expect(document.body.textContent).toBe("loading");
        await act(async () => settleOld());
        expect(document.body.textContent).toBe("loading");
        expect(document.body.textContent).not.toContain("failed");
        await act(async () =>
          root.render(
            createElement(Probe, {
              id: "riftbound:1",
              active: true,
              load: current,
            })
          )
        );
        expect(document.body.textContent).toBe("new");
      } finally {
        await act(async () => root.unmount());
        dom.window.close();
        vi.unstubAllGlobals();
      }
    }
  );
});
