// @vitest-environment jsdom
// Where the collector was at each entry of the browser's history (#949). jsdom lays nothing out, so `scrollY` stands in
// for the page; that the cards are back under it is proved in web/tests/riftbound-scrolling.spec.ts.
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { freshLibrary } from "./catalog";
import { useHistoryEntries } from "./historyEntries";

let root: Root;
let entries: ReturnType<typeof useHistoryEntries>;
let scrollY: number;

function Probe() {
  entries = useHistoryEntries("riftbound", { current: document.body });
  return null;
}
const mount = async () => {
  root = createRoot(document.createElement("div"));
  await act(async () => root.render(createElement(Probe)));
  entries.arrive();
};
/** The browser's Back or Forward, as the app hears of it. */
const travel = (delta: number) =>
  act(async () => {
    const heard = new Promise((resolve) =>
      window.addEventListener("popstate", resolve, { once: true })
    );
    history.go(delta);
    await heard;
  });

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    }
  );
  scrollY = 0;
  vi.spyOn(window, "scrollY", "get").mockImplementation(() => scrollY);
  vi.spyOn(window, "scrollTo").mockImplementation(((_: number, y: number) => {
    scrollY = y;
  }) as typeof window.scrollTo);
  history.pushState(null, "", "#a");
  await mount();
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("remembers the place and the Library left at an entry, for Back and for Forward", async () => {
  const library = { ...freshLibrary, search: "jinx" };
  entries.keep({ library });
  scrollY = 900;
  entries.push("#b", false);
  expect(entries.left()).toBeUndefined();
  scrollY = 300;
  await travel(-1);
  expect(entries.arrive()).toBe(true);
  expect(entries.left()).toEqual({ scroll: 900, library });
  await act(async () => entries.goTo(entries.left()?.scroll));
  expect(scrollY).toBe(900);
  await travel(1);
  entries.arrive();
  expect(entries.left()).toEqual({ scroll: 300 });
});

it("starts a new page at the top", async () => {
  scrollY = 900;
  entries.push("#b", false);
  await act(async () => entries.goTo());
  expect(scrollY).toBe(0);
});

it("keeps an entry's id through a replaced address, and gives one to an entry the browser made", async () => {
  const { entry } = history.state;
  entries.replace("#a2", true);
  expect(history.state).toEqual({ game: "riftbound", entry, detail: true });
  expect(entries.arrive()).toBe(false);
  scrollY = 200;
  history.pushState(null, "", "#native");
  expect(entries.arrive()).toBe(true);
  expect(history.state).toEqual({
    game: "riftbound",
    entry: expect.any(String),
  });
  expect(history.state.entry).not.toBe(entry);
  await travel(-1);
  entries.arrive();
  expect(entries.left()).toEqual({ scroll: 200 });
});

it("finds the place again after a reload, once", async () => {
  scrollY = 700;
  window.dispatchEvent(new Event("pagehide"));
  await act(async () => root.unmount());
  scrollY = 0;
  await mount();
  expect(scrollY).toBe(700);
  expect(history.state).not.toHaveProperty("scroll");
});

it("leaves another game's entry as it is", () => {
  history.pushState({ game: "pokemon" }, "", "#other");
  entries.arrive();
  window.dispatchEvent(new Event("pagehide"));
  expect(history.state).toEqual({ game: "pokemon" });
});
