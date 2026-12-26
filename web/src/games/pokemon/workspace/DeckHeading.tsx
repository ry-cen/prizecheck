import {
  DeckHeading as SharedDeckHeading,
  useDeckRevisions,
  type DeckRevisions,
} from "../../../prices/DeckHeading";
import { useDeckCost } from "../../../prices/useDeckCost";
import { getDeck } from "../decks_generated";
import { getDeckCost } from "../prices_generated";

type Props = {
  deckId: string;
  /** The gallery's owner revision. When it is newer than this Deck read, the Deck is read again. */
  inventoryRevision: number | null;
  /** Opens this Deck in the deck builder on Decks (/decks/<id>). */
  onOpenDeck: (deckId: string) => void;
};

const readRevisions = async (deckId: string): Promise<DeckRevisions> => {
  const deck = await getDeck(deckId);
  return {
    ownerRevision: deck.owner_revision,
    listRevision: deck.deck_list.revision,
  };
};

/** The shared DeckHeading with Pokémon's Deck, cost and deck builder. */
export function DeckHeading({ deckId, inventoryRevision, onOpenDeck }: Props) {
  const deck = useDeckRevisions(readRevisions, deckId, inventoryRevision);
  const cost = useDeckCost(
    deckId,
    deck.revisions?.listRevision ?? null,
    deck.revisions?.ownerRevision ?? null,
    () => void deck.load(),
    getDeckCost
  );
  return (
    <SharedDeckHeading
      deck={deck}
      cost={cost}
      builderHref={`/decks/${encodeURIComponent(deckId)}`}
      onOpenBuilder={() => onOpenDeck(deckId)}
    />
  );
}
