import { useRef, useState } from "react";
import { FormatResultButton, RESULT_GROUP } from "../../ui/FormatResultButton";
import { FormatResultsDialog } from "../../ui/FormatResultsDialog";
import { place } from "./catalog";
import type { DeckCheck } from "./deckCheck";
import type { DeckLine } from "./decks";
import type { DeckChecking } from "./useDeckCheck";

/** The deck builder's "Standard · ✓ Legal" and the dialog it opens. Standard is Riftbound's only Format, so its name is
 * plain text where Pokémon has a menu. */
export function StandardResult({
  checking: { state, retry, resultOn, key },
  lines,
}: {
  checking: DeckChecking;
  /** The Deck List's lines, to name the cards an issue concerns. */
  lines: readonly DeckLine[];
}) {
  const button = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  // An open dialog outlives the check it was opened on: its date and the disclaimer stay while the next one reads.
  const [last, setLast] = useState<DeckCheck | null>(null);
  if (state.kind === "ready" && state.check !== last) setLast(state.check);
  if (state.kind === "none") return null;
  return (
    <>
      <div role="group" aria-label="Standard result" className={RESULT_GROUP}>
        <span className="inline-flex min-h-control items-center pl-3 pr-1 text-control font-medium phone:min-h-control-phone">
          Standard
        </span>
        <FormatResultButton
          label="Standard"
          state={
            state.kind === "ready"
              ? { kind: "ready", result: state.check.result }
              : state
          }
          counted
          onOpen={() => setOpen(true)}
          onRetry={retry}
          buttonRef={button}
        />
      </div>
      {last && (
        <FormatResultsDialog
          open={open}
          onClose={() => setOpen(false)}
          returnFocus={button}
          label="Standard"
          today={last.result}
          todayState={state.kind === "unsaved" ? "checking" : state.kind}
          disclaimer={last.disclaimer}
          names={
            new Map(
              lines.map(({ edition }) => [
                edition.id,
                `${edition.name} (${place(edition)} · ${edition.finish})`,
              ])
            )
          }
          readOn={resultOn}
          readKey={key}
          onRetry={retry}
        />
      )}
    </>
  );
}
