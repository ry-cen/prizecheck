import { describe, expect, it } from "vitest";
import {
  parseSortingSetup,
  READY_MADE_SETUPS,
  routeCopies,
  type CardFacts,
  type CopyStanding,
  type SortingSetup,
} from "./setup";

const readyMade = (name: string) => {
  const found = READY_MADE_SETUPS.find((s) => s.name === name);
  if (!found) throw new Error(`no ready-made setup ${name}`);
  return found;
};

const fireMon: CardFacts = {
  set_id: "sv1",
  category: "Pokemon",
  elemental_types: ["Fire"],
  trainer_type: null,
};
const itemCard: CardFacts = {
  set_id: "sv2",
  category: "Trainer",
  elemental_types: [],
  trainer_type: "item",
};
const energyCard: CardFacts = {
  set_id: "sv2",
  category: "Energy",
  elemental_types: ["Water"],
  trainer_type: null,
};
const unknownCard: CardFacts = {
  set_id: "sv2",
  category: null,
  elemental_types: [],
  trainer_type: null,
};
const none: CopyStanding = {
  owned_outside: 0,
  deck_need: 0,
  price_cents: null,
};

const typeThenSet: SortingSetup = {
  piles: [
    {
      mark: "A",
      condition: { kind: "category", category: "Pokemon" },
      location_id: "loc-a",
    },
    {
      mark: "B",
      condition: { kind: "set", set_ids: ["sv1"] },
      location_id: "loc-b",
    },
    { mark: "C", condition: { kind: "other" }, location_id: "loc-c" },
  ],
};
const spares: SortingSetup = {
  piles: [
    {
      mark: "A",
      condition: { kind: "beyond", keep: 4 },
      location_id: "trade",
    },
    { mark: "B", condition: { kind: "other" }, location_id: "keep" },
  ],
};
const deckFirst: SortingSetup = {
  piles: [
    { mark: "A", condition: { kind: "deck_need" }, location_id: "staging" },
    { mark: "B", condition: { kind: "other" }, location_id: "rest" },
  ],
};
const narrowTypes: SortingSetup = {
  piles: [
    {
      mark: "A",
      condition: {
        kind: "category",
        category: "Pokemon",
        elemental_type: "Water",
      },
      location_id: "water",
    },
    {
      mark: "B",
      condition: {
        kind: "category",
        category: "Trainer",
        trainer_type: "supporter",
      },
      location_id: "supporters",
    },
    { mark: "C", condition: { kind: "other" }, location_id: "rest" },
  ],
};
const otherSetsBySet: SortingSetup = {
  piles: [
    {
      mark: "A",
      condition: { kind: "set", set_ids: ["sv2"] },
      location_id: "sv2-box",
    },
    {
      mark: "B",
      condition: { kind: "each_set", parent_id: "binder" },
      location_id: null,
    },
  ],
};

/** The copies per Pile mark, so each row reads as the stacks a collector would see. */
function byMark(
  setup: SortingSetup,
  card: CardFacts,
  standing: CopyStanding,
  from: number,
  copies: number
): Record<string, number> {
  return Object.fromEntries(
    routeCopies(setup, card, standing, from, copies).map((c) => [
      setup.piles[c.pile].mark,
      c.copies,
    ])
  );
}

describe("routeCopies", () => {
  it.each<{
    name: string;
    setup: SortingSetup;
    card: CardFacts;
    standing?: Partial<CopyStanding>;
    from?: number;
    copies: number;
    piles: Record<string, number>;
  }>([
    {
      name: "a copy meeting two Piles goes to the first",
      setup: typeThenSet,
      card: fireMon,
      copies: 3,
      piles: { A: 3 },
    },
    {
      name: "a copy meeting no condition goes to the last Pile",
      setup: typeThenSet,
      card: itemCard,
      copies: 2,
      piles: { C: 2 },
    },
    {
      name: "one Edition splits across Piles copy by copy",
      setup: readyMade("Decks, spares, then sets"),
      card: fireMon,
      standing: { deck_need: 2 },
      copies: 6,
      piles: { A: 2, B: 2, C: 2 },
    },
    {
      name: "beyond: the fifth copy is the first spare with none owned elsewhere",
      setup: spares,
      card: fireMon,
      copies: 5,
      piles: { A: 1, B: 4 },
    },
    {
      name: "beyond: copies owned outside the scope count first",
      setup: spares,
      card: fireMon,
      standing: { owned_outside: 3 },
      copies: 3,
      piles: { A: 2, B: 1 },
    },
    {
      name: "beyond: every copy is a spare once enough are owned outside",
      setup: spares,
      card: fireMon,
      standing: { owned_outside: 6 },
      copies: 2,
      piles: { A: 2 },
    },
    {
      name: "deck_need takes the first copies only",
      setup: deckFirst,
      card: fireMon,
      standing: { deck_need: 2 },
      copies: 3,
      piles: { A: 2, B: 1 },
    },
    {
      name: "deck_need of zero takes no copy",
      setup: deckFirst,
      card: fireMon,
      copies: 2,
      piles: { B: 2 },
    },
    {
      name: "a missing price never meets price_at_least",
      setup: readyMade("Pull out value"),
      card: fireMon,
      standing: { price_cents: null },
      copies: 2,
      piles: { B: 2 },
    },
    {
      name: "a missing price never meets a threshold of zero",
      setup: {
        piles: [
          {
            mark: "A",
            condition: { kind: "price_at_least", cents: 0 },
            location_id: "priced",
          },
          { mark: "B", condition: { kind: "other" }, location_id: "rest" },
        ],
      },
      card: fireMon,
      copies: 1,
      piles: { B: 1 },
    },
    {
      name: "a price at the threshold meets price_at_least",
      setup: readyMade("Pull out value"),
      card: fireMon,
      standing: { price_cents: 500 },
      copies: 1,
      piles: { A: 1 },
    },
    {
      name: "a price a cent under the threshold does not",
      setup: readyMade("Pull out value"),
      card: fireMon,
      standing: { price_cents: 499 },
      copies: 1,
      piles: { B: 1 },
    },
    {
      name: "each_set as the only Pile takes every copy",
      setup: readyMade("By set"),
      card: energyCard,
      copies: 4,
      piles: { A: 4 },
    },
    {
      name: "each_set as the last Pile takes what earlier Piles leave",
      setup: otherSetsBySet,
      card: fireMon,
      copies: 2,
      piles: { B: 2 },
    },
    {
      name: "a set Pile takes copies of its sets",
      setup: otherSetsBySet,
      card: energyCard,
      copies: 2,
      piles: { A: 2 },
    },
    {
      name: "from: copies already routed still use up the Deck need",
      setup: deckFirst,
      card: fireMon,
      standing: { deck_need: 2 },
      from: 1,
      copies: 3,
      piles: { A: 1, B: 2 },
    },
    {
      name: "from: the sixth copy onward routes past keep",
      setup: readyMade("Decks, spares, then sets"),
      card: fireMon,
      standing: { deck_need: 2 },
      from: 3,
      copies: 3,
      piles: { B: 2, C: 1 },
    },
    {
      name: "an elemental type Pile skips a Pokémon of another type",
      setup: narrowTypes,
      card: fireMon,
      copies: 1,
      piles: { C: 1 },
    },
    {
      name: "an elemental type Pile takes a Pokémon of its type",
      setup: narrowTypes,
      card: { ...fireMon, elemental_types: ["Fire", "Water"] },
      copies: 1,
      piles: { A: 1 },
    },
    {
      name: "an elemental type Pile for Pokémon skips an Energy of its type",
      setup: narrowTypes,
      card: energyCard,
      copies: 1,
      piles: { C: 1 },
    },
    {
      name: "a Trainer type Pile skips a Trainer of another type",
      setup: narrowTypes,
      card: itemCard,
      copies: 1,
      piles: { C: 1 },
    },
    {
      name: "a Trainer type Pile takes a Trainer of its type",
      setup: narrowTypes,
      card: { ...itemCard, trainer_type: "supporter" },
      copies: 1,
      piles: { B: 1 },
    },
    {
      name: "By card type: Trainers",
      setup: readyMade("By card type"),
      card: itemCard,
      copies: 1,
      piles: { B: 1 },
    },
    {
      name: "By card type: Energy falls to the last Pile",
      setup: readyMade("By card type"),
      card: energyCard,
      copies: 1,
      piles: { C: 1 },
    },
    {
      name: "a card of unknown category meets no category Pile",
      setup: readyMade("By card type"),
      card: unknownCard,
      copies: 1,
      piles: { C: 1 },
    },
    {
      name: "no copies route nowhere",
      setup: typeThenSet,
      card: fireMon,
      from: 2,
      copies: 0,
      piles: {},
    },
  ])("$name", ({ setup, card, standing, from = 0, copies, piles }) => {
    expect(byMark(setup, card, { ...none, ...standing }, from, copies)).toEqual(
      piles
    );
  });

  it("answers Pile indexes in Pile order", () => {
    expect(
      routeCopies(
        readyMade("Decks, spares, then sets"),
        fireMon,
        { ...none, deck_need: 1 },
        0,
        6
      )
    ).toEqual([
      { pile: 0, copies: 1 },
      { pile: 1, copies: 2 },
      { pile: 2, copies: 3 },
    ]);
  });
});

describe("READY_MADE_SETUPS", () => {
  it("offers the four setups the spec names, with their Locations", () => {
    expect(
      READY_MADE_SETUPS.map((s) => [
        s.name,
        s.piles.map((p) => p.location_name),
      ])
    ).toEqual([
      ["By set", ["Binder"]],
      ["Decks, spares, then sets", ["Deck staging", "Trade binder", "Binder"]],
      ["Pull out value", ["Valuable", "Bulk box"]],
      ["By card type", ["Pokémon", "Trainers", "Energy"]],
    ]);
  });

  it.each(READY_MADE_SETUPS.map((s) => [s.name, s] as const))(
    "%s parses as a Sorting Setup",
    (_, setup) => {
      expect(parseSortingSetup(setup)).toEqual({
        piles: setup.piles.map(({ location_name: _, ...pile }) => pile),
      });
    }
  );
});

const pile = (
  mark: string,
  condition: object,
  location_id: unknown = null
) => ({
  mark,
  condition,
  location_id,
});
const other = (mark: string) => pile(mark, { kind: "other" });
const eachSet = (mark: string) =>
  pile(mark, { kind: "each_set", parent_id: null });
const deckNeed = (mark: string) => pile(mark, { kind: "deck_need" });

describe("parseSortingSetup", () => {
  it("keeps a setup with 8 Piles", () => {
    const raw = {
      piles: [
        pile("A", { kind: "set", set_ids: ["sv1", "sv2"] }, "loc-1"),
        pile("B", {
          kind: "category",
          category: "Energy",
          elemental_type: "Fire",
        }),
        pile("C", {
          kind: "category",
          category: "Trainer",
          trainer_type: "tool",
        }),
        deckNeed("D"),
        pile("E", { kind: "beyond", keep: 0 }),
        pile("F", { kind: "price_at_least", cents: 2500 }),
        pile("H", { kind: "category", category: "Pokemon" }),
        pile("G", { kind: "each_set", parent_id: "binder" }),
      ],
    };
    expect(parseSortingSetup(raw)).toEqual(raw);
  });

  it("drops fields it does not know", () => {
    expect(
      parseSortingSetup({
        name: "mine",
        piles: [{ ...other("A"), colour: "red" }],
      })
    ).toEqual({ piles: [other("A")] });
  });

  it.each<[string, unknown]>([
    ["no final catch-all Pile", { piles: [deckNeed("A")] }],
    ["a set Pile last", { piles: [other("A"), deckNeed("B")] }],
    ["two catch-all Piles", { piles: [other("A"), other("B")] }],
    ["each_set before other", { piles: [eachSet("A"), other("B")] }],
    ["other before each_set", { piles: [other("A"), eachSet("B")] }],
    [
      "more than 8 Piles",
      {
        piles: [
          ...["A", "B", "C", "D", "E", "F", "G", "H"].map(deckNeed),
          other("A"),
        ],
      },
    ],
    ["no Piles", { piles: [] }],
    ["piles that are not a list", { piles: { 0: other("A") } }],
    ["not an object", "piles"],
    ["null", null],
    ["a repeated mark", { piles: [deckNeed("A"), other("A")] }],
    ["a mark past H", { piles: [other("I")] }],
    [
      "an unknown condition",
      { piles: [pile("A", { kind: "rarity" }), other("B")] },
    ],
    [
      "a negative keep",
      { piles: [pile("A", { kind: "beyond", keep: -1 }), other("B")] },
    ],
    [
      "a fractional keep",
      { piles: [pile("A", { kind: "beyond", keep: 1.5 }), other("B")] },
    ],
    [
      "a keep given as text",
      { piles: [pile("A", { kind: "beyond", keep: "4" }), other("B")] },
    ],
    [
      "a missing price threshold",
      { piles: [pile("A", { kind: "price_at_least" }), other("B")] },
    ],
    [
      "a set Pile with no sets",
      { piles: [pile("A", { kind: "set", set_ids: [] }), other("B")] },
    ],
    [
      "a set id that is not text",
      { piles: [pile("A", { kind: "set", set_ids: [7] }), other("B")] },
    ],
    [
      "an unknown category",
      {
        piles: [pile("A", { kind: "category", category: "Item" }), other("B")],
      },
    ],
    [
      "a Trainer Pile narrowed by elemental type",
      {
        piles: [
          pile("A", {
            kind: "category",
            category: "Trainer",
            elemental_type: "Fire",
          }),
          other("B"),
        ],
      },
    ],
    [
      "a Pokémon Pile narrowed by Trainer type",
      {
        piles: [
          pile("A", {
            kind: "category",
            category: "Pokemon",
            trainer_type: "item",
          }),
          other("B"),
        ],
      },
    ],
    [
      "an unknown elemental type",
      {
        piles: [
          pile("A", {
            kind: "category",
            category: "Energy",
            elemental_type: "Steel",
          }),
          other("B"),
        ],
      },
    ],
    [
      "a Location id that is not text",
      { piles: [pile("A", { kind: "other" }, 12)] },
    ],
    [
      "a set Pile with its own Location",
      { piles: [pile("A", { kind: "each_set", parent_id: null }, "loc")] },
    ],
    [
      "each_set with no parent field",
      { piles: [pile("A", { kind: "each_set" })] },
    ],
  ])("rejects %s", (_, raw) => {
    expect(parseSortingSetup(raw)).toBeNull();
  });
});

// Shapes the compiler refuses, checked by `npm run check`.
const need = {
  mark: "A",
  condition: { kind: "deck_need" },
  location_id: null,
} as const;
const last = {
  mark: "H",
  condition: { kind: "other" },
  location_id: null,
} as const;
const fits: SortingSetup = {
  piles: [need, need, need, need, need, need, need, last],
};
// prettier-ignore
const refused: SortingSetup[] = [
  // @ts-expect-error: the catch-all Pile must be last.
  { piles: [last, need] },
  // @ts-expect-error: a setup needs a final catch-all Pile.
  { piles: [need] },
  // @ts-expect-error: no more than 8 Piles.
  { piles: [need, need, need, need, need, need, need, need, last] },
  // @ts-expect-error: two catch-all Piles.
  { piles: [last, last] },
  // @ts-expect-error: a set Pile picks a Location per set, never one Location.
  { piles: [{ mark: "A", condition: { kind: "each_set", parent_id: null }, location_id: "loc" }] },
  // @ts-expect-error: a Trainer Pile can't narrow by elemental type.
  { piles: [{ mark: "A", condition: { kind: "category", category: "Trainer", elemental_type: "Fire" }, location_id: null }, last] },
];
void [fits, refused];
