// @vitest-environment jsdom
import { act, createElement as h } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  getLoanViews,
  getTradeViews,
  lookupHandle,
  removeFriend,
  type CollectorLookup,
  type FriendCommandResult,
  type LoanView,
  type TradeView,
} from "../social_generated";
import { installLayerRouter } from "../ui/historyLayers";
import { FriendsButton, FriendsProvider } from "./FriendsDrawer";

vi.mock("../social_generated", async (original) => ({
  ...(await original<typeof import("../social_generated")>()),
  getFriends: async () => ({
    friends: [{ collector_id: "c1", handle: "misty", display_name: "Misty" }],
    received: [],
    sent: [],
  }),
  getLoanViews: vi.fn(),
  getTradeViews: vi.fn(),
  lookupHandle: vi.fn(),
  removeFriend: vi.fn(),
}));

const FOUND: CollectorLookup = {
  collector_id: "c2",
  handle: "misty",
  display_name: "Misty W",
  relation: "none",
};
const loans: LoanView[] = [];
const trades: TradeView[] = [];
let host: HTMLElement;
let root: Root;
let uninstall: () => void;
/** The browser's Back, for the drawer's own history entry; null while it has none. */
let back: (() => void) | null;
const onFriendshipChanged = vi.fn();
const endingText = vi.fn(() => "This cancels 2 things.");

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  // The menu closes when its trigger is off screen, and jsdom measures nothing and has no dialog methods.
  vi.spyOn(document.documentElement, "clientWidth", "get").mockReturnValue(
    1000
  );
  vi.spyOn(document.documentElement, "clientHeight", "get").mockReturnValue(
    1000
  );
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(
    new DOMRect(10, 10, 30, 30)
  );
  HTMLDialogElement.prototype.showModal = function () {
    this.setAttribute("open", "");
  };
  HTMLDialogElement.prototype.close = function () {
    this.removeAttribute("open");
  };
  vi.mocked(getLoanViews).mockResolvedValue(loans);
  vi.mocked(getTradeViews).mockResolvedValue(trades);
  vi.mocked(removeFriend).mockResolvedValue({} as FriendCommandResult);
  back = null;
  uninstall = installLayerRouter({
    open: (onGone) => {
      back = () => {
        back = null;
        onGone(null);
      };
      return "drawer";
    },
    close: () => (back = null),
    address: () => "/decks",
    entry: () => "page",
    demote: () => {},
  });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () =>
    root.render(
      h(FriendsProvider, {
        onPrivacy: () => {},
        onOpenCollection: () => {},
        onFriendshipChanged,
        endingText,
        children: h(FriendsButton),
      })
    )
  );
});
afterEach(async () => {
  await act(async () => root.unmount());
  uninstall();
  host.remove();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

const press = (role: string, name: string) =>
  act(async () => {
    const found = Array.from(document.querySelectorAll<HTMLElement>(role)).find(
      (item) =>
        (item.getAttribute("aria-label") ?? item.textContent)?.trim() === name
    );
    if (!found) throw new Error(`no ${role} named ${name}`);
    found.click();
  });
const drawer = () => document.querySelector("dialog[open]");
const pressBack = () =>
  act(async () => {
    back!();
    // A moment later the dialog checks whether its owner refused to close.
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
const handleField = () => document.querySelector("input")!;
const type = (value: string) =>
  act(async () => {
    // React tracks the field's own value setter, so write through the prototype's.
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value"
    )!.set!.call(handleField(), value);
    handleField().dispatchEvent(new Event("input", { bubbles: true }));
  });
/** Opens the drawer and its Add form, and says what its Handle field holds. */
async function openAdd() {
  await press("button", "Friends");
  expect(document.querySelector("input")).toBeNull();
  await press("button", "Add");
  return handleField().value;
}

it("asks with the game's words for what ends, and tells the game once after Remove Friend", async () => {
  await press("button", "Friends");
  await press("button", "More for Misty");
  await press('[role="menuitem"]', "Remove Friend");
  expect(document.body.textContent).toContain(
    "Remove Misty as a Friend? This cancels 2 things."
  );
  expect(endingText).toHaveBeenCalledExactlyOnceWith(loans, trades, "c1");
  expect(onFriendshipChanged).not.toHaveBeenCalled();
  await press("button", "Remove");
  expect(removeFriend).toHaveBeenCalledOnce();
  expect(onFriendshipChanged).toHaveBeenCalledOnce();
});

it("has a Friend's Collection button, and tells the game of a change, only for a game that takes them", async () => {
  await press("button", "Friends");
  const collection = () =>
    document.querySelector('[aria-label="Open Misty\'s Collection"]');
  expect(collection()).not.toBeNull();
  await act(async () =>
    root.render(
      h(FriendsProvider, {
        onPrivacy: () => {},
        endingText,
        children: h(FriendsButton),
      })
    )
  );
  expect(collection()).toBeNull();
  await press("button", "More for Misty");
  await press('[role="menuitem"]', "Remove Friend");
  await press("button", "Remove");
  expect(document.querySelector('[role="status"]')!.textContent).toBe(
    "Misty is no longer a Friend."
  );
});

it("keeps a half-typed Handle however the drawer closes, until a lookup finds someone", async () => {
  expect(await openAdd()).toBe("");
  await type("mis");
  await pressBack();
  expect(drawer()).toBeNull();
  expect(await openAdd()).toBe("mis");
  await type("mist");
  await press("button", "Close Friends");
  expect(await openAdd()).toBe("mist");

  vi.mocked(lookupHandle).mockRejectedValueOnce(new Error("offline"));
  await press("button", "Find");
  await pressBack();
  expect(await openAdd()).toBe("mist");

  vi.mocked(lookupHandle).mockResolvedValueOnce(FOUND);
  await press("button", "Find");
  expect(handleField().value).toBe("mist");
  await pressBack();
  expect(await openAdd()).toBe("");
});

it("keeps the Handle when Back closes the drawer before its lookup answers", async () => {
  let answer!: (collector: CollectorLookup) => void;
  vi.mocked(lookupHandle).mockImplementationOnce(
    () => new Promise((resolve) => (answer = resolve))
  );
  await openAdd();
  await type("misty");
  await press("button", "Find");
  await pressBack();
  await act(async () => answer(FOUND));
  expect(await openAdd()).toBe("misty");
});

it("keeps a Handle typed while an earlier one was being looked up", async () => {
  let answer!: (collector: CollectorLookup) => void;
  vi.mocked(lookupHandle).mockImplementationOnce(
    () => new Promise((resolve) => (answer = resolve))
  );
  await openAdd();
  await type("misty");
  await press("button", "Find");
  await type("brock");
  await act(async () => answer(FOUND));
  await pressBack();
  expect(await openAdd()).toBe("brock");
});

it("Back closes the drawer over an open question or ⋯ menu, and answers neither", async () => {
  await press("button", "Friends");
  await press("button", "More for Misty");
  await press('[role="menuitem"]', "Remove Friend");
  await pressBack();
  expect(drawer()).toBeNull();
  await press("button", "Friends");
  expect(document.body.textContent).not.toContain("Remove Misty as a Friend?");
  await press("button", "More for Misty");
  await pressBack();
  expect(drawer()).toBeNull();
  expect(document.querySelector('[role="menu"]')).toBeNull();
  expect(removeFriend).not.toHaveBeenCalled();
});

it("Back while a command runs closes the drawer, and the command still finishes", async () => {
  let done!: (result: FriendCommandResult) => void;
  vi.mocked(removeFriend).mockImplementationOnce(
    () => new Promise((resolve) => (done = resolve))
  );
  await press("button", "Friends");
  await press("button", "More for Misty");
  await press('[role="menuitem"]', "Remove Friend");
  await press("button", "Remove");
  await pressBack();
  expect(drawer()).toBeNull();
  expect(onFriendshipChanged).not.toHaveBeenCalled();
  await act(async () => done({} as FriendCommandResult));
  expect(onFriendshipChanged).toHaveBeenCalledOnce();
  await press("button", "Friends");
  expect(document.querySelector('[role="status"]')!.textContent).toBe(
    "Misty is no longer a Friend."
  );
});
