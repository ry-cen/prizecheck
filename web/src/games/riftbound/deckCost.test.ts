// @vitest-environment jsdom
import { act, createElement as h } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { figureText } from "../../prices/DeckCostLine";
import type {
  DeckCost,
  DeckCostSettled,
  ReadDeckCost,
} from "../../prices/useDeckCost";
import {
  RiftboundDeckCost,
  useCostsToComplete,
  useEditorCost,
} from "./deckCost";
import { DeckEdits } from "./deckEdits";
import {
  DeckError,
  type DeckDetail,
  type DeckIndex,
  type DeckListState,
} from "./decks";
import { deckFixture } from "./local/deckFixtures";
import { changeFixtureDeckLine } from "./local/deckTestHooks";
import { fixtureDeckCost } from "./local/deckCostFixtures";
import { quantity } from "./quantity";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
let root: Root | null = null;
beforeEach(() => void vi.useFakeTimers());
afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  vi.useRealTimers();
});

const signal = () => new AbortController().signal;
const cost = (
  toComplete: string,
  revisions: Partial<DeckCost> = {}
): DeckCost => {
  const figure = {
    status: "priced" as const,
    total_copies: "2",
    priced_copies: "1",
    display_amount: toComplete,
  };
  return {
    ...figure,
    owner_revision: 1,
    deck_list_revision: 1,
    settings_revision: 1,
    deck_list_cost: figure,
    cost_to_complete: figure,
    ...revisions,
  };
};
/** Costs a test answers by hand: every read in the order it was sent. */
function heldCosts() {
  const sent: {
    deckId: string;
    signal: AbortSignal;
    resolve: (cost: DeckCost) => void;
    reject: (cause: unknown) => void;
  }[] = [];
  const read: ReadDeckCost = (deckId, signal) =>
    new Promise((resolve, reject) =>
      sent.push({ deckId, signal, resolve, reject })
    );
  return { sent, read, ids: () => sent.map((each) => each.deckId) };
}

const index = (
  cards: Record<string, number>,
  ownerRevision = 1
): DeckIndex => ({
  ownerRevision,
  decks: Object.entries(cards).map(([id, copies]) => ({
    id,
    name: id,
    version: 1,
    cardCount: quantity(copies),
    cover: null,
  })),
});
function decksList(read: ReadDeckCost) {
  let words: (string | null)[] = [];
  function Probe({ listing }: { listing?: DeckIndex }) {
    const costOf = useCostsToComplete(listing);
    words = (listing?.decks ?? []).map(costOf);
    return null;
  }
  root = createRoot(document.createElement("div"));
  return {
    show: (listing?: DeckIndex) =>
      act(async () =>
        root!.render(
          h(RiftboundDeckCost, { value: read }, h(Probe, { listing }))
        )
      ),
    words: () => words,
  };
}
const CHECKING = "Checking prices…";
const UNAVAILABLE = "Price to complete unavailable";

it("the Decks list reads two costs at a time, top first, and skips an empty Deck", async () => {
  const costs = heldCosts();
  const list = decksList(costs.read);
  await list.show(index({ a: 1, empty: 0, b: 2, c: 3, d: 4 }));
  expect(costs.ids()).toEqual(["a", "b"]);
  expect(list.words()).toEqual([CHECKING, null, CHECKING, CHECKING, CHECKING]);
  await act(async () => costs.sent[1].resolve(cost("$2.00")));
  expect(costs.ids()).toEqual(["a", "b", "c"]);
  // One that fails says so on its own tile, and the next one still goes.
  await act(async () => costs.sent[0].reject(new Error("offline")));
  expect(costs.ids()).toEqual(["a", "b", "c", "d"]);
  expect(list.words()).toEqual([
    UNAVAILABLE,
    null,
    "$2.00 to complete (1/2 priced)",
    CHECKING,
    CHECKING,
  ]);
  // One that never answers is given up 3.5 seconds after it was sent.
  await act(async () => vi.advanceTimersByTime(3_500));
  expect(costs.sent[2].signal.aborted).toBe(true);
  expect(list.words().slice(3)).toEqual([UNAVAILABLE, UNAVAILABLE]);
});

it("a new listing drops every earlier cost, answered or on its way, and an older inventory's is never shown", async () => {
  const costs = heldCosts();
  const list = decksList(costs.read);
  await list.show(index({ a: 1, b: 2 }));
  await act(async () => costs.sent[0].resolve(cost("$1.00")));
  expect(list.words()[0]).toContain("$1.00");
  // One Deck's answer for a new listing doesn't bring back another's earlier one.
  await list.show(index({ a: 1, b: 2 }));
  await act(async () => costs.sent[3].resolve(cost("$5.00")));
  expect(list.words()).toEqual([CHECKING, "$5.00 to complete (1/2 priced)"]);
  // The listing is being read again.
  await list.show(undefined);
  expect(costs.sent[2].signal.aborted).toBe(true);
  await list.show(index({ a: 1, b: 2 }, 2));
  expect(list.words()).toEqual([CHECKING, CHECKING]);
  expect(costs.ids()).toEqual(["a", "b", "a", "b", "a", "b"]);
  await act(async () => costs.sent[2].resolve(cost("$9.00")));
  await act(async () => costs.sent[4].resolve(cost("$3.00")));
  await act(async () =>
    costs.sent[5].resolve(cost("$4.00", { owner_revision: 2 }))
  );
  expect(list.words()).toEqual([UNAVAILABLE, "$4.00 to complete (1/2 priced)"]);
});

const detail = (patch: Partial<DeckDetail> = {}): DeckDetail => ({
  location: {
    id: "deck",
    name: "Deck",
    kind: "deck",
    parent_id: null,
    version: 1,
    depth: 1,
  },
  listRevision: 1,
  lines: [],
  coverId: null,
  ownerRevision: 1,
  ...patch,
});
function editor({
  first = detail(),
  reread = async () => null,
}: {
  first?: DeckDetail;
  reread?: () => Promise<DeckDetail | null>;
} = {}) {
  const costs = heldCosts();
  const saves: {
    resolve: (state: DeckListState) => void;
    reject: (cause: unknown) => void;
  }[] = [];
  let props = { shown: true, counting: undefined as number | undefined };
  let settled: DeckCostSettled | undefined;
  const edits = new DeckEdits(
    first,
    {
      changeDeckList: () =>
        new Promise((resolve, reject) => saves.push({ resolve, reject })),
    },
    () => draw()
  );
  const reader = { deck: vi.fn(reread) };
  function Probe(now: typeof props) {
    settled = useEditorCost({ edits, reader, ...now });
    return null;
  }
  const draw = () =>
    root!.render(
      h(RiftboundDeckCost, { value: costs.read }, h(Probe, { ...props }))
    );
  root = createRoot(document.createElement("div"));
  return {
    ...costs,
    saves,
    edits,
    reader,
    settled: () => settled,
    show: (patch: Partial<typeof props> = {}) =>
      act(async () => {
        props = { ...props, ...patch };
        draw();
      }),
  };
}

it("the deck builder's cost is checked while an edit is on its way, unavailable while it waits for Retry, and read for each saved revision", async () => {
  const page = editor();
  await page.show();
  await act(async () => page.sent[0].resolve(cost("$1.00")));
  expect(page.settled()).toEqual({ kind: "cost", cost: cost("$1.00") });

  await act(async () => page.edits.adjust("e-1", 1n));
  expect(page.settled()).toBeNull();
  await act(async () => page.saves[0].reject(new Error("offline")));
  expect(page.settled()).toEqual({ kind: "unavailable" });
  await act(async () => page.edits.retry());
  expect(page.settled()).toBeNull();
  expect(page.sent).toHaveLength(1);
  await act(async () => page.saves[1].resolve({ listRevision: 2, lines: [] }));
  expect(page.sent).toHaveLength(2);
  // An answer for the Deck List before the edit is never shown.
  await act(async () => page.sent[1].resolve(cost("$1.00")));
  expect(page.settled()).toEqual({ kind: "unavailable" });

  // Hidden behind the Library, nothing is read; shown again, it is.
  await page.show({ shown: false });
  await page.show({ shown: true });
  await act(async () =>
    page.sent[2].resolve(cost("$2.00", { deck_list_revision: 2 }))
  );
  expect(page.settled()?.kind).toBe("cost");
});

it("a Deck that doesn't exist yet or any more has no cost", async () => {
  const page = editor({
    first: detail({ location: { ...detail().location, id: "" } }),
  });
  await page.show();
  expect(page.settled()).toBeUndefined();
  expect(page.sent).toHaveLength(0);
  await act(async () => page.edits.missing());
  expect(page.settled()).toBeUndefined();

  await act(async () => root!.unmount());
  const deleted = editor();
  await deleted.show();
  await act(async () => deleted.edits.adjust("e-1", 1n));
  await act(async () =>
    deleted.saves[0].reject(new DeckError("DECK_NOT_FOUND"))
  );
  expect(deleted.settled()).toBeUndefined();
});

it("a cost for a Deck changed elsewhere reads the Deck again, and is unavailable when that fails", async () => {
  const page = editor({ reread: async () => detail({ listRevision: 3 }) });
  await page.show();
  const newer = cost("$3.00", { deck_list_revision: 3 });
  await act(async () => page.sent[0].resolve(newer));
  expect(page.reader.deck).toHaveBeenCalledTimes(1);
  expect(page.edits.detail.listRevision).toBe(3);
  await act(async () => page.sent[1].resolve(newer));
  expect(page.settled()).toEqual({ kind: "cost", cost: newer });

  await act(async () => root!.unmount());
  const offline = editor({
    reread: () => Promise.reject(new Error("offline")),
  });
  await offline.show();
  await act(async () => offline.sent[0].resolve(newer));
  expect(offline.settled()).toEqual({ kind: "unavailable" });
});

it("a Deck read again for its cost never replaces a newer one", async () => {
  let answer!: (deck: DeckDetail) => void;
  const page = editor({
    reread: () => new Promise((resolve) => (answer = resolve)),
  });
  await page.show();
  await act(async () =>
    page.sent[0].resolve(cost("$2.00", { owner_revision: 2 }))
  );
  // Copies moved here meanwhile, and the page has read the Deck since.
  await act(async () => page.edits.acceptRead(detail({ ownerRevision: 3 })));
  await act(async () => answer(detail({ ownerRevision: 2 })));
  expect(page.edits.detail.ownerRevision).toBe(3);
});

it("a Want List read at a newer setting reads the cost again, once, and later settings are followed too", async () => {
  const page = editor();
  await page.show();
  await act(async () => page.sent[0].resolve(cost("$1.00")));
  await page.show({ counting: 1 });
  expect(page.sent).toHaveLength(1);
  await page.show({ counting: 2 });
  expect(page.settled()).toBeNull();
  expect(page.sent).toHaveLength(2);
  const at = (setting: number) => cost("$2.00", { settings_revision: setting });
  await act(async () => page.sent[1].resolve(at(2)));
  expect(page.settled()).toEqual({ kind: "cost", cost: at(2) });

  // Changed once more elsewhere: the next cost names it, and is asked for again at it without reading the Deck.
  await page.show({ shown: false });
  await page.show({ shown: true });
  await act(async () => page.sent[2].resolve(at(3)));
  await act(async () => page.sent[3].resolve(at(3)));
  expect(page.settled()).toEqual({ kind: "cost", cost: at(3) });
  expect(page.reader.deck).not.toHaveBeenCalled();
});

it("the fixture costs are worked out from the fixture Deck, and follow ?prices=", async () => {
  vi.useRealTimers();
  deckFixture("a");
  const read = fixtureDeckCost("a", "normal", "normal");
  const words = async () => {
    const { deck_list_cost, cost_to_complete, ...held } = await read(
      "deck-1",
      signal()
    );
    return [
      figureText(held, "deck"),
      figureText(deck_list_cost, "deck"),
      figureText(cost_to_complete, "to complete"),
    ];
  };
  // Held: two at $0.25. Listed: those, four at $1,234.50 and three with no price. Two of the four and two of the three
  // are still needed; the retained card is loose in a Binder.
  expect(await words()).toEqual([
    "$0.50 deck (2/2 priced)",
    "$4,938.50 deck (6/9 priced)",
    "$2,469.00 to complete (2/4 priced)",
  ]);
  changeFixtureDeckLine("a", "deck-1", "1", 12);
  expect(await words()).toEqual([
    "$0.50 deck (2/2 priced)",
    "$4,941.00 deck (16/19 priced)",
    "$2,470.25 to complete (7/9 priced)",
  ]);
  await expect(
    fixtureDeckCost("a", "normal", "failure")("deck-1", signal())
  ).rejects.toThrow("Synthetic");
});
