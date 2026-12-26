// @vitest-environment jsdom
// The Collection's Layout (#999) arriving from the account after the page has drawn: it never closes what the collector
// has open or drops what they chose, and it starts the listing over at page 1. Prices, another display choice (#1009).
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import type {
  AccountPreferences,
  PreferencesCommand,
} from "../../workspace/accountPreferences";
import { ToastProvider } from "../../ui/Toast";
import { CollectionView } from "./CollectionView";
import { emptyCollectionQuery, type CollectionQuery } from "./collection";
import {
  collectionFixtureReader,
  collectionFixtureStore,
  collectionFixtureWriter,
  resetCollectionFixtures,
} from "./local/collectionFixtures";
import { fixtureReader } from "./local/fixtures";

let host: HTMLDivElement;
let root: Root;
let query: CollectionQuery;
/** The account's answer, held back until the test gives it. */
let answer: (layout: "spread" | "piles") => Promise<void>;
let sent: PreferencesCommand["changes"][];

beforeEach(async () => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
  localStorage.clear();
  resetCollectionFixtures();
  sent = [];
  query = emptyCollectionQuery;
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const settle = () =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(1000);
  });

async function open(start: Partial<CollectionQuery> = {}) {
  query = { ...emptyCollectionQuery, ...start };
  let resolve!: (value: AccountPreferences) => void;
  const preferences = {
    read: () => new Promise<AccountPreferences>((r) => (resolve = r)),
    write: async (command: PreferencesCommand) => {
      sent.push(command.changes);
      return {
        preferences: { layout: "piles", ...command.changes },
        revision: 2,
      };
    },
  };
  answer = async (layout) => {
    await act(async () => resolve({ preferences: { layout }, revision: 1 }));
    await settle();
  };
  const reader = collectionFixtureReader("a");
  const writer = collectionFixtureWriter("a");
  const draw = () =>
    root.render(
      createElement(
        ToastProvider,
        null,
        createElement(CollectionView, {
          reader,
          catalog: fixtureReader(),
          writer,
          preferences,
          active: true,
          query,
          onQuery: (next) => {
            query = next;
            draw();
          },
          hrefFor: () => "#",
          onCatalog: () => {},
          onReload: () => {},
        })
      )
    );
  await act(async () => draw());
  await settle();
}

const button = (name: string) =>
  [...document.querySelectorAll<HTMLButtonElement>("button")].find(
    (each) => (each.getAttribute("aria-label") ?? each.textContent) === name
  )!;
const press = (element: HTMLElement) =>
  act(async () => {
    element.click();
  });
const tiles = () => [
  ...document.querySelectorAll<HTMLButtonElement>(
    'section[aria-label="Collection results"] li button'
  ),
];
const drawnAsPiles = () =>
  tiles().every((tile) => /, \d+ cop(y|ies)$/.test(tile.ariaLabel ?? ""));
const selected = () =>
  tiles().filter((tile) => tile.getAttribute("aria-pressed") === "true");

it("waits for an open Location dialog to close", async () => {
  await open();
  await press(button("Create Location"));
  expect(document.querySelector("dialog[open]")).not.toBeNull();
  await answer("piles");
  expect(document.querySelector("dialog[open]")).not.toBeNull();
  expect(drawnAsPiles()).toBe(false);
  await press(button("Cancel"));
  await settle();
  expect(drawnAsPiles()).toBe(true);
});

it("waits for the open set picker to close", async () => {
  await open();
  await press(button("Filters"));
  await press(button("Any Set"));
  await answer("piles");
  const picker = document.querySelector("dialog[open]");
  expect(picker?.textContent).toContain("Distant Shores");
  expect(drawnAsPiles()).toBe(false);
  await press(picker!.querySelector<HTMLElement>('[aria-pressed="true"]')!);
  await settle();
  expect(document.querySelector("dialog[open]")).toBeNull();
  expect(drawnAsPiles()).toBe(true);
});

it("waits for a selection, and another display choice made meanwhile leaves the account's layout alone", async () => {
  await open();
  await press(tiles()[0]);
  await answer("piles");
  expect(selected()).toHaveLength(1);
  await press(button("View"));
  await press(button("Names"));
  await settle();
  expect(selected()).toHaveLength(1);
  expect(sent).toEqual([{ names: true }]);
  await press(tiles()[0]);
  await settle();
  expect(drawnAsPiles()).toBe(true);
});

it("draws the Prices choice under each tile and remembers it", async () => {
  await open();
  await answer("spread");
  const priced = () =>
    tiles().filter((tile) => tile.querySelector(".edition-price")).length;
  expect(priced()).toBe(0);
  await press(button("View"));
  await press(button("Prices"));
  await settle();
  expect(priced()).toBe(tiles().length);
  expect(sent).toEqual([{ prices: true }]);

  // Drawn from this browser before the account answers.
  await act(async () => root.unmount());
  root = createRoot(host);
  await open();
  expect(priced()).toBe(tiles().length);
  await press(button("View"));
  expect(button("Prices").ariaPressed).toBe("true");
});

it("starts the listing over when the account's layout arrives", async () => {
  await open();
  const { rows } = collectionFixtureStore("a");
  for (let n = 0; n < 30; n++)
    rows.push({
      ...rows[0],
      edition: { ...rows[0].edition, id: `extra-${n}`, name: `Extra ${n}` },
    });
  await act(async () => root.unmount());
  root = createRoot(host);
  await open();
  expect(tiles()).toHaveLength(24);
  await answer("piles");
  expect(tiles()).toHaveLength(24);
  expect(drawnAsPiles()).toBe(true);
});
