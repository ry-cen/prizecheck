// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import type { DeckDetail } from "../decks_generated";
import { useDeckActions } from "./useDeckActions";

const block = vi.hoisted(() => ({ reason: null as string | null }));
vi.mock("../../../ui/Toast", () => ({ useToast: () => ({}) }));
vi.mock("./publication", () => ({
  usePublication: () => ({ read: { kind: "loading" } }),
  publishBlock: () => block.reason,
}));

let root: ReturnType<typeof createRoot> | undefined;
let host: HTMLDivElement;
afterEach(async () => {
  await act(async () => root?.unmount());
  host?.remove();
  vi.restoreAllMocks();
});

for (const [countReady, count, disabled] of [
  [false, "60", true],
  [true, "59", false],
  [true, "0", true],
] as const) {
  test(`Buy missing readiness=${countReady}, count=${count}`, async () => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    function Harness({ ready = countReady }: { ready?: boolean }) {
      const actions = useDeckActions({
        deckId: "deck",
        detail: {
          to_get: count,
          deck: { id: "deck", name: "Weekend" },
          checks: { total: count },
        } as DeckDetail,
        countReady: ready,
        result: null,
        target: "standard",
        read() {},
        onAllDecks() {},
        onReplaceList() {},
        onWantList() {},
        phone: false,
      });
      return actions.buyMissing;
    }
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    await act(async () => root!.render(createElement(Harness)));
    const button = host.querySelector("button")!;
    expect(button.disabled).toBe(disabled);
    if (!countReady) {
      const reason = document.getElementById(
        button.getAttribute("aria-describedby")!
      );
      expect(reason?.classList.contains("sr-only")).toBe(false);
      expect(reason?.textContent).toBe("Wait for this Deck's missing count.");
      await act(async () =>
        root!.render(createElement(Harness, { ready: true }))
      );
      expect(host.querySelector("button")!.disabled).toBe(false);
      expect(
        host.querySelector("button")!.hasAttribute("aria-describedby")
      ).toBe(false);
      expect(document.getElementById(reason!.id)).toBeNull();
    }
  });
}

/** Renders the header actions and opens the ⋯ menu; gives the names of its items. */
async function openMenu(phone: boolean) {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  // The menu closes when its trigger is off screen, as jsdom's zero rectangles would put it.
  vi.spyOn(document.documentElement, "clientWidth", "get").mockReturnValue(800);
  vi.spyOn(document.documentElement, "clientHeight", "get").mockReturnValue(
    600
  );
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(
    new DOMRect(10, 10, 30, 30)
  );
  function Harness() {
    return useDeckActions({
      deckId: "deck",
      detail: {
        to_get: "0",
        deck: { id: "deck", name: "Weekend" },
        checks: { total: "0" },
      } as DeckDetail,
      countReady: true,
      result: null,
      target: "standard",
      read() {},
      onAllDecks() {},
      onReplaceList() {},
      onWantList() {},
      phone,
    }).actions;
  }
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root!.render(createElement(Harness)));
  await act(async () =>
    host
      .querySelector<HTMLButtonElement>('[aria-label="More Deck actions"]')!
      .click()
  );
  return [...host.querySelectorAll<HTMLElement>('[role="menuitem"]')];
}

test("the ⋯ menu holds Publish, Open in Want List and Delete Deck; a phone's adds Import and Export", async () => {
  block.reason = null;
  expect((await openMenu(false)).map((item) => item.textContent)).toEqual([
    "Publish…",
    "Open in Want List",
    "Delete Deck…",
  ]);
  await act(async () => root?.unmount());
  host.remove();
  expect((await openMenu(true)).map((item) => item.textContent)).toEqual([
    "Import",
    "Export",
    "Publish…",
    "Open in Want List",
    "Delete Deck…",
  ]);
});

test("Publish stays in the menu, disabled, with its reason as its description", async () => {
  block.reason = "Publish needs a legal Standard result.";
  const publish = (await openMenu(false))[0];
  expect(publish.getAttribute("aria-disabled")).toBe("true");
  // Its name is only the label; the reason is read once, as the description.
  expect(publish.getAttribute("aria-label")).toBe("Publish…");
  expect(
    document.getElementById(publish.getAttribute("aria-describedby")!)
      ?.textContent
  ).toBe("Publish needs a legal Standard result.");
  await act(async () => publish.click());
  expect(host.querySelector('[role="menu"]')).not.toBeNull();
  block.reason = null;
});
