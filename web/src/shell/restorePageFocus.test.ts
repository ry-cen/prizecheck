// @vitest-environment jsdom
import { noteModalOpener } from "../ui/modalOpener";
import { afterEach, expect, it, vi } from "vitest";
import { RESTORE_WINDOW_MS } from "./restorePageScroll";
import {
  createPageEntryFocus,
  focusPageFallback,
  restorePageFocus,
  saveFocus,
} from "./restorePageFocus";

afterEach(() => {
  vi.useRealTimers();
  document.body.innerHTML = "";
});

/** A page whose Open Deck link had focus, then went away with the page. */
function left() {
  const page = document.createElement("div");
  document.body.append(page);
  link(page, "Open Deck Gardevoir").focus();
  const saved = saveFocus();
  page.replaceChildren();
  return { page, saved };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

function link(container: HTMLElement, name: string) {
  const a = document.createElement("a");
  a.href = "/decks/d1";
  a.textContent = name;
  container.append(a);
  return a;
}

it("gives focus back to the remounted control that left the entry, once it is drawn", async () => {
  const page = document.createElement("div");
  document.body.append(page);
  link(page, "Open Deck Gardevoir").focus();
  const saved = saveFocus();
  page.replaceChildren();
  expect(document.activeElement).toBe(document.body);

  const stop = restorePageFocus(page, saved);
  link(page, "Open Deck Charizard");
  const again = link(page, "Open Deck Gardevoir");
  await flush();
  expect(document.activeElement).toBe(again);
  stop();
});

it("leaves focus the page or the collector moved elsewhere", async () => {
  const page = document.createElement("div");
  document.body.append(page);
  link(page, "Open Deck Gardevoir").focus();
  const saved = saveFocus();
  page.replaceChildren();
  const heading = document.createElement("h1");
  heading.tabIndex = -1;
  page.append(heading);
  // The page's own focus (its entry heading) came first; the restore must not take it. A heading that only the
  // fallback focused yields to the saved control instead (the provisional-fallback test below).
  heading.focus();
  const stop = restorePageFocus(page, saved);
  link(page, "Open Deck Gardevoir");
  await flush();
  expect(document.activeElement).toBe(heading);
  stop();
});

it("saves nothing when focus was on the body", () => {
  expect(saveFocus()).toBeNull();
});

for (const input of ["keydown", "pointerdown"] as const)
  it(`releases on ${input}, so a control drawn later is not focused`, async () => {
    const { page, saved } = left();
    restorePageFocus(page, saved);
    window.dispatchEvent(new Event(input));
    link(page, "Open Deck Gardevoir");
    await flush();
    expect(document.activeElement).toBe(document.body);
  });

it("releases after the restore window", async () => {
  vi.useFakeTimers();
  const { page, saved } = left();
  restorePageFocus(page, saved);
  vi.advanceTimersByTime(RESTORE_WINDOW_MS + 1);
  link(page, "Open Deck Gardevoir");
  await vi.runAllTimersAsync();
  expect(document.activeElement).toBe(document.body);
});

it("skips a twin that is hidden or inert, and takes it once shown", async () => {
  const { page, saved } = left();
  const hidden = document.createElement("div");
  hidden.hidden = true;
  page.append(hidden);
  const stop = restorePageFocus(page, saved);
  const twin = link(hidden, "Open Deck Gardevoir");
  await flush();
  expect(document.activeElement).toBe(document.body);
  hidden.hidden = false;
  hidden.setAttribute("inert", "");
  page.append(document.createElement("span"));
  await flush();
  expect(document.activeElement).toBe(document.body);
  hidden.removeAttribute("inert");
  page.append(document.createElement("span"));
  await flush();
  expect(document.activeElement).toBe(twin);
  stop();
});

it("focuses nothing when two controls match what was left", async () => {
  const { page, saved } = left();
  const stop = restorePageFocus(page, saved);
  link(page, "Open Deck Gardevoir");
  link(page, "Open Deck Gardevoir");
  await flush();
  expect(document.activeElement).toBe(document.body);
  stop();
});

it("focuses the forward entry heading without scrolling", () => {
  const page = document.createElement("div");
  page.innerHTML = "<h1>Deck</h1>";
  document.body.append(page);
  const heading = page.querySelector("h1")!;
  const focus = vi.spyOn(heading, "focus");
  restorePageFocus(page, createPageEntryFocus());
  expect(document.activeElement).toBe(heading);
  expect(heading.tabIndex).toBe(-1);
  expect(focus).toHaveBeenCalledWith({ preventScroll: true });
});

it("waits for a forward entry heading", async () => {
  const page = document.createElement("div");
  document.body.append(page);
  const stop = restorePageFocus(page, createPageEntryFocus());
  page.innerHTML = "<h1>Loan</h1>";
  await flush();
  expect(document.activeElement).toBe(page.firstChild);
  stop();
});

it("never takes heading focus after the collector focused elsewhere, even if focus returns to body", async () => {
  const page = document.createElement("div");
  document.body.append(page);
  const stop = restorePageFocus(page, createPageEntryFocus());
  const control = link(page, "Something else");
  control.focus();
  control.remove();
  page.innerHTML = "<h1>Loan</h1>";
  await flush();
  expect(document.activeElement).toBe(document.body);
  stop();
});

it("waits while the navigation opener remains in the page during loading", async () => {
  const page = document.createElement("div");
  document.body.append(page);
  link(page, "Open Deck").focus();
  const stop = restorePageFocus(page, createPageEntryFocus());
  page.innerHTML = "<h1>Deck</h1>";
  await flush();
  expect(document.activeElement).toBe(page.firstChild);
  stop();
});

it("keeps forward entry intent through a slow data read until the collector interacts", async () => {
  vi.useFakeTimers();
  const page = document.createElement("div");
  document.body.append(page);
  const stop = restorePageFocus(page, createPageEntryFocus());
  vi.advanceTimersByTime(RESTORE_WINDOW_MS + 1);
  page.innerHTML = "<h1>Deck</h1>";
  await vi.runAllTimersAsync();
  expect(document.activeElement).toBe(page.firstChild);
  stop();
});

it("waits for a loading heading to become ready", async () => {
  const page = document.createElement("div");
  page.innerHTML = '<h1 data-page-heading="loading">Loading</h1>';
  document.body.append(page);
  const heading = page.querySelector("h1")!;
  const stop = restorePageFocus(page, createPageEntryFocus());
  try {
    expect(document.activeElement).toBe(document.body);
    heading.removeAttribute("data-page-heading");
    await flush();
    expect(document.activeElement).toBe(heading);
  } finally {
    stop();
  }
});

it("skips a loading heading and focuses its replacement", async () => {
  const page = document.createElement("div");
  page.innerHTML = '<h1 data-page-heading="loading">Loading</h1>';
  document.body.append(page);
  const stop = restorePageFocus(page, createPageEntryFocus());
  try {
    expect(document.activeElement).toBe(document.body);
    page.innerHTML = "<h1>Ready</h1>";
    await flush();
    expect(document.activeElement).toBe(page.firstChild);
  } finally {
    stop();
  }
});

it("focuses a heading that becomes ready long after the restore window", async () => {
  vi.useFakeTimers();
  const page = document.createElement("div");
  page.innerHTML = '<h1 data-page-heading="loading">Loading</h1>';
  document.body.append(page);
  const stop = restorePageFocus(page, createPageEntryFocus());
  try {
    expect(document.activeElement).toBe(document.body);
    vi.advanceTimersByTime(RESTORE_WINDOW_MS * 3);
    page.firstElementChild!.removeAttribute("data-page-heading");
    await vi.runAllTimersAsync();
    expect(document.activeElement).toBe(page.firstChild);
  } finally {
    stop();
  }
});

for (const input of ["pointerdown", "keydown", "wheel"])
  it(`a ${input} before the heading is ready cancels for good`, async () => {
    const page = document.createElement("div");
    document.body.append(page);
    const stop = restorePageFocus(page, createPageEntryFocus());
    try {
      window.dispatchEvent(new Event(input));
      page.innerHTML = "<h1>Ready</h1>";
      await flush();
      expect(document.activeElement).toBe(document.body);
      page.innerHTML = "<h1>Another ready heading</h1>";
      await flush();
      expect(document.activeElement).toBe(document.body);
    } finally {
      stop();
    }
  });

it("an interaction whose propagation is stopped still cancels", async () => {
  const page = document.createElement("div");
  document.body.append(page);
  const child = document.createElement("button");
  child.addEventListener("pointerdown", (event) => event.stopPropagation());
  page.append(child);
  const stop = restorePageFocus(page, createPageEntryFocus());
  try {
    child.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    page.innerHTML = "<h1>Ready</h1>";
    await flush();
    expect(document.activeElement).toBe(document.body);
  } finally {
    stop();
  }
});

for (const state of ["cancelled", "completed"] as const)
  it(`detaches immediately and rejects a queued callback after the request is ${state}`, () => {
    const NativeObserver = MutationObserver;
    let notify!: () => void;
    class QueuedObserver extends NativeObserver {
      constructor(callback: MutationCallback) {
        super(callback);
        notify = () => callback([], this);
      }
    }
    vi.stubGlobal("MutationObserver", QueuedObserver);
    const disconnect = vi.spyOn(QueuedObserver.prototype, "disconnect");
    const page = document.createElement("div");
    page.innerHTML = '<h1 data-page-heading="loading">Loading</h1>';
    document.body.append(page);
    const request = createPageEntryFocus();
    const stop = restorePageFocus(page, request);
    try {
      request.state = state;
      const disconnectedBeforeReady = disconnect.mock.calls.length > 0;
      page.innerHTML = "<h1>Ready</h1>";
      // Even a callback already queued before cancellation must reject terminal intent.
      notify();
      expect({
        focus: document.activeElement,
        disconnectedBeforeReady,
      }).toEqual({
        focus: document.body,
        disconnectedBeforeReady: true,
      });
      expect(request.state).toBe(state);
    } finally {
      stop();
      disconnect.mockRestore();
      vi.unstubAllGlobals();
    }
  });

it("restores the Deck link when its aria-hidden price facts change after Back", () => {
  const page = document.createElement("div");
  document.body.append(page);
  const opener = link(page, "Focus Deck");
  const facts = document.createElement("span");
  facts.setAttribute("aria-hidden", "true");
  facts.textContent = "0/1 in DeckChecking prices…";
  opener.append(facts);
  opener.focus();
  const saved = saveFocus();
  page.replaceChildren();
  const restored = link(page, "Focus Deck");
  const changedFacts = facts.cloneNode(true);
  changedFacts.textContent = "0/1 in DeckTo complete: no prices yet";
  restored.append(changedFacts);
  const focus = vi.spyOn(restored, "focus");
  const stop = restorePageFocus(page, saved);
  try {
    expect(document.activeElement).toBe(restored);
    expect(focus).toHaveBeenCalledWith({ preventScroll: true });
  } finally {
    stop();
  }
});

it("heading focus survives focus a closing dialog returned outside the page", async () => {
  const page = document.createElement("div");
  document.body.append(page);
  const outside = document.createElement("button");
  document.body.append(outside);
  const modal = document.createElement("dialog");
  modal.setAttribute("open", "");
  const inside = document.createElement("button");
  modal.append(inside);
  document.body.append(modal);
  noteModalOpener(modal, outside);
  inside.focus();
  saveFocus();
  const request = createPageEntryFocus();
  // The dialog's close returned focus to its opener, outside the page, with no focusin after the attach.
  modal.remove();
  outside.focus();
  const stop = restorePageFocus(page, request);
  page.innerHTML = "<h1>Friend</h1>";
  await flush();
  expect(document.activeElement).toBe(page.firstChild);
  stop();
});

it("a focusin elsewhere after the first attempt still cancels", async () => {
  const page = document.createElement("div");
  document.body.append(page);
  const outside = document.createElement("button");
  const other = document.createElement("button");
  document.body.append(outside, other);
  outside.focus();
  const stop = restorePageFocus(page, createPageEntryFocus());
  other.focus();
  page.innerHTML = "<h1>Friend</h1>";
  await flush();
  expect(document.activeElement).toBe(other);
  stop();
});

it("Back restores a closing dialog's persistent opener after arrival focuses the heading", () => {
  const shell = document.createElement("div");
  const opener = document.createElement("button");
  opener.textContent = "Friends";
  const modal = document.createElement("dialog");
  modal.setAttribute("open", "");
  const inside = document.createElement("button");
  inside.textContent = "Open Friend's Collection";
  modal.append(inside);
  const page = document.createElement("main");
  shell.append(opener, modal, page);
  document.body.append(shell);
  noteModalOpener(modal, opener);
  inside.focus();
  const saved = saveFocus();
  const request = createPageEntryFocus();
  modal.remove();
  opener.focus();
  page.innerHTML = "<h1>Friend</h1>";
  restorePageFocus(page, request)();
  expect(document.activeElement).toBe(page.querySelector("h1"));
  page.replaceChildren();
  restorePageFocus(page, saved)();
  expect(document.activeElement).toBe(opener);
});

it("Back restores the dialog's opener even when the page hid it before the dialog could return focus", () => {
  const shell = document.createElement("div");
  const opener = document.createElement("button");
  opener.textContent = "Friends";
  const modal = document.createElement("dialog");
  modal.setAttribute("open", "");
  const inside = document.createElement("button");
  modal.append(inside);
  const page = document.createElement("main");
  shell.append(opener, modal, page);
  document.body.append(shell);
  noteModalOpener(modal, opener);
  inside.focus();
  const saved = saveFocus();
  const request = createPageEntryFocus();
  // A phone hides the opener on the new page: the closing dialog has nowhere to return focus.
  modal.remove();
  opener.hidden = true;
  page.innerHTML = "<h1>Friend</h1>";
  restorePageFocus(page, request)();
  expect(document.activeElement).toBe(page.querySelector("h1"));
  opener.hidden = false;
  page.replaceChildren();
  restorePageFocus(page, saved)();
  expect(document.activeElement).toBe(opener);
});

it("focus moved before the first attempt cancels heading focus when the navigation started outside a modal", async () => {
  const page = document.createElement("div");
  document.body.append(page);
  const started = document.createElement("button");
  const moved = document.createElement("button");
  document.body.append(started, moved);
  started.focus();
  const request = createPageEntryFocus();
  // The collector moved focus to a control outside the page before the page could take it.
  moved.focus();
  const stop = restorePageFocus(page, request);
  page.innerHTML = "<h1>Friend</h1>";
  await flush();
  expect(document.activeElement).toBe(moved);
  expect(request.state).toBe("cancelled");
  stop();
});
function page() {
  const container = document.createElement("div");
  document.body.append(container);
  return container;
}
function heading(container: HTMLElement, text = "Gardevoir") {
  const h1 = document.createElement("h1");
  h1.textContent = text;
  container.append(h1);
  return h1;
}

it("null saved focus falls back to the page heading", async () => {
  // The document's first call is its own load, not a traversal.
  restorePageFocus(page(), null)();
  const container = page();
  const h1 = heading(container);
  restorePageFocus(container, null);
  expect(document.activeElement).toBe(h1);
  expect(h1.tabIndex).toBe(-1);
});

it("a provisional fallback yields to the saved control when it appears", async () => {
  const container = page();
  const h1 = heading(container);
  link(container, "Open Deck Gardevoir").focus();
  const saved = saveFocus();
  container.replaceChildren(h1);
  const stop = restorePageFocus(container, saved);
  expect(document.activeElement).toBe(h1);
  const again = link(container, "Open Deck Gardevoir");
  await flush();
  expect(document.activeElement).toBe(again);
  stop();
});

it("a provisional fallback stays once the collector pressed a key", async () => {
  const container = page();
  const h1 = heading(container);
  link(container, "Open Deck Gardevoir").focus();
  const saved = saveFocus();
  container.replaceChildren(h1);
  restorePageFocus(container, saved);
  window.dispatchEvent(new Event("keydown"));
  link(container, "Open Deck Gardevoir");
  await flush();
  expect(document.activeElement).toBe(h1);
});

it("no fallback while a modal is open", () => {
  const container = page();
  heading(container);
  const dialog = document.createElement("dialog");
  dialog.setAttribute("open", "");
  document.body.append(dialog);
  restorePageFocus(container, null);
  expect(document.activeElement).toBe(document.body);
});

it("waits for a loading heading before it falls back", async () => {
  const container = page();
  const loading = heading(container, "Loading");
  loading.dataset.pageHeading = "loading";
  restorePageFocus(container, null);
  expect(document.activeElement).toBe(document.body);
  const ready = heading(container, "Gardevoir");
  loading.remove();
  await flush();
  expect(document.activeElement).toBe(ready);
});

it("the fallback focus a closing dialog gives the page does not cancel the page's heading focus", async () => {
  // A phone's opener is hidden on the new page, so the dialog that started the navigation has nowhere to return
  // focus and puts it on the page (Dialog's fallback) while the page still shows its loading heading.
  const shell = document.createElement("div");
  const opener = document.createElement("button");
  const modal = document.createElement("dialog");
  modal.setAttribute("open", "");
  const inside = document.createElement("button");
  modal.append(inside);
  const page = document.createElement("main");
  shell.append(opener, modal, page);
  document.body.append(shell);
  noteModalOpener(modal, opener);
  inside.focus();
  saveFocus();
  const request = createPageEntryFocus();
  modal.remove();
  opener.hidden = true;
  page.innerHTML = '<h1 data-page-heading="loading">Loading</h1>';
  const stop = restorePageFocus(page, request);
  expect(focusPageFallback(document)).toBe(true);
  expect(document.activeElement).toBe(page);
  page.innerHTML = "<h1>Misty W</h1>";
  await flush();
  expect(document.activeElement).toBe(page.querySelector("h1"));
  expect(request.state).toBe("completed");
  stop();
});

it("a focusin the fallback did not make still cancels heading focus", async () => {
  const page = document.createElement("main");
  const other = document.createElement("button");
  document.body.append(page, other);
  const request = createPageEntryFocus();
  const stop = restorePageFocus(page, request);
  other.focus();
  page.innerHTML = "<h1>Misty W</h1>";
  await flush();
  expect(document.activeElement).toBe(other);
  expect(request.state).toBe("cancelled");
  stop();
});

/** A page whose heading is still loading, for a page entry to wait on. */
function loadingPage() {
  const container = page();
  container.innerHTML = '<h1 data-page-heading="loading">Loading</h1>';
  return container;
}

it("fallback focus stops counting once focus has left it", async () => {
  const main = document.createElement("main");
  const other = document.createElement("button");
  document.body.append(main, other);
  expect(focusPageFallback(document)).toBe(true);
  expect(document.activeElement).toBe(main);
  other.focus();
  const container = loadingPage();
  const request = createPageEntryFocus();
  const stop = restorePageFocus(container, request);
  // Page code focuses the old fallback element again: that is not the fallback's focus any more.
  main.focus();
  container.innerHTML = "<h1>Misty W</h1>";
  await flush();
  expect(request.state).toBe("cancelled");
  expect(document.activeElement).toBe(main);
  stop();
});

it("a traversal's fallback heading stops counting once focus leaves it", async () => {
  // The document's first call is its own load, not a traversal.
  restorePageFocus(page(), null)();
  const container = page();
  const h1 = heading(container);
  restorePageFocus(container, null);
  expect(document.activeElement).toBe(h1);
  const other = document.createElement("button");
  document.body.append(other);
  other.focus();
  const next = loadingPage();
  const request = createPageEntryFocus();
  h1.focus();
  const stop = restorePageFocus(next, request);
  next.innerHTML = "<h1>Misty W</h1>";
  await flush();
  expect(request.state).toBe("cancelled");
  expect(document.activeElement).toBe(h1);
  stop();
});

it("a control a focus handler redirects to during the fallback still cancels", async () => {
  const main = document.createElement("main");
  const other = document.createElement("button");
  document.body.append(main, other);
  main.addEventListener("focus", () => other.focus());
  const container = loadingPage();
  const request = createPageEntryFocus();
  const stop = restorePageFocus(container, request);
  focusPageFallback(document);
  expect(document.activeElement).toBe(other);
  expect(request.state).toBe("cancelled");
  stop();
});

it("an explicit blur ends the fallback's exemption", async () => {
  const main = document.createElement("main");
  document.body.append(main);
  expect(focusPageFallback(document)).toBe(true);
  main.blur();
  await flush();
  const container = loadingPage();
  const request = createPageEntryFocus();
  const stop = restorePageFocus(container, request);
  main.focus();
  container.innerHTML = "<h1>Misty W</h1>";
  await flush();
  expect(request.state).toBe("cancelled");
  expect(document.activeElement).toBe(main);
  stop();
});

it("a traversal's provisional heading yields no more once focus moved to another control and back", async () => {
  const container = page();
  const h1 = heading(container);
  link(container, "Open Deck Gardevoir").focus();
  const saved = saveFocus();
  container.replaceChildren(h1);
  const other = document.createElement("button");
  document.body.append(other);
  const stop = restorePageFocus(container, saved);
  expect(document.activeElement).toBe(h1);
  // Assistive technology moves to another control, then back to the heading, before the saved control remounts.
  other.focus();
  h1.focus();
  link(container, "Open Deck Gardevoir");
  await flush();
  expect(document.activeElement).toBe(h1);
  stop();
});

it("a traversal's provisional heading yields no more after a blur and refocus in the same task", async () => {
  const container = page();
  const h1 = heading(container);
  link(container, "Open Deck Gardevoir").focus();
  const saved = saveFocus();
  container.replaceChildren(h1);
  const stop = restorePageFocus(container, saved);
  expect(document.activeElement).toBe(h1);
  h1.blur();
  h1.focus();
  link(container, "Open Deck Gardevoir");
  await flush();
  expect(document.activeElement).toBe(h1);
  stop();
});

it("a blur and refocus of the fallback in the same task ends its exemption while the next heading loads", async () => {
  const main = document.createElement("main");
  document.body.append(main);
  expect(focusPageFallback(document)).toBe(true);
  const container = loadingPage();
  const request = createPageEntryFocus();
  const stop = restorePageFocus(container, request);
  main.blur();
  main.focus();
  container.innerHTML = "<h1>Misty W</h1>";
  await flush();
  expect(request.state).toBe("cancelled");
  expect(document.activeElement).toBe(main);
  stop();
});

it("a window blur keeps the fallback's exemption", async () => {
  const main = document.createElement("main");
  document.body.append(main);
  expect(focusPageFallback(document)).toBe(true);
  const container = loadingPage();
  const request = createPageEntryFocus();
  const stop = restorePageFocus(container, request);
  // Leaving the window blurs the focused element but keeps it active; coming back focuses it again.
  main.dispatchEvent(new FocusEvent("blur"));
  main.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
  main.dispatchEvent(new FocusEvent("focus"));
  main.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
  await flush();
  expect(document.activeElement).toBe(main);
  container.innerHTML = "<h1>Misty W</h1>";
  await flush();
  expect(request.state).toBe("completed");
  expect(document.activeElement).toBe(container.querySelector("h1"));
  stop();
});
