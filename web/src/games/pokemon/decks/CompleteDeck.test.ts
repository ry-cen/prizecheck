// @vitest-environment jsdom
import React, { act, createElement as h } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import {
  getWantList,
  type WantList,
  type WantListLine,
} from "../want_list_generated";
import type { FriendCopy } from "../social_generated";
import type { DeckLine } from "./deckListModel";
import { CompleteDeck } from "./CompleteDeck";
import { pendingApi, useBorrowMatches } from "./useBorrowMatches";

vi.mock("../../../ui/ScrollArea", () => ({
  ScrollArea: ({ children }: { children: React.ReactNode }) =>
    h("div", null, children),
}));
vi.mock("../../../ui/Toast", () => ({ useToast: () => ({ show: vi.fn() }) }));
vi.mock("./useBorrowMatches", async (original) => ({
  ...(await original<typeof import("./useBorrowMatches")>()),
  useBorrowMatches: vi.fn(),
}));
vi.mock("../want_list_generated", async (original) => ({
  ...(await original<typeof import("../want_list_generated")>()),
  getWantList: vi.fn(),
}));
const drafts = vi.hoisted(() => ({
  drafts: [] as unknown[],
  review: vi.fn(),
}));
vi.mock("../loans/BorrowDrafts", () => ({
  copyCard: (copy: FriendCopy) => copy,
  AskChip: () => h("button", null, "Ask chip"),
  useBorrowDrafts: () => drafts,
}));
const swap = vi.hoisted(() => ({
  busy: false,
  swap: vi.fn(),
  apply: vi.fn(),
}));
vi.mock("./useWantListSwap", async (original) => ({
  ...(await original<typeof import("./useWantListSwap")>()),
  useWantListSwap: () => swap,
}));
const trade = vi.hoisted(() => ({
  state: { kind: "loading" } as { kind: string; rules?: Map<string, string> },
  busy: false,
  setRule: vi.fn(),
}));
vi.mock("./useTradeWants", () => ({ useTradeWants: () => trade }));
vi.mock("./WantListCost", async () => {
  const { createContext } = await import("react");
  return {
    WantListCostContext: createContext(null),
    useWantListCost: () => ({ kind: "unavailable" }),
    LineCost: () => null,
  };
});

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const deck = "00000000-0000-4000-8000-000000000001";
const iono: WantListLine = {
  edition_id: "A",
  name: "Iono",
  set_id: "PAL",
  set_name: "Paldea Evolved",
  collector_number: "185",
  descriptor: {},
  image_url: null,
  quantity: "2",
  held: "0",
  spare: "0",
  other_decks: "0",
  counted_from: [],
  lent: "0",
  borrowed: "0",
  owned: "0",
  need: "2",
};
const candy: WantListLine = {
  ...iono,
  edition_id: "B",
  name: "Rare Candy",
  collector_number: "191",
  need: "1",
  quantity: "1",
};
const misty: FriendCopy = {
  collector_id: "misty",
  handle: "misty",
  display_name: "Misty",
  edition_id: "B",
  name: "Rare Candy",
  set_code: "PAL",
  collector_number: "191",
  descriptor: {},
  other_printing: false,
  spare: "4",
  in_deck: "0",
};

function wantList(lines: WantListLine[]): WantList {
  const toGet = lines.reduce((n, line) => n + Number(line.need), 0);
  return {
    deck_id: deck,
    want_list_counting: "all_at_once",
    settings_revision: 1,
    owner_revision: 1,
    deck_lists_digest: "pins",
    decks: [{ id: deck, name: "Charizard" }],
    sections: [
      {
        deck_id: deck,
        name: "Charizard",
        deck_list_revision: 1,
        to_get: String(toGet),
        lines,
      },
    ],
    combined: [],
    to_get: String(toGet),
  };
}

/** A Deck List line none of whose copies are in the Deck: `elsewhere` owned in a Box, `missing` not owned. */
function deckLine(name: string, elsewhere: bigint, missing = 0n): DeckLine {
  return {
    line: {
      edition_id: name,
      name,
      set_name: "Paldea Evolved",
      collector_number: "001",
    },
    variant: "Normal",
    quantity: elsewhere + missing,
    here: 0n,
    elsewhere,
    missing,
    lent: 0n,
    places: elsewhere
      ? [
          {
            name: "Box",
            kind: "storage_leaf",
            quantity: elsewhere,
            label: "Box",
          },
        ]
      : [],
  } as unknown as DeckLine;
}

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
beforeEach(() => {
  HTMLDialogElement.prototype.showModal = function () {
    this.setAttribute("open", "");
  };
  HTMLDialogElement.prototype.close = function () {
    this.removeAttribute("open");
  };
  vi.mocked(useBorrowMatches).mockReturnValue({
    friends: {
      kind: "ready",
      hasFriends: true,
      pending: false,
      byCard: new Map([["B", [misty]]]),
    },
    pending: pendingApi({ kind: "idle" }, vi.fn()),
  });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.clearAllMocks();
  drafts.drafts = [];
  trade.state = { kind: "loading" };
});

type Props = Parameters<typeof CompleteDeck>[0];
function props(overrides: Partial<Props> = {}): Props {
  return {
    open: true,
    onClose: vi.fn(),
    returnFocus: { current: null },
    deckId: deck,
    pins: "1:1:1",
    // 2 Ultra Ball owned elsewhere, and the Want List's 2 Iono and 1 Rare Candy not owned.
    lines: [
      deckLine("Ultra Ball", 2n),
      deckLine("Iono", 0n, 2n),
      deckLine("Rare Candy", 0n, 1n),
    ],
    toGet: 3n,
    onGather: vi.fn(),
    buy: h("button", null, "Buy Missing"),
    cheaper: null,
    onWantList: vi.fn(),
    ...overrides,
  };
}

async function render(p: Props) {
  await act(async () => root.render(h(CompleteDeck, p)));
}

/** The ways the panel shows, by the name of their heading's button. */
const ways = () =>
  [...host.querySelectorAll("h3 button")].map((button) => button.textContent);

const button = (name: string | RegExp) =>
  [...host.querySelectorAll("button")].find((each) => {
    const label = each.getAttribute("aria-label") ?? each.textContent ?? "";
    return typeof name === "string" ? label === name : name.test(label);
  });

test("nothing is read until the panel first opens", async () => {
  vi.mocked(getWantList).mockResolvedValue(wantList([iono, candy]));
  await render(props({ open: false }));
  expect(getWantList).not.toHaveBeenCalled();
  await render(props({ open: true }));
  expect(getWantList).toHaveBeenCalledTimes(1);
  // Closing again keeps the read, and the Swap state with it.
  await render(props({ open: false }));
  await render(props({ open: true }));
  expect(getWantList).toHaveBeenCalledTimes(1);
});

test("the ways come best first, each counting its copies", async () => {
  iono.swap = {
    edition_id: "C",
    set_code: "PAL",
    collector_number: "254",
    descriptor: {},
    count: "2",
    listed: "0",
  };
  try {
    vi.mocked(getWantList).mockResolvedValue(wantList([iono, candy]));
    await render(props());
    expect(host.textContent).toContain("5 cards to go.");
    expect(ways()).toEqual([
      "Gather from Your Collection · 2",
      "Switch to a Version You Own · 2",
      "Borrow from Friends · 1",
      "Buy the Rest · 3",
    ]);
  } finally {
    delete iono.swap;
  }
});

test("the panel counts the copies missing from the Deck, not to_get plus the copies owned elsewhere", async () => {
  vi.mocked(getWantList).mockResolvedValue(wantList([iono]));
  // Every Deck built at once: to_get already counts the 2 Iono another Deck keeps, which are owned elsewhere.
  await render(props({ lines: [deckLine("Iono", 2n)], toGet: 2n }));
  expect(host.textContent).toContain("2 cards to go.");
  expect(ways()).toEqual([
    "Gather from Your Collection · 2",
    "Buy the Rest · 2",
  ]);
});

test("a way with nothing in it is left out", async () => {
  vi.mocked(useBorrowMatches).mockReturnValue({
    friends: {
      kind: "ready",
      hasFriends: true,
      pending: false,
      byCard: new Map(),
    },
    pending: pendingApi({ kind: "idle" }, vi.fn()),
  });
  vi.mocked(getWantList).mockResolvedValue(wantList([iono]));
  await render(props({ lines: [deckLine("Iono", 0n, 2n)], toGet: 2n }));
  expect(ways()).toEqual(["Buy the Rest · 2"]);
});

test("a complete Deck says so and shows no way", async () => {
  vi.mocked(getWantList).mockResolvedValue(wantList([]));
  await render(props({ lines: [deckLine("Iono", 0n)], toGet: 0n }));
  expect(host.textContent).toContain("This Deck is complete.");
  expect(ways()).toEqual([]);
});

test("a way's cards show once its name is pressed", async () => {
  vi.mocked(getWantList).mockResolvedValue(wantList([iono, candy]));
  await render(props());
  const gather = host.querySelector<HTMLButtonElement>("h3 button")!;
  const cards = document.getElementById(gather.getAttribute("aria-controls")!)!;
  expect(gather.getAttribute("aria-expanded")).toBe("false");
  expect(cards.hidden).toBe(true);
  await act(async () => gather.click());
  expect(gather.getAttribute("aria-expanded")).toBe("true");
  expect(cards.hidden).toBe(false);
  expect(cards.textContent).toContain("2× Ultra Ball");
  expect(cards.textContent).toContain("Box");
});

test("Swap closes the panel before it swaps, so its Undo toast can be reached", async () => {
  iono.swap = {
    edition_id: "C",
    set_code: "PAL",
    collector_number: "254",
    descriptor: {},
    count: "2",
    listed: "0",
  };
  try {
    vi.mocked(getWantList).mockResolvedValue(wantList([iono]));
    const p = props();
    await render(p);
    await act(async () => button(/^Swap 2 Iono /)!.click());
    expect(p.onClose).toHaveBeenCalledTimes(1);
    expect(swap.swap).toHaveBeenCalledWith(
      expect.objectContaining({ deck_id: deck }),
      iono
    );
  } finally {
    delete iono.swap;
  }
});

test("Gather all and Open in Want List hand over to the builder", async () => {
  vi.mocked(getWantList).mockResolvedValue(wantList([iono]));
  const p = props();
  await render(p);
  await act(async () => button("Gather All")!.click());
  expect(p.onGather).toHaveBeenCalledTimes(1);
  await act(async () => button("Open in Want List")!.click());
  expect(p.onClose).toHaveBeenCalled();
  expect(p.onWantList).toHaveBeenCalledTimes(1);
});

test("a Borrow Request For this Deck waits in Borrow from friends, and Review closes the panel and opens it", async () => {
  vi.mocked(getWantList).mockResolvedValue(wantList([iono, candy]));
  drafts.drafts = [
    {
      friend: { collector_id: "misty", display_name: "Misty", handle: null },
      lines: [{ edition_id: "B", quantity: 1, deck }],
      deckId: deck,
      deckChosen: false,
      returnBy: "",
      replaces: null,
    },
    {
      friend: { collector_id: "brock", display_name: "Brock", handle: null },
      lines: [{ edition_id: "Z", quantity: 2, deck: "another" }],
      deckId: "another",
      deckChosen: false,
      returnBy: "",
      replaces: null,
    },
  ];
  const opener = document.createElement("button");
  const p = props({ returnFocus: { current: opener } });
  await render(p);
  const waiting = host.querySelector('[aria-label="Borrow Requests to send"]')!;
  expect(waiting.textContent).toBe("Borrow Request to Misty1 cardReview");
  await act(async () => button("Review Borrow Request to Misty")!.click());
  expect(p.onClose).toHaveBeenCalledTimes(1);
  expect(drafts.review).toHaveBeenCalledWith("misty", opener);
});

test("Buy the rest's cards carry their Will accept select", async () => {
  vi.mocked(getWantList).mockResolvedValue(wantList([iono, candy]));
  trade.state = { kind: "ready", rules: new Map([["A", "identity"]]) };
  await render(props());
  const selects = [...host.querySelectorAll("select")].map((select) => [
    select.getAttribute("aria-label"),
    select.value,
  ]);
  expect(selects).toEqual([
    [
      "Will accept for Iono (Paldea Evolved · 185 · Unspecified Variant)",
      "identity",
    ],
    [
      "Will accept for Rare Candy (Paldea Evolved · 191 · Unspecified Variant)",
      "edition",
    ],
  ]);
});

test("a Borrow Request For this Deck still shows once Friends have nothing left to lend", async () => {
  vi.mocked(useBorrowMatches).mockReturnValue({
    friends: {
      kind: "ready",
      hasFriends: true,
      pending: false,
      byCard: new Map(),
    },
    pending: pendingApi({ kind: "idle" }, vi.fn()),
  });
  vi.mocked(getWantList).mockResolvedValue(wantList([iono, candy]));
  drafts.drafts = [
    {
      friend: { collector_id: "misty", display_name: "Misty", handle: null },
      lines: [{ edition_id: "B", quantity: 1, deck }],
      deckId: deck,
      deckChosen: false,
      returnBy: "",
      replaces: null,
    },
  ];
  await render(props());
  expect(ways()).not.toContain("Borrow from Friends · 0");
  expect(
    host.querySelector('[aria-label="Borrow Requests to send"]')?.textContent
  ).toBe("Borrow Request to Misty1 cardReview");
});
