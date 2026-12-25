// @vitest-environment jsdom
import { act, createElement, Fragment } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { MoveError } from "../../moves_generated";
import { ToastProvider } from "../../ui/Toast";
import type { SurplusCard } from "../../workspace/surplus";
import type { CollectionReader, LocationNode } from "./collection";
import type { DeckDetail, DeckWants, PutAwayResult } from "./decks";
import type { Quantity } from "./quantity";
import { usePutAway } from "./usePutAway";

const card = (editionId: string, quantity: bigint, version = 7) =>
  ({
    editionId,
    name: editionId,
    edition: "OGN 001 · Normal",
    imageUrl: null,
    quantity,
    version,
  }) satisfies SurplusCard;
const node = (id: string, name: string, kind = "storage_leaf") =>
  ({
    id,
    name,
    kind,
    parent_id: null,
    version: 1,
    depth: 1,
    copyCount: "0" as Quantity,
  }) as LocationNode;
type Sent = Parameters<DeckWants["putAway"]>[0] & { key: string };
type Answer = PutAwayResult | Error | Promise<PutAwayResult>;
const moved = (copies: string): PutAwayResult => ({
  ownerRevision: 2,
  copies: copies as Quantity,
});

let surplus: SurplusCard[] | Error;
let surplusReads: number;
let locations: LocationNode[] | Error;
let locationReads: number;
let answers: Answer[];
let sent: Sent[];
let settlements: (PutAwayResult | null | Error)[];
let settled: Sent[];
let props: {
  unsaved: boolean;
  shown: boolean;
  name: string;
  revision: number;
};
const onStale = vi.fn();
const onPutAway = vi.fn();
let root: ReturnType<typeof createRoot>;
let host: HTMLDivElement;

const wants = {
  owner: "owner",
  surplus: async () => {
    surplusReads++;
    if (surplus instanceof Error) throw surplus;
    return surplus;
  },
  putAway: async (
    input: Omit<Sent, "key">,
    options: { idempotencyKey: string }
  ) => {
    sent.push({ ...input, key: options.idempotencyKey });
    const answer = await answers.shift();
    if (!answer || answer instanceof Error) throw answer;
    return answer;
  },
  earlierPutAway: async (
    input: Omit<Sent, "key">,
    options: { idempotencyKey: string }
  ) => {
    settled.push({ ...input, key: options.idempotencyKey });
    const settlement = settlements.shift()!;
    if (settlement instanceof Error) throw settlement;
    return settlement;
  },
} as unknown as DeckWants;
const collection = {
  scope: "riftbound",
  owner: "owner",
  locations: async () => {
    locationReads++;
    if (locations instanceof Error) throw locations;
    return { nodes: locations, ownerRevision: 1 };
  },
} as unknown as CollectionReader;
const deck = (name: string): DeckDetail => ({
  location: node("deck", name, "deck"),
  listRevision: 1,
  lines: [],
  coverId: null,
  ownerRevision: 1,
});

function Harness({ unsaved, shown, name, revision }: typeof props) {
  const { group, dialog } = usePutAway({
    wants,
    collection,
    detail: deck(name),
    ownerRevision: revision,
    shown,
    layout: "rows",
    unsaved,
    onStale,
    onPutAway,
  });
  return createElement(Fragment, null, group, dialog);
}
const render = (next: Partial<typeof props> = {}) =>
  act(async () => {
    props = { ...props, ...next };
    root.render(
      createElement(ToastProvider, null, createElement(Harness, props))
    );
  });

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  Object.defineProperties(HTMLDialogElement.prototype, {
    showModal: {
      configurable: true,
      value(this: HTMLDialogElement) {
        this.open = true;
      },
    },
    close: {
      configurable: true,
      value(this: HTMLDialogElement) {
        this.open = false;
      },
    },
  });
  surplus = [card("sprite", 3n), card("knight", 2n)];
  surplusReads = locationReads = 0;
  locations = [node("box", "Box"), node("shelf", "Shelf")];
  answers = [];
  sent = [];
  settlements = [];
  settled = [];
  props = { unsaved: false, shown: true, name: "Morning", revision: 1 };
  onStale.mockReset();
  onPutAway.mockReset();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const dialog = () => document.querySelector("dialog");
const button = (name: string, scope: ParentNode = document) =>
  [...scope.querySelectorAll("button")].find(
    (each) => (each.getAttribute("aria-label") ?? each.textContent) === name
  );
const press = (name: string, scope?: ParentNode) =>
  act(async () => button(name, scope)!.click());
const alerts = () =>
  [...document.querySelectorAll('[role="alert"]')]
    .map((alert) => alert.textContent)
    .filter(Boolean);
async function openAll(destination = "Box") {
  await press("Put Away All");
  await press(destination, dialog()!);
}

it("puts every surplus card away under one key, and one pressed card alone", async () => {
  await render();
  answers = [moved("5"), moved("2")];
  await openAll();
  await press("Put Away 5 Copies", dialog()!);
  expect(dialog()).toBeNull();
  await press(
    "knight, OGN 001 · Normal: 2 copies surplus, in this Deck, not on the Deck List"
  );
  await press("Shelf", dialog()!);
  await press("Put Away 2 Copies", dialog()!);
  expect(
    sent.map(({ items, destinationId }) => [
      destinationId,
      ...items.map((item) => [item.edition_id, item.quantity]),
    ])
  ).toEqual([
    ["box", ["sprite", "3"], ["knight", "2"]],
    ["shelf", ["knight", "2"]],
  ]);
  expect(sent[0].key).not.toBe(sent[1].key);
  expect(onPutAway.mock.calls.map(([, message]) => message)).toEqual([
    "Put away 5 copies to Box.",
    "Put away 2 copies to Shelf.",
  ]);
  // The Undo names the Deck as it is called when the Undo is pressed.
  await render({ name: "Evening" });
  expect(onPutAway.mock.calls[0][2]()).toBe(
    "Undo returned 5 copies to Evening. They're surplus again, not on its Deck List."
  );
});

it("counts the copies in the dialog exactly, one as one and any above 2^53", async () => {
  surplus = [card("sprite", 9007199254740993n), card("knight", 1n)];
  await render();
  await openAll();
  expect(dialog()!.querySelector("h2")!.textContent).toBe(
    "Put Away 9,007,199,254,740,994 Copies"
  );
  expect(dialog()!.textContent).toContain(
    "9,007,199,254,740,994 copies will move."
  );
  await press("Cancel", dialog()!);
  await press(
    "knight, OGN 001 · Normal: 1 copy surplus, in this Deck, not on the Deck List"
  );
  await press("Box", dialog()!);
  expect(dialog()!.querySelector("h2")!.textContent).toBe("Put Away 1 Copy");
  expect(dialog()!.textContent).toContain("1 copy will move.");
  answers = [moved("1")];
  await press("Put Away 1 Copy", dialog()!);
  expect(sent[0].items).toMatchObject([
    { edition_id: "knight", quantity: "1" },
  ]);
});

it("sends one request for a double press, and keeps the dialog open until it is answered", async () => {
  await render();
  let answer!: (result: PutAwayResult) => void;
  answers = [new Promise((resolve) => (answer = resolve))];
  await openAll();
  await act(async () => {
    const confirm = button("Put Away 5 Copies", dialog()!)!;
    confirm.click();
    confirm.click();
  });
  await press("Put Away 5 Copies", dialog()!);
  await press("Cancel", dialog()!);
  expect(dialog()).not.toBeNull();
  await act(async () => answer(moved("5")));
  expect(dialog()).toBeNull();
  expect(sent).toHaveLength(1);
  expect(onPutAway).toHaveBeenCalledTimes(1);
});

it("keeps the key of a request with no answer, also after closing, until the copies or the Location differ", async () => {
  await render();
  answers = [new TypeError("Failed to fetch"), new MoveError(503, "DOWN")];
  await openAll();
  await press("Put Away 5 Copies", dialog()!);
  expect(alerts()).toEqual([
    "Put away may not have finished. Try again to check safely: nothing moves twice.",
  ]);
  await press("Cancel", dialog()!);
  await openAll();
  expect(alerts()).toEqual([]);
  await press("Put Away 5 Copies", dialog()!);
  // Nothing came of it, so another Location is a new Put Away.
  answers = [moved("5")];
  settlements = [null];
  await press("Shelf", dialog()!);
  await press("Put Away 5 Copies", dialog()!);
  expect(sent[1].key).toBe(sent[0].key);
  expect(settled).toEqual([sent[0]]);
  expect(sent[2].key).not.toBe(sent[0].key);
  expect(onStale).not.toHaveBeenCalled();
});

it("says where the copies went when a lost answer is found out by choosing another Location", async () => {
  await render();
  answers = [new TypeError("Failed to fetch")];
  await openAll();
  await press("Put Away 5 Copies", dialog()!);
  // The answer about the first one is lost too: nothing else is sent.
  settlements = [new TypeError("Failed to fetch"), moved("5")];
  await press("Shelf", dialog()!);
  await press("Put Away 5 Copies", dialog()!);
  expect(alerts()).toEqual([
    "Put away may not have finished. Try again to check safely: nothing moves twice.",
  ]);
  await press("Put Away 5 Copies", dialog()!);
  expect(sent).toHaveLength(1);
  expect(settled).toEqual([sent[0], sent[0]]);
  expect(dialog()).toBeNull();
  expect(onPutAway.mock.calls.map(([, message]) => message)).toEqual([
    "Put away 5 copies to Box.",
  ]);
});

it.each([
  [
    new TypeError("Failed to fetch"),
    "Put away may not have finished. Check Morning before trying again.",
  ],
  [
    new MoveError(409, "STALE_HOLDING"),
    "Put away couldn't be completed, so nothing moved out of Morning.",
  ],
])(
  "says a failure after the collector left the Deck (%s)",
  async (failure, message) => {
    await render();
    let fail!: (error: Error) => void;
    answers = [new Promise((_resolve, reject) => (fail = reject))];
    await openAll();
    await press("Put Away 5 Copies", dialog()!);
    await act(async () => root.render(createElement(ToastProvider, null)));
    await act(async () => fail(failure));
    expect(document.body.textContent).toContain(message);
  }
);

it("reads the surplus again when the copies change while Deck List changes aren't saved", async () => {
  await render({ unsaved: true });
  const before = surplusReads;
  await render({ revision: 2 });
  expect(surplusReads).toBe(before + 1);
});

it("reads the Deck again after a refusal and offers what is surplus now under a new key", async () => {
  await render();
  answers = [new MoveError(409, "STALE_HOLDING"), moved("1")];
  await openAll();
  surplus = [card("sprite", 1n, 9)];
  await press("Put Away 5 Copies", dialog()!);
  expect(alerts()).toEqual([
    "These copies changed since the Deck was read, so nothing moved. The Deck has been refreshed: check the surplus and try again.",
  ]);
  expect(onStale).toHaveBeenCalledTimes(1);
  await press("Put Away 1 Copy", dialog()!);
  expect(sent[1].key).not.toBe(sent[0].key);
  expect(sent[1].items).toMatchObject([
    { edition_id: "sprite", quantity: "1", expected_version: 9 },
  ]);
});

it("closes when a refusal leaves nothing to put away, and still says nothing moved", async () => {
  await render();
  answers = [new MoveError(409, "STALE_HOLDING")];
  await openAll();
  surplus = [];
  await press("Put Away 5 Copies", dialog()!);
  expect(dialog()).toBeNull();
  expect(button("Put Away All")).toBeUndefined();
  expect(document.body.textContent).toContain("so nothing moved");
});

it("reads the Locations again when the destination can't hold cards any more", async () => {
  await render();
  answers = [
    new MoveError(404, "LOCATION_NOT_FOUND", { destination_id: "box" }),
  ];
  await openAll();
  locations = [node("shelf", "Shelf")];
  await press("Put Away 5 Copies", dialog()!);
  expect(alerts()).toEqual([
    "Box can no longer hold cards, so nothing moved. Choose another Location.",
  ]);
  expect(button("Box", dialog()!)).toBeUndefined();
  expect(button("Put Away", dialog()!)!.disabled).toBe(true);
});

it("moves nothing while Deck List changes aren't saved", async () => {
  await render();
  await openAll();
  await render({ unsaved: true });
  await press("Put Away 5 Copies", dialog()!);
  expect(sent).toEqual([]);
  expect(alerts()).toEqual([
    "Your Deck List changes aren't saved yet, so nothing moved. Try again once they are.",
  ]);
  answers = [moved("5")];
  await render({ unsaved: false });
  await press("Put Away 5 Copies", dialog()!);
  expect(sent).toHaveLength(1);
});

it("reads the Locations on each opening, and says when it can't", async () => {
  await render();
  expect(locationReads).toBe(0);
  locations = new Error("down");
  await press("Put Away All");
  expect(alerts()).toEqual([
    "Your Locations couldn't be loaded. Close this and try again.",
  ]);
  await press("Cancel", dialog()!);
  locations = [node("box", "Box")];
  await press("Put Away All");
  expect(alerts()).toEqual([]);
  expect(button("Box", dialog()!)).toBeDefined();
});

it("offers Retry in the group's place when the surplus can't be read", async () => {
  surplus = new Error("down");
  await render();
  expect(alerts()).toEqual(["Surplus copies couldn't be loaded.Retry"]);
  surplus = [card("sprite", 1n)];
  await press("Retry");
  expect(alerts()).toEqual([]);
  expect(button("Put Away All")).toBeDefined();
});

it("reads nothing off the Deck tab, and closes with it", async () => {
  await render({ shown: false });
  expect(surplusReads).toBe(0);
  await render({ shown: true });
  await press("Put Away All");
  await render({ shown: false });
  expect(dialog()).toBeNull();
});
