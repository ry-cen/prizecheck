import { describe, expect, it } from "vitest";
import type { TreeLocation } from "../location_generated";
import {
  SORT_SETUPS as READY_MADE_SETUPS,
  type PokemonSortCard as SortCard,
} from "../games/pokemon/sorting/sortSetups";
import { indexLocations } from "./locationTree";
import {
  defaultChoices,
  parseRemembered as parseFor,
  planSort,
  SORT_ITEM_LIMIT,
  type PileChoice,
  type SortPlan,
  type SortSetup,
} from "./sortLocation";

const node = (
  id: string,
  name: string,
  {
    parent_id = null,
    kind = "storage_leaf",
    copies = "0",
  }: { parent_id?: string | null; kind?: string; copies?: string } = {}
): TreeLocation => ({
  id,
  name,
  parent_id,
  kind,
  version: 1,
  depth: 1,
  copy_count: copies,
  hidden: false,
  hidden_by: null,
  own_for_trade: false,
  for_trade: false,
  for_trade_by: null,
});
const UNSORTED = node("unsorted", "Unsorted", { copies: "9" });

const card = (
  editionId: string,
  copies: bigint,
  {
    setId = "sv1",
    setName = "Scarlet & Violet",
    deckNeed = 0,
    ownedOutside = 0,
    price = null,
    category = "Pokemon",
  }: {
    setId?: string;
    setName?: string;
    deckNeed?: number;
    ownedOutside?: number;
    price?: number | null;
    category?: "Pokemon" | "Trainer" | "Energy";
  } = {}
): SortCard => ({
  editionId,
  version: 3,
  copies,
  setName,
  imageUrl: `https://art.example/${editionId}.png`,
  facts: {
    set_id: setId,
    category,
    elemental_types: [],
    trainer_type: null,
  },
  standing: {
    owned_outside: ownedOutside,
    deck_need: deckNeed,
    price_cents: price,
  },
});

const setup = (name: string): SortSetup<SortCard> =>
  READY_MADE_SETUPS.find((entry) => entry.name === name)!;
const DECKS_SPARES_SETS = setup("Decks, Spares, Then Sets");
const PULL_OUT_VALUE = setup("Pull Out Value");

function plan(
  chosen: SortSetup<SortCard>,
  cards: SortCard[],
  nodes: TreeLocation[] = [UNSORTED],
  choices: PileChoice[] = defaultChoices(chosen)
) {
  return planSort(chosen, choices, cards, "unsorted", indexLocations(nodes));
}

/** Each item as "<edition> x<quantity> → <Location>", with new Locations named by their path. */
function moves(result: SortPlan, nodes: TreeLocation[] = [UNSORTED]) {
  const byKey = new Map(result.create.map((entry) => [entry.key, entry]));
  const named = (to: { id: string } | { key: string }): string => {
    if ("id" in to) return nodes.find((n) => n.id === to.id)!.name;
    const entry = byKey.get(to.key)!;
    return entry.parent
      ? `${named(entry.parent)} / ${entry.name}`
      : `${entry.name} (new)`;
  };
  return result.items.map(
    (item) => `${item.editionId} x${item.quantity} → ${named(item.to)}`
  );
}

describe("planSort", () => {
  it("splits one Edition across Decks, spares and its set, and creates each missing Location once", () => {
    const result = plan(DECKS_SPARES_SETS, [
      card("pikachu", 6n, { deckNeed: 1 }),
      card("eevee", 2n, { setId: "sv2", setName: "Paldea Evolved" }),
    ]);
    expect(moves(result)).toEqual([
      "pikachu x1 → Deck staging (new)",
      "pikachu x2 → Trade binder (new)",
      "pikachu x3 → Binder (new) / Scarlet & Violet",
      "eevee x2 → Binder (new) / Paldea Evolved",
    ]);
    expect(result.create.map((entry) => entry.name)).toEqual([
      "Deck staging",
      "Trade binder",
      "Binder",
      "Scarlet & Violet",
      "Paldea Evolved",
    ]);
    expect(result.moving).toBe(8n);
    expect(result.deckNeed).toBe(1n);
    expect(result.left).toBe(0n);
    expect(result.ready).toBe(true);
    expect(result.piles.map((pile) => [pile.copies, pile.sets])).toEqual([
      [1n, 0],
      [2n, 0],
      [5n, 2],
    ]);
    expect(result.piles[2].images).toEqual([
      "https://art.example/pikachu.png",
      "https://art.example/eevee.png",
    ]);
  });

  it("counts copies owned outside the source before keeping 4", () => {
    const result = plan(DECKS_SPARES_SETS, [
      card("pikachu", 3n, { ownedOutside: 2 }),
    ]);
    expect(moves(result)).toEqual([
      "pikachu x1 → Trade binder (new)",
      "pikachu x2 → Binder (new) / Scarlet & Violet",
    ]);
  });

  it("leaves an unticked Pile's cards in the source", () => {
    const choices = defaultChoices(DECKS_SPARES_SETS);
    choices[1] = { ...choices[1], picked: false };
    const result = plan(
      DECKS_SPARES_SETS,
      [card("pikachu", 6n, { deckNeed: 1 })],
      [UNSORTED],
      choices
    );
    expect(moves(result)).toEqual([
      "pikachu x1 → Deck staging (new)",
      "pikachu x3 → Binder (new) / Scarlet & Violet",
    ]);
    expect(result.piles[1]).toMatchObject({
      copies: 2n,
      state: { kind: "skipped" },
    });
    expect(result.create.map((entry) => entry.name)).not.toContain(
      "Trade binder"
    );
  });

  it("leaves a Pile whose Location is the source where it is", () => {
    const choices = defaultChoices(PULL_OUT_VALUE);
    choices[1] = { ...choices[1], target: { id: "unsorted" } };
    const result = plan(
      PULL_OUT_VALUE,
      [card("charizard", 1n, { price: 2500 }), card("caterpie", 4n)],
      [UNSORTED],
      choices
    );
    expect(moves(result)).toEqual(["charizard x1 → Valuable (new)"]);
    expect(result.piles[1]).toMatchObject({
      copies: 4n,
      state: { kind: "stays" },
    });
  });

  it("uses existing Locations by name, and a set Location already under the parent", () => {
    const nodes = [
      UNSORTED,
      node("bulk", "bulk BOX"),
      node("valuable", "Valuable"),
      node("binder", "Binder", { kind: "organization" }),
      node("sv1-leaf", "Scarlet & Violet", { parent_id: "binder" }),
    ];
    expect(
      moves(
        plan(
          PULL_OUT_VALUE,
          [card("charizard", 1n, { price: 500 }), card("caterpie", 4n)],
          nodes
        ),
        nodes
      )
    ).toEqual(["charizard x1 → Valuable", "caterpie x4 → bulk BOX"]);
    const sets = plan(
      DECKS_SPARES_SETS,
      [card("pikachu", 2n), card("eevee", 1n, { setName: "Paldea Evolved" })],
      nodes
    );
    expect(moves(sets, nodes)).toEqual([
      "pikachu x2 → Scarlet & Violet",
      "eevee x1 → Binder / Paldea Evolved",
    ]);
    expect(sets.create).toEqual([
      {
        key: expect.any(String),
        name: "Paldea Evolved",
        parent: { id: "binder" },
      },
    ]);
  });

  it("refuses a folder or a Deck as a Pile's Location, and a Location with cards as the sets' parent", () => {
    const nodes = [
      UNSORTED,
      node("valuable", "Valuable", { kind: "organization" }),
      node("bulk", "Bulk box", { kind: "deck" }),
      node("binder", "Binder", { copies: "3" }),
    ];
    const value = plan(
      PULL_OUT_VALUE,
      [card("charizard", 1n, { price: 900 }), card("caterpie", 1n)],
      nodes
    );
    expect(value.piles.map((pile) => pile.state)).toEqual([
      { kind: "invalid", problem: "folder" },
      { kind: "invalid", problem: "deck" },
    ]);
    expect(value.ready).toBe(false);
    const sets = plan(DECKS_SPARES_SETS, [card("pikachu", 1n)], nodes);
    expect(sets.piles[2].state).toEqual({
      kind: "invalid",
      problem: "stocked",
    });
    expect(sets.ready).toBe(false);
  });

  it("doesn't block the sort on a problem in a Pile with no cards", () => {
    const nodes = [UNSORTED, node("valuable", "Valuable", { kind: "deck" })];
    const result = plan(PULL_OUT_VALUE, [card("caterpie", 2n)], nodes);
    expect(result.ready).toBe(true);
    expect(moves(result, nodes)).toEqual(["caterpie x2 → Bulk box (new)"]);
  });

  it("refuses a sets' parent that another Pile sends cards to", () => {
    const choices = defaultChoices(DECKS_SPARES_SETS);
    choices[1] = { ...choices[1], target: { name: "binder" } };
    const result = plan(
      DECKS_SPARES_SETS,
      [card("pikachu", 6n)],
      [UNSORTED],
      choices
    );
    expect(result.piles[2].state).toEqual({
      kind: "invalid",
      problem: "taken",
    });
  });

  it("counts only the copies a Deck need Pile routes when another Pile shares its Location", () => {
    const choices = defaultChoices(DECKS_SPARES_SETS);
    choices[1] = { ...choices[1], target: { name: "Deck staging" } };
    const result = plan(
      DECKS_SPARES_SETS,
      [card("pikachu", 6n, { deckNeed: 1 })],
      [UNSORTED],
      choices
    );
    expect(moves(result)).toEqual([
      "pikachu x3 → Deck staging (new)",
      "pikachu x3 → Binder (new) / Scarlet & Violet",
    ]);
    expect(result.deckNeed).toBe(1n);
  });

  it("leaves the copies whose set Location is the source where they are", () => {
    const nodes = [
      UNSORTED,
      node("binder", "Binder", { kind: "organization" }),
      node("sv1-leaf", "Scarlet & Violet", {
        parent_id: "binder",
        copies: "3",
      }),
    ];
    const result = planSort(
      DECKS_SPARES_SETS,
      defaultChoices(DECKS_SPARES_SETS),
      [card("pikachu", 2n), card("eevee", 1n, { setName: "Paldea Evolved" })],
      "sv1-leaf",
      indexLocations(nodes)
    );
    expect(moves(result, nodes)).toEqual([
      "eevee x1 → Binder / Paldea Evolved",
    ]);
    expect(result.moving).toBe(1n);
  });

  it("refuses a folder chosen from the menu as a Pile's Location", () => {
    const nodes = [UNSORTED, node("vault", "Vault", { kind: "organization" })];
    const choices = defaultChoices(PULL_OUT_VALUE);
    choices[0] = { ...choices[0], target: { id: "vault" } };
    const result = plan(
      PULL_OUT_VALUE,
      [card("charizard", 1n, { price: 900 })],
      nodes,
      choices
    );
    expect(result.piles[0].state).toEqual({
      kind: "invalid",
      problem: "folder",
    });
    expect(result.ready).toBe(false);
    expect(result.items).toEqual([]);
  });

  it("sends the first 300 pairs in one sort and leaves the rest for the next", () => {
    const cards = Array.from({ length: SORT_ITEM_LIMIT + 2 }, (_, at) =>
      card(`e${String(at).padStart(3, "0")}`, 2n, {
        setId: `set${at}`,
        setName: `Set ${at}`,
      })
    );
    const result = plan(setup("By Set"), cards);
    expect(result.items).toHaveLength(SORT_ITEM_LIMIT);
    expect(result.items.at(-1)!.editionId).toBe("e299");
    expect(result.moving).toBe(2n * BigInt(SORT_ITEM_LIMIT));
    expect(result.left).toBe(4n);
    // Binder and one Location per set that moves now: not the two sets left for later.
    expect(result.create).toHaveLength(SORT_ITEM_LIMIT + 1);
    expect(result.create.map((entry) => entry.name)).not.toContain("Set 300");
  });
});

const parseRemembered = (raw: unknown) => parseFor(raw, READY_MADE_SETUPS);

describe("parseRemembered", () => {
  it("reads back a remembered setup and refuses one that no longer fits", () => {
    const remembered = {
      setup: "Pull Out Value",
      choices: [
        { picked: true, target: { id: "valuable" } },
        { picked: false, target: { name: "Bulk box" } },
      ],
    };
    expect(parseRemembered(JSON.parse(JSON.stringify(remembered)))).toEqual(
      remembered
    );
    expect(
      parseRemembered({ ...remembered, choices: remembered.choices.slice(1) })
    ).toBeNull();
    expect(parseRemembered({ ...remembered, setup: "Mine" })).toBeNull();
    expect(parseRemembered("Pull Out Value")).toBeNull();
  });

  it("reads a setup remembered under its earlier sentence-case name", () => {
    const choices = [
      { picked: true, target: { id: "valuable" } },
      { picked: false, target: { name: "Bulk box" } },
    ];
    expect(parseRemembered({ setup: "Pull out value", choices })).toEqual({
      setup: "Pull Out Value",
      choices,
    });
  });
});
