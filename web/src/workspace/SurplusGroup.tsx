import { useId, type ReactNode } from "react";
import { Button } from "../ui/Button";
import { surplusTotal, type SurplusCard } from "./surplus";

/** Opens Put away for these cards' surplus copies: every surplus card, or the one that was pressed. */
export type OpenPutAway = (editionIds: readonly string[] | "all") => void;

/**
 * The surplus group (#180): copies physically in the Deck but cut from its Deck List, under the Deck List in every
 * view. **Put away all** opens one Move of every surplus copy to a Location the collector picks. Surplus never counts
 * toward the Deck List. Nothing renders when the Deck holds no surplus.
 *
 * `children` draws the cards as the game's own Deck List views draw its lines. Pressing a card's tile, pile or row
 * there opens Put away for that card's surplus copies only.
 */
export function SurplusGroup({
  cards,
  onPutAway,
  children,
}: {
  cards: readonly SurplusCard[];
  onPutAway: OpenPutAway;
  children: ReactNode;
}) {
  const headingId = useId();
  if (!cards.length) return null;
  const total = surplusTotal(cards);
  return (
    <section
      aria-labelledby={headingId}
      className="flex flex-col gap-2 border-t border-border pt-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3
          id={headingId}
          aria-label={`Surplus, ${total.toString()} ${total === 1n ? "card" : "cards"}`}
          className="m-0 flex items-baseline gap-2 text-meta font-semibold text-text-muted"
        >
          Surplus
          <span className="tabular-nums text-text-subtle">
            <span className="sr-only">, </span>
            {total.toString()}
            <span className="sr-only">{total === 1n ? " card" : " cards"}</span>
          </span>
        </h3>
        <Button onClick={() => onPutAway("all")}>Put Away All</Button>
      </div>
      <p className="m-0 text-caption text-text-subtle">
        In this Deck but cut from its Deck List. Put them all away, or press a
        card to put away just that card.
      </p>
      {children}
    </section>
  );
}
