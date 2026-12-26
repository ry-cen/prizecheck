import type { RefObject } from "react";
import {
  createEditionPrices,
  EditionPrice as SharedEditionPrice,
  useEditionPriceRow as useSharedEditionPriceRow,
  type PriceSettled,
} from "../../prices/EditionPrice";
import {
  getEditionPrices,
  MAX_PRICE_EDITIONS,
  PriceError,
} from "./prices_generated";

const pokemonPrices = createEditionPrices({
  read: getEditionPrices,
  limit: MAX_PRICE_EDITIONS,
  // The gateway gave up on the read before this page did.
  isLate: (cause) =>
    cause instanceof PriceError && cause.code === "PRICE_DEADLINE",
});

/** The shared useEditionPriceRow with Pokémon's prices. */
export function useEditionPriceRow(
  editionId: string,
  slot: RefObject<Element | null>
): PriceSettled | null {
  return useSharedEditionPriceRow(pokemonPrices, editionId, slot);
}

/** The shared EditionPrice with Pokémon's prices. */
export function EditionPrice(props: { editionId: string; each?: boolean }) {
  return <SharedEditionPrice prices={pokemonPrices} {...props} />;
}
