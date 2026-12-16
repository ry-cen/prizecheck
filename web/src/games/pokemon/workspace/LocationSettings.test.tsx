// @vitest-environment jsdom
// Location settings (#901): a save that finishes while the ⋯ menu is open leaves focus in the menu.
import { act, createElement, createRef } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { TreeLocation } from "../../../location_generated";

const api = vi.hoisted(() => ({ hide: vi.fn<() => Promise<unknown>>() }));
vi.mock("../location_generated", async (actual) => ({
  ...(await actual<object>()),
  setLocationHidden: api.hide,
}));
vi.mock("../../../settings/useVisibleBeyondFriends", () => ({
  useVisibleBeyondFriends: () => false,
}));
import { LocationSettings } from "./LocationSettings";

const BINDER: TreeLocation = {
  id: "binder",
  name: "Binder",
  parent_id: null,
  kind: "storage_leaf",
  version: 1,
  depth: 1,
  copy_count: "0",
  hidden: false,
  hidden_by: null,
  own_for_trade: false,
  for_trade: false,
  for_trade_by: null,
};

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  // jsdom has no modal dialog and no layout; without a box the menu closes itself as scrolled away.
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue(
    new DOMRect(10, 10, 20, 20)
  );
  for (const side of ["clientWidth", "clientHeight"] as const)
    vi.spyOn(document.documentElement, side, "get").mockReturnValue(800);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

it("keeps focus in the open ⋯ menu when a save finishes, and Escape closes only the menu", async () => {
  let release = () => {};
  api.hide.mockReturnValue(
    new Promise<void>((resolve) => {
      release = resolve;
    })
  );
  const onClose = vi.fn();
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  await act(async () =>
    root.render(
      createElement(LocationSettings, {
        nodes: [BINDER],
        id: BINDER.id,
        openedPath: BINDER.name,
        returnFocus: createRef<HTMLElement>(),
        onClose,
        onChanged: () => Promise.resolve(),
        onDeleted: vi.fn(),
        onOpenDeck: vi.fn(),
        onSort: vi.fn(),
      })
    )
  );
  const find = (selector: string) =>
    host.querySelector<HTMLElement>(selector) as HTMLElement;
  const hide = find('[aria-label="Hide Binder from Friends"]');
  await act(async () => hide.click());
  expect(api.hide).toHaveBeenCalledTimes(1);
  await act(async () => find('[aria-label="More Actions for Binder"]').click());
  const item = find('[role="menuitem"]');
  expect(document.activeElement).toBe(item);

  await act(async () => release());
  expect((hide as HTMLInputElement).disabled).toBe(false);
  expect(find('[role="menu"]')).not.toBeNull();
  expect(document.activeElement).toBe(item);

  await act(async () => {
    document.activeElement?.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true })
    );
  });
  expect(host.querySelector('[role="menu"]')).toBeNull();
  expect(onClose).not.toHaveBeenCalled();
});
