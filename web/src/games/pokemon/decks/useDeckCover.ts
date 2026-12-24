import { DeckError, setDeckCover } from "../decks_generated";
import {
  useDeckCover as useCover,
  type CoverChange,
  type CoverOutcome,
} from "../../../ui/useDeckCover";

async function save(
  deckId: string,
  { editionId, expectedEditionId, idempotencyKey }: CoverChange
): Promise<CoverOutcome> {
  try {
    const result = await setDeckCover(deckId, {
      edition_id: editionId,
      expected_edition_id: expectedEditionId,
      idempotency_key: idempotencyKey,
    });
    return { kind: "saved", coverId: result.cover_edition_id };
  } catch (cause) {
    const status = cause instanceof DeckError ? cause.status : null;
    if (status === 404) return { kind: "missing" };
    if (status !== 409) return { kind: "unknown" };
    return {
      kind:
        (cause as DeckError).code === "COVER_NOT_ON_DECK_LIST"
          ? "unlisted"
          : "changed",
    };
  }
}

/** Set as cover (#291) through the Pokémon API. `coverId` is `detail.cover_edition_id ?? null`. */
export function useDeckCover({
  deckId,
  ...options
}: { deckId: string } & Omit<Parameters<typeof useCover>[0], "save">) {
  return useCover({ ...options, save: (change) => save(deckId, change) });
}
