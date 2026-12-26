// @vitest-environment jsdom
// What a Riftbound Deck shows when it is reopened, before it is read again (#1042, #1082): what the collector left, or
// nothing when a change on its way or unanswered leaves that unknown.
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, createElement, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { freshLibrary } from "./catalog";
import type { DeckLists } from "./decklist";
import type { DeckReader, DeckWriter } from "./decks";
import { DecksView } from "./DecksView";
import {
  collectionFixtureReader,
  resetCollectionFixtures,
} from "./local/collectionFixtures";
import { deckFixture } from "./local/deckFixtures";
import { changeFixtureDeckCover } from "./local/deckTestHooks";
import { fixtureReader } from "./local/fixtures";
import { ZERO } from "./quantity";
import { ToastProvider } from "../../ui/Toast";

const DECK = "deck-1";
const signal = new AbortController().signal;
let root: Root;
let open: (id: string) => void;
let server: ReturnType<typeof deckFixture>;
/** What the page's requests come to: a lost one is applied without an answer, and a held one waits before it is sent. */
let next: { cover?: "lost" | "held"; list?: "lost" | "held" };
let reads: "answered" | "held" | "gone";
let held: Promise<void>;
let release: () => void;
const hold = () => {
  held = new Promise((resolve) => (release = resolve));
};

const settle = () =>
  act(async () => void (await vi.advanceTimersByTimeAsync(500)));
const button = (name: string) =>
  [...document.querySelectorAll("button")].find(
    (b) => b.getAttribute("aria-label") === name || b.textContent === name
  );
const press = async (name: string) => {
  const found = button(name);
  if (!found) throw new Error(`No button "${name}"`);
  await act(async () => found.click());
  await settle();
};
const lines = () =>
  [...document.querySelectorAll('button[aria-label^="Edit "]')].map((b) =>
    b.getAttribute("aria-label")!
  );
/** The Deck as the server has it. Its answer takes time, which only passes here. */
const deck = async () => {
  const answer = server.deck(DECK, signal);
  await settle();
  return (await answer)!;
};
const loading = () => document.body.textContent!.includes("Loading Deck…");
/** Leaves the Deck for My Decks and opens it again with its read held. */
const reopen = async () => {
  await act(async () => open(""));
  await settle();
  reads = "held";
  await act(async () => open(DECK));
  await settle();
};

beforeEach(async () => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
  HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
    this.open = true;
  };
  HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
    this.open = false;
  };
  Element.prototype.scrollIntoView ??= () => {};
  resetCollectionFixtures();
  server = deckFixture("a");
  next = {};
  reads = "answered";
  hold();
  async function answer<T>(kind: "cover" | "list", send: () => Promise<T>) {
    const fate = next[kind];
    delete next[kind];
    if (fate === "held") await held;
    const result = await send();
    if (fate === "lost") throw new TypeError("Response lost");
    return result;
  }
  const api: DeckReader & DeckWriter = Object.assign(
    Object.create(server) as typeof server,
    {
      deck: async (id: string, s: AbortSignal) => {
        if (reads === "held") await held;
        return reads === "gone" ? null : server.deck(id, s);
      },
      setDeckCover: ((...args) =>
        answer("cover", () =>
          server.setDeckCover(...args)
        )) as DeckWriter["setDeckCover"],
      changeDeckList: ((...args) =>
        answer("list", () =>
          server.changeDeckList(...args)
        )) as DeckWriter["changeDeckList"],
    }
  );
  // The pasted list is always the Deck's first line alone.
  const decklists: DeckLists = {
    owner: "a",
    review: async () => {
      const now = (await server.deck(DECK, signal))!;
      const current = now.lines.map((l) => ({
        editionId: l.edition.id,
        quantity: l.quantity,
      }));
      return {
        lines: [],
        ignored: [],
        deckList: [current[0]],
        cards: current[0].quantity,
        toResolve: 0,
        replace: {
          deckId: DECK,
          name: now.location.name,
          listRevision: now.listRevision,
          current,
          changes: current.slice(1).map((l) => ({ ...l, quantity: ZERO })),
        },
      };
    },
    importDeck: () => Promise.reject(new Error("not used")),
    exportText: () => Promise.reject(new Error("not used")),
  };
  const catalog = fixtureReader();
  const collection = collectionFixtureReader("a");
  function App() {
    const [id, setId] = useState(DECK);
    open = setId;
    return createElement(DecksView, {
      reader: api,
      writer: api,
      catalog,
      library: freshLibrary,
      onLibrary: () => {},
      collection,
      decklists,
      inventoryRevision: 1,
      id,
      tab: "deck",
      layout: "rows",
      onLayout: () => {},
      navigate: setId,
      confirmed: () => {},
      onWantList: () => {},
      deckHref: () => "#",
      gathered: () => {},
      onPutAway: () => {},
      onReload: () => {},
    });
  }
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () =>
    root.render(createElement(ToastProvider, null, createElement(App)))
  );
  await settle();
  expect(lines().length).toBeGreaterThan(1);
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("shows an answered cover at once, and checks the next pick against it", async () => {
  await press(lines()[0]);
  await press("Set as Cover");
  const first = (await deck()).coverId;
  expect(first).not.toBeNull();
  await reopen();
  expect(loading()).toBe(false);
  await press(lines()[1]);
  await press("Set as Cover");
  const second = (await deck()).coverId;
  expect(second).not.toBeNull();
  expect(second).not.toBe(first);
});

it.each([
  [
    "a cover that got no answer",
    async () => {
      await press(lines()[0]);
      await press("Set as Cover");
      next.cover = "lost";
      await press("Remove as Cover");
      expect((await deck()).coverId).toBeNull();
    },
  ],
  [
    "a cover on its way",
    async () => {
      await press(lines()[0]);
      next.cover = "held";
      await press("Set as Cover");
    },
  ],
  [
    "a refused cover being read again",
    async () => {
      await press(lines()[0]);
      changeFixtureDeckCover(
        "a",
        DECK,
        (await deck()).lines.at(-1)!.edition.id
      );
      reads = "held";
      await press("Set as Cover");
    },
  ],
  [
    "a Deck List change on its way",
    async () => {
      await press(lines()[0]);
      next.list = "held";
      await press("Increase quantity");
    },
  ],
  [
    "an Undo that got no answer",
    async () => {
      const before = (await deck()).lines;
      await press(lines()[0]);
      await press("Increase quantity");
      expect((await deck()).lines).not.toEqual(before);
      next.list = "lost";
      await press("Undo");
      expect((await deck()).lines).toEqual(before);
    },
  ],
  [
    "a Replace that got no answer",
    async () => {
      await press("Import");
      const text = document.querySelector("textarea")!;
      await act(async () => {
        Object.getOwnPropertyDescriptor(
          HTMLTextAreaElement.prototype,
          "value"
        )!.set!.call(text, "1 Card");
        text.dispatchEvent(new Event("input", { bubbles: true }));
      });
      await press("Check List");
      next.list = "lost";
      await press("Replace Deck List");
      expect((await deck()).lines).toHaveLength(1);
    },
  ],
])("shows nothing older after %s, until it is read", async (_, change) => {
  await change();
  await reopen();
  expect(loading()).toBe(true);
  expect(lines()).toEqual([]);
  reads = "answered";
  release();
  await settle();
  expect(lines()).toHaveLength((await deck()).lines.length);
});

it("shows a Deck again at once when a read has settled an unanswered cover", async () => {
  await press(lines()[0]);
  next.cover = "lost";
  await press("Set as Cover");
  await reopen();
  expect(loading()).toBe(true);
  reads = "answered";
  release();
  await settle();
  hold();
  await reopen();
  expect(loading()).toBe(false);
  expect(lines().length).toBeGreaterThan(1);
});

it("doesn't bring back a Deck found deleted", async () => {
  await press(lines()[0]);
  changeFixtureDeckCover("a", DECK, (await deck()).lines.at(-1)!.edition.id);
  reads = "gone";
  await press("Set as Cover");
  await reopen();
  expect(lines()).toEqual([]);
});
