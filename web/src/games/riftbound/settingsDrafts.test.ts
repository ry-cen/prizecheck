// @vitest-environment jsdom
// A Handle or Display Name half typed in Riftbound's Settings (#1093): kept while the collector is elsewhere in
// Riftbound, and asked about before the page is closed. entry.test.ts covers the page's addresses.
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { collectionFixtureReader } from "./local/collectionFixtures";
import { fixtureReader } from "./local/fixtures";
import { RiftboundApp } from "./RiftboundApp";

const PROFILE = {
  display_name: "Ash K",
  handle: "ash_k",
  handle_change_available_at: null,
  invite_token: "t",
};
const ANSWERS: Record<string, object> = {
  "/auth/methods": { providers: [{ id: "google", name: "Google" }] },
  "/auth/sign-ins": { signIns: [] },
  "/api/profile": PROFILE,
};
let root: Root;
let profileReads: number;
let blocked: object[];
/** Answers a saved Display Name. */
let save: (response: Response) => void;

const settle = () => act(async () => new Promise((r) => setTimeout(r, 20)));
const at = (section = "") =>
  `#riftbound:section=settings${section && `&settings=${section}`}`;
const go = async (hash: string) => {
  history.pushState(null, "", hash);
  await act(async () => {
    window.dispatchEvent(new PopStateEvent("popstate"));
  });
  await settle();
};
const page = () =>
  document.querySelector<HTMLElement>("[data-settings-content]");
const field = (autocomplete = "nickname") =>
  document.querySelector<HTMLInputElement>(
    `#privacy input[autocomplete="${autocomplete}"]`
  )!;
const type = (value: string, input = field()) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value"
    )!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
const press = async (name: string) => {
  const found = [...document.querySelectorAll("button")].find(
    (b) => b.textContent === name
  )!;
  found.focus();
  await act(async () => found.click());
  await settle();
};
const opened = () =>
  ["decks", "privacy", "sign-ins"].filter((id) =>
    document.querySelector(`#${id} button[aria-expanded="true"]`)
  );
/** Whether the browser would ask before the page is closed or reloaded. */
const warns = () => {
  const leaving = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(leaving);
  return leaving.defaultPrevented;
};

beforeEach(async () => {
  profileReads = 0;
  blocked = [];
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
  vi.stubGlobal("fetch", (path: string) => {
    if (path === "/api/profile") profileReads++;
    if (path === "/api/social/blocks")
      return Promise.resolve(Response.json({ blocked }));
    if (path === "/api/profile/display-name")
      return new Promise<Response>((resolve) => (save = resolve));
    return Promise.resolve(Response.json(ANSWERS[path]));
  });
  history.replaceState(null, "", at("privacy"));
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  const settings = { want_list_counting: "all_at_once", revision: 1 } as const;
  await act(async () =>
    root.render(
      createElement(RiftboundApp, {
        reader: fixtureReader(),
        collection: collectionFixtureReader("a"),
        settings: { read: async () => settings, change: async () => settings },
      })
    )
  );
  await settle();
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

it("reads a page left with nothing unsaved again on the next visit", async () => {
  await press("Collection");
  expect(page()).toBeNull();
  await go(at("privacy"));
  expect(profileReads).toBe(2);
  expect(opened()).toEqual(["privacy"]);
});

it.each([
  ["nickname", "Ash K", "Ash Ket"],
  ["username", "ash_k", "ash_ket"],
])(
  "keeps a half-typed %s while the collector is elsewhere in Riftbound",
  async (autocomplete, saved, typed) => {
    await type(typed, field(autocomplete));
    await press("Collection");
    expect(page()!.hidden).toBe(true);
    expect(document.activeElement!.textContent).toBe("Collection");
    await go(at());
    expect(page()!.hidden).toBe(false);
    expect(field(autocomplete).value).toBe(typed);
    expect(opened()).toEqual(["privacy"]);
    expect(document.activeElement).toBe(page()!.querySelector("h1"));
    expect(profileReads).toBe(1);
    // Put back, there is nothing left to keep.
    await type(saved, field(autocomplete));
    await press("Collection");
    expect(page()).toBeNull();
  }
);

it("reads the Blocked list again on a return to a page kept for a half-typed name", async () => {
  const list = () => document.querySelector("#blocked")!.textContent;
  expect(list()).toContain("You haven't blocked anyone.");
  await type("Ash Ket");
  await press("Collection");
  blocked = [{ block_id: "b1", display_name: "Misty W", handle: null }];
  await go(at("privacy"));
  expect(field().value).toBe("Ash Ket");
  expect(list()).toContain("Misty W");
  expect(list()).not.toContain("You haven't blocked anyone.");
});

it("keeps a half-typed name while moving between Settings addresses", async () => {
  await type("Ash Ket");
  await go(at("decks"));
  expect(opened()).toEqual(["decks", "privacy"]);
  expect(document.activeElement).toBe(document.querySelector("#decks h2"));
  await go(at());
  expect(opened()).toEqual(["privacy"]);
  expect(document.activeElement).toBe(page()!.querySelector("h1"));
  await go(at("blocked"));
  expect(opened()).toEqual(["privacy"]);
  expect(document.activeElement).toBe(document.querySelector("#blocked h3"));
  expect(field().value).toBe("Ash Ket");
});

it("asks before the page is closed only while a name is unsaved, wherever the collector is", async () => {
  expect(warns()).toBe(false);
  await type("Ash Ket");
  expect(warns()).toBe(true);
  await press("Collection");
  expect(warns()).toBe(true);
  await go(at("privacy"));
  await type("Ash K");
  expect(warns()).toBe(false);
  // Signing out takes the page away first, so it never asks.
  await type("Ash Ket");
  await act(async () => root.render(null));
  expect(warns()).toBe(false);
});

it.each([
  ["lets the page go once it is saved", 200, false],
  ["keeps the page when it isn't", 503, true],
])(
  "keeps a name being saved while the collector is elsewhere, and %s",
  async (_name, status, kept) => {
    await type("Ash Ket");
    await press("Save Name");
    await press("Collection");
    expect(page()!.hidden).toBe(true);
    expect(warns()).toBe(true);
    save(Response.json({ ...PROFILE, display_name: "Ash Ket" }, { status }));
    await settle();
    expect(!!page()).toBe(kept);
    expect(warns()).toBe(kept);
  }
);
