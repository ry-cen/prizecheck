import { useRef, useState } from "react";

/** A new cover pick: `editionId` null clears it, `expectedEditionId` is the pick the page last read. */
export type CoverChange = {
  editionId: string | null;
  expectedEditionId: string | null;
  idempotencyKey: string;
};

/** What came of a cover change. All but `saved` and `unknown` are refusals that changed nothing: the pick is another one
 * now (`changed`), the card left the Deck List (`unlisted`) or the Deck is gone (`missing`). */
export type CoverOutcome =
  | { kind: "saved"; coverId: string | null }
  | { kind: "changed" | "unlisted" | "missing" | "unknown" };

/**
 * Set as cover (#291) in a copy's sheet, for both games: sets the Deck's cover card, or clears it when the card already
 * is the cover. The command is checked against the cover the page last read, so a cover changed elsewhere re-reads the
 * Deck and says so. A retry after a failed request reuses its key.
 */
export function useDeckCover(options: {
  /** The cover the collector picked, or null while it is automatic. */
  coverId: string | null;
  /** Sends the change, with the game's refusals as outcomes. */
  save: (change: CoverChange) => Promise<CoverOutcome>;
  beginCommand: () => () => void;
  onCover: (editionId: string | null) => void;
  /** Gives the Deck it loaded, or nothing if it failed or a newer read took over. */
  reread: () => Promise<unknown>;
  onMissing: () => void;
}): {
  busy: boolean;
  messageFor: (editionId: string) => string;
  toggle: (editionId: string) => Promise<void>;
  reset: () => void;
} {
  const { coverId, save, beginCommand, onCover, reread, onMissing } = options;
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{
    editionId: string;
    text: string;
  } | null>(null);
  const failed = useRef<CoverChange | null>(null);

  async function toggle(editionId: string) {
    if (busy) return;
    const target = coverId === editionId ? null : editionId;
    const retry = failed.current;
    const change =
      retry && retry.editionId === target && retry.expectedEditionId === coverId
        ? retry
        : {
            editionId: target,
            expectedEditionId: coverId,
            idempotencyKey: crypto.randomUUID(),
          };
    failed.current = null;
    setBusy(true);
    setMessage(null);
    const say = (text: string) => setMessage({ editionId, text });
    const settle = beginCommand();
    try {
      const outcome = await save(change);
      switch (outcome.kind) {
        case "saved":
          onCover(outcome.coverId);
          say(
            target
              ? "This card is now the Deck's cover."
              : "This card is no longer the Deck's cover."
          );
          settle();
          break;
        case "unlisted":
          await reread();
          say(
            "This card is no longer on the Deck List, so it can't be the cover."
          );
          break;
        case "changed":
          say(
            (await reread())
              ? "This Deck's cover changed somewhere else, so nothing changed. It's up to date now: try again."
              : "This Deck's cover changed somewhere else, so nothing changed."
          );
          break;
        case "missing":
          onMissing();
          break;
        case "unknown":
          failed.current = change;
          say(
            "The cover couldn't be changed. Check your connection and try again."
          );
          settle();
      }
    } finally {
      setBusy(false);
    }
  }

  return {
    busy,
    messageFor: (editionId) =>
      message && message.editionId === editionId ? message.text : "",
    toggle,
    reset: () => setMessage(null),
  };
}
