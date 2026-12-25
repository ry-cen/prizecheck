// @vitest-environment jsdom
import { act, createElement, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { MassEntryPanel, type MassEntryList } from "./MassEntryPanel";

const link = (name: string, copies: string): MassEntryList => ({
  status: "link",
  url: `https://www.tcgplayer.com/massentry?c=${name}`,
  fallback_reason: null,
  text: null,
  byte_length: 0,
  line_count: 1,
  less_specific_count: 0,
  total_copies: copies,
});
const text = (over: Partial<MassEntryList> = {}): MassEntryList => ({
  ...link("", "1000"),
  status: "text",
  url: null,
  fallback_reason: "quantity_unsupported",
  text: "1000 Synthetic Dragon",
  byte_length: 21,
  ...over,
});
const EMPTY: MassEntryList = { ...link("", "0"), status: "empty", url: null };
const FINISH =
  "Turn off Normal on TCGplayer for this list, so you get Foil copies.";
const DISCLAIMER =
  "Opening TCGplayer does not buy anything and shows no price for this Deck.";

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});
const render = (props: Partial<ComponentProps<typeof MassEntryPanel>>) =>
  act(async () =>
    root.render(
      createElement(MassEntryPanel, {
        checks: { total: "3" },
        busy: false,
        onPrepare: () => {},
        view: null,
        notice: "",
        ...props,
      })
    )
  );
const times = (needle: string) => host.textContent!.split(needle).length - 1;
const headings = () =>
  [...host.querySelectorAll("h4")].map((h) => h.textContent);
/** The list under a heading. */
const list = (name: string) =>
  [...host.querySelectorAll("h4")].find((h) => h.textContent === name)!
    .parentElement!;
const press = (within: Element, name: string) =>
  act(async () =>
    [...within.querySelectorAll("button")]
      .find((button) => button.textContent === name)!
      .click()
  );

it("shows both lists under their own headings, with one Prepare button and one disclaimer", async () => {
  await render({
    view: link("main", "1"),
    foil: { view: link("foil", "2") },
  });
  expect(headings()).toEqual(["Main List", "Foil List"]);
  expect(times("Prepare TCGplayer Export")).toBe(1);
  expect(times(DISCLAIMER)).toBe(1);
  expect(list("Main List").textContent).toContain("1 Printing, 1 copy.");
  expect(list("Main List").textContent).not.toContain(FINISH);
  expect(list("Foil List").textContent).toContain("1 Printing, 2 copies.");
  expect(list("Foil List").textContent).toContain(FINISH);
});

it("asks before each link, and only for the one pressed", async () => {
  await render({
    view: link("main", "1"),
    foil: { view: link("foil", "2") },
  });
  expect(host.querySelector("a")).toBeNull();
  await press(list("Foil List"), "Open in TCGplayer");
  expect(host.querySelectorAll('[role="dialog"]')).toHaveLength(1);
  expect(list("Foil List").querySelector("a")!.href).toBe(
    "https://www.tcgplayer.com/massentry?c=foil"
  );
  // Asking about the other list takes this question's place.
  await press(list("Main List"), "Open in TCGplayer");
  expect(host.querySelectorAll('[role="dialog"]')).toHaveLength(1);
  expect(list("Main List").querySelector("a")!.href).toBe(
    "https://www.tcgplayer.com/massentry?c=main"
  );
});

it("shows only the Foil list, with no heading, when nothing is left for the main one", async () => {
  await render({ view: EMPTY, foil: { view: link("foil", "2") } });
  expect(headings()).toEqual([]);
  expect(host.textContent).toContain("1 Printing, 2 copies.");
  expect(times(FINISH)).toBe(1);
  expect(times(DISCLAIMER)).toBe(1);
  expect(host.textContent).not.toContain("No cards");
});

it("says nothing about finishes when there is only a main list", async () => {
  await render({ view: link("main", "3"), foil: null });
  expect(headings()).toEqual([]);
  expect(host.textContent).not.toContain("Foil");
});

it("copies or downloads each list on its own", async () => {
  await render({
    view: text(),
    downloadHref: "/main.txt",
    foil: {
      view: text({ text: null, byte_length: 300 * 1024 }),
      downloadHref: "/foil.txt",
    },
  });
  expect(list("Main List").querySelector("pre")!.textContent).toBe(
    "1000 Synthetic Dragon"
  );
  expect(list("Main List").querySelector("a")).toBeNull();
  const download = list("Foil List").querySelector("a")!;
  expect(download.textContent).toBe("Download Text");
  expect(download.getAttribute("href")).toBe("/foil.txt");
  expect(download.download).toBe("tcgplayer-mass-entry.txt");
});
