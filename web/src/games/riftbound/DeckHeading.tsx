import { useCallback, useContext } from "react";
import {
  DeckHeading as SharedDeckHeading,
  useDeckRevisions,
} from "../../prices/DeckHeading";
import { useDeckCost } from "../../prices/useDeckCost";
import { RiftboundDeckCost } from "./deckCost";
import type { DeckReader } from "./decks";

/** The shared DeckHeading with Riftbound's Deck, cost and deck builder. */
export function DeckHeading({
  reader,
  deckId,
  inventoryRevision,
  builderHref,
  onOpenBuilder,
}: {
  reader: DeckReader;
  deckId: string;
  /** The gallery's owner revision. When it is newer than this Deck read, the Deck is read again. */
  inventoryRevision: number | null;
  builderHref: string;
  onOpenBuilder: () => void;
}) {
  const deck = useDeckRevisions(
    useCallback(
      async (id) => {
        const read = await reader.deck(id, new AbortController().signal);
        if (!read) throw new Error("This Deck isn't available any more.");
        return read;
      },
      [reader]
    ),
    deckId,
    inventoryRevision
  );
  const cost = useDeckCost(
    deckId,
    deck.revisions?.listRevision ?? null,
    deck.revisions?.ownerRevision ?? null,
    deck.load,
    useContext(RiftboundDeckCost)
  );
  return (
    <SharedDeckHeading
      deck={deck}
      cost={cost}
      builderHref={builderHref}
      onOpenBuilder={onOpenBuilder}
    />
  );
}
