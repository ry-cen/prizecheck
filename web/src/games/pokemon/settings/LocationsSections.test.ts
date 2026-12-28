// @vitest-environment jsdom
// The Hidden from Friends and For Trade lists on a page mounted hidden before its first visit, as Settings is (#1102).
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TreeLocation } from "../../../location_generated";
import {
  getDiscovery,
  type DiscoverySettings,
} from "../../../social_generated";
import { getLocationTree } from "../location_generated";
import { ForTradeLocationsSection } from "./ForTradeLocationsSection";
import { HiddenLocationsSection } from "./HiddenLocationsSection";

vi.mock("../location_generated", async (original) => ({
  ...(await original<typeof import("../location_generated")>()),
  getLocationTree: vi.fn(),
}));
vi.mock("../../../social_generated", async (original) => ({
  ...(await original<typeof import("../../../social_generated")>()),
  getDiscovery: vi.fn(),
}));

type Tree = Awaited<ReturnType<typeof getLocationTree>>;
const tree = (change?: Partial<TreeLocation>): Tree => ({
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
      own_for_trade: false,
      for_trade: false,
      for_trade_by: null,
      ...change,
    },
  ],
});
const discovery = (beyond: boolean): DiscoverySettings => ({
  status: beyond ? "on" : "off",
  zip: null,
  radius_mi: 25,
  zip_changes_left: 3,
  visible_beyond_friends: beyond,
});
const FRIENDS = "Friends can trade for the cards in these Locations";
const BEYOND =
  "Friends, and collectors near you or in your conversations, can trade";

let host: HTMLElement;
let root: Root;
type Read<T> = {
  resolve: (answer: T) => void;
  reject: (cause: Error) => void;
};
/** Every read of each kind, in the order they were sent. */
let trees: Read<Tree>[];
let discoveries: Read<DiscoverySettings>[];

type Section = typeof HiddenLocationsSection;
const show = (section: Section, active: boolean) =>
  act(async () => root.render(createElement(section, { active })));
const settle = (change: () => void) => act(async () => change());
const names = () =>
  [...host.querySelectorAll("li")].map((row) => row.textContent);

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  trees = [];
  discoveries = [];
  const hold = <T>(reads: Read<T>[]) =>
    new Promise<T>((resolve, reject) => reads.push({ resolve, reject }));
  vi.mocked(getLocationTree).mockImplementation(() => hold(trees));
  vi.mocked(getDiscovery).mockImplementation(() => hold(discoveries));
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

describe.each([
  {
    name: "Hidden from Friends",
    section: HiddenLocationsSection,
    listed: tree({ hidden: true }),
    empty: "Friends can see every Location.",
  },
  {
    name: "For Trade",
    section: ForTradeLocationsSection,
    listed: tree({ own_for_trade: true, for_trade: true }),
    empty: "Nothing is offered for trade.",
  },
])("$name", ({ section, listed, empty }) => {
  it("lists a Location changed after the hidden mount, the first time it is shown", async () => {
    await show(section, false);
    await settle(() => trees[0].resolve(tree()));
    await show(section, true);
    expect(trees).toHaveLength(2);
    // Quietly: what it had stays up until the answer arrives.
    expect(host.textContent).toContain(empty);
    expect(host.textContent).not.toContain("Loading");
    await settle(() => trees[1].resolve(listed));
    expect(names()).toEqual(["Binder"]);
  });

  it("ignores the hidden mount's answer when it arrives after the newer one", async () => {
    await show(section, false);
    await show(section, true);
    expect(trees).toHaveLength(2);
    await settle(() => trees[1].resolve(listed));
    await settle(() => trees[0].resolve(tree()));
    expect(names()).toEqual(["Binder"]);
  });

  it("recovers from a failed hidden read on the first show, and keeps its list when a later read fails", async () => {
    await show(section, false);
    await settle(() => trees[0].reject(new Error("offline")));
    expect(host.querySelector('[role="alert"]')).not.toBeNull();
    await show(section, true);
    await settle(() => trees[1].resolve(listed));
    expect(names()).toEqual(["Binder"]);
    await show(section, false);
    await show(section, true);
    await settle(() => trees[2].reject(new Error("offline")));
    expect(names()).toEqual(["Binder"]);
    expect(host.querySelector('[role="alert"]')).toBeNull();
  });

  it("reads once when mounted already shown, and again on each return", async () => {
    await show(section, true);
    await settle(() => trees[0].resolve(tree()));
    expect(trees).toHaveLength(1);
    await show(section, false);
    expect(trees).toHaveLength(1);
    await show(section, true);
    expect(trees).toHaveLength(2);
  });
});

describe("who For Trade says can trade", () => {
  const listed = tree({ own_for_trade: true, for_trade: true });
  /** The section after its hidden mount, listing Binder, once the discovery read has answered as `settled` says. */
  async function mountHidden(settled: () => void) {
    await show(ForTradeLocationsSection, false);
    await settle(() => trees[0].resolve(listed));
    await settle(settled);
  }

  it("names collectors near you the first time it is shown, when Open Discovery came on after the hidden mount", async () => {
    await mountHidden(() => discoveries[0].resolve(discovery(false)));
    expect(host.textContent).toContain(FRIENDS);
    await show(ForTradeLocationsSection, true);
    expect(discoveries).toHaveLength(2);
    await settle(() => discoveries[1].resolve(discovery(true)));
    expect(host.textContent).toContain(BEYOND);
  });

  it("keeps the last known wording when the first show's read fails", async () => {
    await mountHidden(() => discoveries[0].resolve(discovery(true)));
    await show(ForTradeLocationsSection, true);
    await settle(() => discoveries[1].reject(new Error("offline")));
    expect(host.textContent).toContain(BEYOND);
  });

  it("recovers on the first show from a failed hidden read", async () => {
    await mountHidden(() => discoveries[0].reject(new Error("offline")));
    expect(host.textContent).toContain(FRIENDS);
    await show(ForTradeLocationsSection, true);
    await settle(() => discoveries[1].resolve(discovery(true)));
    expect(host.textContent).toContain(BEYOND);
  });
});
