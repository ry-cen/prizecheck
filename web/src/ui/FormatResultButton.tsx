import { useState, type RefObject } from "react";
import {
  issueCount,
  statusOf,
  type FormatResult,
  type Standing,
} from "./formatResult";

/** ", 2 issues" after a result that isn't legal; nothing after a legal one. */
const words = (result: FormatResult) =>
  result.status === "legal" ? "" : `, ${issueCount(result)}`;

const STATUS_TEXT: Record<Standing, string> = {
  legal: "text-accent-strong",
  not_legal: "text-danger",
  unknown: "text-text-muted",
};

/** The rounded group around the Format's name and its result. */
export const RESULT_GROUP =
  "box-border inline-flex max-w-full flex-wrap items-center rounded-round border border-border-strong bg-surface-raised";

// Every box property a browser styles on a button is set in PART or in both sizes, so each button in the group matches
// the kit's controls.
const PART =
  "box-border m-0 cursor-pointer border-0 bg-transparent font-sans text-control font-medium";
/** A button in the group: 30 px tall on desktop and 44 px on a phone. */
export const RESULT_PART = `${PART} h-control phone:h-control-phone`;
// The same heights, growing when the words don't fit on one line.
const WRAPPING_PART = `${PART} min-h-control phone:min-h-control-phone`;

export type ResultState =
  | { kind: "ready"; result: FormatResult }
  /** A check is on its way. */
  | { kind: "checking" }
  /** Each failure has its own `error`, so each one is said. */
  | { kind: "failed"; error: unknown }
  /** The Deck List has changes that aren't saved, so there is nothing to check. */
  | { kind: "unsaved" };

/**
 * The result in a deck header's "Standard · ✓ Legal" group: a button that opens the results dialog. The result's status
 * is said in words; its mark and colour only repeat it.
 *
 * With `onRetry` it is one button that keeps focus while the state changes: it stays enabled while a check is on its
 * way or changes aren't saved, with presses ignored, and tries again after a failed one. Without it, it is disabled until there is a result.
 */
export function FormatResultButton({
  label,
  state,
  counted = false,
  onOpen,
  onRetry,
  buttonRef,
}: {
  /** The Format's name. */
  label: string;
  state: ResultState;
  /** Shows the issue count beside the standing, not only in the button's name. */
  counted?: boolean;
  onOpen: () => void;
  onRetry?: () => void;
  /** The button, for focus return when the results dialog closes. */
  buttonRef: RefObject<HTMLButtonElement | null>;
}) {
  const result = state.kind === "ready" ? state.result : null;
  const status = result && statusOf(result.status);
  // What the status line says, and when it says it anew. Its words are the Format and its standing, with no issue
  // count, so what it holds is never out of date: they change only when the Format does (a deliberate change, whose
  // result arrives after `result` has been null) or the standing does (an edit made the Deck legal or not legal).
  // Ordinary edits that leave the standing as it was, even ones that change the issue count, and the moments a Deck
  // List edit is on its way, leave the line exactly as it is: it is never blanked and redrawn, so an edit isn't followed
  // by a second announcement. The count is on the result button (its name and its text), always current.
  // An edit that flips the standing does announce the new one beside the edit's own message: an intentional exception
  // to one announcement per edit (owner decision, m12 s4), since it is the one fact an edit can change about the Deck.
  // A failed check is said each time it fails; the keyed span below makes the same words new again. Changes that can't be
  // saved take the words away until the next check: nothing says when that will be.
  const text = status
    ? `${label}: ${status.text}`
    : state.kind === "failed"
      ? `${label}: Couldn't check`
      : state.kind === "unsaved"
        ? ""
        : null;
  const error = state.kind === "failed" ? state.error : null;
  const [said, setSaid] = useState({ id: 0, text: "", error: null as unknown });
  if (text !== null && (said.text !== text || said.error !== error))
    setSaid({ id: said.id + 1, text, error });
  return (
    <>
      <span aria-hidden="true" className="px-0.5 text-text-subtle">
        ·
      </span>
      <button
        ref={buttonRef}
        type="button"
        disabled={!onRetry && !result}
        aria-disabled={
          (onRetry && !result && state.kind !== "failed") || undefined
        }
        aria-label={
          result && status
            ? `${status.text}${words(result)}. Show the ${label} result`
            : state.kind === "failed"
              ? `Couldn't check. Retry the ${label} result`
              : state.kind === "unsaved"
                ? `Not checked yet: ${label} result`
                : `Checking the ${label} result`
        }
        onClick={() => {
          if (result) onOpen();
          else if (state.kind === "failed") onRetry?.();
        }}
        className={`${counted ? `${WRAPPING_PART} text-left` : `${RESULT_PART} whitespace-nowrap`} inline-flex items-center gap-1 rounded-r-round pl-1 pr-3 hover:bg-surface-selected disabled:cursor-progress ${
          state.kind === "unsaved"
            ? "aria-disabled:cursor-default"
            : "aria-disabled:cursor-progress"
        } ${result ? STATUS_TEXT[result.status] : "text-text-muted"}`}
      >
        {result && status ? (
          <>
            <span aria-hidden="true">{status.mark}</span>
            {counted ? status.text + words(result) : status.text}
          </>
        ) : state.kind === "failed" ? (
          "Couldn't check. Retry"
        ) : state.kind === "unsaved" ? (
          "Not checked yet"
        ) : (
          "Checking…"
        )}
      </button>
      {/* Says the result when the Format or the Deck's standing changes; the button's own text changes silently. Not
          tied to a change in flight, so it is not cleared and drawn again around an ordinary edit. */}
      <span role="status" className="sr-only">
        {said.text && <span key={said.id}>{said.text}</span>}
      </span>
    </>
  );
}
