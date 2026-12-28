// @vitest-environment jsdom
// Friends in Riftbound's header (#1126). The drawer itself is covered by web/src/social/FriendsDrawer.test.ts.
import { act, createElement as h } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { LoanView, TradeView } from "../../social_generated";
import { collectionFixtureReader } from "./local/collectionFixtures";
import { fixtureReader } from "./local/fixtures";
import { RiftboundApp } from "./RiftboundApp";

vi.mock("../../social_generated", async (original) => ({
  ...(await original<typeof import("../../social_generated")>()),
  getLoanViews: async () =>
    [{ state: "requested", other: { collector_id: "misty" } }] as LoanView[],
  getTradeViews: async () =>
    [{ state: "proposed", other: { collector_id: "misty" } }] as TradeView[],
}));

const person = (name: string) => ({
  collector_id: name.toLowerCase(),
  handle: name.toLowerCase(),
  display_name: name,
});
const friendsOf = (friend: string, ...received: string[]) => ({
  friends: [person(friend)],
  received: received.map(person),
  sent: [],
});
const ANSWERS: Record<string, object> = {
  "/auth/methods": { providers: [] },
  "/auth/sign-ins": { signIns: [] },
  "/api/social/blocks": { blocked: [] },
  "/api/profile": {
    display_name: "Ash K",
    handle: "ash_k",
    handle_change_available_at: null,
    invite_token: "t",
  },
};
let root: Root;
let friends: () => object | Promise<object>;

const settle = () => act(async () => new Promise((r) => setTimeout(r, 40)));
const SETTINGS = { want_list_counting: "all_at_once", revision: 1 } as const;
const render = async (owner: "a" | "b", signedIn = true) => {
  await act(async () =>
    root.render(
      h(RiftboundApp, {
        reader: fixtureReader(),
        ...(signedIn && {
          collection: collectionFixtureReader(owner),
          settings: {
            read: async () => SETTINGS,
            change: async () => SETTINGS,
          },
          account: {
            email: `${owner}@x.test`,
            name: null,
            image: null,
            onSignOut: async () => true,
          },
        }),
      })
    )
  );
  await settle();
};
/** The header's Friends buttons, by name: one for each width, of which the page shows one. */
const buttons = () =>
  [...document.querySelectorAll("header button[aria-label^='Friends']")].map(
    (button) => button.getAttribute("aria-label")
  );
const press = async (name: string) => {
  const found = [
    ...document.querySelectorAll<HTMLElement>("button, [role=menuitem]"),
  ].find((b) => (b.getAttribute("aria-label") ?? b.textContent) === name);
  if (!found) throw new Error(`no button named ${name}`);
  found.focus();
  await act(async () => found.click());
  await settle();
};
const drawer = () => document.querySelector("dialog[open]");
const privacy = () => document.querySelector("#privacy h2 button")!;
const privacyOpen = () => privacy().getAttribute("aria-expanded") === "true";

beforeEach(() => {
  friends = () => friendsOf("Misty", "Gary");
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
  vi.stubGlobal("fetch", async (path: string) =>
    Response.json(
      path === "/api/social/friends" ? await friends() : ANSWERS[path]
    )
  );
  vi.spyOn(window, "scrollTo").mockImplementation(() => {});
  // jsdom lays nothing out: a menu closes when its trigger is out of view, and a closed dialog gives focus back only to
  // an opener that is drawn.
  vi.spyOn(document.documentElement, "clientWidth", "get").mockReturnValue(
    1000
  );
  vi.spyOn(document.documentElement, "clientHeight", "get").mockReturnValue(
    1000
  );
  const box = new DOMRect(10, 10, 30, 30);
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue(box);
  vi.spyOn(Element.prototype, "getClientRects").mockReturnValue([
    box,
  ] as unknown as DOMRectList);
  HTMLDialogElement.prototype.showModal = function () {
    this.setAttribute("open", "");
  };
  HTMLDialogElement.prototype.close = function () {
    this.removeAttribute("open");
  };
  history.pushState(null, "", "#riftbound:section=collection");
  root = createRoot(document.body.appendChild(document.createElement("div")));
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("shows a signed-in collector's Friends and Friend Requests, and nothing signed out", async () => {
  await render("a", false);
  expect(buttons()).toEqual([]);
  await render("a");
  expect(buttons()).toEqual(["Friends, 1 request", "Friends, 1 request"]);
  await press("Friends, 1 request");
  expect(drawer()!.textContent).toContain("Gary @gary · wants to be Friends");
  expect(drawer()!.textContent).toContain("Misty @misty");
  expect(
    document.querySelector('[aria-label="Open Misty\'s Collection"]')
  ).toBeNull();
});

it("says that Remove Friend cancels Loans and Trades in Pokémon", async () => {
  await render("a");
  await press("Friends, 1 request");
  await press("More for Misty");
  await press("Remove Friend");
  expect(drawer()!.textContent).toContain(
    "Remove Misty as a Friend? In Pokémon, this cancels 1 open Loan that hasn't been handed over and 1 Trade Proposal."
  );
});

it("opens Settings at Privacy from Privacy and Blocked, also when the address is there and the section was folded", async () => {
  await render("a");
  await press("Friends, 1 request");
  await press("Privacy and Blocked");
  const address = location.hash;
  expect(address).toContain("settings=privacy");
  expect(drawer()).toBeNull();
  expect(privacyOpen()).toBe(true);
  expect(document.activeElement).toBe(document.querySelector("#privacy h2"));

  await act(async () => (privacy() as HTMLElement).click());
  expect(privacyOpen()).toBe(false);
  await press("Friends, 1 request");
  await press("Privacy and Blocked");
  expect(location.hash).toBe(address);
  expect(drawer()).toBeNull();
  expect(privacyOpen()).toBe(true);
  expect(document.activeElement).toBe(document.querySelector("#privacy h2"));
});

it("shows nothing of the last collector's Friends after a change of account, however late their read answers", async () => {
  await render("a");
  await press("Friends, 1 request");
  let late!: (view: object) => void;
  friends = () => new Promise((resolve) => (late = resolve));
  // Coming back to the window reads again.
  await act(async () => window.dispatchEvent(new Event("focus")));
  const first = late;
  friends = () => friendsOf("Brock");
  await render("b");
  expect(drawer()).toBeNull();
  expect(buttons()).toEqual(["Friends", "Friends"]);
  await act(async () => first(friendsOf("Misty", "Gary", "Jessie")));
  await settle();
  expect(buttons()).toEqual(["Friends", "Friends"]);
  await press("Friends");
  expect(drawer()!.textContent).toContain("Brock");
  expect(document.body.textContent).not.toMatch(/Misty|Gary|Jessie/);
});
