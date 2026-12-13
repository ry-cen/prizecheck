import { useState, type ReactNode } from "react";
import { DeckError, editDeck, type TreeNode } from "../decks_generated";
import {
  useRename,
  type HeadingFieldState,
  type RenameAttempt,
  type RenameOutcome,
} from "../../../ui/HeadingField";
import type { SaveState } from "../../../ui/SaveStatus";

/**
 * The deck builder's Deck name (#291, #875): the title is a HeadingField, and leaving it or Enter renames the Deck.
 * The rename is an ordinary edit of the Deck, checked against its version; Try again after a request with no answer
 * sends the same name, version and key. The new name shows at once and is announced. A new Deck that doesn't exist yet
 * (#874) is created with the name instead (`create`, useNewDeck's `named`).
 */
export function useDeckRename(options: {
  deckId: string;
  /** detail.deck, or a new Deck's as created; null before it exists. */
  deck: TreeNode | null;
  create: (attempt: RenameAttempt) => Promise<RenameOutcome>;
  beginCommand: () => () => void;
  onRenamed: (deck: TreeNode) => void;
  reread: () => Promise<unknown>;
  onMissing: () => void;
}): { field: HeadingFieldState; save: SaveState; status: ReactNode } {
  const { deckId, deck, create, beginCommand, onRenamed, reread, onMissing } =
    options;
  const [announcement, setAnnouncement] = useState("");
  const rename = useRename({
    name: deck?.name ?? "",
    version: deck?.version ?? 0,
    send: async ({ name, version, key }): Promise<RenameOutcome> => {
      setAnnouncement("");
      if (!deck) {
        const outcome = await create({ name, version, key });
        if (outcome.kind === "saved") setAnnouncement(`Saved ${name}.`);
        return outcome;
      }
      const settle = beginCommand();
      try {
        const result = await editDeck(deckId, {
          name,
          version,
          idempotency_key: key,
        });
        onRenamed(result.location);
        setAnnouncement(`Renamed the Deck to ${result.location.name}.`);
        // A rename moves the owner revision, which Export checks: read the Deck once more so it carries the new one.
        void reread();
        return { kind: "saved" };
      } catch (cause) {
        if (
          cause instanceof DeckError &&
          cause.code === "LOCATION_NAME_CONFLICT"
        ) {
          settle();
          return {
            kind: "refused",
            final: true,
            message: "Choose a different Deck name.",
          };
        }
        if (
          cause instanceof DeckError &&
          cause.code === "INVALID_LOCATION_NAME"
        ) {
          settle();
          return {
            kind: "refused",
            final: true,
            message: "That name can't be used. Choose a different Deck name.",
          };
        }
        if (cause instanceof DeckError && cause.status === 409) {
          // The re-read gives the Deck it loaded, or nothing if it failed or a newer read took over.
          const fresh = await reread();
          return {
            kind: "refused",
            final: false,
            message: fresh
              ? "This Deck changed somewhere else, so it wasn't renamed. It's up to date now: try again."
              : "This Deck changed somewhere else, so it wasn't renamed.",
          };
        }
        if (cause instanceof DeckError && cause.status === 404) {
          onMissing();
          return { kind: "gone" };
        }
        settle();
        return {
          kind: "unknown",
          message:
            "The Deck couldn't be renamed. Check your connection and try again.",
        };
      }
    },
  });
  const status = (
    <p role="status" className="sr-only">
      {announcement}
    </p>
  );
  return { ...rename, status };
}
