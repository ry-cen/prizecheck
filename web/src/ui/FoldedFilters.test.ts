// @vitest-environment jsdom
import { act, createElement, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { FoldedFilters, showFilter, type FoldedFilter } from "./FoldedFilters";

const TYPES = [
  { value: "unit", label: "Unit" },
  { value: "spell", label: "Spell" },
];

/** Show (starting on Owned) and a Card type with no Any chip, each held in state as a Library holds them. */
function Library() {
  const [owned, setOwned] = useState(true);
  const [type, setType] = useState("");
  const filters: FoldedFilter[] = [
    showFilter(owned, setOwned),
    {
      label: "Card type",
      options: TYPES,
      value: type,
      off: "",
      onChange: setType,
    },
  ];
  return createElement(FoldedFilters, {
    filters,
    search: createElement("input", { type: "search", "aria-label": "Search" }),
  });
}

let root: Root;
let host: HTMLDivElement;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  act(() => root.render(createElement(Library)));
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const filtersButton = () =>
  Array.from(host.querySelectorAll("button")).find((b) =>
    b.textContent?.startsWith("Filters")
  )!;
const named = (name: string) =>
  Array.from(host.querySelectorAll("button")).find(
    (b) => (b.getAttribute("aria-label") ?? b.textContent) === name
  );
const chipsOn = () =>
  Array.from(host.querySelectorAll('[aria-label="Filters on"] button')).map(
    (b) => b.getAttribute("aria-label")
  );
const panel = () =>
  document.getElementById(filtersButton().getAttribute("aria-controls")!)!;
const click = (button: HTMLElement | undefined) =>
  act(() => button!.dispatchEvent(new MouseEvent("click", { bubbles: true })));

it("counts the filters on and shows each as a chip under the search while the panel is closed", () => {
  expect(filtersButton().getAttribute("aria-label")).toBe("Filters, 1 active");
  expect(filtersButton().getAttribute("aria-expanded")).toBe("false");
  expect(panel().hidden).toBe(true);
  expect(chipsOn()).toEqual(["Remove filter: Owned"]);
});

it("opens a panel of every filter's chips in place of the chips, and pressing a chosen chip again turns it off", () => {
  click(filtersButton());
  expect(filtersButton().getAttribute("aria-expanded")).toBe("true");
  expect(panel().hidden).toBe(false);
  expect(chipsOn()).toEqual([]);

  click(named("Spell"));
  expect(named("Spell")!.getAttribute("aria-pressed")).toBe("true");
  expect(filtersButton().getAttribute("aria-label")).toBe("Filters, 2 active");
  click(named("Spell"));
  expect(named("Spell")!.getAttribute("aria-pressed")).toBe("false");
  // Owned pressed again comes back to All, which is off.
  click(named("Owned"));
  expect(named("All")!.getAttribute("aria-pressed")).toBe("true");
  expect(filtersButton().getAttribute("aria-label")).toBeNull();
  expect(filtersButton().textContent).toBe("Filters");
});

it("turns a filter off with its chip's ×", () => {
  click(filtersButton());
  click(named("Unit"));
  click(filtersButton());
  expect(chipsOn()).toEqual(["Remove filter: Owned", "Remove filter: Unit"]);
  // Focus goes from a removed chip to the one before it, then to Filters once none is left.
  click(named("Remove filter: Unit"));
  expect(chipsOn()).toEqual(["Remove filter: Owned"]);
  expect(document.activeElement).toBe(named("Remove filter: Owned"));
  click(named("Remove filter: Owned"));
  expect(chipsOn()).toEqual([]);
  expect(document.activeElement).toBe(filtersButton());
  expect(filtersButton().getAttribute("aria-label")).toBeNull();
  click(filtersButton());
  expect(named("All")!.getAttribute("aria-pressed")).toBe("true");
  expect(named("Unit")!.getAttribute("aria-pressed")).toBe("false");
});
