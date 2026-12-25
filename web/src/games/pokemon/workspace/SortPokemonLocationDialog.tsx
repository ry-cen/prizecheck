import type { ComponentProps } from "react";
import {
  getCollectionHoldings,
  type CardCategory,
  type CollectionHoldingView,
  type ElementalType,
  type TrainerType,
} from "../collection_generated";
import { HoldingError } from "../../../holdings_generated";
import { LocationError } from "../../../location_generated";
import { MoveError, type MoveResult } from "../../../moves_generated";
import { createLocations, getLocationTree } from "../location_generated";
import { sortHoldings } from "../moves_generated";
import { SORT_SETUPS, type PokemonSortCard } from "../sorting/sortSetups";
import { getSortingStanding, type EditionStanding } from "../sorting_generated";
import {
  SortLocationDialog,
  type SortPorts,
} from "../../../workspace/SortLocationDialog";
import { readAtOneRevision } from "../../../workspace/sortLocation";

const readSource = (locationId: string) =>
  readAtOneRevision<PokemonSortCard>(
    async (page) => {
      const holdings: CollectionHoldingView[] = [];
      let cursor: string | undefined;
      do {
        const read = await getCollectionHoldings(
          { location_id: locationId, sort: "set-asc" },
          cursor
        );
        page(read.owner_revision);
        holdings.push(...read.holdings);
        cursor = read.next_cursor ?? undefined;
      } while (cursor !== undefined);
      const standing = new Map<string, EditionStanding>();
      let next: string | null = null;
      do {
        const read = await getSortingStanding({
          location_id: locationId,
          cursor: next,
        });
        page(read.owner_revision);
        for (const entry of read.editions)
          standing.set(entry.edition_id, entry);
        next = read.next_cursor;
      } while (next !== null);
      return holdings
        .filter((holding) => holding.location_id === locationId)
        .map((holding) => {
          const facts = standing.get(holding.edition_id);
          return {
            editionId: holding.edition_id,
            version: holding.version,
            copies: BigInt(holding.quantity),
            setName: holding.set_name,
            imageUrl: holding.image_url,
            facts: {
              set_id: holding.set_id,
              category: holding.category as CardCategory | null,
              elemental_types: holding.elemental_types as ElementalType[],
              trainer_type: holding.trainer_type as TrainerType | null,
            },
            standing: {
              owned_outside: Number(facts?.owned_outside ?? 0),
              deck_need: Number(facts?.deck_need ?? 0),
              price_cents:
                facts?.price_cents == null ? null : Number(facts.price_cents),
            },
          };
        });
    },
    (error) => error instanceof HoldingError && error.status === 409
  );

const PORTS: Omit<SortPorts<PokemonSortCard, MoveResult>, "rememberedKey"> = {
  setups: SORT_SETUPS,
  read: readSource,
  readLocations: async () => (await getLocationTree()).locations,
  createLocations: async (locations, idempotency_key) =>
    (await createLocations({ locations, idempotency_key })).locations,
  sort: sortHoldings,
  refusalCode: (cause) =>
    (cause instanceof LocationError || cause instanceof MoveError) &&
    cause.status < 500
      ? cause.code
      : null,
};

type Props = Omit<
  ComponentProps<typeof SortLocationDialog<PokemonSortCard, MoveResult>>,
  keyof SortPorts<PokemonSortCard, MoveResult>
> & { userId: string };

export function SortPokemonLocationDialog({ userId, ...props }: Props) {
  return (
    <SortLocationDialog
      {...PORTS}
      rememberedKey={`prizecheck:pokemon:sorting-setup:${userId}`}
      {...props}
    />
  );
}
