import type { SortPorts } from "../../workspace/SortLocationDialog";
import {
  PILE_MARKS,
  type SortCard,
  type SortSetup,
} from "../../workspace/sortLocation";
import type { SelectionResult } from "./collection";
import type { Quantity } from "./quantity";

/** By Card Type's Piles, in order: a card with several types goes to the first that takes one. `type` is a broad Card
 * Type, which takes in its Champion and Signature cards (#883). The last Pile takes every other card, one whose type is
 * unknown included. */
const CARD_TYPES = [
  { type: "Legend", label: "Legends", location: "Legends" },
  { type: "Unit", label: "Units", location: "Units" },
  { type: "Spell", label: "Spells", location: "Spells" },
  { type: "Gear", label: "Gear", location: "Gear" },
  { type: "Battlefield", label: "Battlefields", location: "Battlefields" },
  { type: "Rune", label: "Runes", location: "Runes" },
  { type: null, label: "Every Other Card", location: "Other Cards" },
] as const;

export const PILE_TYPES = CARD_TYPES.flatMap(({ type }) => type ?? []);
export type PileType = (typeof PILE_TYPES)[number];

/** `type` is the first of PILE_TYPES the card has, or null when it has none of them or its type is unknown. */
export type RiftboundSortCard = SortCard & {
  facts: { set_id: string; type: PileType | null };
};

export const SORT_SETUPS: readonly SortSetup<RiftboundSortCard>[] = [
  {
    name: "By Set",
    piles: [
      {
        mark: "A",
        label: "One Location per Set",
        into: "each_set",
        location_name: "Binder",
      },
    ],
    route: ({ copies }) => [{ pile: 0, copies }],
  },
  {
    name: "By Card Type",
    piles: CARD_TYPES.map(({ label, location }, at) => ({
      mark: PILE_MARKS[at],
      label,
      into: "one",
      location_name: location,
    })),
    route: ({ facts, copies }) => [
      { pile: CARD_TYPES.findIndex(({ type }) => type === facts.type), copies },
    ],
  },
];

export type SortResult = SelectionResult & { copies: Quantity };

export type CollectionSorter = SortPorts<RiftboundSortCard, SortResult>;
