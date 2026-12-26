import type { StarterSet } from "../../workspace/starterLocations";

/** Riftbound's Starter Locations. No Trade binder or Valuable, since Riftbound has no Trades and no sort by price. */
const BULK_BOX = { key: "bulk-box", name: "Bulk box" };

export const STARTER_SETS: readonly StarterSet[] = [
  {
    id: "binder-and-bulk",
    label: "Binder and Bulk",
    locations: [
      { key: "binder", name: "Binder" },
      BULK_BOX,
      { key: "runes", name: "Runes" },
      { key: "deck-staging", name: "Deck staging" },
    ],
  },
  {
    id: "simple",
    label: "Simple",
    locations: [{ key: "keep", name: "Keep" }, BULK_BOX],
  },
];
