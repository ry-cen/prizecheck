// @vitest-environment jsdom
import { act, createElement, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { FoldedFilters, showFilter, type FoldedFilter } from "./FoldedFilters";
import type { Limits, RangeValue } from "./RangeSlider";

const TYPES = [
  { value: "", label: "Any" },
  { value: "unit", label: "Unit" },
  { value: "spell", label: "Spell" },
];
const pick = vi.fn();
/** Every Card type change the filter asked for. */
const typeChanges: string[] = [];

/** Show (starting on Owned), a Card type with Any, and a Set picker whose chosen name the caller keeps, each held in
 * state as a Library holds them. */
function Library() {
  const [owned, setOwned] = useState(true);
  const [type, setType] = useState("");
  const [set, setSet] = useState<{ id: string; name: string } | null>({
    id: "2",
    name: "Distant Shores",
  });
  const filters: FoldedFilter[] = [
    showFilter(owned, setOwned),
    {
      label: "Card Type",
      options: TYPES,
      value: type,
      off: "",
      onChange: (next) => {
        typeChanges.push(next);
        setType(next);
      },
    },
    {
      label: "Set",
      value: set?.id ?? "",
      off: "",
      chosen: set?.name ?? "Any Set",
      onChange: () => setSet(null),
      pick,
      pickerRef: null,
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
  pick.mockReset();
  typeChanges.length = 0;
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
/** A row's radio group, by the label above it. */
const group = (label: string) =>
  Array.from(host.querySelectorAll('[role="radiogroup"]')).find(
    (g) =>
      document.getElementById(g.getAttribute("aria-labelledby")!)
        ?.textContent === label
  )!;
const checked = (label: string) =>
  Array.from(group(label).querySelectorAll('[role="radio"]'))
    .filter((r) => r.getAttribute("aria-checked") === "true")
    .map((r) => r.textContent);
const click = (button: Element | undefined) =>
  act(() => button!.dispatchEvent(new MouseEvent("click", { bubbles: true })));
const press = (key: string) =>
  act(() =>
    document.activeElement!.dispatchEvent(
      new KeyboardEvent("keydown", { key, bubbles: true })
    )
  );

it("counts the filters on and shows each as a chip under the search while the panel is closed", () => {
  expect(filtersButton().getAttribute("aria-label")).toBe("Filters, 2 active");
  expect(filtersButton().getAttribute("aria-expanded")).toBe("false");
  expect(panel().hidden).toBe(true);
  expect(chipsOn()).toEqual([
    "Remove filter: Owned",
    "Remove filter: Distant Shores",
  ]);
});

it("makes each short list a radio group with exactly one chosen, which the arrow keys move", () => {
  click(filtersButton());
  expect(filtersButton().getAttribute("aria-expanded")).toBe("true");
  expect(panel().hidden).toBe(false);
  expect(chipsOn()).toEqual([]);
  expect(checked("Show")).toEqual(["Owned"]);
  expect(checked("Card Type")).toEqual(["Any"]);

  click(named("All"));
  expect(checked("Show")).toEqual(["All"]);
  expect(filtersButton().getAttribute("aria-label")).toBe("Filters, 1 active");
  // Pressing the chosen option again keeps it: a radio is no toggle.
  click(named("All"));
  expect(checked("Show")).toEqual(["All"]);
  // Only the chosen option is in the Tab order; an arrow key moves focus and the choice together.
  const radios =
    group("Card Type").querySelectorAll<HTMLElement>('[role="radio"]');
  expect(Array.from(radios).map((r) => r.tabIndex)).toEqual([0, -1, -1]);
  act(() => radios[0].focus());
  press("ArrowRight");
  expect(checked("Card Type")).toEqual(["Unit"]);
  expect(document.activeElement).toBe(radios[1]);
  press("End");
  expect(checked("Card Type")).toEqual(["Spell"]);
  press("ArrowRight");
  expect(checked("Card Type")).toEqual(["Any"]);
});

it("asks for no change when a key lands on the option already chosen", () => {
  click(filtersButton());
  const radios =
    group("Card Type").querySelectorAll<HTMLElement>('[role="radio"]');
  act(() => radios[0].focus());
  // Home on the chosen first option keeps it: a caller that resets its page on a change (Riftbound's) stays put.
  press("Home");
  expect(typeChanges).toEqual([]);
  expect(document.activeElement).toBe(radios[0]);
  press("End");
  expect(typeChanges).toEqual(["spell"]);
  press("End");
  expect(typeChanges).toEqual(["spell"]);
  // Clicking the chosen option asks for nothing either.
  click(radios[2]);
  expect(typeChanges).toEqual(["spell"]);
});

it("shows a long list as one chip naming the choice, which opens the caller's picker", () => {
  click(filtersButton());
  const picker = named("Distant Shores")!;
  expect(picker.getAttribute("aria-haspopup")).toBe("dialog");
  click(picker);
  expect(pick).toHaveBeenCalledTimes(1);
});

it("turns a filter off with its chip's ×, and moves focus to the chip in its place", () => {
  expect(chipsOn()).toEqual([
    "Remove filter: Owned",
    "Remove filter: Distant Shores",
  ]);
  // Focus goes from a removed chip to the one now in its place, then to Filters once none is left.
  click(named("Remove filter: Owned"));
  expect(chipsOn()).toEqual(["Remove filter: Distant Shores"]);
  expect(document.activeElement).toBe(named("Remove filter: Distant Shores"));
  click(named("Remove filter: Distant Shores"));
  expect(chipsOn()).toEqual([]);
  expect(document.activeElement).toBe(filtersButton());
  expect(filtersButton().getAttribute("aria-label")).toBeNull();
  click(filtersButton());
  expect(checked("Show")).toEqual(["All"]);
  expect(named("Any Set")).toBeDefined();
});

it("shows a select filter as a chip with its option's name, and Clear Filters turns every filter off", () => {
  function Collection() {
    const [set, setSet] = useState("b");
    return createElement(FoldedFilters, {
      search: createElement("input", { type: "search" }),
      onClear: () => setSet(""),
      filters: [
        {
          label: "Set",
          select: true,
          options: [
            { value: "", label: "All" },
            { value: "a", label: "Alpha" },
            { value: "b", label: "Beta" },
          ],
          value: set,
          off: "",
          onChange: setSet,
        },
      ],
    });
  }
  act(() => root.render(createElement(Collection, { key: "select" })));
  expect(chipsOn()).toEqual(["Remove filter: Beta"]);
  click(filtersButton());
  const select = host.querySelector<HTMLSelectElement>(
    'select[aria-label="Set"]'
  )!;
  expect(select.value).toBe("b");
  act(() => {
    select.value = "a";
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
  click(filtersButton());
  expect(chipsOn()).toEqual(["Remove filter: Alpha"]);
  click(filtersButton());
  click(named("Clear Filters"));
  expect(select.value).toBe("");
  expect(named("Clear Filters")!.disabled).toBe(true);
  expect(document.activeElement).toBe(filtersButton());
});

it("names a cost range on its chip, whose × opens both ends, and leaves out the row while its limits are unknown", () => {
  function Costs({ start, limits }: { start: RangeValue; limits: Limits }) {
    const [range, setRange] = useState(start);
    return createElement(FoldedFilters, {
      search: null,
      filters: [
        { label: "Energy Cost", limits, range, onChange: setRange },
        {
          label: "Power Cost",
          limits: null,
          range: start,
          onChange: () => {},
        },
      ],
    });
  }
  const show = (min: number | null, max: number | null) =>
    act(() =>
      root.render(
        createElement(Costs, {
          key: `${min}-${max}`,
          start: { min, max },
          limits: { min: 0, max: 12 },
        })
      )
    );
  for (const [min, max, name] of [
    [2, 5, "2–5"],
    [2, null, "2+"],
    [null, 5, "up to 5"],
    [0, 0, "0"],
  ] as const) {
    show(min, max);
    expect(chipsOn()).toEqual([
      `Remove filter: Energy Cost ${name}`,
      `Remove filter: Power Cost ${name}`,
    ]);
  }
  click(named("Remove filter: Energy Cost 0"));
  expect(chipsOn()).toEqual(["Remove filter: Power Cost 0"]);
  click(filtersButton());
  expect(
    Array.from(panel().querySelectorAll<HTMLInputElement>("input")).map((i) => [
      i.getAttribute("aria-label"),
      i.value,
    ])
  ).toEqual([
    ["Lowest Energy Cost", "0"],
    ["Highest Energy Cost", "12"],
  ]);
  show(null, null);
  expect(chipsOn()).toEqual([]);
  expect(filtersButton().getAttribute("aria-label")).toBeNull();
});
