import { useCallback } from "react";
import type { DeckDetail, DeckWants } from "./decks";
import { useRead } from "./read";

/**
 * What one Deck still needs, from its own Want List: how many copies and which, how they are counted, and the versions
 * to switch to. One read serves the Complete Deck panel and the export. It is read again whenever the Deck, its Deck List
 * or the Collection has moved.
 */
export function useDeckNeeds(
  wants: DeckWants | undefined,
  detail: DeckDetail,
  active: boolean
) {
  const deckId = detail.location.id;
  const { value, failed, refreshing, retry } = useRead(
    JSON.stringify([
      "riftbound",
      wants?.owner,
      "deck-needs",
      deckId,
      detail.listRevision,
      detail.ownerRevision,
    ]),
    useCallback((signal) => wants!.wantList(deckId, signal), [wants, deckId]),
    active && !!wants
  );
  return {
    list: value ?? undefined,
    section: value?.sections.find((section) => section.deckId === deckId),
    loading: active && value === undefined && !failed,
    failed: !!failed,
    refreshing,
    retry,
  };
}
export type DeckNeeds = ReturnType<typeof useDeckNeeds>;
