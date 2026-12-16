import { ChevronDown } from "lucide-react";
import { Icon } from "./Icon";
import { Menu, VALUE_BUTTON } from "./Menu";

/**
 * The Want List's Decks picker, the same in Pokémon and Riftbound: a button showing All Decks or the chosen Deck,
 * opening a single-choice menu of All Decks and every Deck.
 */
export function DeckScopeMenu({
  decks,
  value,
  onChange,
}: {
  decks: readonly { id: string; name: string }[];
  /** The Deck the Want List is scoped to, or null for All Decks. */
  value: string | null;
  onChange: (deckId: string | null) => void;
}) {
  const chosen = decks.find((deck) => deck.id === value)?.name ?? "All Decks";
  return (
    // The column that may shrink below its content, so a long Deck name truncates.
    <div className="grid min-w-0 grid-cols-[minmax(0,max-content)]">
      <Menu
        label={`Decks: ${chosen}`}
        align="start"
        triggerClassName={VALUE_BUTTON}
        trigger={
          <>
            <span className="min-w-0 truncate" title={chosen}>
              {chosen}
            </span>
            <Icon icon={ChevronDown} size={14} />
          </>
        }
        items={[
          {
            id: "all",
            label: "All Decks",
            checked: value === null,
            onSelect: () => onChange(null),
          },
          ...decks.map((deck) => ({
            id: deck.id,
            label: deck.name,
            checked: value === deck.id,
            onSelect: () => onChange(deck.id),
          })),
        ]}
      />
    </div>
  );
}
