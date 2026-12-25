// @vitest-environment jsdom
// Sort Unsorted (#808): the dialog reads the source until its pages agree on one owner revision, draws the Piles again
// when the Collection moves on, lets a Pile go to a new Location even when its default name exists, and sends a sort
// whose answer never came again unchanged, so its Undo still arrives.
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { CollectionHoldingPage } from "../collection_generated";
import type { TreeLocation } from "../../../location_generated";
import type { MoveResult, SortItem } from "../../../moves_generated";
import type { SortingStanding } from "../sorting_generated";
import { indexLocations } from "../../../workspace/locationTree";

const api = vi.hoisted(() => ({
  holdings: vi.fn<() => Promise<CollectionHoldingPage>>(),
  standing: vi.fn<() => Promise<SortingStanding>>(),
  create:
    vi.fn<
      (body: {
        locations: { key: string; name: string }[];
      }) => Promise<{ locations: { key: string; location: { id: string } }[] }>
    >(),
  sort: vi.fn<
    (source: string, items: SortItem[], key: string) => Promise<MoveResult>
  >(),
}));
vi.mock("../collection_generated", async (actual) => ({
  ...(await actual<object>()),
  getCollectionHoldings: api.holdings,
}));
vi.mock("../sorting_generated", async (actual) => ({
  ...(await actual<object>()),
  getSortingStanding: api.standing,
}));
vi.mock("../location_generated", async (actual) => ({
  ...(await actual<object>()),
  createLocations: api.create,
  getLocationTree: vi.fn(),
}));
vi.mock("../moves_generated", async (actual) => ({
  ...(await actual<object>()),
  sortHoldings: api.sort,
}));
// The native dialog's modal and history plumbing is not what these tests are about.
vi.mock("../../../ui/Dialog", () => ({
  Dialog: ({ title, children }: { title: string; children: ReactNode }) =>
    createElement("div", { role: "dialog", "aria-label": title }, children),
}));
import { SortPokemonLocationDialog as SortLocationDialog } from "./SortPokemonLocationDialog";

const leaf = (id: string, name: string, copies = "0"): TreeLocation => ({
  id,
  name,
  parent_id: null,
  kind: "storage_leaf",
  version: 1,
  depth: 1,
  copy_count: copies,
  hidden: false,
  hidden_by: null,
  own_for_trade: false,
  for_trade: false,
  for_trade_by: null,
});
const UNSORTED = leaf("unsorted", "Unsorted", "3");

const holding = (
  edition: string,
  quantity: number,
  setName = "Scarlet & Violet"
) => ({
  edition_id: edition,
  quantity: String(quantity),
  version: 2,
  set_id: setName,
  set_name: setName,
  image_url: null,
  location_id: "unsorted",
  category: "Pokemon",
  elemental_types: [],
  trainer_type: null,
});
const holdingsPage = (
  revision: number,
  holdings: ReturnType<typeof holding>[]
) =>
  ({
    owner_revision: revision,
    holdings,
    next_cursor: null,
  }) as unknown as CollectionHoldingPage;
const standingPage = (
  revision: number,
  editions: { edition_id: string; deck_need?: string }[] = []
) =>
  ({
    owner_revision: revision,
    editions: editions.map((entry) => ({
      owned_outside: "0",
      deck_need: "0",
      price_cents: null,
      ...entry,
    })),
    next_cursor: null,
  }) as unknown as SortingStanding;

let host: HTMLDivElement;
let root: Root;
const onSorted = vi.fn();
const onTreeChanged = vi.fn();
beforeEach(() => {
  (
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.resetAllMocks();
});

async function show(
  nodes: TreeLocation[],
  latestRevision: number | null = null
) {
  await act(async () => {
    root.render(
      createElement(SortLocationDialog, {
        userId: "u1",
        source: UNSORTED,
        index: indexLocations(nodes),
        latestRevision,
        onSorted,
        onCancel: () => {},
        onTreeChanged,
        returnFocus: { current: null },
      })
    );
  });
}

const settle = () => act(async () => {});
const dialog = () => document.body.querySelector('[role="dialog"]')!;
const select = (name: string) =>
  dialog().querySelector<HTMLSelectElement>(`select[aria-label="${name}"]`) ??
  [...dialog().querySelectorAll<HTMLSelectElement>("label select")].find(
    (element) => element.closest("label")!.textContent!.startsWith(name)
  )!;
const sortButton = () =>
  dialog().querySelector<HTMLButtonElement>('button[type="submit"]')!;
const pileNote = (mark: string) =>
  dialog().querySelector(`#ws-sort-note-${mark}`)?.textContent ?? "";
const alertText = () =>
  [...dialog().querySelectorAll('[role="alert"]')]
    .map((element) => element.textContent)
    .join(" ");

async function pick(element: HTMLSelectElement, value: string) {
  await act(async () => {
    element.value = value;
    element.dispatchEvent(new Event("change", { bubbles: true }));
  });
}
async function type(element: HTMLInputElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value"
    )!.set!.call(element, value);
    element.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
async function pressSort() {
  await act(async () => sortButton().click());
  await settle();
}

it("names each Pile's Location picker after its Pile", async () => {
  api.holdings.mockResolvedValue(holdingsPage(5, [holding("pikachu", 1)]));
  api.standing.mockResolvedValue(standingPage(5));
  await show([UNSORTED]);
  await pick(select("Sorting Setup"), "Pull Out Value");
  expect(select("Pile A Location").getAttribute("aria-label")).toBe(
    "Pile A Location"
  );
  expect(select("Pile B Location").getAttribute("aria-label")).toBe(
    "Pile B Location"
  );
});

it("opens an empty name box for New Location… when the Pile's Location already exists, and creates the one named there", async () => {
  api.holdings.mockResolvedValue(holdingsPage(5, [holding("pikachu", 1)]));
  api.standing.mockResolvedValue(
    standingPage(5, [{ edition_id: "pikachu", deck_need: "1" }])
  );
  api.create.mockImplementation(async ({ locations }) => ({
    locations: locations.map((entry) => ({
      key: entry.key,
      location: { id: `made-${entry.name}` },
    })),
  }));
  api.sort.mockResolvedValue({} as MoveResult);
  await show([UNSORTED, leaf("staging", "Deck staging")]);
  await pick(select("Sorting Setup"), "Decks, Spares, Then Sets");
  const pileA = select("Pile A Location");
  expect(pileA.value).toBe("staging");

  await pick(pileA, "new");
  expect(select("Pile A Location").value).toBe("new");
  const name = dialog().querySelector<HTMLInputElement>(
    'input[aria-label="New Location for Pile A"]'
  )!;
  expect(name.value).toBe("");
  // The empty box waits for the collector before it asks for a name.
  expect(pileNote("A")).toBe("");
  expect(name.hasAttribute("aria-invalid")).toBe(false);
  expect(sortButton().disabled).toBe(true);
  // A name that matches an existing Location keeps the box open while the collector types, and says the cards go there.
  await type(name, "deck staging");
  expect(select("Pile A Location").value).toBe("new");
  expect(name.isConnected).toBe(true);
  expect(pileNote("A")).toBe("Deck staging already exists. Cards go there.");

  await type(name, "");
  expect(pileNote("A")).toBe("Enter a name of 1 to 120 characters.");
  expect(name.getAttribute("aria-invalid")).toBe("true");
  expect(sortButton().disabled).toBe(true);

  await type(name, "Deck box");
  await pressSort();
  expect(
    api.create.mock.calls[0][0].locations.map((entry) => entry.name)
  ).toEqual(["Deck box"]);
  expect(api.sort.mock.calls[0][1]).toEqual([
    expect.objectContaining({
      edition_id: "pikachu",
      quantity: "1",
      destination_id: "made-Deck box",
    }),
  ]);
});

it("reads the cards again when the listing and the standing name different revisions", async () => {
  api.holdings
    .mockResolvedValueOnce(holdingsPage(5, [holding("pikachu", 1)]))
    .mockResolvedValue(
      holdingsPage(6, [holding("pikachu", 1), holding("eevee", 2)])
    );
  api.standing.mockResolvedValue(standingPage(6));
  await show([UNSORTED]);
  await settle();
  expect(sortButton().textContent).toBe("Sort 3 Cards");
});

it("draws the Piles again from a fresh read when the Collection's revision moves", async () => {
  api.holdings
    .mockResolvedValueOnce(holdingsPage(5, [holding("pikachu", 1)]))
    .mockResolvedValue(
      holdingsPage(7, [holding("pikachu", 1), holding("eevee", 2)])
    );
  api.standing
    .mockResolvedValueOnce(standingPage(5))
    .mockResolvedValue(standingPage(7));
  await show([UNSORTED], 5);
  await settle();
  expect(sortButton().textContent).toBe("Sort 1 Card");

  await show([UNSORTED], 7);
  await settle();
  expect(sortButton().textContent).toBe("Sort 3 Cards");
});

it("sends a sort whose answer never came again unchanged, without reading the moved cards, and hands on its Undo", async () => {
  api.holdings
    .mockResolvedValueOnce(holdingsPage(5, [holding("pikachu", 2)]))
    // The lost sort applied: the cards have left Unsorted.
    .mockResolvedValue(holdingsPage(6, []));
  api.standing
    .mockResolvedValueOnce(standingPage(5))
    .mockResolvedValue(standingPage(6));
  api.create.mockImplementation(async ({ locations }) => ({
    locations: locations.map((entry) => ({
      key: entry.key,
      location: { id: `made-${entry.name}` },
    })),
  }));
  const result = { record_id: "r1" } as unknown as MoveResult;
  api.sort
    .mockRejectedValueOnce(new TypeError("Failed to fetch"))
    .mockResolvedValue(result);
  await show([UNSORTED], 5);
  await settle();

  await pressSort();
  expect(alertText()).toContain("Sorting may not have finished");
  expect(onTreeChanged).toHaveBeenCalled();
  expect(select("Sorting Setup").disabled).toBe(true);

  // Creating the Locations raised the revision, and the tree came back with them.
  await show(
    [
      UNSORTED,
      { ...leaf("made-Binder", "Binder"), kind: "organization" },
      {
        ...leaf("made-Scarlet & Violet", "Scarlet & Violet"),
        parent_id: "made-Binder",
      },
    ],
    6
  );
  await settle();
  expect(api.holdings).toHaveBeenCalledTimes(1);

  await pressSort();
  expect(api.create).toHaveBeenCalledTimes(1);
  expect(api.sort).toHaveBeenCalledTimes(2);
  expect(api.sort.mock.calls[1]).toEqual(api.sort.mock.calls[0]);
  expect(onSorted).toHaveBeenCalledWith({ result, deckNeed: 0n });
});
