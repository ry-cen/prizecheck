// @vitest-environment jsdom
import { act, createElement as h, useState, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  unsavedNotice,
  useReportSettingsUnsaved,
} from "../settings/settingsUnsaved";
import { SettingsPage } from "../settings/SettingsPage";
import type { PageId } from "./routes";
import { Shell } from "./Shell";

const account = vi.hoisted(() => ({
  props: null as null | { onSettings: () => void; onSignIns: () => void },
}));
const toastCalls = vi.hoisted(() => ({
  show: vi.fn(),
  update: vi.fn(),
  dismiss: vi.fn(),
}));
const sections = vi.hoisted(() => ({
  privacy: null as unknown,
  discovery: null as unknown,
}));

vi.mock("../inbox/Inbox", () => ({
  InboxProvider: ({ children }: { children: ReactNode }) => children,
  InboxButton: () => null,
  Badge: () => null,
  useThreadCounts: () => ({ loans: {}, trades: {} }),
}));
vi.mock("../social/FriendsDrawer", () => ({
  FriendsProvider: ({ children }: { children: ReactNode }) => children,
  FriendsButton: () => null,
}));
vi.mock("../loans/LoanRecovery", () => ({
  LoanRecoveryProvider: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("../loans/BorrowDrafts", () => ({
  BorrowDraftsProvider: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("./HeaderActions", () => ({ PhoneHeaderActions: () => null }));
vi.mock("../ui/Menu", () => ({ Menu: () => null }));
vi.mock("./lazyPages", () => ({ preloadShellPages: () => () => {} }));
vi.mock("./AccountSheet", () => ({
  Avatar: () => null,
  AccountSheetProvider: (props: {
    children: ReactNode;
    onSettings: () => void;
    onSignIns: () => void;
  }) => {
    account.props = props;
    return props.children;
  },
}));
vi.mock("../ui/Toast", async (original) => {
  const module = await original<typeof import("../ui/Toast")>();
  return {
    ...module,
    useToast: () => {
      const toast = module.useToast();
      return {
        ...toast,
        show: (...args: Parameters<typeof toast.show>) => {
          toastCalls.show(...args);
          return toast.show(...args);
        },
        update: (...args: Parameters<typeof toast.update>) => {
          toastCalls.update(...args);
          return toast.update(...args);
        },
        dismiss: (...args: Parameters<typeof toast.dismiss>) => {
          toastCalls.dismiss(...args);
          return toast.dismiss(...args);
        },
      };
    },
  };
});
vi.mock("../settings/PrivacySection", () => ({
  PrivacySection: (props: unknown) => {
    sections.privacy = props;
    return null;
  },
}));
vi.mock("../settings/OpenDiscoverySection", () => ({
  OpenDiscoverySection: (props: unknown) => {
    sections.discovery = props;
    return null;
  },
}));
vi.mock("../settings/BlockedSection", () => ({ BlockedSection: () => null }));
vi.mock("../settings/HiddenLocationsSection", () => ({
  HiddenLocationsSection: () => null,
}));
vi.mock("../settings/ForTradeLocationsSection", () => ({
  ForTradeLocationsSection: () => null,
}));
vi.mock("../settings/WantListCountingSection", () => ({
  WantListCountingSection: () => null,
}));
vi.mock("./SignInsSection", () => ({ SignInsSection: () => null }));
vi.mock("../ui/PriceCredit", () => ({ PriceCredit: () => null }));

type Reporter = { onUnsavedChange?: (fields: readonly string[]) => void };

// The harness stands in for main.tsx: it owns the page and the entry, and can refuse a navigation like a leave guard.
let setPage: (page: PageId) => void;
let setFields: (fields: readonly string[]) => void;
let setSettingsMounted: (mounted: boolean) => void;
let refuse = false;
let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

function SettingsStub({ fields }: { fields: readonly string[] }) {
  useReportSettingsUnsaved(fields);
  return h(
    "main",
    null,
    h("h1", null, "Settings"),
    h("input", {
      "aria-label": "Display Name",
      "data-unsaved-field": "display-name",
    }),
    h("input", { "aria-label": "Handle", "data-unsaved-field": "handle" }),
    h("input", { "aria-label": "Zip code", "data-unsaved-field": "zip" })
  );
}

function Harness({ withInputs = true }: { withInputs?: boolean }) {
  const [page, setPageState] = useState<PageId>("settings");
  const [entry, setEntry] = useState(0);
  const [fields, setFieldsState] = useState<readonly string[]>([]);
  const [settingsMounted, setSettingsMountedState] = useState(true);
  setPage = (next) => {
    setPageState(next);
    setEntry((value) => value + 1);
  };
  setFields = setFieldsState;
  setSettingsMounted = setSettingsMountedState;
  return h(Shell, {
    page,
    path: `/${page}`,
    entry: `entry-${entry}`,
    email: null,
    owner: false,
    userId: "collector",
    hrefFor: (id: PageId) => `/${id}`,
    onNavigate: (next: PageId) => {
      if (!refuse) setPage(next);
    },
    onOpenLoan: () => {},
    onOpenTrade: () => {},
    onOpenFriend: () => {},
    onSignOut: async () => true,
    scrollFor: () => 0,
    renderPage: (id: PageId) =>
      id === "settings"
        ? settingsMounted
          ? withInputs
            ? h(SettingsStub, { fields })
            : h(NoInputs, { fields })
          : null
        : h("main", null, h("h1", null, id)),
  });
}
function NoInputs({ fields }: { fields: readonly string[] }) {
  useReportSettingsUnsaved(fields);
  return h("main", null, h("h1", null, "Settings"));
}

const cue = () =>
  host.querySelector<HTMLElement>('[data-testid="settings-unsaved-cue"]');
const status = () =>
  host.querySelector('[data-testid="settings-unsaved-status"]')?.textContent;
const field = (label: string) =>
  host.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!;
const backButton = () =>
  [...(cue()?.querySelectorAll("button") ?? [])].find(
    (button) => button.textContent === "Back to Settings"
  );
const go = (to: PageId) => act(async () => setPage(to));
const report = (fields: readonly string[]) =>
  act(async () => setFields(fields));

async function mount(withInputs = true) {
  await act(async () => root.render(h(Harness, { withInputs })));
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => ({ json: async () => ({}) }))
  );
  Element.prototype.scrollIntoView = vi.fn();
  refuse = false;
  account.props = null;
  Object.values(toastCalls).forEach((spy) => spy.mockReset());
  window.history.replaceState(null, "", "/settings");
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

it("names what is unsaved in collector terms", () => {
  expect(unsavedNotice([])).toBeNull();
  expect(unsavedNotice(["Display Name"])).toBe(
    "Your Display Name change isn't saved."
  );
  expect(unsavedNotice(["Handle", "Zip code"])).toBe(
    "Your Handle and Zip code changes aren't saved."
  );
  expect(unsavedNotice(["Display Name", "Handle", "Zip code"])).toBe(
    "Your Display Name, Handle and Zip code changes aren't saved."
  );
});

it("stays hidden while Settings is shown and appears, announced once, when it is left dirty", async () => {
  await mount();
  await report(["Display Name"]);
  expect(cue()).toBeNull();
  expect(status()).toBe("");
  await go("catalog");
  expect(cue()?.querySelector("p")?.textContent).toBe(
    "Your Display Name change isn't saved."
  );
  expect(backButton()).toBeDefined();
  expect(cue()?.querySelectorAll("button")).toHaveLength(1);
  expect(status()).toBe("Your Display Name change isn't saved.");
  // Its own live region, apart from the toast host; the cue takes no focus.
  expect(host.querySelector("#app-toasts")?.contains(cue())).toBeFalsy();
  expect(host.querySelector("#app-toasts")?.textContent ?? "").toBe("");
  expect(document.activeElement).toBe(document.body);
});

it("stays hidden for a clean Settings", async () => {
  await mount();
  await go("catalog");
  expect(cue()).toBeNull();
  expect(status()).toBe("");
});

it("is announced once: a shrinking list updates the strip only, and returning clears the status", async () => {
  await mount();
  await report(["Display Name", "Handle"]);
  await go("catalog");
  expect(status()).toBe("Your Display Name and Handle changes aren't saved.");
  await report(["Handle"]);
  expect(cue()?.querySelector("p")?.textContent).toBe(
    "Your Handle change isn't saved."
  );
  expect(status()).toBe("Your Display Name and Handle changes aren't saved.");
  await go("decks");
  expect(cue()?.querySelector("p")?.textContent).toBe(
    "Your Handle change isn't saved."
  );
  await go("settings");
  expect(cue()).toBeNull();
  expect(status()).toBe("");
});

it("goes away when the change is saved or restored while Settings is hidden", async () => {
  await mount();
  await report(["Handle", "Zip code"]);
  await go("catalog");
  expect(cue()).not.toBeNull();
  await report([]);
  expect(cue()).toBeNull();
  expect(status()).toBe("");
  // A later leave says it again.
  await report(["Zip code"]);
  expect(status()).toBe("Your Zip code change isn't saved.");
});

it("Back to Settings returns to Settings and focuses the first field still unsaved", async () => {
  await mount();
  await report(["Handle", "Zip code"]);
  await go("catalog");
  await act(async () => backButton()!.click());
  expect(cue()).toBeNull();
  expect(status()).toBe("");
  expect(document.activeElement).toBe(field("Handle"));
  expect(field("Handle").scrollIntoView).toHaveBeenCalledWith({
    block: "center",
  });
});

it("Back to Settings focuses the heading when no unsaved field is on the page", async () => {
  await mount(false);
  await report(["Display Name"]);
  await go("catalog");
  await act(async () => backButton()!.click());
  const heading = host.querySelector("#main-content h1")!;
  expect(heading.textContent).toBe("Settings");
  expect(heading.getAttribute("tabindex")).toBe("-1");
  expect(document.activeElement).toBe(heading);
});

it("returning by another path clears the cue and focuses nothing", async () => {
  await mount();
  await report(["Display Name"]);
  await go("catalog");
  await act(async () => account.props!.onSettings());
  expect(cue()).toBeNull();
  expect(document.activeElement).not.toBe(field("Display Name"));
  await go("catalog");
  expect(cue()).not.toBeNull();
  await act(async () => account.props!.onSignIns());
  expect(cue()).toBeNull();
  expect(document.activeElement).not.toBe(field("Display Name"));
});

it("a refused return keeps the cue and never jumps to a field on a later trip", async () => {
  await mount();
  await report(["Display Name"]);
  await go("catalog");
  refuse = true;
  await act(async () => backButton()!.click());
  // The route didn't change: the cue stays, with no second announcement.
  expect(cue()).not.toBeNull();
  expect(status()).toBe("Your Display Name change isn't saved.");
  expect(document.activeElement).not.toBe(field("Display Name"));
  refuse = false;
  // The next shell navigation drops the intent, whatever path the collector then takes.
  await act(async () => account.props!.onSettings());
  expect(cue()).toBeNull();
  expect(document.activeElement).not.toBe(field("Display Name"));
});

it("an entry that doesn't land on Settings drops the intent", async () => {
  await mount();
  await report(["Display Name"]);
  await go("catalog");
  refuse = true;
  await act(async () => backButton()!.click());
  refuse = false;
  await go("decks");
  expect(cue()).not.toBeNull();
  await go("settings");
  expect(cue()).toBeNull();
  expect(document.activeElement).not.toBe(field("Display Name"));
});

it("browser Back or Forward after a refused return never jumps to a field", async () => {
  await mount();
  await report(["Display Name"]);
  await go("catalog");
  refuse = true;
  await act(async () => backButton()!.click());
  refuse = false;
  await act(async () => window.dispatchEvent(new PopStateEvent("popstate")));
  await go("settings");
  expect(cue()).toBeNull();
  expect(document.activeElement).not.toBe(field("Display Name"));
});

it("a return the guard agrees to goes ahead and focuses the field", async () => {
  await mount();
  await report(["Zip code"]);
  await go("catalog");
  refuse = true;
  await act(async () => backButton()!.click());
  expect(cue()).not.toBeNull();
  // The collector then agrees to leave: the same navigation lands.
  await go("settings");
  expect(cue()).toBeNull();
  expect(document.activeElement).toBe(field("Zip code"));
});

it("signing out (the page unmounting) takes the cue and its status with it", async () => {
  await mount();
  await report(["Handle"]);
  await go("catalog");
  expect(cue()).not.toBeNull();
  await act(async () => setSettingsMounted(false));
  expect(cue()).toBeNull();
  expect(status()).toBe("");
});

it("never touches the toast host", async () => {
  await mount();
  await report(["Display Name", "Zip code"]);
  await go("catalog");
  await act(async () => backButton()!.click());
  await go("catalog");
  await report([]);
  expect(toastCalls.show).not.toHaveBeenCalled();
  expect(toastCalls.update).not.toHaveBeenCalled();
  expect(toastCalls.dismiss).not.toHaveBeenCalled();
});

it("SettingsPage reports the Privacy and Open discovery lists merged in page order, and clears on unmount", async () => {
  function Page() {
    const [mounted, setMounted] = useState(true);
    setSettingsMounted = setMounted;
    return mounted ? h(SettingsPage, { email: null, active: true }) : null;
  }
  const seen: (readonly string[])[] = [];
  function Spy({ children }: { children: ReactNode }) {
    return children;
  }
  void Spy;
  const { SettingsUnsavedScope } = await import("../settings/settingsUnsaved");
  await act(async () =>
    root.render(
      h(SettingsUnsavedScope, { value: (fields) => seen.push(fields) }, h(Page))
    )
  );
  const privacy = sections.privacy as Reporter;
  const discovery = sections.discovery as Reporter;
  await act(async () => discovery.onUnsavedChange?.(["Zip code"]));
  await act(async () => privacy.onUnsavedChange?.(["Display Name", "Handle"]));
  expect(seen.at(-1)).toEqual(["Display Name", "Handle", "Zip code"]);
  await act(async () => setSettingsMounted(false));
  expect(seen.at(-1)).toEqual([]);
});
