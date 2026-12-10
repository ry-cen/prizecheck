// @vitest-environment jsdom
import React, { act, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { Dialog } from "./Dialog";
import { installLayerRouter, type LayerRouter } from "./historyLayers";
import {
  useLeaveGuard,
  useRoute,
  type Route,
} from "../games/pokemon/shell/useRoute";

vi.mock("./ScrollArea", () => ({
  ScrollArea: ({ children }: { children: React.ReactNode }) =>
    React.createElement("div", null, children),
}));
(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;
beforeEach(() => {
  HTMLDialogElement.prototype.showModal = function () {
    this.setAttribute("open", "");
  };
  HTMLDialogElement.prototype.close = function () {
    this.removeAttribute("open");
  };
});
afterEach(() => {
  vi.restoreAllMocks();
  document.body.style.overflow = "";
});

for (const cause of ["breakpoint", "Back"] as const) {
  test(`${cause} can remove the sheet before cancelling its action without leaking the scroll lock`, () => {
    let setSheet!: (open: boolean) => void;
    let setAction!: (open: boolean) => void;
    const node = document.createElement("div");
    document.body.append(node);
    const root = createRoot(node);
    function Host() {
      const [sheet, changeSheet] = useState(true);
      const [action, changeAction] = useState(false);
      setSheet = changeSheet;
      setAction = changeAction;
      useEffect(() => {
        const closeSheet = () => changeSheet(false);
        const event = cause === "Back" ? "popstate" : "resize";
        window.addEventListener(event, closeSheet);
        return () => window.removeEventListener(event, closeSheet);
      }, []);
      return React.createElement(
        React.Fragment,
        null,
        sheet &&
          React.createElement(Dialog, {
            open: true,
            title: "Card sheet",
            onClose: () => setSheet(false),
            children: "Card",
          }),
        action &&
          React.createElement(Dialog, {
            open: true,
            title: "Move 1 copy",
            onClose: () => setAction(false),
            children: "Move",
          })
      );
    }
    act(() => root.render(React.createElement(Host)));
    try {
      act(() => setAction(true));
      expect(document.body.style.overflow).toBe("hidden");
      act(() =>
        window.dispatchEvent(
          new Event(cause === "Back" ? "popstate" : "resize")
        )
      );
      expect(node.querySelectorAll("dialog[open]")).toHaveLength(1);
      // The remaining action modal must retain the lock.
      expect(document.body.style.overflow).toBe("hidden");
      act(() => setAction(false));
      expect(node.querySelectorAll("dialog[open]")).toHaveLength(0);
      expect(document.body.style.overflow).toBe("");
    } finally {
      act(() => root.unmount());
      node.remove();
    }
  });
}

const flushTimers = () => new Promise((resolve) => setTimeout(resolve, 5));

// A layer overlay owns a history entry through the installed router (ui/historyLayers).
function layerHarness() {
  const gone = new Map<string, (owner: string | null) => void>();
  const owners = new Map<string, string>();
  let counter = 0;
  let entry = "entry-1";
  const router: LayerRouter = {
    open: vi.fn((onGone) => {
      const token = `layer-${++counter}`;
      gone.set(token, onGone);
      owners.set(token, entry);
      return token;
    }),
    close: vi.fn((token: string) => void gone.delete(token)),
    address: () => "/decks/d1",
    entry: () => entry,
    demote: vi.fn(),
  };
  return {
    router,
    /** Back removes the layer's entry: its dialog is told which entry it sat on. */
    back: (token: string) => gone.get(token)!(owners.get(token) ?? null),
    moveTo: (next: string) => (entry = next),
  };
}

function mountDialog(
  options: {
    history?: boolean;
    refuse?: boolean;
    page?: boolean;
    second?: boolean;
  } = {}
) {
  const node = document.createElement("div");
  document.body.append(node);
  const root = createRoot(node);
  let setOpen!: (open: boolean) => void;
  let setSecond!: (open: boolean) => void;
  let bump!: () => void;
  const closed = vi.fn();
  function Host() {
    const [open, change] = useState(true);
    const [second, changeSecond] = useState(true);
    const [, tick] = useState(0);
    setOpen = change;
    setSecond = changeSecond;
    bump = () => tick((n) => n + 1);
    return React.createElement(
      React.Fragment,
      null,
      options.page &&
        React.createElement(
          "main",
          null,
          React.createElement("h1", null, "Deck page")
        ),
      React.createElement(Dialog, {
        open,
        title: "Export",
        history: options.history,
        onClose: () => {
          closed();
          if (!options.refuse) change(false);
        },
        children: React.createElement("button", null, "Copy"),
      }),
      options.second &&
        React.createElement(Dialog, {
          open: second,
          title: "Other",
          onClose: () => changeSecond(false),
          children: React.createElement("button", null, "Other"),
        })
    );
  }
  return {
    node,
    closed,
    open: (next: boolean) => act(() => setOpen(next)),
    closeSecond: () => act(() => setSecond(false)),
    rerender: () => act(() => bump()),
    render: () => act(() => root.render(React.createElement(Host))),
    unmount: () => {
      act(() => root.unmount());
      node.remove();
    },
  };
}

test("a history dialog closes on Back and returns focus to its opener", () => {
  const harness = layerHarness();
  const uninstall = installLayerRouter(harness.router);
  const opener = document.createElement("button");
  document.body.append(opener);
  opener.focus();
  const host = mountDialog({ history: true });
  try {
    host.render();
    expect(harness.router.open).toHaveBeenCalledTimes(1);
    act(() => harness.back("layer-1"));
    expect(host.closed).toHaveBeenCalledTimes(1);
    // Back already removed the entry: closing the dialog must not pop another.
    expect(harness.router.close).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(opener);
    host.unmount();
  } finally {
    uninstall();
    opener.remove();
  }
});

test("closing a history dialog from inside pops its entry once", () => {
  const harness = layerHarness();
  const uninstall = installLayerRouter(harness.router);
  const host = mountDialog({ history: true });
  try {
    host.render();
    host.open(false);
    expect(harness.router.close).toHaveBeenCalledTimes(1);
    expect(harness.router.close).toHaveBeenCalledWith("layer-1");
    host.unmount();
    expect(harness.router.close).toHaveBeenCalledTimes(1);
  } finally {
    uninstall();
  }
});

test("a dialog without history never asks the router for an entry", () => {
  const harness = layerHarness();
  const uninstall = installLayerRouter(harness.router);
  const host = mountDialog();
  try {
    host.render();
    host.open(false);
    expect(harness.router.open).not.toHaveBeenCalled();
    expect(harness.router.close).not.toHaveBeenCalled();
    host.unmount();
  } finally {
    uninstall();
  }
});

test("a dialog that stays open after Back, still on the entry it sat on, goes on as it always did: the Back leaves the page", async () => {
  vi.useFakeTimers();
  const harness = layerHarness();
  const uninstall = installLayerRouter(harness.router);
  const back = vi.spyOn(window.history, "back").mockImplementation(() => {});
  const host = mountDialog({ history: true, refuse: true });
  try {
    host.render();
    act(() => harness.back("layer-1"));
    expect(host.closed).toHaveBeenCalledTimes(1);
    act(() => void vi.runAllTimers());
    // No new entry: the Back that took the layer away goes on to leave the page, and the dialog stays.
    expect(harness.router.open).toHaveBeenCalledTimes(1);
    expect(back).toHaveBeenCalledTimes(1);
    expect(document.querySelector("dialog")!.hasAttribute("open")).toBe(true);
    host.unmount();
  } finally {
    uninstall();
    vi.useRealTimers();
  }
});

const hiddenDialog = () => document.querySelector("dialog")!;

test("D1 a refused dialog whose entry is gone is hidden and unlocks the page", () => {
  vi.useFakeTimers();
  const harness = layerHarness();
  const uninstall = installLayerRouter(harness.router);
  const host = mountDialog({ history: true, refuse: true });
  try {
    host.render();
    expect(document.body.style.overflow).toBe("hidden");
    act(() => harness.back("layer-1"));
    // Another Back landed on a different entry before the retry.
    harness.moveTo("entry-2");
    act(() => void vi.runAllTimers());
    expect(harness.router.open).toHaveBeenCalledTimes(1);
    expect(hiddenDialog().hasAttribute("open")).toBe(false);
    expect(hiddenDialog().style.display).toBe("none");
    expect(document.body.style.overflow).toBe("");
    host.unmount();
  } finally {
    uninstall();
    vi.useRealTimers();
  }
});

test("D2 a detached dialog resets when its owner closes it, and opens normally again", () => {
  vi.useFakeTimers();
  const harness = layerHarness();
  const uninstall = installLayerRouter(harness.router);
  const host = mountDialog({ history: true, refuse: true });
  try {
    host.render();
    act(() => harness.back("layer-1"));
    harness.moveTo("entry-2");
    act(() => void vi.runAllTimers());
    host.open(false);
    expect(hiddenDialog().style.display).not.toBe("none");
    host.open(true);
    expect(hiddenDialog().hasAttribute("open")).toBe(true);
    expect(document.body.style.overflow).toBe("hidden");
    expect(harness.router.open).toHaveBeenCalledTimes(2);
    host.unmount();
  } finally {
    uninstall();
    vi.useRealTimers();
  }
});

test("D3 a detached dialog asks its owner to close after every render", () => {
  vi.useFakeTimers();
  const harness = layerHarness();
  const uninstall = installLayerRouter(harness.router);
  const host = mountDialog({ history: true, refuse: true });
  try {
    host.render();
    act(() => harness.back("layer-1"));
    harness.moveTo("entry-2");
    act(() => void vi.runAllTimers());
    const asked = host.closed.mock.calls.length;
    host.rerender();
    host.rerender();
    expect(host.closed.mock.calls.length).toBe(asked + 2);
    host.unmount();
  } finally {
    uninstall();
    vi.useRealTimers();
  }
});

test("D4 detaching keeps the page locked while another modal is open, and releases its own lock once", () => {
  vi.useFakeTimers();
  const harness = layerHarness();
  const uninstall = installLayerRouter(harness.router);
  const host = mountDialog({ history: true, refuse: true, second: true });
  try {
    host.render();
    act(() => harness.back("layer-1"));
    harness.moveTo("entry-2");
    act(() => void vi.runAllTimers());
    expect(document.body.style.overflow).toBe("hidden");
    host.open(false);
    expect(document.body.style.overflow).toBe("hidden");
    host.closeSecond();
    expect(document.body.style.overflow).toBe("");
    host.unmount();
  } finally {
    uninstall();
    vi.useRealTimers();
  }
});

test("with no opener, closing focuses the page heading without scrolling", async () => {
  const host = mountDialog({ page: true });
  try {
    host.render();
    const heading = document.querySelector("h1")!;
    const focus = vi.spyOn(heading, "focus");
    host.open(false);
    await flushTimers();
    expect(document.activeElement).toBe(heading);
    expect(focus).toHaveBeenCalledWith({ preventScroll: true });
    host.unmount();
  } finally {
    document.querySelectorAll("main").forEach((main) => main.remove());
  }
});

test("a dialog opened with focus on the body closes onto the page heading, not the body", async () => {
  const host = mountDialog({ page: true });
  try {
    (document.activeElement as HTMLElement | null)?.blur();
    expect(document.activeElement).toBe(document.body);
    host.render();
    const heading = document.querySelector("h1")!;
    host.open(false);
    await flushTimers();
    expect(document.activeElement).toBe(heading);
    host.unmount();
  } finally {
    document.querySelectorAll("main").forEach((main) => main.remove());
  }
});

// The real router with a dialog on a plain page (U9, U10, N3, R5).
function integrated() {
  const guardObject = {
    blocks: () => blocks(),
    ask: (leave: () => void) => guard.ask(leave),
  };
  let route!: Route;
  let setOpen!: (open: boolean) => void;
  let setSecond!: (open: boolean) => void;
  let setTick!: (n: number) => void;
  const busy = { current: true };
  // A command that blocks leaving while it is pending, once switched on.
  const guard = { on: false, ask: vi.fn() };
  const blocks = () => guard.on && busy.current;
  function Host() {
    route = useRoute();
    useLeaveGuard(guardObject);
    const [open, change] = useState(false);
    const [second, changeSecond] = useState(false);
    const [, tick] = useState(0);
    setOpen = change;
    setSecond = changeSecond;
    setTick = tick;
    return React.createElement(
      React.Fragment,
      null,
      React.createElement(Dialog, {
        open,
        title: "Move",
        history: true,
        onClose: () => {
          if (!busy.current) change(false);
        },
        children: React.createElement("button", null, "Cancel"),
      }),
      React.createElement(Dialog, {
        open: second,
        title: "Other",
        onClose: () => changeSecond(false),
        children: React.createElement("button", null, "Other"),
      })
    );
  }
  const node = document.createElement("div");
  document.body.append(node);
  const root = createRoot(node);
  return {
    busy,
    guard,
    route: () => route,
    /** A page, then a plain page pushed over it; the dialog is not open yet. */
    mount: async (address: string) => {
      window.history.replaceState(
        { prizecheckEntry: `i-${address}` },
        "",
        address
      );
      await act(async () => root.render(React.createElement(Host)));
      await act(async () => route.navigate(`${address}-page`));
    },
    openDialog: () => act(async () => setOpen(true)),
    closeDialog: () => act(async () => setOpen(false)),
    openSecond: () => act(async () => setSecond(true)),
    openBoth: () =>
      act(async () => {
        setSecond(true);
        setOpen(false);
      }),
    rerender: () => act(async () => setTick(Math.random())),
    unmount: async () => {
      await act(async () => root.unmount());
      node.remove();
    },
  };
}
const layers = () => (window.history.state?.prizecheckLayers ?? []) as string[];
const entryId = () => window.history.state?.prizecheckEntry as string;
const pause = (ms = 150) =>
  act(async () => new Promise((resolve) => setTimeout(resolve, ms)));
const dialogsOpen = () =>
  [...document.querySelectorAll("dialog")].filter((d) =>
    d.hasAttribute("open")
  );

test("U9 a busy dialog, with the page jumped back past its entry: it is hidden, takes no entry, and closes when the command settles", async () => {
  const host = integrated();
  await host.mount("/i9");
  await host.openDialog();
  expect(layers()).toHaveLength(1);
  expect(dialogsOpen()).toHaveLength(1);
  await act(async () => window.history.go(-2));
  await pause(300);
  expect(dialogsOpen()).toHaveLength(0);
  expect(document.querySelector("dialog")!.style.display).toBe("none");
  expect(document.body.style.overflow).toBe("");
  expect(layers()).toEqual([]);
  host.busy.current = false;
  await host.rerender();
  await pause();
  expect(document.querySelector("dialog")!.style.display).not.toBe("none");
  await host.unmount();
});

test("U10 a busy dialog, plain Back: the Back leaves the page as it always did, and the dialog stays until it settles", async () => {
  const host = integrated();
  await host.mount("/i10");
  await host.openDialog();
  await act(async () => window.history.back());
  await pause(400);
  expect(window.location.pathname).not.toBe("/i10-page");
  expect(dialogsOpen()).toHaveLength(1);
  expect(layers()).toEqual([]);
  host.busy.current = false;
  await host.rerender();
  await host.closeDialog();
  expect(dialogsOpen()).toHaveLength(0);
  await host.unmount();
});

test("N3 a modal opening over a live layer takes its entry away in one step: both stay open, Back leaves the page", async () => {
  const host = integrated();
  host.busy.current = false;
  await host.mount("/n3");
  const page = entryId();
  await host.openDialog();
  expect(layers()).toHaveLength(1);
  const back = vi.spyOn(window.history, "back");
  const go = vi.spyOn(window.history, "go");
  await host.openSecond();
  await pause(300);
  expect(back.mock.calls.length + go.mock.calls.length).toBe(1);
  expect(layers()).toEqual([]);
  expect(entryId()).toBe(page);
  expect(dialogsOpen()).toHaveLength(2);
  await act(async () => window.history.back());
  await pause(300);
  expect(window.location.pathname).not.toBe("/n3-page");
  await host.unmount();
});

test("N3b the lower dialog closing in the same task as the modal that opens over it costs exactly one traversal", async () => {
  const host = integrated();
  host.busy.current = false;
  await host.mount("/n3b");
  const page = entryId();
  await host.openDialog();
  const back = vi.spyOn(window.history, "back");
  const go = vi.spyOn(window.history, "go");
  await host.openBoth();
  await pause(300);
  expect(back.mock.calls.length + go.mock.calls.length).toBe(1);
  expect(layers()).toEqual([]);
  expect(entryId()).toBe(page);
  expect(dialogsOpen()).toHaveLength(1);
  await host.unmount();
});

test("N2-R5 a dialog opening while another dialog is open takes no entry, and Back leaves the page as it always did", async () => {
  const host = integrated();
  host.busy.current = false;
  await host.mount("/r5");
  const stray = document.createElement("dialog");
  stray.setAttribute("open", "");
  document.body.append(stray);
  const page = entryId();
  await host.openDialog();
  expect(layers()).toEqual([]);
  expect(entryId()).toBe(page);
  expect(dialogsOpen()).toHaveLength(2);
  await host.closeDialog();
  expect(dialogsOpen()).toHaveLength(1);
  stray.remove();
  await act(async () => window.history.back());
  await pause(300);
  expect(window.location.pathname).not.toBe("/r5-page");
  await host.unmount();
});

test("a guarded jump of two entries off a busy dialog asks once and sends no Back of its own", async () => {
  const host = integrated();
  await host.mount("/r5busy");
  await host.openDialog();
  host.guard.on = true;
  const back = vi.spyOn(window.history, "back");
  await act(async () => window.history.go(-2));
  await pause(400);
  expect(host.guard.ask).toHaveBeenCalledTimes(1);
  expect(back).not.toHaveBeenCalled();
  await host.unmount();
});
