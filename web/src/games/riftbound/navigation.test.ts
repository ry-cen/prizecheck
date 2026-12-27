// A Riftbound link from before #775 may carry the Catalog's old Browse / Add to a Location `mode`; it opens the same
// view without it, and any other hash is left alone.
import { expect, it } from "vitest";
import {
  parseView,
  signInsReturn,
  supportedView,
  viewHash,
  withoutMode,
} from "./navigation";

it.each(["add", "browse"])(
  "drops mode=%s and keeps the rest of the view",
  (mode) => {
    const old = `#riftbound:search=Jinx&page=2&edition=e-1&mode=${mode}&view=catalog`;
    const bare = withoutMode(old);
    expect(bare).toBe("#riftbound:search=Jinx&page=2&edition=e-1&view=catalog");
    expect(parseView(bare!)).toEqual(parseView(old));
  }
);

it.each([
  ["a Riftbound hash with no mode", "#riftbound:search=Jinx&page=2"],
  ["another game's hash", "#pokemon:mode=add"],
  ["another route's hash", "#/collection?mode=add"],
  ["no hash", ""],
])("leaves %s alone", (_, hash) => {
  expect(withoutMode(hash)).toBeNull();
});

it("keeps Legal in Standard in the address only while it is on", () => {
  const view = parseView("#riftbound:legal=1&view=catalog");
  expect(view.query.legal).toBe(true);
  expect(parseView(viewHash(view)).query).toEqual(view.query);
  const off = { ...view, query: { ...view.query, legal: false } };
  expect(viewHash(off)).not.toContain("legal");
});

it("keeps card type, domain and both cost ranges in the address", () => {
  const view = parseView("#riftbound:type=Unit&domain=Fury&view=catalog");
  for (const [energy, power] of [
    [
      { min: 2, max: 5 },
      { min: null, max: 0 },
    ],
    [
      { min: 0, max: null },
      { min: null, max: null },
    ],
  ]) {
    const query = { ...view.query, energy, power };
    expect(parseView(viewHash({ ...view, query })).query).toEqual({
      ...query,
      type: "Unit",
      domain: "Fury",
    });
  }
});

it.each([
  ["2-5", 2, 5],
  ["2-", 2, null],
  ["-5", null, 5],
  ["0-0", 0, 0],
  ["", null, null],
  ["-", null, null],
  ["5-2", null, null],
  ["3", null, null],
  ["a-b", null, null],
  ["1.5-3", null, null],
  ["2-100", null, null],
])("reads the cost range %j", (text, min, max) => {
  const { query } = parseView(`#riftbound:energy=${text}&power=${text}`);
  expect([query.energy, query.power]).toEqual([
    { min, max },
    { min, max },
  ]);
});

it("keeps a Deck List view in a Decks address, leaving it out until one is picked (#878)", () => {
  const view = parseView("#riftbound:section=decks&deck=d-1&deckTab=deck");
  expect(view.deckLayout).toBeUndefined();
  expect(viewHash(view)).not.toContain("layout=");
  for (const deckLayout of ["rows", "spread", "piles"] as const) {
    const hash = viewHash({ ...view, deckLayout });
    expect(hash).toContain(`layout=${deckLayout}`);
    expect(parseView(hash).deckLayout).toBe(deckLayout);
  }
  expect(
    parseView("#riftbound:section=decks&deck=d-1&layout=list").deckLayout
  ).toBeUndefined();
});

it("keeps the Settings section a link names in the address, and only on Settings (#944, #1093)", () => {
  for (const settings of ["decks", "privacy", "blocked", "sign-ins"]) {
    const at = parseView(`#riftbound:section=settings&settings=${settings}`);
    expect([at.section, at.settings]).toEqual(["settings", settings]);
    expect(parseView(viewHash(at))).toEqual(at);
  }
  const view = parseView("#riftbound:section=settings&settings=decks");
  const folded = viewHash({ ...view, settings: undefined });
  expect([parseView(folded).section, parseView(folded).settings]).toEqual([
    "settings",
    undefined,
  ]);
  expect(viewHash({ ...view, section: "decks" })).not.toContain("settings");
  expect(
    parseView("#riftbound:section=settings&settings=open-discovery").settings
  ).toBeUndefined();
});

it("shows the Catalog for a Settings address when the entry has no settings (#944)", () => {
  const view = parseView("#riftbound:section=settings&settings=decks");
  expect(supportedView(view, { settings: true })).toEqual(view);
  const { section, settings } = supportedView(view, { settings: false });
  expect([section, settings]).toEqual([undefined, undefined]);
});

it.each([
  ["?settings=sign-ins", ""],
  [
    "?settings=sign-ins&provider=discord&error=access_denied",
    "?provider=discord&error=access_denied",
  ],
])("opens Settings at Sign-Ins for the return address %s", (search, query) => {
  const url = new URL(signInsReturn(search)!, "http://localhost/riftbound");
  expect([url.pathname, url.search]).toEqual(["/riftbound", query]);
  const { section, settings, home } = parseView(url.hash);
  expect([section, settings, home]).toEqual(["settings", "sign-ins", false]);
});

it.each([
  "",
  "?provider=discord&error=access_denied",
  "?settings=",
  "?settings=decks",
  "?settings=Sign-Ins",
  "?settings=sign-ins&settings=decks",
])("leaves an address with the query %j alone", (search) => {
  expect(signInsReturn(search)).toBeNull();
});
