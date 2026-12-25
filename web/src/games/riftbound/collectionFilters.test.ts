// @vitest-environment jsdom
// The Riftbound Collection's filters (#948) in the fixture app's Collection: what a change of them clears, where focus
// stays, what an empty listing offers, and that imported cards show whatever was filtered before.
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import {
  afterEach,
  beforeEach,
  expect,
  it,
  vi,
  type MockInstance,
} from "vitest";
import { ToastProvider } from "../../ui/Toast";
import type { CatalogReader, Facets } from "./catalog";
import { CollectionView } from "./CollectionView";
import {
  emptyCollectionQuery,
  type CollectionQuery,
  type CollectionReader,
} from "./collection";
import {
  collectionFixtureReader,
  collectionFixtureWriter,
  resetCollectionFixtures,
} from "./local/collectionFixtures";
import { fixtureReader } from "./local/fixtures";
import { parseView, viewHash } from "./navigation";
import { RiftboundApp } from "./RiftboundApp";

vi.mock("../../collectionImport/CollectionImport", () => ({
  CollectionImport: ({
    onLanded,
  }: {
    onLanded: (location: string, revision: number) => void;
  }) =>
    createElement("button", { onClick: () => onLanded("3", 2) }, "Land Import"),
}));

let host: HTMLDivElement;
let root: Root;
let query: CollectionQuery;
let draw: () => void;
let revision: number;
let sets: MockInstance<CollectionReader["sets"]>;

beforeEach(() => {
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
  // jsdom lays nothing out, and a closing dialog gives focus back only to a control that is drawn.
  vi.spyOn(HTMLElement.prototype, "getClientRects").mockReturnValue([
    new DOMRect(),
  ] as unknown as DOMRectList);
  localStorage.clear();
  resetCollectionFixtures();
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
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
async function open(
  start: Partial<CollectionQuery> = {},
  catalog: CatalogReader = fixtureReader()
) {
  query = { ...emptyCollectionQuery, ...start };
  const reader = collectionFixtureReader("a");
  const list = vi.spyOn(reader, "list");
  sets = vi.spyOn(reader, "sets");
  revision = 1;
  const writer = collectionFixtureWriter("a");
  draw = () =>
    root.render(
      createElement(
        ToastProvider,
        null,
        createElement(CollectionView, {
          reader,
          catalog,
          writer,
          revision,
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
  return list;
}
/** Another entry of the browser's history, as Back brings it. */
const back = (to: Partial<CollectionQuery>) =>
  act(async () => {
    query = { ...query, ...to };
    draw();
  });

/** The one button of that name in the open dialog on top, or on the page while none is open. */
const button = (name: string | RegExp) => {
  const top = [...document.querySelectorAll("dialog[open]")].pop() ?? host;
  const found = [...top.querySelectorAll<HTMLElement>("button")].filter(
    (each) => {
      if (top === host && each.closest("dialog")) return false;
      const label = each.getAttribute("aria-label") ?? each.textContent ?? "";
      return typeof name === "string" ? label === name : name.test(label);
    }
  );
  expect(found, String(name)).toHaveLength(1);
  return found[0];
};
const press = (element: HTMLElement) =>
  act(async () => {
    element.focus();
    element.click();
  });
/** A choice in the Filters panel's row of that name. */
const choice = (row: string, name: string) =>
  [
    ...document.querySelectorAll<HTMLElement>(
      '[role="radiogroup"] [role="radio"]'
    ),
  ].find(
    (radio) =>
      radio.textContent === name &&
      document.getElementById(
        radio.closest("[role=radiogroup]")!.getAttribute("aria-labelledby")!
      )?.textContent === row
  )!;
const tiles = () => [
  ...document.querySelectorAll<HTMLElement>(
    'section[aria-label="Collection results"] li button'
  ),
];
const bar = () => document.querySelector('[aria-label="Selected copies"]');
const dialogs = () => document.querySelectorAll("dialog[open]").length;
const heading = () => document.querySelector("[data-collection-content] h1");

it("clears the selection at once, lists from the start and leaves focus on the filter", async () => {
  await open();
  await press(button("Filters"));
  await press(tiles()[0]);
  expect(bar()).not.toBeNull();
  const fury = choice("Domain", "Fury");
  await press(fury);
  // The new list is still loading.
  expect(tiles()).toHaveLength(0);
  expect(bar()).toBeNull();
  expect(query).toEqual({ ...emptyCollectionQuery, domain: "Fury" });
  await settle();
  expect(tiles()).toHaveLength(7);
  expect(host.textContent).toContain("7 copies · 2 editions");
  expect(bar()).toBeNull();
  expect(document.activeElement).toBe(fury);
});

it("closes a pile's sheet and its Remove dialog when the filters change under them", async () => {
  await open();
  await press(button("View"));
  await press(
    [...document.querySelectorAll<HTMLElement>('[role="radio"]')].find(
      (radio) => radio.textContent === "Piles"
    )!
  );
  await settle();
  await press(tiles()[0]);
  await press(button(/, copy 1$/));
  await press(button("Remove 1 Copy…"));
  expect(dialogs()).toBe(2);
  await back({ type: "Unit" });
  expect(dialogs()).toBe(0);
  expect(bar()).toBeNull();
  await settle();
  expect(tiles().length).toBeGreaterThan(0);
  expect(dialogs()).toBe(0);
});

it("keeps focus on the chip that opened the set picker, and moves it to the heading in another Location", async () => {
  await open();
  await press(button("Filters"));
  await press(button("Any Set"));
  await settle();
  // Choosing what is already chosen lists nothing anew.
  await press(button("Any Set"));
  expect(dialogs()).toBe(0);
  await back({ location: "3" });
  expect(document.activeElement).toBe(heading());
  await settle();
  await press(button("Any Set"));
  await settle();
  await press(button("Distant Shores"));
  await settle();
  expect(query).toEqual({
    ...emptyCollectionQuery,
    location: "3",
    set: "2",
  });
  expect(document.activeElement).toBe(button("Distant Shores"));
  expect(dialogs()).toBe(0);
});

it("keeps the chosen set's name when its last copy leaves the Collection", async () => {
  await open({ set: "2" });
  const chip = () => button("Remove filter: Distant Shores");
  expect(chip()).toBeTruthy();
  sets.mockResolvedValue([{ id: "1", name: "First Light" }]);
  revision = 2;
  await back({});
  await settle();
  expect(sets).toHaveBeenCalledTimes(2);
  expect(chip()).toBeTruthy();
});

it("lists by the costs' limits once they are known, without moving focus", async () => {
  let arrive!: (facets: Facets) => void;
  const fixture = fixtureReader();
  const list = await open(
    { energy: { min: 1, max: 9 } },
    { ...fixture, facets: () => new Promise((resolve) => (arrive = resolve)) }
  );
  const filters = button("Filters, 1 active");
  filters.focus();
  expect(host.textContent).toContain("35 copies");
  await act(async () =>
    arrive({
      types: ["Unit"],
      domains: ["Fury"],
      energy: { min: 1, max: 9 },
      power: null,
    })
  );
  await settle();
  expect(list).toHaveBeenCalledTimes(2);
  expect(list.mock.lastCall![0].energy).toEqual({ min: null, max: null });
  // The full range hides nothing: Moonlit Crossing has no cost.
  expect(host.textContent).toContain("36 copies");
  expect(button("Filters")).toBe(filters);
  expect(document.activeElement).toBe(filters);
});

it("offers Clear Filters when filters leave no card, which keeps the Location and the order", async () => {
  await open({
    location: "3",
    sort: "set-desc",
    search: "ember",
    type: "Gear",
  });
  expect(host.textContent).toContain("No cards match your search.");
  await press(button("Clear Filters"));
  await settle();
  expect(query).toEqual({
    ...emptyCollectionQuery,
    location: "3",
    sort: "set-desc",
  });
  expect(tiles().length).toBeGreaterThan(0);

  // A search alone still offers Clear Search, and an empty Location nothing.
  await back({ search: "no such card" });
  await settle();
  expect(host.textContent).toContain("No cards match your search.");
  await press(button("Clear Search"));
  await back({ location: "5" });
  await settle();
  expect(host.textContent).toContain("No cards in this Location.");
  expect(host.textContent).not.toMatch(/Clear (Search|Filters)/);
});

it("shows imported cards without the search and filters that were on", async () => {
  const collection = collectionFixtureReader("a");
  location.hash = viewHash({
    ...parseView(""),
    section: "import",
    collection: {
      ...emptyCollectionQuery,
      search: "ember",
      sort: "set-asc",
      set: "1",
      type: "Spell",
      domain: "Fury",
      energy: { min: 3, max: null },
      power: { min: null, max: 0 },
    },
  });
  await act(async () =>
    root.render(
      createElement(RiftboundApp, {
        reader: fixtureReader(),
        collection,
        writer: collectionFixtureWriter("a"),
        imports: {} as never,
      })
    )
  );
  await press(button("Land Import"));
  await settle();
  expect(parseView(location.hash).collection).toEqual({
    ...emptyCollectionQuery,
    location: "3",
    sort: "set-asc",
  });
  expect(heading()!.textContent).toBe("Blue binder");
  expect(tiles().length).toBeGreaterThan(0);
});
