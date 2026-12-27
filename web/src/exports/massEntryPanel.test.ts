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

const FAILED = "The export could not be prepared. Try again.";

it.each([
  "Pokemon",
  "Riftbound%20League%20of%20Legends%20Trading%20Card%20Game",
])("opens the link as the service gave it for %s", async (productline) => {
  const url = `https://www.tcgplayer.com/massentry?productline=${productline}&c=2-5%7C%7C1-6`;
  await render({ view: { ...link("", "3"), url } });
  await press(host, "Open in TCGplayer");
  expect(host.querySelector("a")!.getAttribute("href")).toBe(url);
  expect(host.textContent).not.toContain(FAILED);
});

it.each([
  null,
  "",
  "javascript:void 0//https://www.tcgplayer.com/massentry?c=1",
  "http://www.tcgplayer.com/massentry?c=1",
  "//www.tcgplayer.com/massentry?c=1",
  "/massentry?c=1",
  " https://www.tcgplayer.com/massentry?c=1",
  "https://example.test/massentry?c=1",
  "https://tcgplayer.com/massentry?c=1",
  "https://www.tcgplayer.com.example.test/massentry?c=1",
  "https://www.tcgplayer.com@example.test/massentry?c=1",
  "https://user@www.tcgplayer.com/massentry?c=1",
  "https://www.tcgplayer.com:8443/massentry?c=1",
  "https://www.tcgplayer.com\\@example.test/massentry?c=1",
  "https://www.tcgplayer.com/",
  "https://www.tcgplayer.com/massentry/other?c=1",
  "https://www.tcgplayer.com/massentry/../other?c=1",
  "https://www.tcgplayer.com/massentry%2f..%2fother?c=1",
  "https://www.tcgplayer.com/massentryother?c=1",
])("says the export failed in place of a link to %j", async (url) => {
  await render({ view: { ...link("", "3"), url } });
  expect(host.textContent).not.toContain("Open in TCGplayer");
  expect(host.querySelector("a")).toBeNull();
  expect(host.querySelector('[role="status"]')!.textContent).toBe(FAILED);
});

it("still opens one list when the other's address isn't TCGplayer's", async () => {
  await render({
    view: link("main", "1"),
    foil: { view: { ...link("", "2"), url: "https://example.test/" } },
  });
  expect(list("Foil List").textContent).toContain(FAILED);
  expect(list("Foil List").textContent).not.toContain("Open in TCGplayer");
  expect(list("Main List").textContent).not.toContain(FAILED);
  await press(list("Main List"), "Open in TCGplayer");
  expect(list("Main List").querySelector("a")!.href).toBe(
    "https://www.tcgplayer.com/massentry?c=main"
  );
});
