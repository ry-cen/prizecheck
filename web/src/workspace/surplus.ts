import { MoveError } from "../moves_generated";

/**
 * A Deck's surplus copies and Put away (#180), for both games. Surplus copies are physically in the Deck but cut from
 * its Deck List: copies beyond a line's quantity, or every copy of an Edition with no line. Quantities are base-10
 * strings on the wire and may exceed 2^53, so counts are BigInts.
 */

/** One Edition's surplus copies in this Deck. */
export type SurplusCard = {
  editionId: string;
  name: string;
  /** "Alpha Set · 25 · Normal" */
  edition: string;
  imageUrl: string | null;
  quantity: bigint;
  /** The Deck's Holding version, the Move's expected_version. */
  version: number;
};

/** One item of the Put away Move: the manifest API's item shape, from the Deck. */
export type PutAwayItem = {
  source_id: string;
  edition_id: string;
  /** Decimal string, as the manifest API expects. */
  quantity: string;
  expected_version: number;
};

const collator = new Intl.Collator("en", { numeric: true });

/** Surplus cards in the order they are listed: by name, then set, collector number and Edition id. */
export function surplusOrder<T>(
  rows: readonly T[],
  of: (row: T) => {
    name: string;
    set: string;
    number: string;
    editionId: string;
  }
): T[] {
  return [...rows].sort((left, right) => {
    const a = of(left);
    const b = of(right);
    return (
      collator.compare(a.name, b.name) ||
      collator.compare(a.set, b.set) ||
      collator.compare(a.number, b.number) ||
      a.editionId.localeCompare(b.editionId)
    );
  });
}

/** Surplus copies across the cards. */
export function surplusTotal(cards: readonly SurplusCard[]): bigint {
  return cards.reduce((total, card) => total + card.quantity, 0n);
}

/** The Put away Move's items: every surplus copy of each card, from the Deck. */
export function putAwayItems(
  deckId: string,
  cards: readonly SurplusCard[]
): PutAwayItem[] {
  return cards.map((card) => ({
    source_id: deckId,
    edition_id: card.editionId,
    quantity: card.quantity.toString(),
    expected_version: card.version,
  }));
}

/** "1 copy", "3 copies", "25,000 copies". */
export function copiesText(count: bigint): string {
  return `${count.toLocaleString("en-US")} ${count === 1n ? "copy" : "copies"}`;
}

/** A pile's (Piles) or row's (Rows) accessible name and hover title. */
export function surplusPileLabel(card: SurplusCard): string {
  return `${card.name}, ${card.edition}: ${copiesText(card.quantity)} surplus, in this Deck, not on the Deck List`;
}

/** How a failed Put away is reported and recovered. */
export type PutAwayFailure = {
  /** Shown in the Put away dialog. */
  text: string;
  /** The outcome is unknown (no answer or a server error): a retry reuses the same manifest and key. */
  retrySame: boolean;
  /** Read the Deck again, so the surplus and its versions are current. */
  refreshDeck: boolean;
  /** Read the Location tree again (the destination went away). */
  refreshTree: boolean;
};

/** The dialog's message for a failed Put away to `destination` (a Location path). It always says whether anything
 * moved. */
export function putAwayFailure(
  error: unknown,
  destination: string
): PutAwayFailure {
  const result = (
    text: string,
    refreshDeck = false,
    refreshTree = false
  ): PutAwayFailure => ({ text, retrySame: false, refreshDeck, refreshTree });
  if (!(error instanceof MoveError) || error.status >= 500)
    return {
      text: "Put away may not have finished. Try again to check safely: nothing moves twice.",
      retrySame: true,
      refreshDeck: false,
      refreshTree: false,
    };
  switch (error.code) {
    case "STALE_HOLDING":
    case "INSUFFICIENT_QUANTITY":
      return result(
        "These copies changed since the Deck was read, so nothing moved. The Deck has been refreshed: check the surplus and try again.",
        true
      );
    case "QUANTITY_OVERFLOW":
      return result(
        `${destination} can't hold that many copies, so nothing moved.`
      );
    case "SAME_LOCATION":
      return result(`These copies are already in ${destination}.`);
    case "LOCATION_NOT_FOUND":
      return error.detail.destination_id
        ? result(
            `${destination} can no longer hold cards, so nothing moved. Choose another Location.`,
            true,
            true
          )
        : result("This Deck can no longer hold cards, so nothing moved.", true);
    case "MOVE_MANIFEST_EXPIRED":
    case "MOVE_MANIFEST_NOT_FOUND":
      return result(
        "This Put away took too long to prepare, so nothing moved. Try again."
      );
    case "REPLAY_OUTCOME_UNAVAILABLE":
      return result(
        "Put away may have already finished. The Deck has been refreshed: check it before trying again.",
        true,
        true
      );
    default:
      return result("Put away couldn't be completed, so nothing moved.", true);
  }
}
