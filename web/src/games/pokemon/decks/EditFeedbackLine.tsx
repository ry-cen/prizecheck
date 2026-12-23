import { Button } from "../../../ui/Button";
import type { EditFeedback } from "./useDeckListEdits";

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
