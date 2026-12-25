// @vitest-environment jsdom
// Sort Unsorted and Sort This Location in Riftbound's Collection (#953), over the fixture Collection with a sorter that
// answers from it: where the sort is offered, what a sort tells the rest of the page, and where focus goes.
import { afterEach, beforeEach, expect, it, vi, type Mock } from "vitest";
import { act, createElement, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { ToastProvider } from "../../ui/Toast";
import { CollectionView } from "./CollectionView";
import { useCollectionFeedback } from "./CollectionWrites";
import {
  CollectionError,
  emptyCollectionQuery,
  type CollectionQuery,
  type CollectionReader,
} from "./collection";
import {
  collectionFixtureReader,
  collectionFixtureStore,
  collectionFixtureWriter,
  resetCollectionFixtures,
} from "./local/collectionFixtures";
import { fixtureReader } from "./local/fixtures";
import { quantity } from "./quantity";
import { SORT_SETUPS, type CollectionSorter } from "./sorting";

const UNSORTED = "1";
const FOLDER = "2";
const BLUE = "3";
const EMPTY = "5";
const DECK = "deck";
const catalog = fixtureReader();
let host: HTMLDivElement;
let root: Root;
let phone: boolean;
let channels: { name: string; onmessage: ((e: unknown) => void) | null }[];
let reader: CollectionReader;
let sorter: CollectionSorter & {
  sort: Mock<CollectionSorter["sort"]>;
  read: Mock<CollectionSorter["read"]>;
};
const store = () => collectionFixtureStore("a");

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  phone = false;
  vi.stubGlobal("matchMedia", () => ({
    matches: phone,
    addEventListener() {},
    removeEventListener() {},
  }));
  channels = [];
  vi.stubGlobal(
    "BroadcastChannel",
    class {
      onmessage: ((e: unknown) => void) | null = null;
      constructor(readonly name: string) {
        channels.push(this);
      }
      postMessage() {}
      close() {}
    }
  );
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
  // jsdom lays nothing out; focus goes only to what is drawn.
  vi.spyOn(Element.prototype, "getClientRects").mockReturnValue([
    {},
  ] as unknown as DOMRectList);
  // A menu stays open only while its button is on screen.
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue(
    DOMRect.fromRect({ x: 10, y: 10, width: 40, height: 30 })
  );
  vi.stubGlobal(
    "visualViewport",
    Object.assign(new EventTarget(), {
      offsetLeft: 0,
      offsetTop: 0,
      width: 1200,
      height: 800,
    })
  );
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
  );
  localStorage.clear();
  resetCollectionFixtures();
  reader = {
    ...collectionFixtureReader("a"),
    revision: async () => ({ owner_revision: store().revision }),
  };
  sorter = {
    setups: SORT_SETUPS,
    rememberedKey: "sort-test",
    read: vi.fn(async (id: string) => ({
      revision: store().revision,
      cards: store()
        .rows.filter((row) => row.locationId === id)
        .map((row) => ({
          editionId: row.edition.id,
          version: row.version,
          copies: BigInt(row.quantity),
          setName: row.edition.set.name,
          imageUrl: null,
          facts: { set_id: row.edition.set.id, type: null },
        })),
    })),
    readLocations: async () => store().locations,
    createLocations: async (locations) => {
      store().revision++;
      return locations.map(({ key, name, parent_id, parent_key }) => {
        const location = {
          id: `new-${key}`,
          name,
          parent_id: parent_id ?? (parent_key ? `new-${parent_key}` : null),
          kind: "storage_leaf",
          version: 1,
          depth: parent_key ? 2 : 1,
        };
        store().locations.push(location);
        return { key, location };
      });
    },
    sort: vi.fn(async (source, items) => {
      store().revision++;
      for (const row of store().rows)
        if (row.locationId === source)
          row.locationId = items.find(
            (item) => item.edition_id === row.edition.id
          )!.destination_id;
      return {
        ownerRevision: store().revision,
        copies: quantity(
          items.reduce((n, item) => n + Number(item.quantity), 0)
        ),
        undo: {
          id: "undo-1",
          action: "sort" as const,
          sourceId: null,
          sourceCount: 1,
          destinationId: null,
          expiresAt: new Date(Date.now() + 60_000).toISOString(),
        },
      };
    }),
    refusalCode: (cause) =>
      cause instanceof CollectionError ? cause.code : null,
  };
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

const PICKED = '[aria-label^="Ember Scout"][aria-pressed="true"]';
const writer = collectionFixtureWriter("a");
const wait = (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
/** A write's answer, then the reads it starts, which React begins only once the first wait ends. */
const settle = async () => {
  await wait(500);
  await wait(500);
};

function Page({ at, sorts }: { at: string; sorts: boolean }) {
  const [revision, setRevision] = useState(1);
  const [query, setQuery] = useState<CollectionQuery>({
    ...emptyCollectionQuery,
    location: at,
  });
  const onConfirmed = useCollectionFeedback(writer, reader, (next) =>
    setRevision((previous) => Math.max(previous, next))
  );
  return createElement(CollectionView, {
    reader,
    catalog,
    writer,
    sorter: sorts ? sorter : undefined,
    revision,
    onConfirmed,
    active: true,
    query,
    onQuery: setQuery,
    hrefFor: () => "#",
    onCatalog: () => {},
    onReload: () => {},
    onImport: () => {},
  });
}
async function open(at = UNSORTED, sorts = true) {
  await act(async () =>
    root.render(
      createElement(
        ToastProvider,
        null,
        createElement(Page, { key: at, at, sorts })
      )
    )
  );
  await settle();
}

const named = (name: string) =>
  [...document.querySelectorAll<HTMLElement>("button, [role=menuitem]")].find(
    (each) => (each.getAttribute("aria-label") ?? each.textContent) === name
  );
const press = async (name: string) => {
  await act(async () => {
    named(name)!.focus();
    named(name)!.click();
  });
};
const dialog = () =>
  [...document.querySelectorAll<HTMLDialogElement>("dialog[open]")].find(
    (each) => each.querySelector("h2")?.textContent?.startsWith("Sort ")
  );
const openSort = async () => {
  await press("More Collection Actions");
  await press("Sort Unsorted");
  await settle();
};
const openSettings = async (location: string) => {
  await press(`Settings for ${location}`);
  await settle();
};

it("offers Sort Unsorted only while Unsorted, with cards in it, is the Location shown", async () => {
  await open();
  await press("More Collection Actions");
  expect(named("Sort Unsorted")).toBeDefined();
  await open("all");
  await press("More Collection Actions");
  expect(named("Sort Unsorted")).toBeUndefined();
  store().rows = store().rows.filter((row) => row.locationId !== UNSORTED);
  await open();
  await press("More Collection Actions");
  expect(named("Import…")).toBeDefined();
  expect(named("Sort Unsorted")).toBeUndefined();
});

it("offers Sort This Location for a Location with cards, not for an empty one, a folder or a Deck", async () => {
  store().locations.push({
    id: DECK,
    name: "Aggro",
    parent_id: null,
    kind: "deck",
    version: 1,
    depth: 1,
  });
  store().rows.push({ ...store().rows[0], locationId: DECK });
  // Shown in the folder, so its Locations are in the list.
  await open(BLUE);
  const offered: Record<string, boolean | "no settings"> = {};
  for (const id of [BLUE, EMPTY, FOLDER, DECK]) {
    const gear = document.querySelector<HTMLElement>(
      `#riftbound-sidebar-settings-${id}`
    );
    if (!gear) {
      offered[id] = "no settings";
      continue;
    }
    await act(async () => gear.click());
    await settle();
    offered[id] = named("Sort This Location") !== undefined;
    await press("Close");
  }
  expect(offered).toEqual({
    [BLUE]: true,
    [EMPTY]: false,
    [FOLDER]: false,
    [DECK]: false,
  });
});

it("offers no sort where the Collection has no sorter", async () => {
  await open(UNSORTED, false);
  await press("More Collection Actions");
  expect(named("Sort Unsorted")).toBeUndefined();
});

it("sorts Unsorted into the Piles, then says so and returns focus to the menu", async () => {
  await open();
  await openSort();
  expect(dialog()!.querySelector("h2")!.textContent).toBe("Sort Unsorted");
  await press("Sort 3 Cards");
  await settle();
  expect(dialog()).toBeUndefined();
  expect(sorter.sort).toHaveBeenCalledTimes(1);
  expect(host.textContent).toContain("Sorted 3 cards from Unsorted.");
  expect(named("Undo")).toBeDefined();
  expect(document.querySelector("nav")!.textContent).toContain("Binder");
  expect(document.activeElement).toBe(named("More Collection Actions"));
  await press("More Collection Actions");
  expect(named("Sort Unsorted")).toBeUndefined();
});

it("opens from a Location's settings in their place, and returns focus to them", async () => {
  await open(BLUE);
  await openSettings("Binders / Blue binder");
  await press("Sort This Location");
  await settle();
  expect(document.querySelectorAll("dialog[open]")).toHaveLength(1);
  expect(dialog()!.querySelector("h2")!.textContent).toBe("Sort Blue binder");
  await press("Cancel");
  expect(document.activeElement).toBe(
    named("Settings for Binders / Blue binder")
  );
});

it("keeps nothing selected after a sort, since the cards are elsewhere now", async () => {
  await open("all");
  await act(async () =>
    document
      .querySelector<HTMLElement>('[aria-label^="Ember Scout"]')!
      .dispatchEvent(
        new MouseEvent("click", { bubbles: true, ctrlKey: true, detail: 1 })
      )
  );
  expect(document.querySelectorAll(PICKED)).toHaveLength(1);
  await openSettings("Unsorted");
  await press("Sort This Location");
  await settle();
  await press("Sort 3 Cards");
  await settle();
  expect(host.textContent).toContain("Sorted 3 cards from Unsorted.");
  expect(
    document.querySelectorAll('[aria-label^="Ember Scout"]').length
  ).toBeGreaterThan(0);
  expect(document.querySelectorAll(PICKED)).toHaveLength(0);
  expect(document.activeElement).toBe(named("Settings for Unsorted"));
});

it("reads the cards again when the Collection changes on another device while the sort is open", async () => {
  await open();
  await openSort();
  expect(sorter.read).toHaveBeenCalledTimes(1);
  store().rows.find((row) => row.locationId === UNSORTED)!.quantity = 5;
  store().revision++;
  await act(async () => {
    for (const channel of channels)
      channel.onmessage?.({
        data: { revision: store().revision, game: "riftbound" },
      });
  });
  await settle();
  expect(sorter.read).toHaveBeenCalledTimes(2);
  expect(named("Sort 5 Cards")).toBeDefined();
});

it("reads the Locations and the cards again after a refusal, and keeps the sort open", async () => {
  await open();
  await openSort();
  const locations = vi.spyOn(reader, "locations");
  sorter.sort.mockRejectedValueOnce(new CollectionError("STALE_HOLDING"));
  await press("Sort 3 Cards");
  await settle();
  expect(dialog()!.querySelector('[role="alert"]')!.textContent).toContain(
    "Nothing moved."
  );
  expect(locations).toHaveBeenCalled();
  expect(sorter.read).toHaveBeenCalledTimes(2);
  expect(
    dialog()!.querySelector("select[aria-label^='Pile A']")!.textContent
  ).toContain("Binder");
  await press("Sort 3 Cards");
  await settle();
  expect(dialog()).toBeUndefined();
  expect(store().locations.filter((l) => l.name === "Binder")).toHaveLength(1);
});

it.each([
  [
    "got no answer",
    () => new Error("offline"),
    "Sorting may not have finished",
  ],
  ["was refused", () => new CollectionError("STALE_HOLDING"), "Nothing moved"],
])(
  "keeps a sort that %s open when the Location on show goes, so the next press settles it",
  async (_, failure, message) => {
    await open(EMPTY);
    await openSettings("Unsorted");
    await press("Sort This Location");
    await settle();
    const answer = sorter.sort.getMockImplementation()!;
    sorter.sort.mockImplementationOnce(async () => {
      store().revision++;
      store().locations = store().locations.filter(({ id }) => id !== EMPTY);
      throw failure();
    });
    const again = () => dialog()!.querySelector<HTMLElement>("[type=submit]")!;
    await act(async () => again().click());
    await settle();
    expect(document.querySelector("h1")?.textContent).toBe("All Owned");
    expect(dialog()?.querySelector("[role=alert]")?.textContent).toContain(
      message
    );
    sorter.sort.mockImplementation(answer);
    await act(async () => again().click());
    await settle();
    const [first, second] = sorter.sort.mock.calls;
    if (message.startsWith("Sorting")) expect(second).toEqual(first);
    expect(dialog()).toBeUndefined();
    expect(document.body.textContent).toContain("from Unsorted.");
  }
);

it("on a phone, returns focus to Locations after a sort opened from the drawer", async () => {
  phone = true;
  await open(BLUE);
  await press("Locations");
  await openSettings("Binders / Blue binder");
  await press("Sort This Location");
  await settle();
  await press("Cancel");
  expect(document.activeElement).toBe(named("Locations"));
});
