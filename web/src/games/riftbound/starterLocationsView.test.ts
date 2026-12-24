// @vitest-environment jsdom
// Starter Locations in Riftbound's Collection (#953), over the fixture entry: what the review shows and where focus goes
// while the Collection is read again behind it.
import {
  afterEach,
  beforeEach,
  expect,
  it,
  vi,
  type MockInstance,
} from "vitest";
import { act, createElement, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { ToastProvider } from "../../ui/Toast";
import { CollectionView } from "./CollectionView";
import { useCollectionFeedback } from "./CollectionWrites";
import {
  CollectionError,
  emptyCollectionQuery,
  type CollectionReader,
  type CollectionWriter,
} from "./collection";
import {
  collectionFixtureReader,
  collectionFixtureStore,
  collectionFixtureWriter,
  resetCollectionFixtures,
} from "./local/collectionFixtures";
import { fixtureReader } from "./local/fixtures";

const catalog = fixtureReader();
let host: HTMLDivElement;
let root: Root;
let phone: boolean;
let reader: CollectionReader;
let writer: CollectionWriter;
let create: MockInstance<CollectionWriter["createLocations"]>;

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  phone = false;
  vi.stubGlobal("matchMedia", () => ({
    matches: phone,
    addEventListener() {},
    removeEventListener() {},
  }));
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
  reader = collectionFixtureReader("a", "empty");
  writer = collectionFixtureWriter("a", "empty");
  create = vi.spyOn(writer, "createLocations");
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

const wait = (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
/** A write's answer, then the reads it starts, which React begins only once the first wait ends. */
const settle = async () => {
  await wait(500);
  await wait(500);
};

/** The Collection with the app's own confirmations, which read every view again after a change. */
function Page({ active }: { active: boolean }) {
  const [revision, setRevision] = useState(1);
  const onConfirmed = useCollectionFeedback(writer, reader, (next) =>
    setRevision((previous) => Math.max(previous, next))
  );
  return createElement(CollectionView, {
    reader,
    catalog,
    writer,
    revision,
    onConfirmed,
    active,
    query: emptyCollectionQuery,
    onQuery: () => {},
    hrefFor: () => "#",
    onCatalog: () => {},
    onReload: () => {},
  });
}
async function open(active = true) {
  await act(async () =>
    root.render(
      createElement(ToastProvider, null, createElement(Page, { active }))
    )
  );
  await settle();
}

const button = (name: string) =>
  [...document.querySelectorAll<HTMLButtonElement>("button")].find(
    (each) => (each.getAttribute("aria-label") ?? each.textContent) === name
  )!;
const press = (name: string) =>
  act(async () => {
    button(name).focus();
    button(name).click();
  });
const review = () =>
  [...document.querySelectorAll("dialog[open]")].find(
    (each) => each.querySelector("h2")?.textContent === "Starter Locations"
  );
const rows = () =>
  [...review()!.querySelectorAll("li")].map(
    (row) =>
      `${row.querySelector<HTMLInputElement>('input[aria-label="Location name"]')!.value}: ${row.querySelector("p")!.textContent}`
  );
const names = () =>
  collectionFixtureStore("a", "empty").locations.map((l) => l.name);
const NEW_SET = [
  "Binder: New.",
  "Bulk box: New.",
  "Runes: New.",
  "Deck staging: New.",
];

it("creates the set from the empty Collection, shows it in the tree and returns focus to its button", async () => {
  await open();
  await press("Set Up Locations");
  expect(rows()).toEqual(NEW_SET);
  await press("Create Locations");
  // The answer, then the read of the Collection it starts: the empty Collection's button is gone meanwhile.
  await wait(130);
  expect(review()).toBeUndefined();
  expect(button("Set Up Locations")).toBeUndefined();
  await settle();
  expect(host.textContent).toContain("Created 4 Locations.");
  expect(document.querySelector("nav")!.textContent).toContain("Runes");
  expect(document.activeElement).toBe(button("Set Up Locations"));

  await press("Add Starter Locations");
  expect(rows().every((row) => row.endsWith("Already exists."))).toBe(true);
  await press("Create Locations");
  await settle();
  expect(review()).toBeUndefined();
  expect(host.textContent).toContain("These Locations already exist.");
  expect(document.activeElement).toBe(button("Add Starter Locations"));
  expect(names()).toEqual([
    "Unsorted",
    "Binder",
    "Bulk box",
    "Runes",
    "Deck staging",
  ]);
});

it("leaves focus where the collector moved it while the Collection was read again", async () => {
  await open();
  await press("Set Up Locations");
  await press("Create Locations");
  await wait(130);
  button("Create Location").focus();
  await settle();
  expect(document.activeElement).toBe(button("Create Location"));
});

it("opens a review asked for while the tree is read again once it can show the Locations just created", async () => {
  await open();
  await press("Set Up Locations");
  await press("Create Locations");
  await wait(130);
  expect(review()).toBeUndefined();
  await press("Add Starter Locations");
  expect(review()).toBeUndefined();
  await settle();
  expect(rows().every((row) => row.endsWith("Already exists."))).toBe(true);
});

it("drops a review asked for when the tree can't be read, so Retry doesn't open it", async () => {
  await open();
  await press("Set Up Locations");
  await press("Create Locations");
  const read = vi.spyOn(reader, "locations");
  read.mockImplementation(async () => {
    await new Promise((resolve) => setTimeout(resolve, 200));
    throw new Error("Offline");
  });
  await wait(130);
  await press("Add Starter Locations");
  await settle();
  expect(host.textContent).toContain("Locations couldn't be loaded.");
  read.mockRestore();
  await press("Retry");
  await settle();
  expect(button("Add Starter Locations")).toBeDefined();
  expect(review()).toBeUndefined();
});

it("sends an unchanged set under a new key after a refusal", async () => {
  await open();
  await press("Set Up Locations");
  create.mockRejectedValueOnce(new CollectionError("LOCATION_NAME_CONFLICT"));
  await press("Create Locations");
  await settle();
  await press("Create Locations");
  await settle();
  const [first, second] = create.mock.calls;
  expect(second[0]).toEqual(first[0]);
  expect(second[1].idempotencyKey).not.toBe(first[1].idempotencyKey);
  expect(host.textContent).toContain("Created 4 Locations.");
});

it("keeps the review open after a refusal, with what is there now", async () => {
  await open();
  await press("Set Up Locations");
  // A Deck named Runes is created elsewhere while the review is open.
  const store = collectionFixtureStore("a", "empty");
  store.locations.push({
    id: "deck",
    name: "Runes",
    parent_id: null,
    kind: "deck",
    version: 1,
    depth: 1,
  });
  store.revision++;
  await press("Create Locations");
  await settle();
  expect(review()!.querySelector('[role="alert"]')!.textContent).toBe(
    "A Location changed while you were choosing. Review the list and create again."
  );
  expect(rows()[2]).toBe("Runes: A Deck has this name. Choose another name.");
  expect(names()).toEqual(["Unsorted", "Runes"]);
  await act(async () =>
    review()!
      .querySelector<HTMLInputElement>('input[aria-label="Create Runes"]')!
      .click()
  );
  await press("Create Locations");
  await settle();
  expect(review()).toBeUndefined();
  expect(names()).toEqual([
    "Unsorted",
    "Runes",
    "Binder",
    "Bulk box",
    "Deck staging",
  ]);
});

it("keeps showing the Locations it knew when reading them again fails", async () => {
  await open();
  await press("Set Up Locations");
  await press("Create Locations");
  await settle();
  await press("Set Up Locations");
  create.mockRejectedValueOnce(new CollectionError("LOCATION_NAME_CONFLICT"));
  vi.spyOn(reader, "locations").mockRejectedValueOnce(new Error("Offline"));
  await press("Create Locations");
  await settle();
  expect(host.textContent).toContain("Locations couldn't be loaded.");
  expect(rows()).toEqual([
    "Binder: Already exists.",
    "Bulk box: Already exists.",
    "Runes: Already exists.",
    "Deck staging: Already exists.",
  ]);
});

it("sends a create again under the same key after an answer that never came", async () => {
  await open();
  await press("Set Up Locations");
  create.mockRejectedValueOnce(new TypeError("Failed to fetch"));
  await press("Create Locations");
  await settle();
  expect(review()!.querySelector('[role="alert"]')!.textContent).toBe(
    "Creating may not have finished. Press Create Locations again to check safely."
  );
  await press("Create Locations");
  await settle();
  expect(create.mock.calls[1][0]).toEqual(create.mock.calls[0][0]);
  expect(create.mock.calls[1][1].idempotencyKey).toBe(
    create.mock.calls[0][1].idempotencyKey
  );
  expect(host.textContent).toContain("Created 4 Locations.");
});

it("opens from the phone's drawer in its place, returns focus to Locations, and closes when another page shows", async () => {
  phone = true;
  await open();
  await press("Locations");
  const inDrawer = document.querySelector<HTMLDialogElement>("dialog[open]")!;
  await act(async () =>
    [...inDrawer.querySelectorAll("button")]
      .find((each) => each.textContent === "Add Starter Locations")!
      .click()
  );
  expect(inDrawer.open).toBe(false);
  expect(review()).toBeDefined();
  await press("Cancel");
  expect(document.activeElement).toBe(button("Locations"));

  await press("Set Up Locations");
  expect(review()).toBeDefined();
  await open(false);
  expect(review()).toBeUndefined();
  await open(true);
  expect(review()).toBeUndefined();
  expect(create).not.toHaveBeenCalled();
});
