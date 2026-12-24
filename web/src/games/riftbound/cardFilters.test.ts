// @vitest-environment jsdom
// The filters the Catalog, a deck builder's Library and the Collection share, in a real Filters panel over a reader that
// answers as each test sets it.
import { act, createElement, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { FoldedFilters } from "../../ui/FoldedFilters";
import { useCardFilters, type CardFilters } from "./cardFilters";
import {
  CatalogReadError,
  emptyQuery,
  type CatalogReader,
  type Facets,
} from "./catalog";

const loaded: Facets = {
  types: ["Gear", "Unit"],
  domains: ["Body", "Fury"],
  energy: { min: 0, max: 12 },
  power: null,
};
let facets: () => Promise<Facets>;
const catalog = { facets: () => facets() } as unknown as CatalogReader;
const { legal, domain, type, energy, power } = emptyQuery;
const none: CardFilters = { legal, domain, type, energy, power };
/** What the cards are listed by. */
let listedBy: CardFilters;

function Panel({ start }: { start: CardFilters }) {
  const [value, setValue] = useState(start);
  const cards = useCardFilters({
    catalog,
    value,
    onChange: (patch) => setValue((current) => ({ ...current, ...patch })),
    active: true,
  });
  listedBy = cards.value;
  return createElement(FoldedFilters, {
    search: null,
    filters: cards.filters,
    notice: cards.notice,
  });
}

let root: Root;
let host: HTMLDivElement;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  facets = async () => loaded;
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});
const open = (start: Partial<CardFilters> = {}) =>
  act(async () =>
    root.render(createElement(Panel, { start: { ...none, ...start } }))
  );
const button = (name: string) =>
  Array.from(host.querySelectorAll("button")).find(
    (b) => (b.getAttribute("aria-label") ?? b.textContent) === name
  );
const click = (name: string) => act(async () => button(name)!.click());
const choices = () =>
  Array.from(host.querySelectorAll('[role="radiogroup"]')).map((group) =>
    Array.from(group.querySelectorAll('[role="radio"]')).map(
      (radio) => radio.textContent
    )
  );
const sliders = () =>
  Array.from(host.querySelectorAll("input")).map((input) =>
    input.getAttribute("aria-label")
  );
const chipsOn = () =>
  Array.from(host.querySelectorAll('[aria-label="Filters on"] button')).map(
    (chip) => chip.textContent
  );

it("offers Any, then what the loaded cards have, and no slider for a cost no card has", async () => {
  await open();
  expect(choices()).toEqual([
    ["Any", "Legal in Standard"],
    ["Any", "Body", "Fury"],
    ["Any", "Gear", "Unit"],
  ]);
  expect(sliders()).toEqual(["Lowest Energy Cost", "Highest Energy Cost"]);
  await click("Fury");
  await click("Unit");
  expect(listedBy).toEqual({ ...none, domain: "Fury", type: "Unit" });
  expect(chipsOn()).toEqual(["Fury", "Unit"]);
});

it("offers only legal cards even while nothing else can be chosen", async () => {
  facets = () => new Promise(() => {});
  await open();
  expect(choices()).toEqual([["Any", "Legal in Standard"]]);
  await click("Legal in Standard");
  expect(listedBy).toEqual({ ...none, legal: true });
  expect(chipsOn()).toEqual(["Legal in Standard"]);
  await click("Remove filter: Legal in Standard");
  expect(listedBy).toEqual(none);
});

it("offers no Format to a list that can't ask for legal cards", async () => {
  await open({ legal: undefined });
  expect(choices()).toEqual([
    ["Any", "Body", "Fury"],
    ["Any", "Gear", "Unit"],
  ]);
  await click("Fury");
  expect(listedBy).toEqual({ ...none, legal: undefined, domain: "Fury" });
});

it("keeps chosen values the loaded cards don't have as chips that turn them off", async () => {
  await open({ type: "Relic", power: { min: 2, max: null } });
  expect(chipsOn()).toEqual(["Relic", "Power Cost 2+"]);
  await click("Remove filter: Relic");
  await click("Remove filter: Power Cost 2+");
  expect(chipsOn()).toEqual([]);
  expect(listedBy).toEqual(none);
});

it("opens an end an older link left at its limit, so a full slider hides nothing", async () => {
  await open({ energy: { min: 0, max: 12 } });
  expect(listedBy.energy).toEqual({ min: null, max: null });
  expect(chipsOn()).toEqual([]);
});

it("brings an end past the limits back to them, so the slider, the chip and the cards agree", async () => {
  await open({ energy: { min: 50, max: null } });
  expect(listedBy.energy).toEqual({ min: 12, max: null });
  expect(chipsOn()).toEqual(["Energy Cost 12+"]);
});

it("lists by the same object when the choices arrive, so the cards aren't read twice", async () => {
  let arrive!: (facets: Facets) => void;
  facets = () => new Promise((resolve) => (arrive = resolve));
  await open({ energy: { min: 2, max: 5 } });
  const before = listedBy;
  await act(async () => arrive(structuredClone(loaded)));
  expect(choices()).toHaveLength(3);
  expect(listedBy).toBe(before);
});

it("says when the choices couldn't be loaded, keeps what is on, and Retry reads them again", async () => {
  facets = async () => {
    throw new CatalogReadError("unavailable");
  };
  await open({ domain: "Fury" });
  expect(host.querySelector('[role="alert"]')?.textContent).toContain(
    "Some filters couldn't be loaded."
  );
  expect(chipsOn()).toEqual(["Fury"]);
  facets = async () => loaded;
  await click("Retry");
  expect(host.querySelector('[role="alert"]')).toBeNull();
  expect(choices()[1]).toEqual(["Any", "Body", "Fury"]);
});

it("leaves a sign-in refusal to the cards' own notice", async () => {
  facets = async () => {
    throw new CatalogReadError("denied");
  };
  await open();
  expect(host.querySelector('[role="alert"]')).toBeNull();
});
