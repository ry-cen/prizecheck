// @vitest-environment jsdom
import { act, createElement as h } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import {
  getLoanViews,
  getTradeViews,
  removeFriend,
  type LoanView,
  type TradeView,
} from "../social_generated";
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
  removeFriend: vi.fn().mockResolvedValue({}),
}));

it("asks with the game's words for what ends, and tells the game once after Remove Friend", async () => {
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
  const loans: LoanView[] = [];
  const trades: TradeView[] = [];
  vi.mocked(getLoanViews).mockResolvedValue(loans);
  vi.mocked(getTradeViews).mockResolvedValue(trades);
  const onFriendshipChanged = vi.fn();
  const endingText = vi.fn(() => "This cancels 2 things.");
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const press = (role: string, name: string) =>
    act(async () => {
      const found = Array.from(
        document.querySelectorAll<HTMLElement>(role)
      ).find(
        (item) =>
          (item.getAttribute("aria-label") ?? item.textContent)?.trim() === name
      );
      if (!found) throw new Error(`no ${role} named ${name}`);
      found.click();
    });
  try {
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
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  }
});
