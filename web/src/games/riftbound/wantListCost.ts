import {
  useWantListCost as useSharedWantListCost,
  type WantListPins,
} from "../../prices/WantListCost";
import type { DeckWants, WantList } from "./decks";

/** What a cost names of the Want List it was captured with. */
export const wantListPins = (
  list: Pick<
    WantList,
    "deckId" | "counting" | "settingsRevision" | "ownerRevision" | "listsDigest"
  >
): WantListPins => ({
  deck_id: list.deckId,
  want_list_counting: list.counting,
  settings_revision: list.settingsRevision,
  owner_revision: list.ownerRevision,
  deck_lists_digest: list.listsDigest,
});

/** The shared cost read (prices/WantListCost.tsx) with Riftbound's Want List. */
export const useWantListCost = (
  wants: DeckWants,
  list: WantList | null,
  onChanged: () => void
) =>
  useSharedWantListCost({
    list,
    pins: wantListPins,
    read: (deckId, signal) => wants.wantListCost(deckId, signal),
    onChanged,
  });
