import { useCallback } from "react";
import type { FormatResult } from "../../ui/formatResult";
import type { DeckCheck, DeckChecks } from "./deckCheck";
import type { DeckEdits } from "./deckEdits";
import { deckKey, type DeckReader } from "./decks";
import { useRead } from "./read";

export type DeckCheckState =
  /** Nothing to check: a new Deck that doesn't exist yet, or one an edit found deleted. */
  | { kind: "none" }
  /** A Deck List change is waiting for Retry. */
  | { kind: "unsaved" }
  | { kind: "checking" }
  | { kind: "failed"; error: unknown }
  /** The check of the Deck List as it is on the page. */
  | { kind: "ready"; check: DeckCheck };

export type DeckChecking = {
  state: DeckCheckState;
  retry: () => void;
  /** The result on another date, for the Deck List as it is on the page. */
  resultOn: (asOf: string, signal: AbortSignal) => Promise<FormatResult>;
  /** Names the Deck List `resultOn` answers about. */
  key: string;
};

/**
 * The Deck's check against Standard, for one Deck List revision at a time: read while the Deck is `shown`, and again
 * whenever the saved revision changes.
 */
export function useDeckCheck({
  checks,
  reader,
  edits,
  shown,
}: {
  checks?: DeckChecks;
  reader: Pick<DeckReader, "deck">;
  edits: DeckEdits;
  shown: boolean;
}): DeckChecking {
  const deckId = edits.detail.location.id;
  const revision = edits.detail.listRevision;
  const key = JSON.stringify([
    deckKey(checks?.owner ?? "", deckId),
    "standard",
    revision,
  ]);
  const read = useCallback(
    async (asOf: string | undefined, signal: AbortSignal) => {
      const check = await checks!.check(deckId, asOf, signal);
      // The Deck List changed elsewhere. Reading the Deck brings the page to the new revision, which is checked anew.
      if (check.listRevision > revision && !edits.busy) {
        const fresh = await edits.withCover(reader.deck(deckId, signal));
        if (fresh && !signal.aborted) edits.acceptRead(fresh);
      }
      if (check.listRevision !== revision)
        throw new Error("The check is about another Deck List revision");
      return check;
    },
    [checks, reader, edits, deckId, revision]
  );
  const exists = !!checks && !!deckId && !edits.gone;
  const today = useRead(
    key,
    useCallback((signal) => read(undefined, signal), [read]),
    exists && shown && !edits.busy
  );
  const state: DeckCheckState = !exists
    ? { kind: "none" }
    : edits.canRetry
      ? { kind: "unsaved" }
      : edits.busy || today.refreshing
        ? { kind: "checking" }
        : today.failed
          ? { kind: "failed", error: today.error }
          : today.value
            ? { kind: "ready", check: today.value }
            : { kind: "checking" };
  return {
    state,
    retry: today.retry,
    resultOn: async (asOf, signal) => (await read(asOf, signal)).result,
    key,
  };
}
