import {
  LocationError,
  type CreateLocationsResult,
  type NewLocation,
} from "../../../location_generated";
import type { StarterSet } from "../../../workspace/starterLocations";
import { createLocations } from "../location_generated";

/** Pokémon's Starter Locations (Scan sorting spec, Starter Locations sets). */
const TRADE_BINDER = {
  key: "trade-binder",
  name: "Trade binder",
  forTrade: true,
};
const BULK_BOX = { key: "bulk-box", name: "Bulk box" };

export const STARTER_SETS: readonly StarterSet[] = [
  {
    id: "binder-and-bulk",
    label: "Binder and Bulk",
    locations: [
      { key: "binder", name: "Binder" },
      BULK_BOX,
      TRADE_BINDER,
      { key: "deck-staging", name: "Deck staging" },
      { key: "valuable", name: "Valuable" },
    ],
  },
  {
    id: "simple",
    label: "Simple",
    locations: [{ key: "keep", name: "Keep" }, TRADE_BINDER, BULK_BOX],
  },
];

export const createStarterLocations = (
  locations: NewLocation[],
  idempotencyKey: string
): Promise<CreateLocationsResult> =>
  createLocations({ locations, idempotency_key: idempotencyKey });

export const starterRefusal = (cause: unknown): string | null =>
  cause instanceof LocationError && cause.status < 500 ? cause.code : null;
