// The stale banner on the Riftbound Collection and Decks (#748): it shows only a change made in another tab, window or
// device, never one of the tab's own reads, and Reload clears the Collection selection.
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { JSDOM } from "jsdom";
import {
  emptyCollectionQuery,
  type CollectionQuery,
  type CollectionReader,
} from "./collection";
import {
  collectionFixtureReader,
  resetCollectionFixtures,
} from "./local/collectionFixtures";
import { freshLibrary } from "./catalog";
import { CollectionView } from "./CollectionView";
import { DecksView } from "./DecksView";
import { ToastProvider } from "../../ui/Toast";
import { deckFixture } from "./local/deckFixtures";
import { fixtureReader } from "./local/fixtures";
import { ZERO } from "./quantity";
import type { DeckReader, DeckWants, DeckWriter } from "./decks";

const STALE = "Your collection has changed since this view loaded.";

let dom: JSDOM;
let root: Root;
let channels: { name: string; onmessage: ((e: unknown) => void) | null }[];
/** The owner revision every read answers at: a change confirmed anywhere raises it. */
let owner: { revision: number };

beforeEach(() => {
  vi.useFakeTimers();
  dom = new JSDOM('<div id="root"></div>');
  Object.defineProperty(dom.window, "matchMedia", {
    value: () => ({
      matches: false,
      addEventListener() {},
      removeEventListener() {},
    }),
  });
  channels = [];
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
  resetCollectionFixtures();
  owner = { revision: 1 };
  root = createRoot(document.getElementById("root")!);
});
afterEach(async () => {
  await act(async () => root.unmount());
  dom.window.close();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const settle = () =>
  act(async () => {
    await vi.runAllTimersAsync();
  });
const banner = () => (document.body.textContent ?? "").includes(STALE);
/** A change another tab confirmed reaches this one on the collector's channel. */
const elsewhere = (revision: number) =>
  act(async () => {
    owner.revision = revision;
    for (const channel of channels)
      channel.onmessage?.({ data: { revision, game: "riftbound" } });
  });

/** The fixture Collection, answering at the owner's revision and counting Location tree reads. */
function sharedCollection() {
  const fixture = collectionFixtureReader("a");
  const reads = { tree: 0 };
  const reader: CollectionReader = {
    ...fixture,
    locations: async (signal) => {
      reads.tree++;
      return {
        ...(await fixture.locations(signal)),
        ownerRevision: owner.revision,
      };
    },
    list: async (query, signal) => ({
      ...(await fixture.list(query, signal)),
      ownerRevision: owner.revision,
    }),
    revision: async () => ({ owner_revision: owner.revision }),
  };
  return { reader, reads };
}

function collection(reader: CollectionReader) {
  const view = { revision: 1 };
  const render = (
    active: boolean,
    query: CollectionQuery = emptyCollectionQuery
  ) =>
    act(async () =>
      root.render(
        createElement(CollectionView, {
          reader,
          catalog: fixtureReader(),
          revision: view.revision,
          active,
          query,
          onQuery: () => {},
          hrefFor: () => "#",
          onCatalog: () => {},
          // As the app does, Reload reads every view again at the next render.
          onReload: () => {
            view.revision++;
          },
        })
      )
    );
  return render;
}

it("shows a Collection that was hidden while another tab changed it without the banner, reading it again quietly", async () => {
  const { reader } = sharedCollection();
  const render = collection(reader);
  await render(true);
  await settle();
  await render(false);
  await elsewhere(2);
  await render(true);
  expect(banner()).toBe(false);
  await settle();
  expect(banner()).toBe(false);
  // The quiet read did land: a later change is still noticed.
  await elsewhere(3);
  expect(banner()).toBe(true);
});

it("compares the Location tree's own revision: tiles read again after a change elsewhere leave the older tree stale", async () => {
  const { reader, reads } = sharedCollection();
  const render = collection(reader);
  await render(true);
  await settle();
  const tree = reads.tree;
  owner.revision = 2;
  await render(true, { ...emptyCollectionQuery, search: "a" });
  await settle();
  expect(reads.tree).toBe(tree);
  expect(banner()).toBe(true);
});

it("clears the Collection selection on Reload", async () => {
  const { reader } = sharedCollection();
  const render = collection(reader);
  await render(true);
  await settle();
  const pressed = () =>
    document.querySelectorAll(
      'section[aria-label="Collection results"] [aria-pressed="true"]'
    );
  const tile = document.querySelector<HTMLButtonElement>(
    'section[aria-label="Collection results"] li button'
  )!;
  await act(async () => tile.click());
  expect(pressed()).toHaveLength(1);
  await elsewhere(2);
  expect(banner()).toBe(true);
  const reload = [...document.querySelectorAll("button")].find(
    (b) => b.textContent === "Reload"
  )!;
  await act(async () => reload.click());
  await render(true);
  await settle();
  expect(pressed()).toHaveLength(0);
  expect(banner()).toBe(false);
});

/** The fixture Decks, answering at the owner's revision, with a Want List that takes a moment to read. */
function decks() {
  const base = deckFixture("a");
  const reader: DeckReader & DeckWriter = Object.assign(Object.create(base), {
    owner: base.owner,
    decks: async (signal: AbortSignal) => ({
      ...(await base.decks(signal)),
      ownerRevision: owner.revision,
    }),
    deck: async (id: string, signal: AbortSignal) => {
      const deck = await base.deck(id, signal);
      return deck && { ...deck, ownerRevision: owner.revision };
    },
  });
  const wants: DeckWants = {
    owner: "a",
    wantList: async (deckId) => {
      const revision = owner.revision;
      await new Promise((resolve) => setTimeout(resolve, 50));
      return {
        counting: "all_at_once",
        deckId,
        decks: [],
        sections: [],
        combined: [],
        toGet: ZERO,
        ownerRevision: revision,
        settingsRevision: 1,
        listsDigest: "d",
      };
    },
    wantListCost: () => Promise.reject(new Error("not used")),
    buyDeck: () => Promise.reject(new Error("not used")),
    buyWantList: () => Promise.reject(new Error("not used")),
    pickList: async () => ({ listRevision: 1, rows: [] }),
    gather: () => Promise.reject(new Error("not used")),
    surplus: async () => [],
    putAway: () => Promise.reject(new Error("not used")),
    earlierPutAway: () => Promise.reject(new Error("not used")),
  };
  const { reader: collection } = sharedCollection();
  return (id: string, inventoryRevision: number, want?: string) =>
    act(async () =>
      root.render(
        createElement(
          ToastProvider,
          null,
          createElement(DecksView, {
            reader,
            writer: reader,
            catalog: fixtureReader(),
            library: freshLibrary,
            onLibrary: () => {},
            collection,
            wants,
            want,
            inventoryRevision,
            id,
            tab: "deck",
            layout: "rows",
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
}

it("never shows the writing tab its own change on My Decks", async () => {
  const show = decks();
  await show("", 1);
  await settle();
  await show("deck-1", 1);
  await settle();
  // A rename or Gather confirmed in this tab: the app raises the revision and the Deck reads again.
  owner.revision = 2;
  await show("deck-1", 2);
  await settle();
  await show("", 2);
  expect(banner()).toBe(false);
  await settle();
  expect(banner()).toBe(false);
});

it("never shows the writing tab its own change on the Want List it comes back to", async () => {
  const show = decks();
  await show("", 1, "");
  await settle();
  expect(document.body.textContent).toContain("Want List");
  await show("", 1);
  await settle();
  owner.revision = 2;
  await show("", 2);
  await settle();
  await show("", 2, "");
  expect(banner()).toBe(false);
  await settle();
  expect(banner()).toBe(false);
});
