import {
  createEditionPrices,
  EditionPrice as SharedEditionPrice,
} from "../../prices/EditionPrice";
import {
  getEditionPrices,
  MAX_PRICE_EDITIONS,
  PriceError,
} from "./prices_generated";

/** Pokémon's prices, from its API. */
export const pokemonPrices = createEditionPrices({
  read: getEditionPrices,
  limit: MAX_PRICE_EDITIONS,
  // The gateway gave up on the read before this page did.
  isLate: (cause) =>
    cause instanceof PriceError && cause.code === "PRICE_DEADLINE",
});

/** The shared EditionPrice with Pokémon's prices. */
export function EditionPrice(props: { editionId: string; each?: boolean }) {
  return <SharedEditionPrice prices={pokemonPrices} {...props} />;
}
