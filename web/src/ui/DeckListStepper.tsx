import { Button } from "./Button";

/**
 * −1 / N on Deck List / +1 (#177, spec "Deck builder": the card popup and the copy sheet). N is the Edition's
 * quantity as the collector expects it, edits on their way included, so every tap shows at once. +1 is never
 * blocked by the count (a Deck List can go over 60); −1 stops at none.
 */
export function DeckListStepper({
  cardName,
  quantity,
  unconfirmed = 0n,
  disabled = false,
  onChange,
}: {
  /** The card the buttons change, named label-first (WCAG 2.5.3): "−1, Remove one Tangela". */
  cardName: string;
  quantity: bigint;
  /** A change sent without an answer, which may not have been saved: marked beside the count, which doesn't include it. */
  unconfirmed?: bigint;
  /** The Deck can't be edited any more: it was deleted elsewhere. */
  disabled?: boolean;
  onChange: (delta: bigint) => void;
}) {
  return (
    <div
      role="group"
      aria-label="Deck List copies"
      className="flex flex-wrap items-center gap-2"
    >
      <Button
        aria-label={`−1, Remove one ${cardName}`}
        disabled={disabled || quantity <= 0n}
        onClick={() => onChange(-1n)}
      >
        −1
      </Button>
      {/* Not live: the edit's one message (EditFeedbackLine, or the toast) says what changed. */}
      <span className="text-body tabular-nums">
        <strong className="font-semibold">{quantity.toString()}</strong> on Deck
        List
      </span>
      <Button
        aria-label={`+1, Add one ${cardName}`}
        disabled={disabled}
        onClick={() => onChange(1n)}
      >
        +1
      </Button>
      {unconfirmed !== 0n && (
        <span className="text-meta text-warning">
          {unconfirmed > 0n ? "+" : "−"}
          {(unconfirmed < 0n ? -unconfirmed : unconfirmed).toString()} not
          confirmed
        </span>
      )}
    </div>
  );
}
