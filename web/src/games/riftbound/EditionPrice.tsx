import { createContext, useContext } from "react";
import {
  createEditionPrices,
  EditionPrice as SharedEditionPrice,
  TILE_PRICE,
} from "../../prices/EditionPrice";
import {
  getRiftboundEditionPrices,
  MAX_PRICE_EDITIONS,
} from "./prices_generated";

/** Riftbound's prices, from its API unless the page provides others: the fixture app does, since it makes no requests. */
export const RiftboundPrices = createContext(
  createEditionPrices({
    read: getRiftboundEditionPrices,
    limit: MAX_PRICE_EDITIONS,
  })
);

/** The shared EditionPrice with Riftbound's prices. */
export function EditionPrice(props: { editionId: string; each?: boolean }) {
  return <SharedEditionPrice prices={useContext(RiftboundPrices)} {...props} />;
}

/** TILE_PRICE for small tiles whose row fits its tallest one: "Price check timed out" takes a second line on a phone. */
export const WRAPPED_PRICE = `${TILE_PRICE} [&_.edition-price]:whitespace-normal!`;

/** The price line under a Catalog or Library tile, as CopyTile draws its own. `id` is for the tile's aria-describedby.
 * It is one line of fixed height, which the Catalog's + is placed above, unless it `wraps`. */
export function TilePrice({
  id,
  editionId,
  wraps = false,
}: {
  id: string;
  editionId: string;
  wraps?: boolean;
}) {
  return (
    <span
      id={id}
      className={`box-border block ${wraps ? "min-h-(--tile-price-height)" : "h-(--tile-price-height) overflow-hidden"} pt-1 text-caption leading-3.5 tabular-nums`}
    >
      <span className={wraps ? WRAPPED_PRICE : TILE_PRICE}>
        <EditionPrice editionId={editionId} />
      </span>
    </span>
  );
}
