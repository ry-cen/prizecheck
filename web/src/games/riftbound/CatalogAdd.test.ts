// @vitest-environment jsdom
import { act, createElement as h, Fragment } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { AddQueueAccount } from "../../catalog/useStoredAddQueue";
import { QUEUE_FULL } from "../../catalog/catalogText";
import { ToastProvider } from "../../ui/Toast";
import { useCatalogAdd } from "./CatalogAdd";
import type { CatalogReader, Edition } from "./catalog";
import type {
  AddResult,
  CollectionReader,
  CollectionWriter,
  LocationNode,
} from "./collection";
import { ZERO } from "./quantity";

const edition = (n: number): Edition => ({
  id: `edition-${n}`,
  printingId: `printing-${n}`,
  name: `Card ${n}`,
  set: { id: "ogn", name: "Origins", code: "OGN" },
  number: String(n),
  domains: [],
  types: [],
  energy: null,
  power: null,
  finish: "Normal",
  art: null,
  orientation: null,
});
const editions = Array.from({ length: 201 }, (_, n) => edition(n + 1));
const node = (
  id: string,
  name: string,
  extra: Partial<LocationNode> = {}
): LocationNode => ({
  id,
  name,
  kind: "storage_leaf",
  parent_id: null,
  version: 1,
  depth: 1,
  copyCount: ZERO,
  ...extra,
});
const catalog: CatalogReader = {
  scope: "riftbound",
  facets: async () => ({ types: [], domains: [], energy: null, power: null }),
  sets: async () => [],
  list: async () => ({ editions, total: 201, catalogEmpty: false, next: null }),
  detail: async (id) => {
    const found = editions.find((e) => e.id === id);
    if (!found) return null;
    const version = {
      ...found,
      rarity: null,
      owned: ZERO,
      standing: { standard: { status: "legal" as const, reasons: [] } },
    };
    return { ...version, might: null, rulesText: [], editions: [version] };
  },
};
let leaves: LocationNode[];
/** Holds the Location reads back until it settles. */
let held: Promise<void> | undefined;
const collection = {
  scope: "riftbound",
  owner: "a",
  locations: async () => {
    await held;
    return { nodes: leaves, ownerRevision: 1 };
  },
} as unknown as CollectionReader;
let add: ReturnType<typeof vi.fn<CollectionWriter["add"]>>;
let added: ReturnType<
  typeof vi.fn<Parameters<typeof useCatalogAdd>[0]["onAdded"]>
>;
let root: Root;
let host: HTMLDivElement;

function Harness() {
  const queue = useCatalogAdd({
    catalog,
    collection,
    writer: { owner: "a", add } as unknown as CollectionWriter,
    active: true,
    onAdded: added,
  });
  return h(
    Fragment,
    null,
    // The pinned controls: the bar beside the search box.
    h("div", null, queue.bar, h("input", { type: "search" })),
    h(
      "ul",
      null,
      editions.map((e) => h("li", { key: e.id }, queue.quick(e)))
    )
  );
}
const button = (name: string) =>
  host.querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`) ??
  Array.from(host.querySelectorAll("button")).find(
    (b) => b.textContent === name
  )!;
const click = (name: string) => act(async () => button(name).click());
const settle = () => act(async () => new Promise((r) => setTimeout(r, 0)));
const mount = async () => {
  await act(async () => root.unmount());
  root = createRoot(host);
  await act(async () => root.render(harness()));
  await settle();
};
const picker = () => host.querySelector("select")!;
const bar = () => host.querySelector('[aria-label="Add to a Location"]');
const harness = () =>
  h(
    AddQueueAccount.Provider,
    { value: "a" },
    h(ToastProvider, null, h(Harness))
  );

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  sessionStorage.clear();
  held = undefined;
  leaves = [node("binder", "Binder"), node("unsorted", "Unsorted")];
  add = vi.fn<CollectionWriter["add"]>(async (): Promise<AddResult> => ({
    ownerRevision: 2,
    undo: {
      id: "undo-1",
      action: "add",
      sourceId: null,
      sourceCount: 0,
      destinationId: "1",
      expiresAt: "2099-01-01T00:00:00Z",
    },
  }));
  added = vi.fn();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root.render(harness()));
  await settle();
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

test("Add N cards sends every queued Edition in one batch to Unsorted, with decimal quantities and one Undo", async () => {
  expect(bar()).toBeNull();
  await click("One more Card 1 OGN 1 Normal");
  await settle();
  expect(bar()).not.toBeNull();
  await click("One more Card 1 OGN 1 Normal");
  await click("One more Card 2 OGN 2 Normal");
  await click("Add 3 Cards");
  await settle();
  expect(add).toHaveBeenCalledTimes(1);
  const [input, options] = add.mock.calls[0];
  expect(input).toEqual({
    locationId: "unsorted",
    items: [
      { editionId: "edition-1", quantity: "2" },
      { editionId: "edition-2", quantity: "1" },
    ],
  });
  expect(options.idempotencyKey).toMatch(/^[0-9a-f-]{36}$/);
  expect(added).toHaveBeenCalledWith(
    expect.objectContaining({ ownerRevision: 2 }),
    "Added 3 cards to Unsorted.",
    {
      id: "undo-1",
      action: "add",
      sourceId: null,
      sourceCount: 0,
      destinationId: "1",
      expiresAt: "2099-01-01T00:00:00Z",
    },
    true
  );
  expect(bar()).toBeNull();
  expect(sessionStorage.length).toBe(0);
});

test.each([
  [
    "a parent",
    [
      node("deck", "Aggro", { kind: "deck" }),
      node("unsorted", "Unsorted", { kind: "organization" }),
      node("zed", "Zed"),
      node("pages", "Pages", { parent_id: "unsorted", depth: 2 }),
    ],
    "pages",
  ],
  [
    "gone",
    [
      node("deck", "Aggro", { kind: "deck" }),
      node("folder", "Boxes", { kind: "organization" }),
      node("zed", "Zed"),
      node("box10", "Box 10", { parent_id: "folder", depth: 2 }),
      node("box2", "Box 2", { parent_id: "folder", depth: 2 }),
    ],
    "box2",
  ],
])(
  "with the top-level Unsorted %s, the default is the first Storage Leaf in tree order",
  async (_case, nodes, expected) => {
    leaves = nodes;
    await click("One more Card 1 OGN 1 Normal");
    await settle();
    expect(picker().value).toBe(expected);
  }
);

test("with only a Deck to add to, the collector chooses it before anything is added", async () => {
  leaves = [node("deck", "Aggro", { kind: "deck" })];
  await click("One more Card 1 OGN 1 Normal");
  await settle();
  expect(picker().selectedOptions[0].textContent).toBe("Choose a Location");
  expect(button("Add 1 Card").disabled).toBe(true);
  await act(async () => {
    picker().value = "deck";
    picker().dispatchEvent(new Event("change", { bubbles: true }));
  });
  await click("Add 1 Card");
  await settle();
  expect(add.mock.calls[0][0].locationId).toBe("deck");
});

test("with no Location at all, the bar says so and adds nothing", async () => {
  leaves = [];
  await click("One more Card 1 OGN 1 Normal");
  await settle();
  expect(picker().disabled).toBe(true);
  expect(picker().textContent).toBe("No Storage Leaves yet");
  expect(button("Add 1 Card").disabled).toBe(true);
});

test("a batch whose answer was lost is sent again under the same key, so it adds once", async () => {
  add.mockRejectedValueOnce(new TypeError("Failed to fetch"));
  await click("One more Card 1 OGN 1 Normal");
  await click("Add 1 Card");
  await settle();
  expect(host.textContent).toContain(
    "Adding may have completed. Press Add again to check safely."
  );
  await click("Add 1 Card");
  await settle();
  expect(add).toHaveBeenCalledTimes(2);
  expect(add.mock.calls[1][1].idempotencyKey).toBe(
    add.mock.calls[0][1].idempotencyKey
  );
  expect(added).toHaveBeenCalledTimes(1);
});

test("a reload keeps a batch whose answer was lost on its Location, even one gone since, and sends it again under the same key", async () => {
  add.mockRejectedValueOnce(new TypeError("Failed to fetch"));
  await click("One more Card 1 OGN 1 Normal");
  await settle();
  await act(async () => {
    picker().value = "binder";
    picker().dispatchEvent(new Event("change", { bubbles: true }));
  });
  await click("Add 1 Card");
  await settle();
  leaves = [node("unsorted", "Unsorted")];
  await mount();
  expect(picker().selectedOptions[0].textContent).toBe("Binder");
  expect(host.textContent).toContain(
    "Adding may have completed. Press Add again to check safely."
  );
  await click("Add 1 Card");
  await settle();
  expect(add).toHaveBeenCalledTimes(2);
  expect(add.mock.calls[1]).toEqual([
    add.mock.calls[0][0],
    expect.objectContaining({
      idempotencyKey: add.mock.calls[0][1].idempotencyKey,
    }),
  ]);
  expect(add.mock.calls[1][0].locationId).toBe("binder");
  expect(added).toHaveBeenCalledWith(
    expect.anything(),
    "Added 1 card to Binder.",
    expect.anything(),
    true
  );
});

test("a queue holds 200 different Editions; the next one is refused, and the bar says why", async () => {
  for (const e of editions.slice(0, 200))
    await click(`One more ${e.name} OGN ${e.number} Normal`);
  expect(button("One more Card 201 OGN 201 Normal").disabled).toBe(true);
  expect(button("One more Card 200 OGN 200 Normal").disabled).toBe(false);
  expect(host.textContent).toContain(QUEUE_FULL);
  expect(button("Add 200 Cards").disabled).toBe(false);
});

test("Clear queue empties the queue and hides the bar, and the toast's Undo brings both back", async () => {
  await click("One more Card 1 OGN 1 Normal");
  await click("One more Card 3 OGN 3 Normal");
  await settle();
  await click("Clear Queue");
  expect(bar()).toBeNull();
  expect(document.body.textContent).toContain("Queue cleared.");
  expect(sessionStorage.length).toBe(0);
  expect(document.activeElement?.textContent).toBe("Undo");
  await click("Undo");
  expect(button("Add 2 Cards").disabled).toBe(false);
  expect(document.activeElement).toBe(button("Add 2 Cards"));
  expect(document.body.textContent).not.toContain("Queue cleared.");
  expect(
    JSON.parse(sessionStorage.getItem("prizecheck:riftbound:add-queue:a:page")!)
      .items
  ).toEqual([
    { editionId: "edition-1", printingId: "printing-1", quantity: 1 },
    { editionId: "edition-3", printingId: "printing-3", quantity: 1 },
  ]);
});

test.each(["arrive", "fail", "are none", "arrive after focus moved"])(
  "Undo of a Clear pressed before the Locations arrive puts focus on Add, and they %s",
  async (then) => {
    let arrive!: () => void;
    let fail!: () => void;
    held = new Promise((resolve, reject) => {
      arrive = resolve;
      fail = () => reject(new Error("offline"));
    });
    await click("One more Card 1 OGN 1 Normal");
    await click("Clear Queue");
    await click("Undo");
    const addButton = button("Add 1 Card");
    const searchBox = host.querySelector('input[type="search"]');
    expect(document.activeElement).toBe(addButton);
    // It can't add anything yet, and says so.
    expect(addButton.getAttribute("aria-disabled")).toBe("true");
    await click("Add 1 Card");
    expect(add).not.toHaveBeenCalled();
    if (then === "are none") leaves = [];
    if (then === "arrive after focus moved") button("Clear Queue").focus();
    await act(async () => (then === "fail" ? fail() : arrive()));
    await settle();
    const usable = then.startsWith("arrive");
    expect(addButton.disabled).toBe(!usable);
    expect(addButton.hasAttribute("aria-disabled")).toBe(false);
    expect(document.activeElement).toBe(
      then === "arrive" ? addButton : usable ? button("Clear Queue") : searchBox
    );
  }
);

test.each(["failed", "found none"])(
  "Undo of a Clear puts focus on Add after an earlier read of the Locations %s, and the new one brings them",
  async (earlier) => {
    const arriving = leaves;
    if (earlier === "failed") held = Promise.reject(new Error("offline"));
    else leaves = [];
    await click("One more Card 1 OGN 1 Normal");
    await settle();
    expect(button("Add 1 Card").disabled).toBe(true);
    await click("Clear Queue");
    leaves = arriving;
    let arrive!: () => void;
    held = new Promise((resolve) => (arrive = resolve));
    await click("Undo");
    expect(document.activeElement).toBe(button("Add 1 Card"));
    await act(async () => arrive());
    await settle();
    expect(document.activeElement).toBe(button("Add 1 Card"));
    expect(button("Add 1 Card").hasAttribute("aria-disabled")).toBe(false);
  }
);
