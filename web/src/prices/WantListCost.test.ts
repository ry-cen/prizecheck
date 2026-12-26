// @vitest-environment jsdom
// The Want List's cost as a page shows it: a page that reads its own list again when asked, as both games' do.
import { act, createElement, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  costText,
  CostSummary,
  LineCost,
  RowCost,
  SectionCost,
  totalCostSuffix,
  useWantListCost,
  type WantListCost,
  type WantListPins,
} from "./WantListCost";
import type { DeckCostFigures } from "./useDeckCost";

const priced = (
  display_amount: string,
  total_copies = "2",
  priced_copies = total_copies
): DeckCostFigures => ({
  status: "priced",
  total_copies,
  priced_copies,
  display_amount,
});
const noPrice = (copies: string): DeckCostFigures => ({
  status: "no_quotes",
  total_copies: copies,
  priced_copies: "0",
  display_amount: null,
});
const unread: DeckCostFigures = {
  status: "incomplete",
  total_copies: null,
  priced_copies: null,
  display_amount: null,
};
const nothing: DeckCostFigures = {
  status: "empty",
  total_copies: "0",
  priced_copies: "0",
  display_amount: "$0.00",
};
const pins: WantListPins = {
  deck_id: null,
  want_list_counting: "all_at_once",
  settings_revision: 1,
  owner_revision: 1,
  deck_lists_digest: "d1",
};
/** The cost of the Want List at `at`, whose total is `amount`. */
const costAt = (
  at: Partial<WantListPins>,
  amount: string,
  total = priced(amount)
): WantListCost => ({
  ...pins,
  ...at,
  total,
  sections: [
    {
      deck_id: "deck-1",
      cost: priced(amount, "3", "2"),
      lines: [
        { edition_id: "a", price_each: "$0.25", cost: priced(amount) },
        { edition_id: "b", price_each: null, cost: noPrice("1") },
      ],
    },
    { deck_id: "deck-2", cost: nothing, lines: [] },
  ],
  combined: [{ edition_id: "a", cost: priced(amount) }],
});

type Answer = {
  deckId: string | null;
  signal: AbortSignal;
  resolve: (cost: WantListCost) => void;
  reject: (error: Error) => void;
};
let reads: Answer[];
const rereads = vi.fn();
/** Gives the page another Want List answer. */
let show: (next: Partial<WantListPins> | null) => void;
/** What the page's own reread answers. */
let onReread: Partial<WantListPins>;

function Page() {
  const [list, setList] = useState<WantListPins | null>(pins);
  show = (next) => setList(next && { ...pins, ...next });
  const load = useWantListCost({
    list,
    pins: (list) => list,
    read: (deckId, signal) =>
      new Promise<WantListCost>((resolve, reject) =>
        reads.push({ deckId, signal, resolve, reject })
      ),
    onChanged: () => {
      rereads();
      setList({ ...pins, ...onReread });
    },
  });
  return createElement(
    "main",
    null,
    createElement(CostSummary, { load }),
    createElement("h3", null, `Total${totalCostSuffix(load)}`)
  );
}

let root: Root;
let host: HTMLDivElement;
beforeEach(async () => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  reads = [];
  rereads.mockReset();
  onReread = {};
  host = document.createElement("div");
  root = createRoot(host);
  await act(async () => root.render(createElement(Page)));
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
  vi.useRealTimers();
});
const settle = (act_: () => void) => act(async () => act_());
const shown = () => host.textContent;

describe("reading a Want List's cost", () => {
  it("shows the cost of the answer on the page, from one read", async () => {
    expect(shown()).toBe("Estimated CostChecking prices…Total");
    await settle(() => reads[0].resolve(costAt({}, "$0.50")));
    expect(shown()).toBe("Estimated Cost$0.502/2 cards pricedTotal · $0.50");
    expect(reads.map((read) => read.deckId)).toEqual([null]);
    expect(rereads).not.toHaveBeenCalled();
  });

  it.each<[string, Partial<WantListPins>]>([
    ["scope", { deck_id: "deck-1" }],
    ["counting", { want_list_counting: "one_at_a_time" }],
    ["settings revision", { settings_revision: 2 }],
    ["inventory revision", { owner_revision: 2 }],
    ["Deck Lists", { deck_lists_digest: "d2" }],
  ])(
    "drops a cost of another %s, reads the Want List again once and shows the cost of that",
    async (_, moved) => {
      onReread = moved;
      await settle(() => reads[0].resolve(costAt(moved, "$9.99")));
      expect(rereads).toHaveBeenCalledTimes(1);
      expect(shown()).toBe("Estimated CostChecking prices…Total");
      await settle(() => reads[1].resolve(costAt(moved, "$9.99")));
      expect(shown()).toContain("$9.99");
      expect(rereads).toHaveBeenCalledTimes(1);
      expect(reads).toHaveLength(2);
    }
  );

  it("gives the cost up, and asks for nothing more, when the one after that doesn't match either", async () => {
    await settle(() =>
      reads[0].resolve(costAt({ owner_revision: 2 }, "$9.99"))
    );
    await settle(() =>
      reads[1].resolve(costAt({ owner_revision: 3 }, "$9.99"))
    );
    await act(async () => vi.runAllTimersAsync());
    expect(shown()).toBe("Estimated CostPrice unavailableTotal");
    expect(rereads).toHaveBeenCalledTimes(1);
    expect(reads).toHaveLength(2);
  });

  it("asks again for a later change, once a cost has matched", async () => {
    await settle(() =>
      reads[0].resolve(costAt({ owner_revision: 2 }, "$9.99"))
    );
    await settle(() => reads[1].resolve(costAt({}, "$0.50")));
    await settle(() => show({ owner_revision: 3 }));
    await settle(() => reads[2].resolve(costAt({ owner_revision: 4 }, "$1")));
    expect(rereads).toHaveBeenCalledTimes(2);
  });

  it("asks again for another Deck, whose Want List hasn't been read twice", async () => {
    onReread = { owner_revision: 2 };
    await settle(() =>
      reads[0].resolve(costAt({ owner_revision: 2 }, "$9.99"))
    );
    await settle(() => show({ deck_id: "deck-1" }));
    expect(reads[2].deckId).toBe("deck-1");
    await settle(() =>
      reads[2].resolve(costAt({ deck_id: "deck-1", owner_revision: 2 }, "$1"))
    );
    expect(rereads).toHaveBeenCalledTimes(2);
  });

  it("never shows an earlier answer's cost, and lets one that lands late decide nothing", async () => {
    await settle(() => reads[0].resolve(costAt({}, "$0.50")));
    await settle(() => show({ owner_revision: 2 }));
    expect(shown()).toBe("Estimated CostChecking prices…Total");
    await settle(() => show({ owner_revision: 3 }));
    expect(reads[1].signal.aborted).toBe(true);
    // The replaced read answers all the same, for its own list and for yet another state.
    await settle(() =>
      reads[1].resolve(costAt({ owner_revision: 9 }, "$9.99"))
    );
    expect(shown()).toBe("Estimated CostChecking prices…Total");
    expect(rereads).not.toHaveBeenCalled();
    // The list on the page still has its one reread.
    onReread = { owner_revision: 4 };
    await settle(() =>
      reads[2].resolve(costAt({ owner_revision: 4 }, "$1.00"))
    );
    expect(rereads).toHaveBeenCalledTimes(1);
    await settle(() =>
      reads[3].resolve(costAt({ owner_revision: 4 }, "$1.00"))
    );
    expect(shown()).toContain("$1.00");
  });

  it("asks again for a list that replaced the reread one before its cost answered", async () => {
    onReread = { owner_revision: 2 };
    await settle(() =>
      reads[0].resolve(costAt({ owner_revision: 2 }, "$9.99"))
    );
    await settle(() => show({ owner_revision: 3 }));
    onReread = { owner_revision: 4 };
    await settle(() =>
      reads[2].resolve(costAt({ owner_revision: 4 }, "$1.00"))
    );
    expect(rereads).toHaveBeenCalledTimes(2);
    await settle(() =>
      reads[3].resolve(costAt({ owner_revision: 4 }, "$1.00"))
    );
    expect(shown()).toContain("$1.00");
  });

  it("stops waiting after 3.5 seconds", async () => {
    await act(async () => vi.advanceTimersByTimeAsync(3_499));
    expect(reads[0].signal.aborted).toBe(false);
    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(reads[0].signal.aborted).toBe(true);
    await settle(() =>
      reads[0].reject(new DOMException("Aborted", "AbortError"))
    );
    expect(shown()).toBe("Estimated CostPrice unavailableTotal");
    expect(rereads).not.toHaveBeenCalled();
  });

  it("says a failed read's cost is unavailable, without reading the Want List again", async () => {
    await settle(() => reads[0].reject(new TypeError("Failed to fetch")));
    expect(shown()).toBe("Estimated CostPrice unavailableTotal");
    expect(rereads).not.toHaveBeenCalled();
  });

  it("says the same when the API couldn't read the Want List in time", async () => {
    await settle(() =>
      reads[0].resolve(
        costAt(
          {
            want_list_counting: null,
            settings_revision: null,
            owner_revision: null,
            deck_lists_digest: null,
          },
          "$9.99",
          unread
        )
      )
    );
    expect(shown()).toBe("Estimated CostPrice unavailableTotal");
    expect(rereads).not.toHaveBeenCalled();
  });

  it("reads nothing without a Want List", async () => {
    await settle(() => reads[0].resolve(costAt({}, "$0.50")));
    await settle(() => show(null));
    expect(shown()).toBe("Estimated CostChecking prices…Total");
    expect(reads).toHaveLength(1);
  });
});

describe("a cost's words", () => {
  const render = async (element: React.ReactElement) => {
    await act(async () => root.render(element));
    return host.textContent;
  };
  const load = {
    kind: "ready",
    cost: costAt({}, "$0.50", priced("$0.50", "4", "2")),
  } as const;

  it("never counts a copy without a price as $0", () => {
    expect(costText(priced("$0.75", "4", "3"))).toBe("$0.75 + 1 unpriced");
    expect(costText(priced("$0.75", "4"))).toBe("$0.75");
    expect(costText(noPrice("1"))).toBe("No price");
    expect(costText(unread)).toBe("Price unavailable");
    expect(costText(nothing)).toBe("$0.00");
  });

  it("sums up what is priced, and says what isn't", async () => {
    expect(await render(createElement(CostSummary, { load }))).toBe(
      "Estimated Cost$0.502/4 cards priced2 cards without a price, not counted"
    );
    const summary = (total: DeckCostFigures) =>
      render(
        createElement(CostSummary, {
          load: { kind: "ready", cost: costAt({}, "", total) },
        })
      );
    expect(await summary(noPrice("3"))).toBe(
      "Estimated CostPrice unavailable0/3 cards priced"
    );
    expect(await summary(nothing)).toBe("Estimated Cost$0.00Nothing to buy");
    expect(totalCostSuffix(load)).toBe(" · $0.50 + 2 unpriced");
  });

  it("gives each section, line and row its own cost, and nothing before it is known", async () => {
    const section = (deckId: string) =>
      render(createElement(SectionCost, { load, deckId }));
    expect(await section("deck-1")).toBe("$0.50 + 1 unpriced");
    expect(await section("deck-2")).toBe("");
    const line = (editionId: string) =>
      render(createElement(LineCost, { load, deckId: "deck-1", editionId }));
    expect(await line("a")).toBe("$0.50 · $0.25 each");
    expect(await line("b")).toBe("No price");
    expect(await render(createElement(RowCost, { load, editionId: "a" }))).toBe(
      "$0.50"
    );
    for (const kind of ["checking", "unavailable"] as const)
      expect(
        await render(
          createElement(LineCost, {
            load: { kind },
            deckId: "deck-1",
            editionId: "a",
          })
        )
      ).toBe("");
  });
});
