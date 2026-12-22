// @vitest-environment jsdom
// Pokémon's page beside Riftbound's: the switch follows the gateway's answer, and the account may have changed there.
import { act, createElement as h, useState, type ReactNode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const bootstrap = vi.hoisted(() => ({
  render: vi.fn<(node: ReactNode) => void>(),
}));
vi.mock("react-dom/client", () => ({
  createRoot: () => ({ render: bootstrap.render }),
}));
vi.mock("../generated", async (original) => ({
  ...(await original<typeof import("../generated")>()),
  getOwnerCatalogStatus: () =>
    slow ? new Promise(() => {}) : Promise.resolve(null),
}));
vi.mock("../../../ui/ScrollArea", async (original) => ({
  ...(await original<typeof import("../../../ui/ScrollArea")>()),
  DocumentScrollbar: () => null,
}));
vi.mock("./lazyPages", () => {
  const Empty = () => null;
  return {
    CatalogPage: Empty,
    CollectionImportPage: Empty,
    DeckBuilderPage: Empty,
    // Keeps the account it first read for, as a kept page keeps its cards.
    DecksPage: function Decks() {
      const [read] = useState(() => who);
      return h("p", null, `Decks of ${read}`);
    },
    FriendTradeListPage: Empty,
    ImportPage: Empty,
    LoansPage: Empty,
    MissingCardsPage: Empty,
    OwnerControlsPage: Empty,
    ReplaceListPage: Empty,
    TradesPage: Empty,
    preloadInitialPage: () => {},
    preloadShellPages: () => () => {},
    Workspace: () => h("header", null, h(phoneActions)),
  };
});

let phoneActions: () => ReactNode;
let who: string | null = "ash";
let sessionDown = false;
/** Holds the owner check, as a slow server does. */
let slow = false;
let riftbound: () => Promise<Response>;
let host: HTMLElement;
let root: { render(node: ReactNode): void; unmount(): void };
const asked: string[] = [];
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status });

beforeEach(() => {
  vi.resetModules();
  bootstrap.render.mockClear();
  who = "ash";
  sessionDown = false;
  slow = false;
  riftbound = async () => json({ error: "Not found" }, 404);
  asked.length = 0;
  sessionStorage.clear();
  localStorage.clear();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
    const path = String(input instanceof Request ? input.url : input);
    asked.push(path);
    if (path === "/auth/riftbound") return riftbound();
    if (path === "/auth/session")
      return sessionDown
        ? json({ error: "Service unavailable" }, 503)
        : json({ signedIn: who !== null, userId: who, email: `${who}@x.test` });
    return json({ detail: "none" }, 404);
  });
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
  );
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
  host = document.body.appendChild(document.createElement("div"));
  host.id = "root";
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const settle = () => act(async () => new Promise((r) => setTimeout(r, 20)));
async function load(path: string) {
  window.history.replaceState(null, "", path);
  await import("../main");
  phoneActions = (await import("./HeaderActions")).PhoneHeaderActions;
  const real =
    await vi.importActual<typeof import("react-dom/client")>(
      "react-dom/client"
    );
  root = real.createRoot(host);
  await act(async () => root.render(bootstrap.render.mock.calls[0][0]));
  await settle();
}
/** The browser shows this page again from its back/forward cache. */
async function restore() {
  const event = new Event("pageshow");
  Object.defineProperty(event, "persisted", { value: true });
  await act(async () => window.dispatchEvent(event));
  await settle();
}
/** Each header's buttons by name; Collection draws its own phone header. */
const headers = () =>
  [...host.querySelectorAll("header")].map((header) =>
    [...header.querySelectorAll("button")].map((b) =>
      b.getAttribute("aria-label")
    )
  );
const TODAY = ["Inbox", "Friends", "Account"];

it("puts the switch first among every header's actions once the gateway says Riftbound is on, and asks once", async () => {
  let answer!: (response: Response) => void;
  riftbound = () => new Promise((resolve) => (answer = resolve));
  await load("/collection");
  expect(headers()).toEqual([TODAY, TODAY]);
  await act(async () => answer(new Response(null, { status: 204 })));
  // The desktop header holds both looks of the switch; its width shows one.
  expect(headers()).toEqual([
    ["Game: Pokémon", "Game: Pokémon", ...TODAY],
    ["Game: Pokémon", ...TODAY],
  ]);
  expect(asked.filter((path) => path === "/auth/riftbound")).toHaveLength(1);
});

it.each([
  ["is off", async () => json({ error: "Not found" }, 404)],
  ["can't be asked", async () => Promise.reject(new TypeError("offline"))],
  ["answers anything but 204", async () => json({}, 200)],
])("shows no switch when the gateway %s", async (_name, answer) => {
  riftbound = answer;
  await load("/collection");
  expect(headers()).toEqual([TODAY, TODAY]);
});

it("asks about Riftbound only when signed in", async () => {
  who = null;
  await load("/sign-in");
  expect(asked).not.toContain("/auth/riftbound");
});

/** Ash's unsent Borrow Request in this tab, and the kept body of one whose answer was lost. */
const drafts = () => {
  const line = { edition_id: "e", name: "Abra", quantity: 1 };
  sessionStorage.setItem(
    "prizecheck.borrowDrafts.ash",
    JSON.stringify([
      { friend: { collector_id: "m", display_name: "Misty" }, lines: [line] },
    ])
  );
  localStorage.setItem("prizecheck:loan-body:v2:ash:op", "{}");
};
const kept = () =>
  [...Object.keys(sessionStorage), ...Object.keys(localStorage)].filter((key) =>
    /borrowDrafts|loan-body|departed/.test(key)
  );

it("clears the drafts of an account that signed out on Riftbound's page, even when the first session read fails", async () => {
  const { leaveDepartedAccount } = await import("../../../shell/session");
  drafts();
  leaveDepartedAccount("ash");
  who = "misty";
  const working = globalThis.fetch;
  vi.stubGlobal("fetch", async () => Promise.reject(new TypeError("offline")));
  await load("/decks");
  expect(kept()).toHaveLength(3);
  await act(async () => root.unmount());
  vi.resetModules();
  bootstrap.render.mockClear();
  vi.stubGlobal("fetch", working);
  await load("/decks");
  expect(kept()).toEqual([]);
});

it("keeps the drafts of a collector who signs back in to the same account", async () => {
  const { leaveDepartedAccount } = await import("../../../shell/session");
  drafts();
  // A body with no loan record beside it is swept on every load, whoever signs in.
  localStorage.clear();
  leaveDepartedAccount("ash");
  await load("/decks");
  expect(kept()).toEqual(["prizecheck.borrowDrafts.ash"]);
});

it("takes the last account's page away at once when the browser brings it back, however slow the server is", async () => {
  await load("/decks");
  who = "misty";
  slow = true;
  await restore();
  expect(host.textContent).not.toContain("Decks of");
});

it("shows whoever is signed in now when the browser brings the page back", async () => {
  await load("/decks");
  expect(host.textContent).toContain("Decks of ash");
  drafts();

  sessionDown = true;
  await restore();
  expect(host.textContent).toContain("Decks of ash");
  expect(kept()).toHaveLength(2);

  sessionDown = false;
  who = "misty";
  await restore();
  expect(host.textContent).toContain("Decks of misty");
  expect(host.textContent).not.toContain("Decks of ash");
  expect(kept()).toEqual([]);

  who = null;
  await restore();
  expect(host.textContent).not.toContain("Decks of");
  expect(host.textContent).toContain("Sign in");
});
