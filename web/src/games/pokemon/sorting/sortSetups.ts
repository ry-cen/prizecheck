import type { CardCategory } from "../collection_generated";
import type { SortCard, SortSetup } from "../../../workspace/sortLocation";
import {
  READY_MADE_SETUPS,
  routeCopies,
  type CardFacts,
  type CopyStanding,
  type PileCondition,
} from "./setup";

export type PokemonSortCard = SortCard & {
  facts: CardFacts;
  standing: CopyStanding;
};

const CATEGORY: Record<CardCategory, string> = {
  Pokemon: "Pokémon",
  Trainer: "Trainers",
  Energy: "Energy",
};

const dollars = (cents: number) =>
  `$${cents % 100 === 0 ? cents / 100 : (cents / 100).toFixed(2)}`;

function pileLabel(condition: PileCondition): string {
  switch (condition.kind) {
    case "deck_need":
      return "Needed by a Deck";
    case "beyond":
      return `Copies Beyond ${condition.keep}`;
    case "price_at_least":
      return `Price at Least ${dollars(condition.cents)}`;
    case "category":
      return [
        CATEGORY[condition.category],
        condition.elemental_type,
        condition.trainer_type,
      ]
        .filter(Boolean)
        .join(" · ");
    case "set":
      return "Chosen Sets";
    case "each_set":
      return "One Location per Set";
    case "other":
      return "Every Other Card";
  }
}

export const SORT_SETUPS: readonly SortSetup<PokemonSortCard>[] =
  READY_MADE_SETUPS.map((setup) => ({
    name: setup.name,
    piles: setup.piles.map(({ mark, condition, location_name }) => ({
      mark,
      label: pileLabel(condition),
      into: condition.kind === "each_set" ? "each_set" : "one",
      location_name,
      forDecks: condition.kind === "deck_need",
    })),
    route: ({ facts, standing, copies }) =>
      routeCopies(setup, facts, standing, 0, Number(copies)).map((count) => ({
        pile: count.pile,
        copies: BigInt(count.copies),
      })),
  }));
