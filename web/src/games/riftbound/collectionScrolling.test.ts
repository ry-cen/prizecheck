// @vitest-environment jsdom
// The Collection's gallery as it grows (#949): copies stay selected while more load, and an action asked for while the
// cards are read again opens on what they became. jsdom has no IntersectionObserver, so focus loads each step here.
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ToastProvider } from "../../ui/Toast";
import { CollectionView } from "./CollectionView";
import { emptyCollectionQuery, type CollectionReader } from "./collection";
import {
  collectionFixtureReader,
  collectionFixtureStore,
  collectionFixtureWriter,
  resetCollectionFixtures,
} from "./local/collectionFixtures";
import { fixtureReader } from "./local/fixtures";

let host: HTMLDivElement;
let root: Root;
let reader: CollectionReader;
let writer: ReturnType<typeof collectionFixtureWriter>;
let confirmed: ReturnType<typeof vi.fn<() => void>>;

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
  // A menu closes when its button is out of sight, which every element without a size is.
  for (const side of ["clientWidth", "clientHeight"] as const)
    vi.spyOn(document.documentElement, side, "get").mockReturnValue(600);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(
    new DOMRect(10, 10, 30, 30)
  );
  localStorage.clear();
  resetCollectionFixtures();
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  reader = collectionFixtureReader("a", "long");
  writer = collectionFixtureWriter("a", "long");
  confirmed = vi.fn<() => void>();
  await show(1);
  await settle();
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const settle = () =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(1000);
  });
const show = (revision: number) =>
  act(async () =>
    root.render(
      createElement(
        ToastProvider,
        null,
        createElement(CollectionView, {
          reader,
          catalog: fixtureReader(),
          writer,
          revision,
          active: true,
          query: emptyCollectionQuery,
          onQuery: () => {},
          hrefFor: () => "#",
          onCatalog: () => {},
          onReload: () => {},
          onConfirmed: confirmed,
        })
      )
    )
  );
const tiles = () => [
  ...host.querySelectorAll<HTMLButtonElement>(
    'section[aria-label="Collection results"] li button'
  ),
];
const selected = () =>
  tiles().filter((tile) => tile.getAttribute("aria-pressed") === "true");
const press = (element: HTMLElement, init: MouseEventInit = {}) =>
  act(async () => {
    element.dispatchEvent(
      new MouseEvent("click", { bubbles: true, cancelable: true, ...init })
    );
  });
const named = (name: string, role = "button") =>
  [...document.querySelectorAll<HTMLElement>(role)].find(
    (each) => (each.getAttribute("aria-label") ?? each.textContent) === name
  )!;
const loadMore = async () => {
  await act(async () => tiles().at(-1)!.focus());
  await settle();
};

it("loads on from the last tile and keeps the selection, whose range reaches over the steps", async () => {
  expect(tiles()).toHaveLength(24);
  await press(tiles()[2]);
  await loadMore();
  await loadMore();
  expect(tiles()).toHaveLength(72);
  expect(selected()).toEqual([tiles()[2]]);
  await press(tiles()[60], { shiftKey: true });
  expect(selected()).toHaveLength(59);
  await loadMore();
  expect(tiles()).toHaveLength(96);
  expect(selected()).toHaveLength(59);
  expect(host.textContent).toContain("59 copies selected");
});

it("removes a selection over several steps as one change", async () => {
  await loadMore();
  await press(tiles()[0]);
  await press(tiles()[39], { shiftKey: true });
  const store = collectionFixtureStore("a", "long");
  const copies = () => store.rows.reduce((sum, row) => sum + row.quantity, 0);
  const before = copies();
  await press(named("Actions"));
  await press(named("Remove…", '[role="menuitem"]'));
  await press(named("Remove 40 Copies"));
  await settle();
  expect(confirmed).toHaveBeenCalledTimes(1);
  expect(store.revision).toBe(2);
  expect(copies()).toBe(before - 40);
});

it("opens an action asked for while the cards are read again on what they became", async () => {
  await press(tiles()[0]);
  await press(tiles()[1], { ctrlKey: true });
  // The app read of its own change is still on its way: the row shown has the version before it.
  const store = collectionFixtureStore("a", "long");
  store.rows[0].quantity = 1;
  store.rows[0].version = 7;
  store.revision = 7;
  await show(7);
  expect(tiles().length).toBeGreaterThan(0);
  await press(named("Actions"));
  await press(named("Remove…", '[role="menuitem"]'));
  expect(document.querySelector("dialog[open]")).toBeNull();
  await settle();
  // One of the two copies is gone.
  const remove = named("Remove 1 Copy");
  expect(remove).toBeDefined();
  await press(remove);
  await settle();
  expect(confirmed).toHaveBeenCalledTimes(1);
  expect(document.querySelector("dialog[open]")).toBeNull();
});
