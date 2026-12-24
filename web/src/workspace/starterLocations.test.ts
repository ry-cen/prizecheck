import { describe, expect, it } from "vitest";
import type { BatchLocation, TreeLocation } from "../location_generated";
import { STARTER_SETS } from "../games/pokemon/workspace/starterSets";
import { STARTER_SETS as RIFTBOUND_SETS } from "../games/riftbound/starterSets";
import { indexLocations } from "./locationTree";
import {
  draftsFor,
  reviewStarter,
  starterNotice,
  type StarterDraft,
} from "./starterLocations";

const node = (
  id: string,
  name: string,
  {
    parent_id = null,
    kind = "storage_leaf",
    for_trade = false,
  }: { parent_id?: string | null; kind?: string; for_trade?: boolean } = {}
): TreeLocation => ({
  id,
  name,
  parent_id,
  kind,
  version: 1,
  depth: 1,
  copy_count: "0",
  hidden: false,
  hidden_by: null,
  own_for_trade: for_trade,
  for_trade,
  for_trade_by: null,
});
const unsorted = node("unsorted", "Unsorted");
const binderAndBulk = () => draftsFor(STARTER_SETS[0]);
const simple = () => draftsFor(STARTER_SETS[1]);
const kinds = (drafts: StarterDraft[], nodes: TreeLocation[]) =>
  reviewStarter(drafts, indexLocations(nodes)).rows.map((row) => row.kind);

describe("STARTER_SETS", () => {
  it("names the spec's two sets, each with Trade binder For trade", () => {
    expect(
      STARTER_SETS.map((set) => [
        set.label,
        set.locations.map((l) => l.name + (l.forTrade ? " (For trade)" : "")),
      ])
    ).toEqual([
      [
        "Binder and Bulk",
        [
          "Binder",
          "Bulk box",
          "Trade binder (For trade)",
          "Deck staging",
          "Valuable",
        ],
      ],
      ["Simple", ["Keep", "Trade binder (For trade)", "Bulk box"]],
    ]);
  });

  it("gives Riftbound its own two sets, with nothing For trade", () => {
    expect(
      RIFTBOUND_SETS.map((set) => [set.label, set.locations.map((l) => l.name)])
    ).toEqual([
      ["Binder and Bulk", ["Binder", "Bulk box", "Runes", "Deck staging"]],
      ["Simple", ["Keep", "Bulk box"]],
    ]);
    const drafts = RIFTBOUND_SETS.flatMap(draftsFor);
    expect(drafts.some((draft) => draft.forTrade)).toBe(false);
  });

  it("names each Location of a set once, for its row and its batch entry", () => {
    for (const set of [...STARTER_SETS, ...RIFTBOUND_SETS]) {
      const keys = set.locations.map((location) => location.key);
      expect(new Set(keys).size).toBe(keys.length);
    }
  });
});

describe("reviewStarter", () => {
  it("creates every ticked row at the top level, trimmed, with For trade on the Trade binder", () => {
    const drafts = binderAndBulk();
    drafts[0] = { ...drafts[0], name: "  Main binder " };
    expect(reviewStarter(drafts, indexLocations([unsorted])).batch).toEqual([
      { key: "binder", name: "Main binder", for_trade: false },
      { key: "bulk-box", name: "Bulk box", for_trade: false },
      { key: "trade-binder", name: "Trade binder", for_trade: true },
      { key: "deck-staging", name: "Deck staging", for_trade: false },
      { key: "valuable", name: "Valuable", for_trade: false },
    ]);
  });

  it("reviews Riftbound's set against its own Locations and Decks", () => {
    const drafts = draftsFor(RIFTBOUND_SETS[0]);
    const tree = [unsorted, node("bulk", "BULK BOX")];
    const review = reviewStarter(drafts, indexLocations(tree));
    expect(review.rows).toEqual([
      { kind: "new" },
      { kind: "exists", notForTrade: false },
      { kind: "new" },
      { kind: "new" },
    ]);
    expect(review.batch).toEqual([
      { key: "binder", name: "Binder", for_trade: false },
      { key: "bulk-box", name: "Bulk box", for_trade: false },
      { key: "runes", name: "Runes", for_trade: false },
      { key: "deck-staging", name: "Deck staging", for_trade: false },
    ]);
    const deck = [...tree, node("deck", "runes", { kind: "deck" })];
    expect(kinds(drafts, deck)).toEqual(["new", "exists", "invalid", "new"]);
  });

  it("leaves unticked rows out of the batch", () => {
    const drafts = simple().map((draft) =>
      draft.key === "keep" ? { ...draft, picked: false } : draft
    );
    const review = reviewStarter(drafts, indexLocations([unsorted]));
    expect(review.rows.map((row) => row.kind)).toEqual([
      "skipped",
      "new",
      "new",
    ]);
    expect(review.batch?.map((entry) => entry.key)).toEqual([
      "trade-binder",
      "bulk-box",
    ]);
  });

  it("sends nothing while no row is ticked", () => {
    const drafts = simple().map((draft) => ({ ...draft, picked: false }));
    expect(reviewStarter(drafts, indexLocations([unsorted])).batch).toBeNull();
  });

  it("uses a top-level Location with the same name, ignoring case, and says when a reused Trade binder isn't For trade", () => {
    const tree = [
      unsorted,
      node("keep", "KEEP"),
      node("trade", "trade binder"),
    ];
    const review = reviewStarter(simple(), indexLocations(tree));
    expect(review.rows).toEqual([
      { kind: "exists", notForTrade: false },
      { kind: "exists", notForTrade: true },
      { kind: "new" },
    ]);
    expect(review.batch).toHaveLength(3);
  });

  it("does not flag a reused Trade binder that is For trade", () => {
    const tree = [unsorted, node("trade", "Trade binder", { for_trade: true })];
    expect(reviewStarter(simple(), indexLocations(tree)).rows[1]).toEqual({
      kind: "exists",
      notForTrade: false,
    });
  });

  it("matches only the top level: a Location of that name inside another is not reused", () => {
    const tree = [
      unsorted,
      node("shelf", "Shelf", { kind: "organization" }),
      node("inner", "Keep", { parent_id: "shelf" }),
    ];
    expect(kinds(simple(), tree)).toEqual(["new", "new", "new"]);
  });

  it("refuses a Deck's name, an empty or overlong name, and two rows with one name", () => {
    const drafts = binderAndBulk();
    drafts[0] = { ...drafts[0], name: "Charizard" };
    drafts[1] = { ...drafts[1], name: "   " };
    drafts[3] = { ...drafts[3], name: "x".repeat(121) };
    drafts[4] = { ...drafts[4], name: "TRADE BINDER" };
    const tree = [unsorted, node("deck", "charizard", { kind: "deck" })];
    const review = reviewStarter(drafts, indexLocations(tree));
    expect(review.rows).toEqual([
      { kind: "invalid", reason: "deck" },
      { kind: "invalid", reason: "name" },
      { kind: "invalid", reason: "duplicate" },
      { kind: "invalid", reason: "name" },
      { kind: "invalid", reason: "duplicate" },
    ]);
    expect(review.batch).toBeNull();
  });

  it("matches names as the server's casefold does, so ß and ss are one name", () => {
    const drafts = simple();
    drafts[0] = { ...drafts[0], name: "Straße" };
    drafts[1] = { ...drafts[1], name: "STRAẞE" };
    drafts[2] = { ...drafts[2], name: "STRASSE" };
    expect(reviewStarter(drafts, indexLocations([unsorted])).rows).toEqual([
      { kind: "invalid", reason: "duplicate" },
      { kind: "invalid", reason: "duplicate" },
      { kind: "invalid", reason: "duplicate" },
    ]);
    const tree = [unsorted, node("street", "strasse")];
    drafts[1] = { ...drafts[1], picked: false };
    drafts[2] = { ...drafts[2], picked: false };
    expect(reviewStarter(drafts, indexLocations(tree)).rows[0]).toEqual({
      kind: "exists",
      notForTrade: false,
    });
  });

  it("counts a name's length in characters as the server does, so 120 emoji fit", () => {
    const drafts = simple();
    drafts[0] = { ...drafts[0], name: "\u{1F0CF}".repeat(120) };
    drafts[1] = { ...drafts[1], name: "\u{1F0CF}".repeat(121) };
    expect(kinds(drafts, [unsorted])).toEqual(["new", "invalid", "new"]);
  });

  it("keeps a dotless ı apart from i, as the server's casefold does", () => {
    const drafts = simple();
    drafts[0] = { ...drafts[0], name: "Kıt" };
    drafts[1] = { ...drafts[1], name: "Kit" };
    expect(kinds(drafts, [unsorted, node("kit", "KIT")])).toEqual([
      "new",
      "exists",
      "new",
    ]);
  });

  it("lets an unticked row share a name with a ticked one", () => {
    const drafts = simple();
    drafts[0] = { ...drafts[0], name: "Bulk box", picked: false };
    expect(kinds(drafts, [unsorted])).toEqual(["skipped", "new", "new"]);
  });
});

describe("starterNotice", () => {
  const entry = (existed: boolean) => ({ existed }) as BatchLocation;
  it("counts the Locations created and the ones that already existed", () => {
    expect(starterNotice([entry(false)])).toBe("Created 1 Location.");
    expect(starterNotice([entry(false), entry(false)])).toBe(
      "Created 2 Locations."
    );
    expect(starterNotice([entry(false), entry(true)])).toBe(
      "Created 1 Location. 1 Location already existed."
    );
    expect(starterNotice([entry(true), entry(true)])).toBe(
      "These Locations already exist."
    );
    expect(starterNotice([entry(true)])).toBe("This Location already exists.");
  });
});
