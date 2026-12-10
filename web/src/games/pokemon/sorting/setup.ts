// Sorting Setups and the one routing rule that Sort Unsorted and the scanner share
// (docs/planning/scan-sorting/spec.md, "Shape of a Sorting Setup" and "Routing is one pure function in the web app").
import type {
  CardCategory,
  ElementalType,
  TrainerType,
} from "../collection_generated";

export const PILE_MARKS = ["A", "B", "C", "D", "E", "F", "G", "H"] as const;
export type PileMark = (typeof PILE_MARKS)[number];

export type PileCondition =
  | { kind: "set"; set_ids: string[] }
  | {
      kind: "category";
      category: CardCategory;
      elemental_type?: ElementalType;
      trainer_type?: TrainerType;
    }
  | { kind: "deck_need" }
  | { kind: "beyond"; keep: number }
  | { kind: "price_at_least"; cents: number }
  | { kind: "each_set"; parent_id: string | null } // always matches
  | { kind: "other" }; // always matches

export type Pile = {
  mark: PileMark;
  condition: PileCondition;
  /** null: the collector picks or creates the Location before confirm. Always null for each_set. */
  location_id: string | null;
};

/** 1 to 8 Piles; exactly one each_set or other, always last (checked by parseSortingSetup). */
export type SortingSetup = { piles: Pile[] };

export type CardFacts = {
  set_id: string;
  /** null when the card's category is unknown: it meets no category condition. */
  category: CardCategory | null;
  elemental_types: ElementalType[];
  trainer_type: TrainerType | null;
};

export type CopyStanding = {
  owned_outside: number;
  deck_need: number;
  price_cents: number | null;
};

/** `pile` is the Pile's index in the setup. */
export type PileCount = { pile: number; copies: number };

function meets(
  condition: PileCondition,
  card: CardFacts,
  standing: CopyStanding,
  copy: number
): boolean {
  switch (condition.kind) {
    case "set":
      return condition.set_ids.includes(card.set_id);
    case "category":
      return (
        card.category === condition.category &&
        (condition.elemental_type === undefined ||
          card.elemental_types.includes(condition.elemental_type)) &&
        (condition.trainer_type === undefined ||
          card.trainer_type === condition.trainer_type)
      );
    case "deck_need":
      return copy <= standing.deck_need;
    case "beyond":
      return standing.owned_outside + copy > condition.keep;
    case "price_at_least":
      return (
        standing.price_cents !== null && standing.price_cents >= condition.cents
      );
    case "each_set":
    case "other":
      return true;
  }
}

/**
 * Routes copies `from + 1` to `from + copies` of one Card Edition, copy by copy, each to the first Pile it meets.
 * Returns the copies per Pile in Pile order, leaving out Piles that get none.
 */
export function routeCopies(
  setup: SortingSetup,
  card: CardFacts,
  standing: CopyStanding,
  from: number,
  copies: number
): PileCount[] {
  const counts = new Map<number, number>();
  for (let copy = from + 1; copy <= from + copies; copy++) {
    const pile = setup.piles.findIndex((p) =>
      meets(p.condition, card, standing, copy)
    );
    counts.set(pile, (counts.get(pile) ?? 0) + 1);
  }
  return [...counts]
    .sort(([a], [b]) => a - b)
    .map(([pile, n]) => ({ pile, copies: n }));
}

// ---------------------------------------------------------------------------------------------------------------
// Parsing a stored Sorting Setup

const CATEGORIES: Record<CardCategory, true> = {
  Pokemon: true,
  Trainer: true,
  Energy: true,
};
const TRAINER_TYPES: Record<TrainerType, true> = {
  supporter: true,
  item: true,
  tool: true,
  stadium: true,
};
const ELEMENTAL_TYPES: Record<ElementalType, true> = {
  Colorless: true,
  Darkness: true,
  Dragon: true,
  Fairy: true,
  Fighting: true,
  Fire: true,
  Grass: true,
  Lightning: true,
  Metal: true,
  Psychic: true,
  Water: true,
};

type Fields = Record<string, unknown>;

const isFields = (x: unknown): x is Fields =>
  typeof x === "object" && x !== null && !Array.isArray(x);
const isString = (x: unknown): x is string => typeof x === "string";
const isOptionalId = (x: unknown): x is string | null =>
  x === null || isString(x);
const isCount = (x: unknown): x is number =>
  Number.isSafeInteger(x) && (x as number) >= 0;
const isMark = (x: unknown): x is PileMark =>
  (PILE_MARKS as readonly unknown[]).includes(x);
const isMember = <K extends string>(
  table: Record<K, true>,
  x: unknown
): x is K => isString(x) && Object.hasOwn(table, x);

function parseCategory(c: Fields): PileCondition | null {
  const { category, elemental_type, trainer_type } = c;
  if (!isMember(CATEGORIES, category)) return null;
  if (
    elemental_type !== undefined &&
    !isMember(ELEMENTAL_TYPES, elemental_type)
  )
    return null;
  if (trainer_type !== undefined && !isMember(TRAINER_TYPES, trainer_type))
    return null;
  return {
    kind: "category",
    category,
    ...(elemental_type !== undefined && { elemental_type }),
    ...(trainer_type !== undefined && { trainer_type }),
  };
}

function parseRoutingCondition(c: Fields): PileCondition | null {
  switch (c.kind) {
    case "set":
      return Array.isArray(c.set_ids) &&
        c.set_ids.length > 0 &&
        c.set_ids.every(isString)
        ? { kind: "set", set_ids: [...c.set_ids] }
        : null;
    case "category":
      return parseCategory(c);
    case "deck_need":
      return { kind: "deck_need" };
    case "beyond":
      return isCount(c.keep) ? { kind: "beyond", keep: c.keep } : null;
    case "price_at_least":
      return isCount(c.cents)
        ? { kind: "price_at_least", cents: c.cents }
        : null;
    default:
      return null;
  }
}

function parseRoutingPile(p: Fields, mark: PileMark): Pile | null {
  if (!isFields(p.condition) || !isOptionalId(p.location_id)) return null;
  const condition = parseRoutingCondition(p.condition);
  return condition && { mark, condition, location_id: p.location_id };
}

function parseFinalPile(p: Fields, mark: PileMark): Pile | null {
  const c = p.condition;
  if (!isFields(c)) return null;
  if (c.kind === "other" && isOptionalId(p.location_id))
    return { mark, condition: { kind: "other" }, location_id: p.location_id };
  if (
    c.kind === "each_set" &&
    isOptionalId(c.parent_id) &&
    p.location_id === null
  )
    return {
      mark,
      condition: { kind: "each_set", parent_id: c.parent_id },
      location_id: null,
    };
  return null;
}

/**
 * Parses a Sorting Setup from storage or the network. Returns null for any other shape: no Piles or more than 8,
 * a repeated mark, a final Pile that isn't `each_set` or `other`, or one of those before the last Pile.
 */
export function parseSortingSetup(raw: unknown): SortingSetup | null {
  if (!isFields(raw) || !Array.isArray(raw.piles)) return null;
  const piles: unknown[] = raw.piles;
  if (piles.length < 1 || piles.length > PILE_MARKS.length) return null;
  const marks = new Set<PileMark>();
  const parsed: Pile[] = [];
  for (const [i, p] of piles.entries()) {
    if (!isFields(p) || !isMark(p.mark) || marks.has(p.mark)) return null;
    marks.add(p.mark);
    const pile =
      i < piles.length - 1
        ? parseRoutingPile(p, p.mark)
        : parseFinalPile(p, p.mark);
    if (!pile) return null;
    parsed.push(pile);
  }
  return { piles: parsed };
}

// ---------------------------------------------------------------------------------------------------------------
// Ready-made Sorting Setups (spec, "Ready-made Sorting Setups")

/**
 * A Sorting Setup whose Piles name their Locations. Every `location_id` and `parent_id` is null, so the review
 * finds or creates each named Location under Unsorted's level. A set Pile's `location_name` is the parent its set
 * Locations go under.
 */
export type ReadyMadeSetup = {
  name: string;
  piles: (Pile & { location_name: string })[];
};

export const READY_MADE_SETUPS: readonly ReadyMadeSetup[] = [
  {
    name: "By set",
    piles: [
      {
        mark: "A",
        condition: { kind: "each_set", parent_id: null },
        location_id: null,
        location_name: "Binder",
      },
    ],
  },
  {
    name: "Decks, spares, then sets",
    piles: [
      {
        mark: "A",
        condition: { kind: "deck_need" },
        location_id: null,
        location_name: "Deck staging",
      },
      {
        mark: "B",
        condition: { kind: "beyond", keep: 4 },
        location_id: null,
        location_name: "Trade binder",
      },
      {
        mark: "C",
        condition: { kind: "each_set", parent_id: null },
        location_id: null,
        location_name: "Binder",
      },
    ],
  },
  {
    name: "Pull out value",
    piles: [
      {
        mark: "A",
        condition: { kind: "price_at_least", cents: 500 },
        location_id: null,
        location_name: "Valuable",
      },
      {
        mark: "B",
        condition: { kind: "other" },
        location_id: null,
        location_name: "Bulk box",
      },
    ],
  },
  {
    name: "By card type",
    piles: [
      {
        mark: "A",
        condition: { kind: "category", category: "Pokemon" },
        location_id: null,
        location_name: "Pokémon",
      },
      {
        mark: "B",
        condition: { kind: "category", category: "Trainer" },
        location_id: null,
        location_name: "Trainers",
      },
      {
        mark: "C",
        condition: { kind: "other" },
        location_id: null,
        location_name: "Energy",
      },
    ],
  },
];
