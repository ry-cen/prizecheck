// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { DeckError, deleteDeck, type TreeNode } from "../decks_generated";
import { DeleteDeckDialog } from "./DeleteDeckDialog";
import type { PublicationReload } from "./publication";

let root: Root;
let host: HTMLDivElement;
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  HTMLDialogElement.prototype.showModal = function () {
    this.setAttribute("open", "");
  };
  HTMLDialogElement.prototype.close = function () {
    this.removeAttribute("open");
  };
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
  );
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

vi.mock("../decks_generated", async (original) => ({
  ...(await original<typeof import("../decks_generated")>()),
  deleteDeck: vi.fn(),
}));

const status = (token: string | null): PublicationReload => ({
  kind: "ready",
  status: { token, version: null, title: null, visibility: null },
});

/** Opens the dialog with the name typed; `answers` are what each read of the publication finds, in turn. */
async function open(...answers: (PublicationReload | Promise<never>)[]) {
  const check = vi.fn(async () => await answers.shift()!);
  const onChanged = vi.fn();
  await act(async () =>
    root.render(
      createElement(DeleteDeckDialog, {
        open: true,
        onClose() {},
        returnFocus: { current: null },
        deck: { id: "deck", name: "Weekend", version: 1 } as TreeNode,
        copies: "0",
        onCheckPublished: check,
        onDeleted() {},
        onChanged,
      })
    )
  );
  const field = host.querySelector("input")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value"
    )!.set!.call(field, "Weekend");
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  const button = (name: string) =>
    [...host.querySelectorAll("button")].find(
      (found) => found.textContent === name
    );
  return {
    check,
    onChanged,
    field,
    button,
    press: (name: string) => act(async () => button(name)!.click()),
    text: () => host.textContent!,
  };
}

const LINK = "Its public link will stop working for good.";
const UNCHECKED = "Couldn't check whether this Deck is published.";

test("a published Deck's confirmation says its public link will stop working", async () => {
  const dialog = await open(status("token"));
  expect(dialog.text()).toContain(LINK);
  expect(dialog.button("Delete Deck")!.disabled).toBe(false);
});

test("an unpublished Deck's confirmation doesn't mention publishing", async () => {
  const dialog = await open(status(null));
  expect(dialog.text()).not.toMatch(/publi/i);
  expect(dialog.button("Delete Deck")!.disabled).toBe(false);
});

test("Delete waits for the check each opening makes", async () => {
  const dialog = await open(new Promise<never>(() => {}));
  expect(dialog.check).toHaveBeenCalledOnce();
  expect(dialog.text()).not.toMatch(/publi/i);
  expect(dialog.button("Delete Deck")!.disabled).toBe(true);
});

test("a failed check keeps Delete off until Retry answers", async () => {
  const dialog = await open(
    { kind: "failed" },
    { kind: "failed" },
    status("token")
  );
  expect(dialog.text()).toContain(UNCHECKED);
  expect(dialog.button("Delete Deck")!.disabled).toBe(true);
  await dialog.press("Retry");
  expect(dialog.text()).toContain(UNCHECKED);
  await dialog.press("Retry");
  expect(document.activeElement).toBe(dialog.field);
  expect(dialog.text()).not.toContain(UNCHECKED);
  expect(dialog.text()).toContain(LINK);
  expect(dialog.button("Delete Deck")!.disabled).toBe(false);
});

test("a Deck that is gone sends the page to read it again", async () => {
  const dialog = await open({ kind: "gone" });
  expect(dialog.onChanged).toHaveBeenCalledOnce();
  expect(dialog.button("Delete Deck")!.disabled).toBe(true);
});

test("a delete with no clear answer refreshes the page's publication and can be pressed again, whatever that finds", async () => {
  vi.mocked(deleteDeck).mockRejectedValueOnce(new DeckError(503, "DOWN"));
  const dialog = await open(status("token"), { kind: "gone" });
  await dialog.press("Delete Deck");
  expect(dialog.text()).toContain(
    "its public link may have stopped working. Press Delete Deck again"
  );
  expect(dialog.check).toHaveBeenCalledTimes(2);
  expect(dialog.button("Delete Deck")!.disabled).toBe(false);
});

test("a Deck that changed says its link stopped only when it did", async () => {
  const stale = new DeckError(409, "STALE_LOCATION");
  vi.mocked(deleteDeck).mockRejectedValueOnce(stale);
  const dialog = await open(status("token"), status("token"), status(null));
  await dialog.press("Delete Deck");
  expect(dialog.text()).toContain("so nothing was deleted");
  expect(dialog.text()).not.toContain("has stopped working");
  vi.mocked(deleteDeck).mockRejectedValueOnce(stale);
  await dialog.press("Delete Deck");
  expect(dialog.text()).toContain("its public link has stopped working");
});

test("a refusal checks the link again, so a link an earlier press ended isn't still promised", async () => {
  vi.mocked(deleteDeck).mockRejectedValueOnce(
    new DeckError(409, "QUANTITY_OVERFLOW")
  );
  const dialog = await open(status("token"), status(null));
  await dialog.press("Delete Deck");
  expect(dialog.text()).toContain("Nothing was deleted");
  expect(dialog.text()).not.toContain(LINK);
  expect(document.activeElement).toBe(dialog.field);
  expect(dialog.button("Delete Deck")!.disabled).toBe(false);
});
