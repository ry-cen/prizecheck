// @vitest-environment jsdom
import { act, createElement, createRef } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  GatherRefused,
  type DeckWants,
  type GatherItem,
  type GatherResult,
  type PickList,
  type PickRow,
} from "./decks";
import { GatherDialog } from "./GatherDialog";
import type { Quantity } from "./quantity";

const row = (editionId: string, version = 7): PickRow => ({
  editionId,
  elsewhere: "2" as Quantity,
  sources: [
    {
      locationId: "binder",
      path: "Binder",
      deck: false,
      available: "2" as Quantity,
      committed: "0" as Quantity,
      version,
      suggested: "2" as Quantity,
      shortBy: "0" as Quantity,
    },
  ],
});
const list: PickList = { listRevision: 4, rows: [row("sprite")] };
const both: PickList = {
  listRevision: 4,
  rows: [row("knight"), row("sprite")],
};
const spriteItem = (expectedVersion: number): GatherItem => ({
  sourceId: "binder",
  editionId: "sprite",
  quantity: "2" as Quantity,
  expectedVersion,
});

/** A Gather route that moves each key's copies once, as the API does, and can lose its next answer, refuse or wait. Each
 * read of the Pick List answers the next of `lists`, and the last from then on. */
function wants(...lists: PickList[]) {
  const moved = new Map<string, GatherItem[]>();
  const keys: string[] = [];
  let next: "lose" | "refuse" | Promise<void> | null = null;
  const port = {
    owner: "owner",
    pickList: async () =>
      lists.length > 1 ? lists.shift()! : (lists[0] ?? list),
    gather: async (
      input: { items: GatherItem[] },
      options: { idempotencyKey: string }
    ) => {
      keys.push(options.idempotencyKey);
      const answer = next;
      next = null;
      if (answer instanceof Promise) await answer;
      if (answer === "refuse") throw new GatherRefused("STALE_HOLDING");
      if (!moved.has(options.idempotencyKey))
        moved.set(options.idempotencyKey, input.items);
      if (answer === "lose") throw new Error("No answer");
      return { copies: "2" } as unknown as GatherResult;
    },
  } as unknown as DeckWants;
  return {
    port,
    keys,
    moved,
    then(answer: "lose" | "refuse" | Promise<void>) {
      next = answer;
    },
  };
}

let root: ReturnType<typeof createRoot>;
let host: HTMLDivElement;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  // jsdom has no modal dialogs, where opening and closing only flip `open`, and doesn't scroll.
  Element.prototype.scrollIntoView = vi.fn();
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
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function open(
  port: DeckWants,
  focusEdition: string | null = null,
  onConfirmed = vi.fn()
) {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await show(port, focusEdition, onConfirmed);
  return onConfirmed;
}
const show = (
  port: DeckWants,
  focusEdition: string | null,
  onConfirmed = vi.fn(),
  shown = true
) =>
  act(async () =>
    root.render(
      createElement(GatherDialog, {
        open: shown,
        wants: port,
        deckId: "deck",
        lines: [],
        focusEdition,
        returnFocus: createRef<HTMLElement>(),
        onClose: () => {},
        onConfirmed,
        onChanged: () => {},
      })
    )
  );

const button = (name: string) =>
  [...host.querySelectorAll("button")].find((b) => b.textContent === name)!;
const press = (name: string) => act(async () => button(name).click());
const confirmAll = () => press("Confirm All");
/** The rows' checkboxes, in the Pick List's order. */
const boxes = () => [
  ...host.querySelectorAll<HTMLInputElement>("input[type=checkbox]"),
];
const ticks = () => boxes().map((box) => box.checked);

it("presses Confirm all again under the same key after an answer that never came, so the copies move once", async () => {
  const api = wants();
  const confirmed = await open(api.port);
  api.then("lose");
  await confirmAll();
  expect(host.querySelector("[role=alert]")?.textContent).toBe(
    "Gathering may not have finished. Press the same button again to check safely."
  );
  await confirmAll();
  expect(api.keys).toHaveLength(2);
  expect(api.keys[1]).toBe(api.keys[0]);
  expect(api.moved.size).toBe(1);
  expect(confirmed).toHaveBeenCalledOnce();
});

it("sends a new key after a refusal, which moved nothing", async () => {
  const api = wants();
  await open(api.port);
  api.then("refuse");
  await confirmAll();
  await confirmAll();
  expect(api.keys).toHaveLength(2);
  expect(api.keys[1]).not.toBe(api.keys[0]);
});

it("starts with only the copy sheet's card ticked and focused, and Confirm Picked moves only its copies", async () => {
  const api = wants(both);
  const confirmed = await open(api.port, "sprite");
  expect(ticks()).toEqual([false, true]);
  expect(document.activeElement).toBe(boxes()[1]);
  await press("Confirm 1 Picked");
  expect([...api.moved.values()]).toEqual([[spriteItem(7)]]);
  expect(confirmed).toHaveBeenCalledOnce();
});

it("starts with nothing ticked when the copy sheet's card has no copies left to gather", async () => {
  await open(wants({ listRevision: 5, rows: [row("knight")] }).port, "sprite");
  expect(ticks()).toEqual([false]);
  expect(button("Confirm Picked").disabled).toBe(true);
});

it("sends one request for two quick presses", async () => {
  const api = wants(both);
  const confirmed = await open(api.port, "sprite");
  let answer!: () => void;
  api.then(new Promise<void>((resolve) => (answer = resolve)));
  await press("Confirm 1 Picked");
  await press("Confirm 1 Picked");
  await act(async () => answer());
  expect(api.keys).toHaveLength(1);
  expect(confirmed).toHaveBeenCalledOnce();
});

it("keeps the card ticked after a refusal and confirms it from the list read again", async () => {
  const api = wants(both, {
    listRevision: 5,
    rows: [row("knight", 8), row("sprite", 8)],
  });
  await open(api.port, "sprite");
  api.then("refuse");
  await press("Confirm 1 Picked");
  expect(host.querySelector("[role=alert]")?.textContent).toContain(
    "nothing was moved"
  );
  expect(api.moved.size).toBe(0);
  expect(ticks()).toEqual([false, true]);
  await press("Confirm 1 Picked");
  expect([...api.moved.values()]).toEqual([[spriteItem(8)]]);
});

it.each(["before", "after"])(
  "doesn't lose focus while it reads again when an earlier opening's list came %s it closed",
  async (when) => {
    const { port } = wants();
    const answers: ((read: PickList) => void)[] = [];
    port.pickList = () => new Promise((resolve) => answers.push(resolve));
    await open(port);
    if (when === "before") await act(async () => answers[0](both));
    await show(port, null, vi.fn(), false);
    if (when === "after") await act(async () => answers[0](both));
    const opener = document.createElement("button");
    host.before(opener);
    opener.focus();
    await show(port, "sprite");
    // jsdom lays nothing out, so the dialog finds no control of its own to focus while it loads.
    expect(document.activeElement).toBe(opener);
    opener.remove();
    await act(async () => answers[1](both));
    expect(document.activeElement).toBe(boxes()[1]);
  }
);
