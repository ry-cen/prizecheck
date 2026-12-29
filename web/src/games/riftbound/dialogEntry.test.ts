// @vitest-environment jsdom
// A dialog's own entry in Riftbound's history (#1115): Back closes the dialog, and the page under it never changes.
// web/tests/riftbound-connected-back.spec.ts proves it on the real page.
import { act, createElement as h } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  closeLayer,
  demoteLayer,
  layerEntry,
  onLayerEntry,
  openLayer,
} from "../../ui/historyLayers";
import { useHistoryEntries } from "./historyEntries";
import { collectionFixtureReader } from "./local/collectionFixtures";
import { deckFixture } from "./local/deckFixtures";
import { fixtureReader } from "./local/fixtures";
import { RiftboundApp } from "./RiftboundApp";

let root: Root;
let entries: ReturnType<typeof useHistoryEntries>;
/** The addresses the page was told to show, by a move that was not a dialog's. */
let shown: string[];
const heard = () => {
  if (entries.moved()) return;
  entries.arrive();
  shown.push(location.hash);
};
function Probe() {
  entries = useHistoryEntries("riftbound", { current: document.body });
  return null;
}
const mount = async () => {
  root = createRoot(document.createElement("div"));
  await act(async () => root.render(h(Probe)));
  entries.arrive();
  entries.start();
};
const settle = () => new Promise((resolve) => setTimeout(resolve, 60));
const travel = async (delta: number) => {
  history.go(delta);
  await settle();
};
const gone = vi.fn();
const demoted = vi.fn();
const open = () => openLayer(gone, demoted)!;
/** Goes to a page as the app does. */
const go = (hash: string, detail = false) => {
  const push = () => entries.push(hash, detail);
  if (!entries.wait(push, detail)) push();
};

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.spyOn(window, "scrollTo").mockImplementation(() => {});
  shown = [];
  history.pushState(null, "", "#before");
  history.pushState(null, "", "#page");
  await mount();
  window.addEventListener("popstate", heard);
  window.addEventListener("hashchange", heard);
});
afterEach(async () => {
  window.removeEventListener("popstate", heard);
  window.removeEventListener("hashchange", heard);
  await act(async () => root.unmount());
  vi.restoreAllMocks();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

it("Back closes the dialog on the same page, and Forward doesn't open it again", async () => {
  const under = layerEntry();
  expect(open()).toEqual(expect.any(String));
  expect(onLayerEntry()).toBe(true);
  expect(openLayer(gone, demoted)).toBeNull();
  await travel(-1);
  expect(gone).toHaveBeenCalledExactlyOnceWith(under, false);
  expect(location.hash).toBe("#page");
  await travel(1);
  expect(onLayerEntry()).toBe(false);
  expect(layerEntry()).toBe(under);
  expect(shown).toEqual([]);
  await travel(-1);
  expect(shown.at(-1)).toBe("#before");
});

it("a dialog closed any other way leaves no step", async () => {
  closeLayer(open());
  await settle();
  expect(onLayerEntry()).toBe(false);
  expect(gone).not.toHaveBeenCalled();
  expect(shown).toEqual([]);
  await travel(-1);
  expect(shown.at(-1)).toBe("#before");
});

it("a page opened from a dialog is one step from the page under it, open, closing or on its way out", async () => {
  for (const press of [
    async () => void open(),
    async () => closeLayer(open()),
    async () => {
      closeLayer(open());
      // The dialog's Back is asked for, and has not landed.
      await new Promise((resolve) => setTimeout(resolve, 0));
    },
  ]) {
    await press();
    go("#next");
    await settle();
    expect(location.hash).toBe("#next");
    expect(onLayerEntry()).toBe(false);
    await travel(-1);
    expect(location.hash).toBe("#page");
    expect(onLayerEntry()).toBe(false);
  }
  expect(gone).toHaveBeenCalledExactlyOnceWith(expect.any(String), true);
  await travel(-1);
  expect(shown.at(-1)).toBe("#before");
});

it("a card popup opened over a dialog leaves the dialog open without a step", async () => {
  open();
  go("#page&edition=1", true);
  expect(demoted).toHaveBeenCalledOnce();
  expect(gone).not.toHaveBeenCalled();
  expect(openLayer(gone, demoted)).toBeNull();
  await travel(-1);
  expect(location.hash).toBe("#page");
});

it("another modal opened over a dialog takes its step away", async () => {
  const token = open();
  demoteLayer();
  expect(demoted).toHaveBeenCalledOnce();
  await settle();
  expect(onLayerEntry()).toBe(false);
  closeLayer(token);
  await settle();
  expect(location.hash).toBe("#page");
  expect(gone).not.toHaveBeenCalled();
});

it("a dialog opened as another closes gets the step", async () => {
  closeLayer(open());
  open();
  await settle();
  expect(onLayerEntry()).toBe(true);
  closeLayer(open() ?? "");
  await travel(-1);
  expect(gone).toHaveBeenCalledOnce();

  closeLayer(open());
  await new Promise((resolve) => setTimeout(resolve, 0));
  open();
  await settle();
  expect(onLayerEntry()).toBe(true);
  await travel(-1);
  expect(gone).toHaveBeenCalledTimes(2);
  await travel(-1);
  expect(shown.at(-1)).toBe("#before");
});

it("an address changed under a dialog stays after Back, and before a page opened from it", async () => {
  open();
  entries.replace("#page&sort=name", false);
  expect(onLayerEntry()).toBe(true);
  await travel(-1);
  expect(location.hash).toBe("#page&sort=name");
  open();
  entries.replace("#page&sort=price", false);
  go("#next");
  await settle();
  expect(location.hash).toBe("#next");
  await travel(-1);
  expect(location.hash).toBe("#page&sort=price");
  await travel(-1);
  expect(shown.at(-1)).toBe("#before");
});

it("a link followed from a dialog closes it, and Back passes over its step", async () => {
  open();
  history.pushState(null, "", "#link");
  heard();
  expect(gone).toHaveBeenCalledExactlyOnceWith(expect.any(String), true);
  await travel(-1);
  expect(location.hash).toBe("#page");
  expect(onLayerEntry()).toBe(false);
  expect(shown.at(-1)).toBe("#page");
});

it("a dialog's step doesn't outlive a reload, and its address does", async () => {
  open();
  entries.replace("#page&sort=name", false);
  await act(async () => root.unmount());
  await mount();
  await settle();
  expect(onLayerEntry()).toBe(false);
  expect(location.hash).toBe("#page&sort=name");
  expect(gone).not.toHaveBeenCalled();
  await travel(-1);
  expect(shown.at(-1)).toBe("#before");
});

it("a page opened from a dialog takes its step instead of adding one", async () => {
  open();
  const steps = history.length;
  go("#next");
  expect(history.length).toBe(steps);
});

it("a dialog that closes, or gives way to a modal, before its step is made never gets one", async () => {
  for (const end of [closeLayer, demoteLayer]) {
    closeLayer(open());
    await new Promise((resolve) => setTimeout(resolve, 0));
    end(open());
    await settle();
    expect(onLayerEntry()).toBe(false);
    expect(location.hash).toBe("#page");
  }
  expect(demoted).toHaveBeenCalledOnce();
  expect(gone).not.toHaveBeenCalled();
});

it("a page still opens when the dialog's Back never lands", async () => {
  closeLayer(open());
  const back = vi.spyOn(history, "back").mockImplementation(() => {});
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(back).toHaveBeenCalledOnce();
  go("#next");
  expect(openLayer(gone, demoted)).toBeNull();
  expect(location.hash).toBe("#page");
  await new Promise((resolve) => setTimeout(resolve, 1_600));
  expect(location.hash).toBe("#next");
  expect(onLayerEntry()).toBe(false);
});

it("the app keeps an open sheet's step when it renders again, and Back closes the sheet on the same page", async () => {
  window.removeEventListener("popstate", heard);
  window.removeEventListener("hashchange", heard);
  await act(async () => root.unmount());
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
  HTMLDialogElement.prototype.showModal = function () {
    this.setAttribute("open", "");
  };
  HTMLDialogElement.prototype.close = function () {
    this.removeAttribute("open");
  };
  history.pushState(null, "", "#riftbound:section=decks");
  const page = document.body.appendChild(document.createElement("div"));
  root = createRoot(page);
  const settings = { want_list_counting: "all_at_once", revision: 1 } as const;
  vi.stubGlobal("fetch", async (path: string) =>
    Response.json(
      path === "/auth/methods"
        ? { providers: [] }
        : {
            signIns: [],
            blocked: [],
            display_name: "",
            handle: null,
            friends: [],
            received: [],
            sent: [],
          }
    )
  );
  const app = {
    reader: fixtureReader(),
    collection: collectionFixtureReader("a"),
    decks: deckFixture("a"),
    settings: { read: async () => settings, change: async () => settings },
  };
  const render = () =>
    act(async () => {
      root.render(
        h(RiftboundApp, {
          ...app,
          account: {
            email: "a@example.com",
            name: null,
            image: null,
            onSignOut: async () => true,
          },
        })
      );
      await settle();
    });
  await render();
  const sheet = () => document.querySelector("dialog[open]");
  const press = (name: string) =>
    act(async () => {
      [...document.querySelectorAll("button")]
        .filter((b) => (b.getAttribute("aria-label") ?? b.textContent) === name)
        .at(-1)!
        .click();
      await settle();
    });
  const back = vi.spyOn(history, "back");
  const address = location.hash;
  await press("Account");
  expect(sheet()?.textContent).toContain("Sign Out");
  await render();
  expect(back).not.toHaveBeenCalled();
  expect(onLayerEntry()).toBe(true);
  await act(() => travel(-1));
  expect(sheet()).toBeNull();
  expect(location.hash).toBe(address);

  // Its Settings item opens Settings one step from the page; closed by ✕, it leaves no step.
  await press("Account");
  await press("Settings");
  expect(location.hash).toContain("section=settings");
  await act(() => travel(-1));
  expect(location.hash).toBe(address);
  await press("Account");
  await press("Close account menu");
  expect(back).toHaveBeenCalledOnce();
  expect(onLayerEntry()).toBe(false);

  // A page loaded on the sheet's step, as after a reload, goes back to the page under it.
  await press("Account");
  expect(onLayerEntry()).toBe(true);
  await act(async () => root.unmount());
  root = createRoot(page);
  await render();
  expect(sheet()).toBeNull();
  expect(onLayerEntry()).toBe(false);
  expect(location.hash).toBe(address);
  page.remove();
});
