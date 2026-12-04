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
} from "./decks";
import { GatherDialog } from "./GatherDialog";
import type { Quantity } from "./quantity";

const list: PickList = {
  listRevision: 4,
  rows: [
    {
      editionId: "sprite",
      elsewhere: "2" as Quantity,
      sources: [
        {
          locationId: "binder",
          path: "Binder",
          deck: false,
          available: "2" as Quantity,
          committed: "0" as Quantity,
          version: 7,
          suggested: "2" as Quantity,
          shortBy: "0" as Quantity,
        },
      ],
    },
  ],
};

/** A Gather route that moves each key's copies once, as the API does, and can lose its next answer or refuse. */
function wants() {
  const moved = new Map<string, GatherItem[]>();
  const keys: string[] = [];
  let next: "lose" | "refuse" | null = null;
  const port = {
    owner: "owner",
    pickList: async () => list,
    gather: async (
      input: { items: GatherItem[] },
      options: { idempotencyKey: string }
    ) => {
      keys.push(options.idempotencyKey);
      const answer = next;
      next = null;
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
    then(answer: "lose" | "refuse") {
      next = answer;
    },
  };
}

let root: ReturnType<typeof createRoot>;
let host: HTMLDivElement;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  // jsdom has no modal dialogs: opening and closing only flip `open`.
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

async function open(port: DeckWants, onConfirmed = vi.fn()) {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () =>
    root.render(
      createElement(GatherDialog, {
        open: true,
        wants: port,
        deckId: "deck",
        lines: [],
        returnFocus: createRef<HTMLElement>(),
        onClose: () => {},
        onConfirmed,
        onChanged: () => {},
      })
    )
  );
  return onConfirmed;
}

async function confirmAll() {
  const button = [...host.querySelectorAll("button")].find(
    (b) => b.textContent === "Confirm all"
  )!;
  await act(async () => button.click());
}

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
