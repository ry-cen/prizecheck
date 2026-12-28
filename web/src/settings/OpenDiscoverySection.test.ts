// @vitest-environment jsdom
// Open Discovery in Settings beside what else shows it: the For Trade wording and Near You (#1113). Settings mounts
// hidden before its first visit, and Find Trades can turn Open Discovery on meanwhile.
import { act, createElement as h, Fragment } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getLocationTree } from "../games/pokemon/location_generated";
import { ForTradeLocationsSection } from "../games/pokemon/settings/ForTradeLocationsSection";
import { NearYou } from "../games/pokemon/trades/NearYou";
import {
  getDiscovery,
  getNearbyMatches,
  setDiscovery,
  SocialError,
  type DiscoverySettings,
  type NearbyMatches,
} from "../social_generated";
import { DISCOVERY_REMOVED } from "./discoveryMessages";
import { OpenDiscoverySection } from "./OpenDiscoverySection";

vi.mock("../games/pokemon/location_generated", async (original) => ({
  ...(await original<typeof import("../games/pokemon/location_generated")>()),
  getLocationTree: vi.fn(),
}));
vi.mock("../social_generated", async (original) => ({
  ...(await original<typeof import("../social_generated")>()),
  getDiscovery: vi.fn(),
  setDiscovery: vi.fn(),
  getNearbyMatches: vi.fn(),
}));

const FRIENDS = "Friends can trade for the cards in these Locations";
const BEYOND =
  "Friends, and collectors near you or in your conversations, can trade";
const settings = (
  status: DiscoverySettings["status"],
  change?: Partial<DiscoverySettings>
): DiscoverySettings => ({
  status,
  zip: "00010",
  radius_mi: 25,
  zip_changes_left: 3,
  visible_beyond_friends: status === "on",
  ...change,
});
const near = (status: "on" | "off"): NearbyMatches => ({
  status,
  radius_mi: 25,
  rows: [],
});

type Held<T> = { resolve: (answer: T) => void; reject: (e: Error) => void };
let host: HTMLElement;
let root: Root;
/** Every request of each kind, in the order they were sent. */
let reads: Held<DiscoverySettings>[];
let saves: Held<DiscoverySettings>[];
let nears: Held<NearbyMatches>[];
let dirty: boolean;

/** Settings' two sections and, on another page, Near You. */
const show = (page: "settings" | "find" | "other") =>
  act(async () =>
    root.render(
      h(
        Fragment,
        null,
        h(OpenDiscoverySection, {
          key: "d",
          active: page === "settings",
          onDirtyChange: (now) => (dirty = now),
        }),
        h(ForTradeLocationsSection, { key: "t", active: page === "settings" }),
        page === "find" &&
          h(NearYou, {
            key: "n",
            onNavigate: () => {},
            onDiscoveryChanged: () => {},
          })
      )
    )
  );
const settle = (change: () => void) => act(async () => change());
const answerReads = (answer: DiscoverySettings) =>
  settle(() => reads.forEach((read) => read.resolve(answer)));
const toggle = () =>
  host.querySelector<HTMLInputElement>('input[role="switch"]')!;
const zip = () =>
  host.querySelector<HTMLInputElement>('input[autocomplete="postal-code"]')!;
const typeZip = (value: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value"
    )!.set!.call(zip(), value);
    zip().dispatchEvent(new Event("input", { bubbles: true }));
  });
const press = (name: string) =>
  act(async () =>
    [...host.querySelectorAll("button")]
      .find((button) => button.textContent === name)!
      .click()
  );

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  reads = [];
  saves = [];
  nears = [];
  const hold = <T>(held: Held<T>[]) =>
    new Promise<T>((resolve, reject) => held.push({ resolve, reject }));
  vi.mocked(getDiscovery).mockImplementation(() => hold(reads));
  vi.mocked(setDiscovery).mockImplementation(() => hold(saves));
  vi.mocked(getNearbyMatches).mockImplementation(() => hold(nears));
  vi.mocked(getLocationTree).mockResolvedValue({
    owner_revision: 1,
    lent_copies: "0",
    borrowed_copies: "0",
    locations: [
      {
        id: "l1",
        name: "Binder",
        kind: "storage",
        parent_id: null,
        version: 1,
        depth: 0,
        copy_count: "1",
        hidden: false,
        hidden_by: null,
        own_for_trade: true,
        for_trade: true,
        for_trade_by: null,
      },
    ],
  });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

describe("Open Discovery turned on from Find Trades", () => {
  it("shows on the first time Settings is opened", async () => {
    await show("find");
    await answerReads(settings("off"));
    await settle(() => nears[0].resolve(near("off")));
    await press("Turn On");
    await settle(() => saves[0].resolve(settings("on")));
    await show("settings");
    await answerReads(settings("on"));
    expect(toggle().checked).toBe(true);
    expect(host.textContent).toContain(BEYOND);
  });

  it("shows on when the save finishes after Settings was opened and read", async () => {
    await show("find");
    await answerReads(settings("off"));
    await settle(() => nears[0].resolve(near("off")));
    await press("Turn On");
    await show("settings");
    await answerReads(settings("off"));
    expect(toggle().checked).toBe(false);
    await settle(() => saves[0].resolve(settings("on")));
    expect(toggle().checked).toBe(true);
    expect(host.textContent).toContain(BEYOND);
  });

  it("stays off everywhere when the save fails", async () => {
    await show("find");
    await answerReads(settings("off"));
    await settle(() => nears[0].resolve(near("off")));
    await press("Turn On");
    await settle(() => saves[0].reject(new Error("offline")));
    expect(host.textContent).toContain("The setting couldn't be saved.");
    await show("settings");
    await answerReads(settings("off"));
    expect(toggle().checked).toBe(false);
    expect(host.textContent).toContain(FRIENDS);
  });

  it("clears Settings' older line saying it is off", async () => {
    await show("settings");
    await answerReads(settings("on"));
    await settle(() => toggle().click());
    await settle(() => saves[0].resolve(settings("off")));
    expect(host.textContent).toContain("Open Discovery is off.");
    await show("find");
    await settle(() => nears[0].resolve(near("off")));
    await press("Turn On");
    await settle(() => saves[1].resolve(settings("on")));
    await show("settings");
    await answerReads(settings("on"));
    expect(toggle().checked).toBe(true);
    expect(host.textContent).not.toContain("Open Discovery is off.");
  });
});

describe("Open Discovery changed in Settings", () => {
  it.each([
    { from: "off", to: "on", before: FRIENDS, after: BEYOND },
    { from: "on", to: "off", before: BEYOND, after: FRIENDS },
  ] as const)(
    "turned $to, it changes who For Trade says can trade at once",
    async ({ from, to, before, after }) => {
      await show("settings");
      await answerReads(settings(from));
      expect(host.textContent).toContain(before);
      await settle(() => toggle().click());
      expect(host.textContent).toContain(before);
      await settle(() => saves[0].resolve(settings(to)));
      expect(toggle().checked).toBe(to === "on");
      expect(host.textContent).toContain(after);
      expect(host.textContent).toContain(`Open Discovery is ${to}.`);
    }
  );

  it("keeps naming collectors in your conversations when it is turned off and they can still reach you", async () => {
    await show("settings");
    await answerReads(settings("on"));
    await settle(() => toggle().click());
    await settle(() =>
      saves[0].resolve(settings("off", { visible_beyond_friends: true }))
    );
    expect(toggle().checked).toBe(false);
    expect(host.textContent).toContain(BEYOND);
  });

  it("changes neither when the save fails", async () => {
    await show("settings");
    await answerReads(settings("off"));
    await settle(() => toggle().click());
    await settle(() => saves[0].reject(new Error("offline")));
    expect(toggle().checked).toBe(false);
    expect(host.textContent).toContain(FRIENDS);
    expect(host.textContent).toContain("The setting couldn't be saved.");
  });

  it("is not undone by a read sent before the save", async () => {
    await show("other");
    await answerReads(settings("off"));
    await show("settings");
    await settle(() => toggle().click());
    await settle(() => saves[0].resolve(settings("on")));
    await answerReads(settings("off"));
    expect(toggle().checked).toBe(true);
    expect(host.textContent).toContain(BEYOND);
  });

  it("makes Near You read again when the save finishes after Find Trades was opened", async () => {
    await show("settings");
    await answerReads(settings("off"));
    await settle(() => toggle().click());
    await show("find");
    await settle(() => nears[0].resolve(near("off")));
    expect(host.textContent).toContain("Turn On");
    await settle(() => saves[0].resolve(settings("on")));
    expect(nears).toHaveLength(2);
    await settle(() => nears[1].resolve(near("on")));
    expect(host.textContent).not.toContain("Turn On");
  });
});

describe("reading again when Settings is shown", () => {
  it("keeps a half-typed zip code, and shows a new saved one otherwise", async () => {
    await show("settings");
    await answerReads(settings("off"));
    await typeZip("0001");
    await show("other");
    await show("settings");
    await answerReads(settings("on", { zip: "00011" }));
    expect(toggle().checked).toBe(true);
    expect(zip().value).toBe("0001");
    await typeZip("00011");
    await show("other");
    await show("settings");
    await answerReads(settings("on", { zip: "00012" }));
    expect(zip().value).toBe("00012");
  });

  it("keeps what it had, without Loading, until the answer arrives and when it fails", async () => {
    await show("other");
    await answerReads(settings("on"));
    await show("settings");
    expect(toggle().checked).toBe(true);
    await settle(() =>
      reads.forEach((read) => read.reject(new Error("offline")))
    );
    expect(toggle().checked).toBe(true);
    expect(host.querySelector('[role="alert"]')).toBeNull();
  });

  it("recovers from a failed hidden read", async () => {
    await show("other");
    await settle(() =>
      reads.forEach((read) => read.reject(new Error("offline")))
    );
    expect(toggle()).toBeNull();
    await show("settings");
    await answerReads(settings("on"));
    expect(toggle().checked).toBe(true);
  });

  it("drops a typed zip code once the account can't use Open Discovery, as the field is gone", async () => {
    const removed = settings("removed", { zip: null });
    await show("settings");
    await answerReads(settings("off", { zip: null }));
    await typeZip("00010");
    expect(dirty).toBe(true);
    await settle(() => toggle().click());
    await settle(() =>
      saves[0].reject(new SocialError(409, "DISCOVERY_UNAVAILABLE"))
    );
    await answerReads(removed);
    expect(host.textContent).toContain(DISCOVERY_REMOVED);
    expect(host.textContent).not.toContain("Unsaved changes");
    expect(dirty).toBe(false);
  });

  it("drops a half-typed zip code when the account was removed while Settings was hidden", async () => {
    await show("settings");
    await answerReads(settings("off"));
    await typeZip("0001");
    await show("other");
    await show("settings");
    await answerReads(settings("removed"));
    expect(zip()).toBeNull();
    expect(dirty).toBe(false);
  });
});
