// @vitest-environment jsdom
// Buy on TCGplayer (#1013) as a collector sees it, over the fixture Decks: First Light needs 2 Quiet Resolve and 2 Foil
// Ember Scouts, a card that also comes in Standard.
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ToastProvider } from "../../ui/Toast";
import { freshLibrary } from "./catalog";
import { DecksView } from "./DecksView";
import type {
  DeckBuy,
  DeckReader,
  DeckWants,
  DeckWriter,
  WantList,
  WantListBuy,
} from "./decks";
import type { DeckLists } from "./decklist";
import {
  collectionFixtureReader,
  resetCollectionFixtures,
} from "./local/collectionFixtures";
import { deckFixture } from "./local/deckFixtures";
import { changeFixtureDeckLine } from "./local/deckTestHooks";
import { fixtureReader } from "./local/fixtures";
import { wantsFixture } from "./local/wantFixtures";
import { quantity } from "./quantity";

let decks: DeckReader & DeckWriter;
let wants: DeckWants;
let root: Root;
let host: HTMLDivElement;
let want: string | undefined;
let id: string;
const wantListCost = vi.fn<DeckWants["wantListCost"]>();
const wantList = vi.fn<DeckWants["wantList"]>();
const buyDeck = vi.fn<DeckWants["buyDeck"]>();
const buyWantList = vi.fn<DeckWants["buyWantList"]>();
const decklists = {
  owner: "a",
  exportText: async () => ({ text: "2 Ember Scout", copies: quantity(2) }),
} as unknown as DeckLists;

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
  // jsdom has no layout and no modal dialogs.
  vi.spyOn(Element.prototype, "getClientRects").mockReturnValue([
    {},
  ] as unknown as DOMRectList);
  Object.assign(HTMLDialogElement.prototype, {
    showModal(this: HTMLDialogElement) {
      this.open = true;
    },
    close(this: HTMLDialogElement) {
      this.open = false;
    },
  });
  resetCollectionFixtures();
  decks = { ...deckFixture("a") };
  const fixture = wantsFixture("a");
  wantList.mockReset().mockImplementation(fixture.wantList);
  buyDeck.mockReset().mockImplementation(fixture.buyDeck);
  buyWantList.mockReset().mockImplementation(fixture.buyWantList);
  wantListCost.mockReset().mockImplementation(fixture.wantListCost);
  wants = { ...fixture, wantList, wantListCost, buyDeck, buyWantList };
  want = undefined;
  id = "deck-1";
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const catalog = fixtureReader();
const collection = collectionFixtureReader("a");
const settle = () =>
  act(async () => {
    await vi.runAllTimersAsync();
  });
async function show() {
  await act(async () =>
    root.render(
      createElement(
        ToastProvider,
        null,
        createElement(DecksView, {
          reader: decks,
          writer: decks,
          catalog,
          library: freshLibrary,
          onLibrary: () => {},
          collection,
          inventoryRevision: 1,
          id,
          tab: "deck",
          layout: "rows",
          wants,
          want,
          decklists,
          onLayout: () => {},
          navigate: () => {},
          confirmed: () => {},
          onWantList: () => {},
          deckHref: () => "#",
          gathered: () => {},
          onPutAway: () => {},
          onReload: () => {},
        })
      )
    )
  );
  await settle();
}
const dialog = () => {
  const open = host.querySelectorAll<HTMLDialogElement>("dialog[open]");
  expect(open).toHaveLength(1);
  return open[0];
};
const button = (name: string, within: Element = host) =>
  [...within.querySelectorAll<HTMLElement>("button")].find(
    (each) => (each.getAttribute("aria-label") ?? each.textContent) === name
  ) as HTMLButtonElement;
const press = async (name: string, within?: Element) => {
  await act(async () => button(name, within).click());
  await settle();
};
const title = () => dialog().querySelector("h2")!.textContent;
const radio = (name: string) =>
  [...dialog().querySelectorAll("label")]
    .find((label) => label.textContent!.startsWith(name))!
    .querySelector("input")!;
const headings = () =>
  [...dialog().querySelectorAll("h4")].map((h) => h.textContent);

describe("Complete Deck's Buy the Rest", () => {
  it("lists what no copy covers and opens the not-owned export on it, from one read", async () => {
    await show();
    expect(wantList).not.toHaveBeenCalled();
    await press("Complete Deck 7");
    const way = [...dialog().querySelectorAll("section")].find((section) =>
      section.textContent!.startsWith("Buy the Rest · 4")
    )!;
    expect(way.textContent).toContain("Cards you don't own yet");
    expect(way.textContent).toContain(
      "Counted as Every Deck Built at Once. Each spare copy counts toward one Deck only, oldest Deck first."
    );
    expect(
      [...way.querySelectorAll('ul[aria-label="Cards to buy"] > li')].map(
        (li) => li.textContent
      )
    ).toEqual([
      expect.stringContaining("2× Ember Scout"),
      expect.stringContaining("2× Quiet Resolve"),
    ]);

    await press("Buy Missing", way);
    expect(title()).toBe("Export");
    expect(
      button("TCGplayer Mass Entry", dialog()).getAttribute("aria-checked")
    ).toBe("true");
    expect(radio("Cards You Don't Own (4)").checked).toBe(true);
    expect(wantList).toHaveBeenCalledTimes(1);

    await press("Prepare TCGplayer Export", dialog());
    expect(buyDeck.mock.calls.map(([deck, scope]) => [deck, scope])).toEqual([
      ["deck-1", "not_owned"],
    ]);
    expect(headings()).toEqual(["Main List", "Foil List"]);

    // Closing the export goes back to the button that led here.
    await press("Close export", dialog());
    expect(document.activeElement).toBe(button("Complete Deck 7"));
  });

  it("isn't offered when nothing needs buying", async () => {
    // Every copy it is short of is in the Blue or Red binder.
    changeFixtureDeckLine("a", "deck-1", "2", 2);
    changeFixtureDeckLine("a", "deck-1", "3", 0);
    await show();
    await press("Complete Deck 3");
    expect(dialog().textContent).toContain("Gather from Your Collection");
    expect(dialog().textContent).not.toContain("Buy the Rest");
  });

  it("says when the read fails, and reads again on Retry", async () => {
    wantList.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    await show();
    await press("Complete Deck 7");
    expect(dialog().textContent).toContain(
      "What this Deck needs couldn't be loaded."
    );
    expect(dialog().textContent).not.toContain("Buy the Rest");
    await press("Retry", dialog());
    expect(dialog().textContent).toContain("Buy the Rest · 4");
  });

  it("waits while a Deck List edit is unsaved", async () => {
    await show();
    await press("Complete Deck 7");
    // A save that doesn't answer, made from the page behind the panel.
    decks.changeDeckList = () => new Promise(() => {});
    await act(async () => button("Close Complete Deck", dialog()).click());
    const add = host.querySelector<HTMLElement>(
      'button[aria-label^="Add one"]'
    )!;
    await act(async () => add.click());
    await press("Complete Deck 7");
    expect(button("Buy Missing", dialog()).disabled).toBe(true);
    expect(dialog().textContent).toContain(
      "Wait for this Deck's missing count."
    );
  });
});

describe("Buy the Rest's costs", () => {
  /** The Deck's 2 Foil Ember Scouts, at $1,234.50 each, and 2 Quiet Resolve without a price. */
  const costs = [
    "2× Ember ScoutFL 001 · Foil$2,469.00 · $1,234.50 each",
    "2× Quiet ResolveFL 002 · StandardNo price",
  ];
  const lines = () =>
    [...dialog().querySelectorAll('ul[aria-label="Cards to buy"] > li')].map(
      (li) => li.textContent
    );

  it("shows each card's cost, read once and only while the panel is open", async () => {
    await show();
    await press("Export");
    expect(wantListCost).not.toHaveBeenCalled();
    await press("Close export", dialog());
    await press("Complete Deck 7");
    expect(lines()).toEqual(costs);
    expect(wantListCost.mock.calls.map(([deck]) => deck)).toEqual(["deck-1"]);
    await press("Buy Missing", dialog());
    expect(wantListCost).toHaveBeenCalledTimes(1);
    expect(dialog().textContent).not.toMatch(/estimated/i);
  });

  it("drops a cost read for a later Want List, and reads the list again once", async () => {
    await show();
    // The Deck List changes elsewhere between the panel's two reads.
    wantListCost.mockImplementationOnce(async (...args) => {
      changeFixtureDeckLine("a", "deck-1", "2", 5);
      return wantsFixture("a").wantListCost(...args);
    });
    await press("Complete Deck 7");
    await settle();
    expect(lines()[0]).toBe(
      "3× Ember ScoutFL 001 · Foil$3,703.50 · $1,234.50 each"
    );
    expect(wantList).toHaveBeenCalledTimes(2);
    expect(wantListCost).toHaveBeenCalledTimes(2);
  });

  it("stops at one reread when the cost still doesn't match", async () => {
    const fixture = wantsFixture("a");
    wantListCost.mockImplementation(async (...args) => ({
      ...(await fixture.wantListCost(...args)),
      owner_revision: 99,
    }));
    await show();
    await press("Complete Deck 7");
    await settle();
    await settle();
    expect(wantList).toHaveBeenCalledTimes(2);
    expect(wantListCost).toHaveBeenCalledTimes(2);
    expect(lines()).toHaveLength(2);
    expect(dialog().textContent).not.toContain("$");
    expect(button("Buy Missing", dialog()).disabled).toBe(false);
  });

  it.each(["failure", "slow"] as const)(
    "keeps the cards and Buy Missing after a %s of the prices",
    async (scenario) => {
      wantListCost.mockImplementation(
        wantsFixture("a", "normal", scenario).wantListCost
      );
      await show();
      await press("Complete Deck 7");
      expect(lines()).toHaveLength(2);
      expect(wantList).toHaveBeenCalledTimes(1);
      await press("Buy Missing", dialog());
      expect(title()).toBe("Export");
    }
  );
});

describe("the builder's Export", () => {
  it("opens on the Deck List's text, and offers what's missing or the whole Deck List to TCGplayer", async () => {
    await show();
    await press("Export");
    expect(dialog().querySelector("textarea")!.value).toBe("2 Ember Scout");
    await press("TCGplayer Mass Entry", dialog());
    expect(radio("Cards You Don't Own (4)").checked).toBe(true);
    await act(async () => radio("The Whole Deck List (9)").click());
    await press("Prepare TCGplayer Export", dialog());
    expect(buyDeck.mock.calls.map(([deck, scope]) => [deck, scope])).toEqual([
      ["deck-1", "deck_list"],
    ]);
    expect(dialog().textContent).toContain("3 Printings, 5 copies.");
    expect(dialog().textContent).toContain("1 Printing, 4 copies.");
  });

  it("has nothing to prepare when every card is owned", async () => {
    id = "deck-2";
    await show();
    await press("Export");
    await press("TCGplayer Mass Entry", dialog());
    expect(dialog().textContent).toContain(
      "You own every card on this Deck List."
    );
    expect(button("Prepare TCGplayer Export", dialog()).disabled).toBe(true);
    expect(wantList).not.toHaveBeenCalled();
  });

  it("waits, and never says every card is owned, while a card added to a complete Deck is unsaved", async () => {
    // Only the 2 Standard Ember Scouts in it stay listed.
    for (const line of ["2", "3", "retained"])
      changeFixtureDeckLine("a", "deck-1", line, 0);
    await show();
    expect(button("Complete")).toBeDefined();
    decks.changeDeckList = () => new Promise(() => {});
    const add = host.querySelector<HTMLElement>(
      'button[aria-label^="Add one"]'
    )!;
    await act(async () => add.click());
    await press("Export");
    await press("TCGplayer Mass Entry", dialog());
    expect(dialog().textContent).not.toContain("You own every card");
    expect(dialog().textContent).toContain(
      "Wait for this Deck's missing count before exporting cards."
    );
  });

  it("drops an export prepared for another state, and reads the Deck and its need again", async () => {
    await show();
    await press("Export");
    await press("TCGplayer Mass Entry", dialog());
    // The Deck List changes elsewhere before the export is prepared.
    changeFixtureDeckLine("a", "deck-1", "3", 5);
    await press("Prepare TCGplayer Export", dialog());
    expect(dialog().textContent).not.toContain("Ready to open");
    expect(radio("Cards You Don't Own (7)").checked).toBe(true);
    await press("Prepare TCGplayer Export", dialog());
    expect(dialog().textContent).toContain("1 Printing, 5 copies.");
  });

  it.each<[string, Partial<DeckBuy>]>([
    ["the Collection", { ownerRevision: 99 }],
    ["the Deck List", { listRevision: 99 }],
    ["the counting setting", { settingsRevision: 99 }],
  ])("never shows an export for another state of %s", async (_, moved) => {
    const fixture = wantsFixture("a");
    buyDeck.mockImplementation(async (...args) => ({
      ...(await fixture.buyDeck(...args)),
      ...moved,
    }));
    await show();
    await press("Export");
    await press("TCGplayer Mass Entry", dialog());
    const reads = wantList.mock.calls.length;
    await press("Prepare TCGplayer Export", dialog());
    expect(dialog().textContent).not.toContain("Ready to open");
    expect(wantList.mock.calls.length).toBe(reads + 1);
  });
});

describe("the Want List's Buy on TCGplayer", () => {
  beforeEach(() => {
    id = "";
    want = "";
  });

  it("prepares every Deck's need as it opens, and says what the estimated costs are", async () => {
    await show();
    await press("Buy on TCGplayer");
    expect(title()).toBe("Buy the Want List Total");
    expect(dialog().textContent).toContain(
      "4 cards, counted as Every Deck Built at Once."
    );
    expect(headings()).toEqual(["Main List", "Foil List"]);
    expect(dialog().textContent).toContain(
      "Opening TCGplayer does not buy anything and shows no price for these cards."
    );
    expect(dialog().textContent).toContain(
      "Estimated costs on the Want List are market prices in USD and exclude shipping and taxes."
    );
  });

  it("names the Deck it is scoped to, and is off when that Deck needs nothing", async () => {
    want = "deck-1";
    await show();
    await press("Buy on TCGplayer");
    expect(title()).toBe("Buy What First Light Needs");
    expect(buyWantList.mock.calls.map(([deck]) => deck)).toEqual(["deck-1"]);
    await press("Close TCGplayer Export", dialog());

    want = "deck-2";
    await show();
    expect(button("Buy on TCGplayer").disabled).toBe(true);
  });

  it.each<[string, Partial<WantListBuy & WantList>]>([
    ["the Collection", { ownerRevision: 99 }],
    ["a Deck List", { listsDigest: "moved" }],
    ["the counting setting", { settingsRevision: 99 }],
  ])(
    "drops an export for another state of %s, and reads the Want List again",
    async (_, moved) => {
      const fixture = wantsFixture("a");
      const elsewhere = () => {
        wantList.mockImplementation(async (...args) => ({
          ...(await fixture.wantList(...args))!,
          ...moved,
        }));
        buyWantList.mockImplementation(async (...args) => ({
          ...(await fixture.buyWantList(...args)),
          ...moved,
        }));
      };
      await show();
      elsewhere();
      await press("Buy on TCGplayer");
      expect(dialog().textContent).toContain(
        "The Want List changed; export again"
      );
      expect(dialog().textContent).not.toContain("Ready to open");
      await press("Prepare TCGplayer Export", dialog());
      expect(dialog().textContent).toContain("Ready to open");
    }
  );
});

describe("the Want List's costs", () => {
  beforeEach(() => {
    id = "";
    want = "";
  });
  const page = () => host.textContent!;

  it("shows the total, each Deck's, each line's and each combined row's", async () => {
    await show();
    expect(page()).toContain(
      "Estimated Cost$2,469.002/4 cards priced2 cards without a price, not counted"
    );
    expect(page()).toContain("4 cards to get$2,469.00 + 2 unpriced");
    expect(page()).toContain("Need 2 of 4$2,469.00 · $1,234.50 each");
    expect(page()).toContain(
      "Combined Total (Decks Only) · 4 cards · $2,469.00 + 2 unpriced"
    );
    expect(page()).toContain("First Light 2$2,469.00");
    expect(page()).toContain("First Light 2No price");

    want = "deck-1";
    await show();
    expect(page()).toContain("Estimated Cost$2,469.00");
    expect(wantListCost.mock.calls.map(([deck]) => deck)).toEqual([
      null,
      "deck-1",
    ]);
  });
});
