// @vitest-environment jsdom
// The connected Riftbound page's account: its menu, Sign Out, and a page the browser brings back later.
import { act, type ReactNode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { departedAccount } from "../../../shell/session";

type Root = { render(node: ReactNode): void; unmount(): void };
const roots = vi.hoisted(() => [] as Root[]);
vi.mock("react-dom/client", async (original) => {
  const real = await original<typeof import("react-dom/client")>();
  return {
    ...real,
    createRoot: (element: Element) => {
      const root = real.createRoot(element);
      roots.push(root);
      return root;
    },
  };
});

let who: string | null;
let sessionDown: boolean;
let signOutAnswers: () => Promise<Response>;
let host: HTMLElement;
const replace = vi.fn();
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status });

beforeEach(() => {
  vi.resetModules();
  who = "ash";
  sessionDown = false;
  signOutAnswers = async () => json({ ok: true });
  replace.mockReset();
  sessionStorage.clear();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  // jsdom lays nothing out, and a menu closes when its trigger is out of view.
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue(
    new DOMRect(10, 10, 40, 40)
  );
  vi.stubGlobal("visualViewport", {
    width: 800,
    height: 600,
    offsetLeft: 0,
    offsetTop: 0,
    addEventListener() {},
    removeEventListener() {},
  });
  vi.stubGlobal("location", {
    replace,
    hash: "",
    origin: "http://localhost:3000",
    href: "http://localhost:3000/riftbound",
  });
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
  );
  vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
    const path = String(input instanceof Request ? input.url : input);
    if (path === "/auth/session")
      return sessionDown
        ? json({ error: "Service unavailable" }, 503)
        : json({ signedIn: who !== null, userId: who, email: `${who}@x.test` });
    if (path === "/auth/sign-out") return signOutAnswers();
    return json({ detail: "none" }, 404);
  });
  host = document.body.appendChild(document.createElement("div"));
  host.id = "root";
});
afterEach(async () => {
  await act(async () => roots.splice(0).forEach((root) => root.unmount()));
  stopWatching.forEach((stop) => stop());
  stopWatching = [];
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

let stopWatching: (() => void)[] = [];
const settle = () => act(async () => new Promise((r) => setTimeout(r, 20)));
async function load() {
  // The page watches for as long as it lives; here each test's page ends with the test.
  const listen = window.addEventListener.bind(window);
  vi.spyOn(window, "addEventListener").mockImplementation(
    (type: string, run: EventListenerOrEventListenerObject) => {
      listen(type, run);
      stopWatching.push(() => window.removeEventListener(type, run));
    }
  );
  await act(async () => void (await import("./main")));
  await settle();
}
async function restore() {
  const event = new Event("pageshow");
  Object.defineProperty(event, "persisted", { value: true });
  await act(async () => window.dispatchEvent(event));
  await settle();
}
const button = (name: string) =>
  [...host.querySelectorAll("button")].find(
    (b) => (b.getAttribute("aria-label") ?? b.textContent) === name
  );
const click = async (name: string) => {
  await act(async () => button(name)!.click());
  await settle();
};

it("has the account menu only for a signed-in collector, and the switch for everyone", async () => {
  await load();
  expect(button("Game: Riftbound")).toBeDefined();
  await click("Account");
  expect(host.querySelector("[data-menu-panel]")?.textContent).toBe(
    "ash@x.testSign Out"
  );
  who = null;
  await restore();
  expect(button("Account")).toBeUndefined();
  expect(button("Game: Riftbound")).toBeDefined();
});

it("signs out to the sign-in page that returns to Riftbound, leaving no queue and naming the account to Pokémon", async () => {
  await load();
  sessionStorage.setItem("prizecheck:add-queue:ash:page", "{}");
  sessionStorage.setItem("prizecheck:riftbound:add-queue:ash:page", "{}");
  await click("Account");
  await click("Sign Out");
  expect(replace.mock.calls).toEqual([["/sign-in?next=/riftbound"]]);
  expect(Object.keys(sessionStorage).filter((k) => /queue/.test(k))).toEqual(
    []
  );
  expect(departedAccount()).toBe("ash");
});

it.each([
  ["refused", async () => json({ error: "no" }, 503)],
  ["lost", async () => Promise.reject(new TypeError("offline"))],
])("stays signed in and says so when Sign Out is %s", async (_name, answer) => {
  signOutAnswers = answer;
  await load();
  await click("Account");
  await click("Sign Out");
  expect(host.textContent).toContain(
    "Couldn't sign out. Check your connection and try again."
  );
  expect(replace).not.toHaveBeenCalled();
  expect(departedAccount()).toBeNull();
  expect(button("Account")).toBeDefined();
});

it("shows another account's page when the browser brings this one back after a change, and leaves it alone otherwise", async () => {
  await load();
  const header = host.querySelector("header");
  sessionDown = true;
  await restore();
  sessionDown = false;
  await restore();
  expect(host.querySelector("header")).toBe(header);
  who = "misty";
  await restore();
  expect(host.querySelector("header")).not.toBe(header);
  await click("Account");
  expect(host.querySelector("[data-menu-panel]")?.textContent).toContain(
    "misty@x.test"
  );
});
