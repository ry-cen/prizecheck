// @vitest-environment jsdom
import { act, createElement, useMemo } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import { useLeaveGuard, useRoute, type Route } from "./useRoute";
import {
  closeLayer,
  demoteLayer,
  openLayer,
  pendingPathname,
} from "../../../ui/historyLayers";
import { restorePageFocus } from "../../../shell/restorePageFocus";

let route: Route;
let root: ReturnType<typeof createRoot>;
let host: HTMLElement;
function Probe() {
  route = useRoute();
  return null;
}
async function mount() {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root.render(createElement(Probe)));
}
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
test("reload keeps the current entry's position and its overlay ownership", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  window.history.replaceState(
    { prizecheckEntry: "want-list" },
    "",
    "/decks/want-list"
  );
  await mount();
  vi.stubGlobal("scrollY", 3621);
  window.dispatchEvent(new Event("beforeunload"));
  expect(window.history.state.prizecheckScroll).toBe(3621);
  await act(async () => root.unmount());
  host.remove();
  await mount();
  expect(route.entry).toBe("want-list");
  expect(route.scrollFor("/decks/want-list")).toBe(3621);
  await act(async () =>
    route.navigate("/decks/example?edition=card", { overlay: true })
  );
  window.dispatchEvent(new Event("pagehide"));
  expect(window.history.state.prizecheckOverlayParent).toBe("/decks/want-list");
  expect(window.history.state.prizecheckScroll).toBe(3621);
});

async function visit(to: string, y: number, options = {}) {
  vi.stubGlobal("scrollY", y);
  await act(async () => route.navigate(to, options));
}
test("a tab return keeps the listing's scroll though the Borrowed list was open when it left", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  window.history.replaceState({ prizecheckEntry: "start" }, "", "/collection");
  await mount();
  await visit("/collection?location=X", 0);
  vi.stubGlobal("scrollY", 194);
  await visit("/collection?location=X&borrowed=1", 194, {
    overlay: true,
    preserveScroll: true,
  });
  await visit("/catalog", 194);
  await visit("/collection?location=X", 0);
  expect(route.scrollFor("/collection")).toBe(194);
});
test("a saved address for another Location, another card or a Borrowed list with another Location scrolls to the top", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  window.history.replaceState({ prizecheckEntry: "start" }, "", "/collection");
  await mount();
  await visit("/collection?location=X&borrowed=1", 300);
  await visit("/catalog", 300);
  await visit("/collection?location=Y", 0);
  expect(route.scrollFor("/collection")).toBe(0);
  await visit("/collection?card=A", 250);
  await visit("/catalog", 250);
  await visit("/collection?card=B", 0);
  expect(route.scrollFor("/collection")).toBe(0);
});
test("a Back-restored entry's own position still wins", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  window.history.replaceState({ prizecheckEntry: "start" }, "", "/collection");
  await mount();
  await visit("/collection?location=X", 400);
  await visit("/catalog", 400);
  await act(async () => window.history.back());
  await act(async () => {
    window.dispatchEvent(
      new PopStateEvent("popstate", { state: window.history.state })
    );
  });
  expect(route.scrollFor("/collection")).toBe(400);
});

// Layer overlays (hill-climb m13 P1a, revised design): relative layer counts, entry identity and one serial queue,
// driven through the real History API.
const popstates = (count: number) => {
  let seen = 0;
  return new Promise<void>((resolve) => {
    const on = () => {
      if (++seen >= count) {
        window.removeEventListener("popstate", on);
        resolve();
      }
    };
    window.addEventListener("popstate", on);
  });
};
const idle = () => act(async () => new Promise((r) => setTimeout(r, 80)));
const until = (check: () => void) =>
  act(async () => void (await vi.waitFor(check, { timeout: 3000 })));
const entryNow = () => window.history.state?.prizecheckEntry as string;
const layersNow = () =>
  (window.history.state?.prizecheckLayers ?? []) as string[];
const here = () => window.location.pathname + window.location.search;
async function startAt(address: string, entry = "start") {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  window.history.replaceState({ prizecheckEntry: entry }, "", address);
  await mount();
}
/** Opens a layer and checks the router really made one. */
const layer = (onGone: (owner: string | null) => void = () => {}) => {
  const token = openLayer(onGone);
  expect(token).not.toBeNull();
  return token as string;
};
/** Stands in for history.go and history.back: they can be held (no landing), or sent somewhere else. */
function stubTraversals() {
  const real = window.history.go.bind(window.history);
  let held = false;
  let redirect: ((delta: number) => number) | null = null;
  const go = vi.spyOn(window.history, "go").mockImplementation((delta = 0) => {
    if (!held) real(redirect ? redirect(delta) : delta);
  });
  vi.spyOn(window.history, "back").mockImplementation(() => go(-1));
  return {
    real,
    go,
    hold: (value = true) => void (held = value),
    redirect: (to: ((delta: number) => number) | null) => void (redirect = to),
  };
}
test("U2 two page pushes from one layer push only the latest", async () => {
  await startAt("/u2");
  const base = entryNow();
  await act(async () => void layer());
  await act(async () => {
    route.navigate("/u2-first");
    route.navigate("/u2-second");
  });
  await until(() => expect(here()).toBe("/u2-second"));
  await act(async () => window.history.back());
  await until(() => expect(entryNow()).toBe(base));
  expect(here()).toBe("/u2");
});

function Guarded({
  ask,
  blocks,
}: {
  ask: (leave: () => void) => void;
  blocks: () => boolean;
}) {
  route = useRoute();
  // One registration for the life of the page, as the app's guards keep: a new object each render would be a new one.
  useLeaveGuard(useMemo(() => ({ ask, blocks }), [ask, blocks]));
  return null;
}
async function mountGuarded(
  ask: (leave: () => void) => void,
  blocks: () => boolean
) {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root.render(createElement(Guarded, { ask, blocks })));
}

test("U13 one layer on a guarded page, query replaced, Back: no question, the base shows the query", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  window.history.replaceState({ prizecheckEntry: "u13" }, "", "/u13");
  const ask = vi.fn();
  let blocking = false;
  await mountGuarded(ask, () => blocking);
  await act(async () => void layer());
  await act(async () =>
    route.navigate("/u13?q=1", { replace: true, preserveScroll: true })
  );
  blocking = true;
  await act(async () => window.history.back());
  await until(() => expect(layersNow()).toEqual([]));
  await idle();
  expect(ask).not.toHaveBeenCalled();
  expect(here()).toBe("/u13?q=1");
});

test("U16 a landing that is not where a close was going cancels what was queued behind it", async () => {
  await startAt("/u16-before");
  await act(async () => route.navigate("/u16"));
  await act(async () => void layer());
  const traversals = stubTraversals();
  traversals.redirect((delta) => delta - 1);
  const spy = traversals.go;
  const token = layersNow()[0];
  await act(async () => {
    closeLayer(token);
    route.navigate("/u16-next");
  });
  await until(() => expect(here()).toBe("/u16-before"));
  await idle();
  expect(spy).toHaveBeenCalledTimes(1);
  expect(here()).toBe("/u16-before");
});

test("U17 a traversal the router did not ask for, while a close is queued, drops that close: one step, not two", async () => {
  await startAt("/u17-before");
  await act(async () => route.navigate("/u17"));
  const base = entryNow();
  let token = "";
  await act(async () => {
    token = layer()!;
  });
  await act(async () => {
    closeLayer(token);
    // The collector's own traversal is heard before the queued close is run.
    window.dispatchEvent(new PopStateEvent("popstate"));
  });
  await until(() => expect(layersNow()).toEqual([]));
  await idle();
  expect(entryNow()).toBe(base);
  expect(here()).toBe("/u17");
});

test("U18 a close that never lands is given up after a moment, with what was queued behind it", async () => {
  await startAt("/u18");
  let token = "";
  await act(async () => {
    token = layer()!;
  });
  const traversals = stubTraversals();
  traversals.hold();
  const spy = traversals.go;
  await act(async () => {
    closeLayer(token);
    route.navigate("/u18-next");
  });
  await act(async () => new Promise((r) => setTimeout(r, 1700)));
  expect(spy).toHaveBeenCalledTimes(1);
  expect(here()).toBe("/u18");
});

test("U18b a page change queued behind a layer is reported as pending until it lands, and not after it is dropped", async () => {
  await startAt("/u18b");
  expect(pendingPathname()).toBeNull();
  let token = "";
  await act(async () => {
    token = layer()!;
  });
  await act(async () => {
    closeLayer(token);
    route.navigate("/u18b-first?tab=1");
    route.navigate("/u18b-next?tab=2");
    expect(pendingPathname()).toBe("/u18b-next");
  });
  await until(() => expect(here()).toBe("/u18b-next?tab=2"));
  expect(pendingPathname()).toBeNull();

  await act(async () => {
    token = layer()!;
  });
  const traversals = stubTraversals();
  traversals.hold();
  await act(async () => {
    closeLayer(token);
    route.navigate("/u18b-dropped");
  });
  expect(pendingPathname()).toBe("/u18b-dropped");
  await act(async () => new Promise((r) => setTimeout(r, 1700)));
  expect(here()).toBe("/u18b-next?tab=2");
  expect(pendingPathname()).toBeNull();
});

test("U19 Forward onto a closed layer's entry bounces back once", async () => {
  await startAt("/u19");
  const base = entryNow();
  await act(async () => void layer());
  await act(async () => window.history.back());
  await until(() => expect(entryNow()).toBe(base));
  const back = vi.spyOn(window.history, "back");
  await act(async () => window.history.forward());
  await until(() => expect(back).toHaveBeenCalledTimes(1));
  await until(() => expect(entryNow()).toBe(base));
  expect(here()).toBe("/u19");
});

test("U20 a page link from a layer: Back from the new page lands on the base, not on a dead entry", async () => {
  await startAt("/u20");
  const base = entryNow();
  await act(async () => void layer());
  await act(async () => route.navigate("/u20-next"));
  await until(() => expect(here()).toBe("/u20-next"));
  await act(async () => window.history.back());
  await until(() => expect(entryNow()).toBe(base));
  expect(layersNow()).toEqual([]);
});

test("U21 a tidy-up on load shows the remembered address and scroll on the base", async () => {
  window.history.replaceState({ prizecheckEntry: "u21-base" }, "", "/u21?x=1");
  window.history.pushState(
    {
      prizecheckEntry: "u21-layer",
      prizecheckScroll: 77,
      prizecheckLayers: ["gone"],
      prizecheckBase: {
        entry: "u21-base",
        overlayParent: null,
        parentEntry: null,
        address: "/u21?q=1",
      },
    },
    "",
    "/u21?q=1"
  );
  await mount();
  // The tidy-up keeps the id the page loaded with (I16: the reload is not a navigation), so what a reload must leave
  // is no layers, not the base's old id.
  await until(() => expect(layersNow()).toEqual([]));
  expect(here()).toBe("/u21?q=1");
  expect(layersNow()).toEqual([]);
  expect(route.scrollFor("/u21")).toBe(77);
});

test("U23 a close that landed after it was given up is the collector's traversal", async () => {
  await startAt("/u23");
  const base = entryNow();
  let token = "";
  await act(async () => {
    token = layer()!;
  });
  const traversals = stubTraversals();
  traversals.hold();
  await act(async () => closeLayer(token));
  await act(async () => new Promise((r) => setTimeout(r, 1700)));
  await act(async () => traversals.real(-1));
  await until(() => expect(entryNow()).toBe(base));
  expect(here()).toBe("/u23");
});

test("U24 a tidy-up landing after it was given up changes nothing else", async () => {
  window.history.replaceState({ prizecheckEntry: "u24-base" }, "", "/u24");
  window.history.pushState(
    {
      prizecheckEntry: "u24-layer",
      prizecheckLayers: ["gone"],
      prizecheckBase: {
        entry: "u24-base",
        overlayParent: null,
        parentEntry: null,
      },
    },
    "",
    "/u24"
  );
  const traversals = stubTraversals();
  traversals.hold();
  await mount();
  await act(async () => new Promise((r) => setTimeout(r, 1700)));
  expect(layersNow()).toEqual([]);
  await act(async () => traversals.real(-1));
  // The tidy-up keeps the id the page loaded with (I16: the reload is not a navigation), so what a reload must leave
  // is no layers, not the base's old id.
  await until(() => expect(layersNow()).toEqual([]));
  expect(here()).toBe("/u24");
});

test("U32 Forward onto a dead layer's entry never asks, even when the page's address changed since", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  window.history.replaceState({ prizecheckEntry: "u32" }, "", "/u32");
  const ask = vi.fn();
  let blocking = false;
  await mountGuarded(ask, () => blocking);
  const base = entryNow();
  let token = "";
  await act(async () => void (token = layer()));
  await act(async () => closeLayer(token));
  await until(() => expect(entryNow()).toBe(base));
  await act(async () =>
    route.navigate("/u32?x=1", { replace: true, preserveScroll: true })
  );
  blocking = true;
  const back = vi.spyOn(window.history, "back");
  await act(async () => window.history.forward());
  await until(() => expect(back).toHaveBeenCalledTimes(1));
  await idle();
  expect(ask).not.toHaveBeenCalled();
  expect(entryNow()).toBe(base);
  expect(here()).toBe("/u32?x=1");
});

test("U33 a tidy-up on load leaves the entry, address, focus and scroll as they were (I16)", async () => {
  window.history.replaceState({ prizecheckEntry: "u33-base" }, "", "/u33");
  window.history.pushState(
    {
      prizecheckEntry: "u33-layer",
      prizecheckLayers: ["gone"],
      prizecheckBase: {
        entry: "u33-base",
        overlayParent: null,
        parentEntry: null,
      },
    },
    "",
    "/u33"
  );
  const control = document.createElement("button");
  document.body.append(control);
  control.focus();
  await mount();
  expect(route.entry).toBe("u33-layer");
  await until(() => expect(layersNow()).toEqual([]));
  expect(route.entry).toBe("u33-layer");
  expect(entryNow()).toBe("u33-layer");
  expect(route.address).toBe("/u33");
  expect(document.activeElement).toBe(control);
  const saved = route.focusFor();
  expect(saved && "kind" in saved).toBeFalsy();
  control.remove();
});

test("U24b work asked for while the tidy-up is in flight waits for it, and no layer is made then", async () => {
  window.history.replaceState({ prizecheckEntry: "u24b-base" }, "", "/u24b");
  window.history.pushState(
    {
      prizecheckEntry: "u24b-layer",
      prizecheckLayers: ["gone"],
      prizecheckBase: { entry: "u24b-base" },
    },
    "",
    "/u24b"
  );
  await mount();
  let refused: string | null = "x";
  await act(async () => {
    route.navigate("/u24b-next");
    refused = openLayer(() => {});
  });
  expect(refused).toBeNull();
  await until(() => expect(here()).toBe("/u24b-next"));
  await idle();
  expect(layersNow()).toEqual([]);
  await act(async () => window.history.back());
  await until(() => expect(here()).toBe("/u24b"));
});

// The narrow scope: a layer is only made for a single, plain dialog on a plain page that nothing is moving.
const lengthNow = () => window.history.length;

test("N2-R1 a second layer is refused while one is live", async () => {
  await startAt("/n2r1");
  const token = layer();
  const length = lengthNow();
  let second: string | null = "x";
  await act(async () => void (second = openLayer(() => {})));
  expect(second).toBeNull();
  expect(lengthNow()).toBe(length);
  expect(layersNow()).toEqual([token]);
});

test("N2-R2 a layer asked for while a traversal is in flight is refused, and Back leaves as it always did", async () => {
  await startAt("/n2r2");
  const parent = entryNow();
  await act(async () =>
    route.navigate("/n2r2?card=A", { overlay: true, preserveScroll: true })
  );
  const length = lengthNow();
  let refused: string | null = "x";
  await act(async () => {
    route.closeOverlay("/n2r2");
    refused = openLayer(() => {});
  });
  expect(refused).toBeNull();
  expect(lengthNow()).toBe(length);
  await until(() => expect(entryNow()).toBe(parent));
  expect(layersNow()).toEqual([]);
});

test("N2-R5 a layer asked for as the layer before it closes gets its entry once the close lands, and Back closes it", async () => {
  await startAt("/n2r5");
  const base = entryNow();
  const first = layer();
  const gone = vi.fn();
  let second: string | null = null;
  // A panel closes as it opens a dialog, in one render.
  await act(async () => {
    closeLayer(first);
    second = openLayer(gone);
  });
  expect(second).not.toBeNull();
  await until(() => expect(layersNow()).toEqual([second]));
  expect(window.history.state.prizecheckBase).toEqual({ entry: base });
  await act(async () => window.history.back());
  await until(() => expect(gone).toHaveBeenCalledTimes(1));
  expect(entryNow()).toBe(base);
  expect(here()).toBe("/n2r5");
});

test("N2-R6 a queued layer whose dialog closes first is never made", async () => {
  await startAt("/n2r6");
  const base = entryNow();
  const first = layer();
  await act(async () => {
    closeLayer(first);
    const second = openLayer(() => {});
    expect(second).not.toBeNull();
    closeLayer(second!);
  });
  await until(() => expect(entryNow()).toBe(base));
  await idle();
  expect(layersNow()).toEqual([]);
  expect(entryNow()).toBe(base);
});

test("N2-R7 a layer asked for while a page change waits behind a closing layer is refused", async () => {
  await startAt("/n2r7");
  const first = layer();
  let refused: string | null = "x";
  await act(async () => {
    closeLayer(first);
    route.navigate("/n2r7-next");
    refused = openLayer(() => {});
  });
  expect(refused).toBeNull();
  await until(() => expect(here()).toBe("/n2r7-next"));
  await idle();
  expect(layersNow()).toEqual([]);
});

test("N2-R8 another modal opening drops a queued layer, and its dialog goes on without one", async () => {
  await startAt("/n2r8");
  const base = entryNow();
  const first = layer();
  const demoted = vi.fn();
  await act(async () => {
    closeLayer(first);
    expect(openLayer(() => {}, demoted)).not.toBeNull();
    demoteLayer();
  });
  expect(demoted).toHaveBeenCalledTimes(1);
  await until(() => expect(entryNow()).toBe(base));
  await idle();
  expect(layersNow()).toEqual([]);
});

test("N2-R9 the collector's own traversal drops a queued layer, and its dialog goes on without one", async () => {
  await startAt("/n2r9-before");
  await act(async () => route.navigate("/n2r9"));
  const first = layer();
  const traversals = stubTraversals();
  traversals.hold();
  const demoted = vi.fn();
  await act(async () => {
    closeLayer(first);
    expect(openLayer(() => {}, demoted)).not.toBeNull();
  });
  // The layer's close is on its way (held), with the new dialog's entry queued behind it.
  await idle();
  expect(demoted).not.toHaveBeenCalled();
  traversals.hold(false);
  await act(async () => traversals.real(-2));
  await until(() => expect(demoted).toHaveBeenCalledTimes(1));
  await idle();
  expect(here()).toBe("/n2r9-before");
  expect(layersNow()).toEqual([]);
});

test("N2-R3 a layer asked for on a routed overlay is refused", async () => {
  await startAt("/n2r3");
  await act(async () =>
    route.navigate("/n2r3?card=A", { overlay: true, preserveScroll: true })
  );
  const length = lengthNow();
  let refused: string | null = "x";
  await act(async () => void (refused = openLayer(() => {})));
  expect(refused).toBeNull();
  expect(lengthNow()).toBe(length);
  const sheet = entryNow();
  await act(async () => window.history.back());
  await until(() => expect(entryNow()).not.toBe(sheet));
  expect(here()).toBe("/n2r3");
});

test("N2-R4 a layer asked for while a leave guard blocks is refused, and Back asks as it always did", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  window.history.replaceState(
    { prizecheckEntry: "n2r4-before" },
    "",
    "/n2r4-before"
  );
  const ask = vi.fn();
  let blocking = false;
  await mountGuarded(ask, () => blocking);
  await act(async () => route.navigate("/n2r4"));
  blocking = true;
  const length = lengthNow();
  let refused: string | null = "x";
  await act(async () => void (refused = openLayer(() => {})));
  expect(refused).toBeNull();
  expect(lengthNow()).toBe(length);
  await act(async () => window.history.back());
  await until(() => expect(ask).toHaveBeenCalledTimes(1));
});

/** A guarded page with one layer open on it; the guard blocks from the moment the layer is open. */
async function guardedLayer(
  address: string,
  ask: (leave: () => void) => void,
  gone: (owner: string | null) => void = () => {}
) {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const before = `${address}-before`;
  window.history.replaceState({ prizecheckEntry: before }, "", before);
  let blocking = false;
  await mountGuarded(ask, () => blocking);
  await act(async () => route.navigate(address));
  const base = entryNow();
  const token = layer(gone);
  blocking = true;
  return { before, base, token, unblock: () => void (blocking = false) };
}

test("N6-G1 Back that only takes the layer away never asks", async () => {
  const ask = vi.fn();
  const gone = vi.fn();
  const { base } = await guardedLayer("/g1", ask, gone);
  await act(async () => window.history.back());
  await until(() => expect(gone).toHaveBeenCalledTimes(1));
  await idle();
  expect(ask).not.toHaveBeenCalled();
  expect(entryNow()).toBe(base);
  expect(layersNow()).toEqual([]);
  expect(here()).toBe("/g1");
});

test("N5-G2 a landing off the page from a layer closes the dialog first, pushes one plain entry and asks once", async () => {
  const ask = vi.fn();
  const gone = vi.fn();
  const { base, before } = await guardedLayer("/g2", ask, gone);
  const pushes = vi.spyOn(window.history, "pushState");
  await act(async () => window.history.go(-2));
  await until(() => expect(ask).toHaveBeenCalledTimes(1));
  expect(gone).toHaveBeenCalledTimes(1);
  expect(pushes).toHaveBeenCalledTimes(1);
  expect(layersNow()).toEqual([]);
  expect(window.history.state.prizecheckBase).toBeUndefined();
  expect(entryNow()).toBe(base);
  expect(here()).toBe("/g2");
  // Keep editing: the page is where it was, and the next Back asks again.
  await act(async () => window.history.back());
  await until(() => expect(ask).toHaveBeenCalledTimes(2));
  expect(here()).toBe("/g2");
  expect(before).toBe("/g2-before");
});

test("N5-G2 Discard lands on the collector's target once, and the approval does not linger", async () => {
  let leave: () => void = () => {};
  const ask = vi.fn((answer: () => void) => (leave = answer));
  const { before } = await guardedLayer("/g2d", ask);
  await act(async () => window.history.go(-2));
  await until(() => expect(ask).toHaveBeenCalledTimes(1));
  const traversals = stubTraversals();
  await act(async () => leave());
  await until(() => expect(here()).toBe(before));
  expect(traversals.go).toHaveBeenCalledTimes(1);
  expect(traversals.go).toHaveBeenCalledWith(-1);
  await idle();
  // A later Back from the target is asked about again: nothing was left approved.
  await act(async () => route.navigate("/g2d-after", { force: true }));
  await act(async () => window.history.back());
  await until(() => expect(ask).toHaveBeenCalledTimes(2));
});

test("N5-G2 a Discard traversal that never lands gives up its approval", async () => {
  let leave: () => void = () => {};
  const ask = vi.fn((answer: () => void) => (leave = answer));
  await guardedLayer("/g2t", ask);
  await act(async () => window.history.go(-2));
  await until(() => expect(ask).toHaveBeenCalledTimes(1));
  const traversals = stubTraversals();
  traversals.hold();
  await act(async () => leave());
  await act(async () => new Promise((r) => setTimeout(r, 1700)));
  // The late landing is the collector's own traversal, and the guard asks about it again.
  await act(async () => traversals.real(-1));
  await until(() => expect(ask).toHaveBeenCalledTimes(2));
});

test("I14 one layer, the page asks for a query on it, Back: the base shows it and keeps the rest of its state", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  window.history.replaceState(
    { prizecheckEntry: "i14", keptField: 7 },
    "",
    "/i14"
  );
  await mount();
  layer();
  await act(async () =>
    route.navigate("/i14?q=1", { replace: true, preserveScroll: true })
  );
  await act(async () => window.history.back());
  await until(() => expect(layersNow()).toEqual([]));
  expect(here()).toBe("/i14?q=1");
  expect(entryNow()).toBe("i14");
  expect(window.history.state.keptField).toBe(7);
});

test("a page link from inside a layer leaves the opener as the base's saved focus, for Back to give back", async () => {
  await startAt("/f1");
  const opener = document.createElement("button");
  document.body.append(opener);
  opener.focus();
  layer();
  // The dialog's own link has focus when it is followed, and goes away with the dialog.
  const modal = document.createElement("dialog");
  modal.setAttribute("open", "");
  const link = document.createElement("a");
  link.href = "/f1-next";
  link.textContent = "Open";
  modal.append(link);
  document.body.append(modal);
  link.setAttribute("tabindex", "0");
  link.focus();
  await act(async () => route.navigate("/f1-next"));
  await until(() => expect(here()).toBe("/f1-next"));
  modal.remove();
  await act(async () => window.history.back());
  await until(() => expect(here()).toBe("/f1"));
  const saved = route.focusFor();
  expect(saved && "element" in saved && saved.element).toBe(opener);
  // The shell gives it back to the page it landed on; the opener (a header button) is outside that page.
  const page = document.createElement("div");
  document.body.append(page);
  opener.blur();
  restorePageFocus(page, saved)();
  expect(document.activeElement).toBe(opener);
  page.remove();
  opener.remove();
});

test("a page link from inside a plain dialog, with no layer, keeps today's save: the page entry turns it into the opener", async () => {
  await startAt("/f2");
  const opener = document.createElement("button");
  document.body.append(opener);
  opener.focus();
  // A dialog with no history entry: its link has focus when it is followed, and goes away with the dialog.
  const modal = document.createElement("dialog");
  modal.setAttribute("open", "");
  const link = document.createElement("a");
  link.href = "/f2-next";
  link.setAttribute("tabindex", "0");
  modal.append(link);
  document.body.append(modal);
  link.focus();
  await act(async () => route.navigate("/f2-next"));
  await until(() => expect(here()).toBe("/f2-next"));
  // The dialog closes and hands focus back to its opener; the new page's entry then settles the saved focus.
  modal.remove();
  opener.focus();
  const page = document.createElement("div");
  document.body.append(page);
  const request = route.focusFor();
  expect(request && "kind" in request).toBe(true);
  await act(async () => window.history.back());
  await until(() => expect(here()).toBe("/f2"));
  // What Back gets is what the push saved: the dialog's link, whose entry the page turns into the opener.
  const saved = route.focusFor();
  expect(saved && "element" in saved && saved.element).toBe(link);
  page.remove();
  opener.remove();
});

// Review round 5.
test("a second page link queued after the layer's pop has started keeps the opener as Back's saved focus", async () => {
  await startAt("/f3");
  const opener = document.createElement("button");
  document.body.append(opener);
  opener.focus();
  layer();
  const modal = document.createElement("dialog");
  modal.setAttribute("open", "");
  const link = document.createElement("a");
  link.href = "/f3-next";
  link.setAttribute("tabindex", "0");
  modal.append(link);
  document.body.append(modal);
  link.focus();
  const traversals = stubTraversals();
  traversals.hold();
  await act(async () => route.navigate("/f3-first"));
  await act(async () => new Promise((r) => setTimeout(r, 5)));
  await act(async () => route.navigate("/f3-second"));
  await act(async () => traversals.real(-1));
  await until(() => expect(here()).toBe("/f3-second"));
  traversals.hold(false);
  modal.remove();
  await act(async () => window.history.back());
  await until(() => expect(here()).toBe("/f3"));
  const saved = route.focusFor();
  expect(saved && "element" in saved && saved.element).toBe(opener);
  opener.remove();
});

test("closing a directly opened routed sheet with no layer asks a blocking guard, as before dialogs had entries", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  window.history.replaceState(
    { prizecheckEntry: "d1" },
    "",
    "/r5-direct?card=A"
  );
  const ask = vi.fn();
  await mountGuarded(ask, () => true);
  await act(async () => route.closeOverlay("/r5-direct"));
  expect(ask).toHaveBeenCalledTimes(1);
  expect(here()).toBe("/r5-direct?card=A");
});

// A page that finds its open sheet invalid (the copy it showed was removed) closes it with closeOverlay, as the
// sheet's close button does. The validation can run again before the Back lands.
test("closing an invalidated pushed sheet, twice before its Back lands, leaves the page in one more Back", async () => {
  await startAt("/r6-decks");
  await act(async () => route.navigate("/r6-decks/deck"));
  const deck = entryNow();
  await act(async () =>
    route.navigate("/r6-decks/deck?edition=e", {
      overlay: true,
      preserveScroll: true,
    })
  );
  await act(async () => {
    route.closeOverlay("/r6-decks/deck");
    route.closeOverlay("/r6-decks/deck");
  });
  await until(() => expect(entryNow()).toBe(deck));
  expect(here()).toBe("/r6-decks/deck");
  await act(async () => window.history.back());
  await until(() => expect(here()).toBe("/r6-decks"));
});

test("closing an invalidated sheet opened by a direct link replaces it, so one Back leaves the page", async () => {
  await startAt("/r6-elsewhere");
  // A link from another page straight to the sheet: no sheet entry of the page's own sits under it.
  await act(async () => route.navigate("/r6-decks/deck?edition=e"));
  await act(async () => route.closeOverlay("/r6-decks/deck"));
  expect(here()).toBe("/r6-decks/deck");
  await act(async () => window.history.back());
  await until(() => expect(here()).toBe("/r6-elsewhere"));
});
