// Sorting Setups and the one routing rule that Sort Unsorted and the scanner share
// (docs/planning/scan-sorting/spec.md, "Shape of a Sorting Setup" and "Routing is one pure function in the web app").
import type {
  CardCategory,
  ElementalType,
  TrainerType,
} from "../collection_generated";

export const PILE_MARKS = ["A", "B", "C", "D", "E", "F", "G", "H"] as const;
export type PileMark = (typeof PILE_MARKS)[number];

export type CategoryCondition =
  | {
      kind: "category";
      category: Exclude<CardCategory, "Trainer">;
      elemental_type?: ElementalType;
    }
  | { kind: "category"; category: "Trainer"; trainer_type?: TrainerType };

/** A condition some copies don't meet, so another Pile must follow it. */
export type RoutingCondition =
  | { kind: "set"; set_ids: string[] }
  | CategoryCondition
  | { kind: "deck_need" }
  | { kind: "beyond"; keep: number }
  | { kind: "price_at_least"; cents: number };

export type RoutingPile = {
  mark: PileMark;
  condition: RoutingCondition;
  /** null: the collector picks or creates the Location before confirm. */
  location_id: string | null;
};

/** The last Pile, which every copy meets. A set Pile sends each set to its own Location under `parent_id`. */
export type FinalPile =
  | { mark: PileMark; condition: { kind: "other" }; location_id: string | null }
  | {
      mark: PileMark;
      condition: { kind: "each_set"; parent_id: string | null };
      location_id: null;
    };

export type Pile = RoutingPile | FinalPile;
export type PileCondition = Pile["condition"];

type Leading<P> =
  | []
  | [P]
  | [P, P]
  | [P, P, P]
  | [P, P, P, P]
  | [P, P, P, P, P]
  | [P, P, P, P, P, P]
  | [P, P, P, P, P, P, P];

/** 1 to 8 Piles, the final Pile last. `X` adds fields to every Pile. */
type Piles<X = unknown> = readonly [...Leading<RoutingPile & X>, FinalPile & X];

export type SortingSetup = { piles: Piles };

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
      if (card.category !== condition.category) return false;
      if (condition.category === "Trainer")
        return (
          condition.trainer_type === undefined ||
          card.trainer_type === condition.trainer_type
        );
      return (
        condition.elemental_type === undefined ||
        card.elemental_types.includes(condition.elemental_type)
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

function parseCategory(c: Fields): CategoryCondition | null {
  const { category, elemental_type, trainer_type } = c;
  if (!isMember(CATEGORIES, category)) return null;
  if (category === "Trainer") {
    if (elemental_type !== undefined) return null;
    if (trainer_type === undefined) return { kind: "category", category };
    return isMember(TRAINER_TYPES, trainer_type)
      ? { kind: "category", category, trainer_type }
      : null;
  }
  if (trainer_type !== undefined) return null;
  if (elemental_type === undefined) return { kind: "category", category };
  return isMember(ELEMENTAL_TYPES, elemental_type)
    ? { kind: "category", category, elemental_type }
    : null;
}

function parseRoutingCondition(c: Fields): RoutingCondition | null {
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

function parseRoutingPile(p: Fields, mark: PileMark): RoutingPile | null {
  if (!isFields(p.condition) || !isOptionalId(p.location_id)) return null;
  const condition = parseRoutingCondition(p.condition);
  return condition && { mark, condition, location_id: p.location_id };
}

function parseFinalPile(p: Fields, mark: PileMark): FinalPile | null {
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
  const leading: RoutingPile[] = [];
  let final: FinalPile | null = null;
  for (const [i, p] of piles.entries()) {
    if (!isFields(p) || !isMark(p.mark) || marks.has(p.mark)) return null;
    marks.add(p.mark);
    if (i < piles.length - 1) {
      const pile = parseRoutingPile(p, p.mark);
      if (!pile) return null;
      leading.push(pile);
    } else {
      final = parseFinalPile(p, p.mark);
    }
  }
  // At most 7 leading Piles, checked above, so the tuple fits `Piles`.
  return final && { piles: [...leading, final] as unknown as Piles };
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
  piles: Piles<{ location_name: string }>;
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
