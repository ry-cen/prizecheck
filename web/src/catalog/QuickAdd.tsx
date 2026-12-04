import { Minus, Plus } from "lucide-react";
import { Icon } from "../ui/Icon";

// Preserve the compact desktop control; phone controls have a full 44 px hit area.
const QUICK =
  "relative m-0 box-border inline-flex size-quick shrink-0 cursor-pointer items-center justify-center rounded-round border-0 p-0 font-sans disabled:cursor-default disabled:opacity-45 phone:size-11";

/**
 * A tile's quick add (#175): a + over the art's lower right corner that becomes − N + once the card is queued. It is
 * the tile's sibling, not inside its button, so the tile stays one control.
 */
export function QuickAdd({
  words,
  count,
  canAdd,
  onChange,
  className = "right-1.5 bottom-[calc(var(--tile-names-height)+var(--tile-price-height)+var(--space-1))]",
}: {
  /** The card in a few words, for the buttons' names: "Bulbasaur MEG 001 Reverse Holo". */
  words: string;
  count: number;
  canAdd: boolean;
  onChange: (by: 1 | -1) => void;
  /** Where it sits over the tile: by default above Pokémon's names and price lines. */
  className?: string;
}) {
  return (
    <div
      role="group"
      aria-label={`${words}: ${count} to add`}
      className={`absolute ${className} flex items-center gap-1 rounded-round border border-border-strong bg-surface-raised p-0.5 phone:gap-2`}
    >
      {count > 0 && (
        <>
          <button
            type="button"
            aria-label={`One fewer ${words}`}
            onClick={() => onChange(-1)}
            className={`${QUICK} bg-transparent text-text hover:bg-surface-selected`}
          >
            <Icon icon={Minus} />
          </button>
          <span
            aria-hidden="true"
            className="min-w-4 text-center text-control font-semibold tabular-nums"
          >
            {count}
          </span>
        </>
      )}
      <button
        type="button"
        aria-label={`One more ${words}`}
        disabled={!canAdd}
        onClick={() => onChange(1)}
        className={`${QUICK} bg-accent text-on-accent enabled:hover:bg-accent-strong`}
      >
        <Icon icon={Plus} />
      </button>
    </div>
  );
}
