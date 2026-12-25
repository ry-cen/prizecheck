// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { DeckDetail, DeckWants, OwnedVersion, WantLine } from "./decks";
import type { Quantity } from "./quantity";
import { SwitchVersions } from "./SwitchVersions";

const count = (text: string) => text as Quantity;
const version = (over: Partial<OwnedVersion>): OwnedVersion => ({
  editionId: "foil",
  name: "Synthetic Dragon",
  place: "Set 900 · 001 · Foil",
  art: null,
  count: count("2"),
  listed: count("0"),
  ...over,
});
const line = (over: Partial<WantLine>): WantLine => ({
  editionId: "normal",
  name: "Synthetic Dragon",
  place: "Set 900 · 001 · Normal",
  art: null,
  quantity: count("3"),
  need: count("2"),
  held: count("1"),
  spare: count("0"),
  countedFrom: [],
  owned: count("1"),
  versions: [],
  ...over,
});
const detail: DeckDetail = {
  location: {
    id: "deck",
    name: "Dragons",
    kind: "deck",
    parent_id: null,
    version: 1,
    depth: 1,
  },
  listRevision: 7,
  lines: [],
  coverId: null,
  ownerRevision: 1,
};
let lines: WantLine[] | Error;
const wantList = vi.fn(async () => {
  if (lines instanceof Error) throw lines;
  return {
    sections: [
      {
        deckId: "deck",
        name: "Dragons",
        listRevision: 7,
        toGet: count("2"),
        lines,
      },
    ],
  };
});
const wants = { owner: "owner", wantList } as unknown as DeckWants;
const onSwitch = vi.fn();
let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
const render = (props: { active?: boolean; disabled?: boolean } = {}) =>
  act(async () =>
    root.render(
      createElement(SwitchVersions, {
        wants,
        detail,
        active: true,
        disabled: false,
        onSwitch,
        ...props,
      })
    )
  );
const switches = () =>
  [...host.querySelectorAll<HTMLButtonElement>("li button")].map((button) =>
    button.getAttribute("aria-label")!
  );
const press = (name: string) =>
  act(async () =>
    [...host.querySelectorAll("button")]
      .find((b) => (b.getAttribute("aria-label") ?? b.textContent) === name)!
      .click()
  );

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  wantList.mockClear();
  onSwitch.mockReset();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

it("lists every owned version under its line, and switches the line to the one pressed", async () => {
  lines = [
    line({
      versions: [
        version({}),
        version({
          editionId: "over",
          name: "Synthetic Dragon (Overnumbered)",
          place: "Set 900 · 199 · Foil",
          count: count("1"),
          listed: count("4"),
        }),
      ],
    }),
    line({ editionId: "sprite", name: "Alpha Sprite" }),
  ];
  await render();
  const from = "Synthetic Dragon, Set 900 · 001 · Normal, to";
  expect(switches()).toEqual([
    `Switch 2 ${from} Set 900 · 001 · Foil`,
    `Switch 1 ${from} Synthetic Dragon (Overnumbered), Set 900 · 199 · Foil`,
  ]);
  // Each row says how many copies switch.
  expect(host.textContent).toContain("2× Set 900 · 001 · Foil");
  expect(host.textContent).toContain(
    "1× Synthetic Dragon (Overnumbered), Set 900 · 199 · Foil"
  );
  expect(host.textContent).toContain("Switch to a Version You Own · 2");
  expect(host.textContent).not.toContain("Alpha Sprite");

  await press(switches()[0]);
  await press(switches()[1]);
  expect(onSwitch.mock.calls.map(([offer]) => offer)).toEqual([
    {
      listRevision: 7,
      changes: [
        { editionId: "normal", quantity: count("1") },
        { editionId: "foil", quantity: count("2") },
      ],
      moves: [
        { edition_id: "foil", side: "after", anchor_edition_id: "normal" },
      ],
      message: "Switched 2 Synthetic Dragon to Set 900 · 001 · Foil.",
    },
    {
      listRevision: 7,
      changes: [
        { editionId: "normal", quantity: count("2") },
        { editionId: "over", quantity: count("5") },
      ],
      message:
        "Switched 1 Synthetic Dragon to Synthetic Dragon (Overnumbered), Set 900 · 199 · Foil.",
    },
  ]);
});

it("switches counts above 2^53 exactly", async () => {
  lines = [
    line({
      quantity: count("9007199254740995"),
      versions: [
        version({ count: count("2"), listed: count("9007199254740993") }),
      ],
    }),
  ];
  await render();
  await press(switches()[0]);
  expect(onSwitch.mock.calls[0][0].changes).toEqual([
    { editionId: "normal", quantity: "9007199254740993" },
    { editionId: "foil", quantity: "9007199254740995" },
  ]);
});

it("ignores presses while the Deck List can't take a switch", async () => {
  lines = [line({ versions: [version({})] })];
  await render({ disabled: true });
  await press(switches()[0]);
  expect(onSwitch).not.toHaveBeenCalled();
});

it("shows nothing with no version to switch to, and reads nothing while the panel is closed", async () => {
  lines = [line({})];
  await render({ active: false });
  expect(wantList).not.toHaveBeenCalled();
  await render();
  expect(wantList).toHaveBeenCalledTimes(1);
  expect(host.textContent).toBe("");
});

it("says when the versions couldn't be read, and reads them again on Retry", async () => {
  lines = new TypeError("Failed to fetch");
  await render();
  expect(host.querySelector('[role="status"]')!.textContent).toBe(
    "The versions you own couldn't be loaded."
  );
  lines = [line({ versions: [version({})] })];
  await press("Retry");
  expect(switches()).toHaveLength(1);
  expect(host.querySelector('[role="status"]')).toBeNull();
});
