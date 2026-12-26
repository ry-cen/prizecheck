import { useRef } from "react";
import { useEditionPriceRow, type EditionPrices } from "./EditionPrice";
import { lineTotal } from "./lineTotal";

/** The price of the line's copies at the Edition's cached price, or a dash when it has none. */
export function LinePrice({
  prices,
  editionId,
  quantity,
  id,
  className,
}: {
  prices: EditionPrices;
  editionId: string;
  quantity: bigint;
  id: string;
  /** Placement in the row. */
  className: string;
}) {
  const slot = useRef<HTMLSpanElement>(null);
  const settled = useEditionPriceRow(prices, editionId, slot);
  const row = settled?.kind === "row" ? settled.row : null;
  const quoted = row?.status === "quote" && row.amount !== null ? row : null;
  return (
    <span
      ref={slot}
      id={id}
      className={`text-right text-meta tabular-nums text-text-muted ${className}`}
      title={quoted ? `${quantity} × ${quoted.display_amount}` : undefined}
    >
      {!settled ? (
        <>
          <span aria-hidden="true">…</span>
          <span className="sr-only">Checking price</span>
        </>
      ) : quoted ? (
        lineTotal(quoted.amount!, quantity)
      ) : (
        <>
          <span aria-hidden="true">—</span>
          <span className="sr-only">No price</span>
        </>
      )}
    </span>
  );
}
