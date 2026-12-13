import { useRef } from "react";
import { Check, TriangleAlert } from "lucide-react";
import { Button } from "./Button";
import { Icon } from "./Icon";

/** Where one kind of change a page saves by itself stands: on its way, saved, or not saved. A failure's `retry` sends
 * it again; null when nothing can be sent again, or when the page already offers Try again where it explains it.
 * `draft`: a new Deck with nothing saved yet, which saves once it has a name or a card (#874). */
export type SaveState =
  | { kind: "draft" }
  | { kind: "saving" }
  | { kind: "saved" }
  | { kind: "failed"; retry: (() => void) | null };

export const SAVED: SaveState = { kind: "saved" };
export const DRAFT: SaveState = { kind: "draft" };

/** One state for every kind of change a page saves: a failure first, since it needs the collector, then anything on
 * its way, else saved. Try again sends every failure that can be sent again. */
export function combineSaves(states: readonly SaveState[]): SaveState {
  const failed = states.flatMap((state) =>
    state.kind === "failed" ? [state] : []
  );
  if (failed.length) {
    const retries = failed.flatMap((state) =>
      state.retry ? [state.retry] : []
    );
    return {
      kind: "failed",
      retry: retries.length
        ? () => {
            for (const retry of retries) retry();
          }
        : null,
    };
  }
  return states.some((state) => state.kind === "saving")
    ? { kind: "saving" }
    : SAVED;
}

/** The save label beside a page's title (the deck builder's Deck name): "Saving…", "Saved", or "Not saved" with Try
 * again; a new Deck says when it saves. Not a live region: each change already says its outcome, in a toast or beside the control that made it. */
export function SaveStatus({ state }: { state: SaveState }) {
  const label = useRef<HTMLSpanElement>(null);
  return (
    <span
      ref={label}
      // Try again leaves as it sends: focus waits on the label, which then reads Saving… and Saved.
      tabIndex={-1}
      data-save-status={state.kind}
      className={`inline-flex min-h-control shrink-0 items-center gap-1.5 text-meta outline-none phone:min-h-control-phone ${state.kind === "failed" ? "text-warning" : "text-text-subtle"}`}
    >
      {state.kind === "draft" ? (
        "Saves when you name it or add a card"
      ) : state.kind === "saving" ? (
        "Saving…"
      ) : state.kind === "saved" ? (
        <>
          <Icon icon={Check} size={14} />
          Saved
        </>
      ) : (
        <>
          <Icon icon={TriangleAlert} size={14} />
          Not saved
          {state.retry && (
            <Button
              variant="quiet"
              onClick={() => {
                label.current?.focus();
                state.retry?.();
              }}
            >
              Try again
            </Button>
          )}
        </>
      )}
    </span>
  );
}
