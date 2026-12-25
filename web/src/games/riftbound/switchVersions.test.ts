// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { OwnedVersion, WantLine } from "./decks";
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
let lines: WantLine[];
const onSwitch = vi.fn();
let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
const render = (props: { disabled?: boolean } = {}) =>
  act(async () =>
    root.render(
      createElement(SwitchVersions, {
        section: {
          deckId: "deck",
          name: "Dragons",
          listRevision: 7,
          toGet: count("2"),
          lines,
        },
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

it("shows nothing with no version to switch to", async () => {
  lines = [line({})];
  await render();
  expect(host.textContent).toBe("");
});
