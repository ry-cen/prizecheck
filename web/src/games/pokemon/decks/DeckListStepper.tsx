import { Button } from "../../../ui/Button";
import type { EditFeedback } from "./useDeckListEdits";

/**
 * −1 / N on Deck List / +1 (#177, spec "Deck builder": the card popup and the copy sheet). N is the Edition's
 * quantity as the collector expects it, edits on their way included, so every tap shows at once. +1 is never
 * blocked (a Deck List can go over 60); −1 stops at none.
 */
export function DeckListStepper({
  cardName,
  quantity,
  unconfirmed = 0n,
  onChange,
}: {
  /** The card the buttons change, named label-first (WCAG 2.5.3): "−1, Remove one Tangela". */
  cardName: string;
  quantity: bigint;
  /** A change sent without an answer, which may not have been saved: marked beside the count, which doesn't include it. */
  unconfirmed?: bigint;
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
        disabled={quantity <= 0n}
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

/**
 * The last edit's words and its Undo inside an open dialog (the card popup, the copy sheet): the toast host is inert
 * behind a modal, so the dialog repeats the toast. Only edits made since the dialog opened (`since`) show.
 */
export function EditFeedbackLine({
  feedback,
  since,
}: {
  feedback: EditFeedback | null;
  since: number;
}) {
  const shown = feedback && feedback.id > since ? feedback : null;
  return (
    <div className="flex min-h-control flex-wrap items-center gap-2 text-meta">
      {/* The polite region stays mounted. Each completed edit draws its words in a new span keyed by the feedback id, so
          the same words twice in a row (+1, then +1) are still new content in the region and are announced again. Quiet
          words (a reorder, already said where it was made) show beside it instead. */}
      {shown?.quiet && (
        <p key={shown.id} className="m-0 min-w-0 grow">
          {shown.message}
        </p>
      )}
      <p
        role="status"
        data-edit-feedback
        className={`m-0 min-w-0${shown?.quiet ? "" : " grow"}`}
      >
        {shown && !shown.quiet && <span key={shown.id}>{shown.message}</span>}
      </p>
      {shown && (shown.undo || shown.busy) && (
        <Button
          variant="quiet"
          aria-disabled={shown.busy || undefined}
          onClick={() => shown.undo?.()}
        >
          Undo
        </Button>
      )}
    </div>
  );
}
