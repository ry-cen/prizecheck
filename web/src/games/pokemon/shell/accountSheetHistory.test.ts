// @vitest-environment jsdom
// The phone account sheet's history entry with the real router: Back, an item, and a Settings section asked for from
// Settings itself (#1106).
import { act, createElement as h, useLayoutEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  AccountSheetProvider,
  PhoneAccountButton,
} from "../../../shell/AccountSheet";
import { restorePageScroll } from "../../../shell/restorePageScroll";
import {
  SETTINGS_LOADING_SECTIONS,
  useSettingsNavigation,
} from "../../../settings/settingsNavigation";
import { useRoute, type Route } from "./useRoute";

const SECTION_TOP = 900;
let host: HTMLElement;
let root: Root;
let route: Route;

/** The shell's own wiring of the sheet, the router and Settings' sections, without its pages. */
function Host() {
  route = useRoute();
  const settings = useSettingsNavigation(
    route.path === "/settings",
    route.entry
  );
  useLayoutEffect(
    () => restorePageScroll(null, route.scrollFor(route.path)),
    [route.path, route.entry]
  );
  useLayoutEffect(() => {
    for (const section of SETTINGS_LOADING_SECTIONS)
      settings.scope(section, true);
  }, [settings]);
  const item = (label: string, onSelect: () => void) => ({
    label,
    icon: () => null,
    onSelect,
  });
  return h(
    AccountSheetProvider,
    {
      email: null,
      name: null,
      image: null,
      onSignOut: () => {},
      items: [
        item("Card Reports", () => route.navigate("/reports")),
        item("Sign-Ins", () => settings.request("sign-ins")),
      ] as never,
      children: null,
    },
    h(PhoneAccountButton),
    h("section", { id: "sign-ins" }, h("h2", { tabIndex: -1 }, "Sign-Ins"))
  );
}

const button = (name: string) =>
  [...document.querySelectorAll("button")].find(
    (item) => (item.getAttribute("aria-label") ?? item.textContent) === name
  )!;
const press = (name: string) => act(async () => button(name).click());
const sheet = () => document.querySelector("dialog[open]");
/** Lets the router's queue and the browser's traversals land. */
const settle = () =>
  act(async () => new Promise((resolve) => setTimeout(resolve, 100)));
const back = async () => {
  await act(async () => window.history.back());
  await settle();
};
async function openOver(address: string) {
  window.history.replaceState(null, "", "/decks");
  await act(async () => root.render(h(Host)));
  await act(async () => route.navigate(address));
  await press("Account");
  expect(sheet()).not.toBeNull();
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    }
  );
  vi.stubGlobal("scrollY", 0);
  vi.stubGlobal("scrollTo", (_: number, y: number) =>
    vi.stubGlobal("scrollY", y)
  );
  // jsdom has no dialog methods, no scrolling and no layout.
  HTMLDialogElement.prototype.showModal = function () {
    this.setAttribute("open", "");
  };
  HTMLDialogElement.prototype.close = function () {
    this.removeAttribute("open");
  };
  HTMLElement.prototype.scrollIntoView = () =>
    vi.stubGlobal("scrollY", SECTION_TOP);
  vi.spyOn(HTMLElement.prototype, "getClientRects").mockReturnValue([
    new DOMRect(0, 0, 10, 10),
  ] as unknown as DOMRectList);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("Back closes the sheet and stays on the page, with focus on the avatar; the next Back leaves", async () => {
  await openOver("/loans");
  await back();
  expect(sheet()).toBeNull();
  expect(route.path).toBe("/loans");
  expect(document.activeElement).toBe(button("Account"));
  await back();
  expect(route.path).toBe("/decks");
});

it("an item opens its page, and Back from there returns to the page the sheet was over", async () => {
  await openOver("/loans");
  await press("Card Reports");
  await settle();
  expect(sheet()).toBeNull();
  expect(route.path).toBe("/reports");
  await back();
  expect(route.path).toBe("/loans");
  expect(sheet()).toBeNull();
});

it("a section asked for while Settings is already shown is where the page ends up", async () => {
  await openOver("/settings");
  await press("Sign-Ins");
  await settle();
  expect(sheet()).toBeNull();
  expect(route.path).toBe("/settings");
  expect(window.scrollY).toBe(SECTION_TOP);
  expect(document.activeElement?.textContent).toBe("Sign-Ins");
  await back();
  expect(route.path).toBe("/decks");
});
