import type { CompetitionWarning, SurplusHolding } from "../decks_generated";
import {
  copiesText,
  surplusOrder,
  type SurplusCard,
} from "../../../workspace/surplus";
import { variantLabel } from "../variantLabel";
import type { DeckLine } from "./deckListModel";

/**
 * The deck builder's surplus group and competition warning (#180), from one Deck read (GET /api/decks/{id}). Pure.
 *
 * Surplus copies are physically in the Deck but cut from its Deck List: copies beyond a line's quantity, or every copy
 * of an Edition with no line. They never count toward the Deck List. The competition warning names the other Decks
 * whose Deck Lists count the same spare copies as a line of this Deck.
 *
 * Quantities are base-10 strings on the wire and may exceed 2^53, so counts are BigInts.
 */

/** A Spread shows one tile per surplus copy up to this many; an Edition with more is drawn as one pile. */
export const SURPLUS_SPREAD_LIMIT = 60n;

const collator = new Intl.Collator("en", { numeric: true });

/** Every surplus Edition, by name, then set, collector number and Edition id. */
export function surplusCards(rows: readonly SurplusHolding[]): SurplusCard[] {
  return surplusOrder(rows, (row) => ({
    name: row.name,
    set: row.set_name,
    number: row.collector_number,
    editionId: row.edition_id,
  })).map((row) => ({
    editionId: row.edition_id,
    name: row.name,
    edition: `${row.set_name} · ${row.collector_number} · ${variantLabel(row.descriptor)}`,
    imageUrl: row.image_url,
    quantity: BigInt(row.quantity),
    version: row.version,
  }));
}

/**
 * The Put away dialog's progress after `done` of `total` cards are staged, in batches of `batch`: null once the last
 * batch is in (the commit's own text follows) and for a list that fits in one batch (nothing to report between).
 */
export function stagedText(
  done: number,
  total: number,
  batch: number
): string | null {
  if (total <= batch || done >= total) return null;
  return `Prepared ${done.toLocaleString("en-US")} of ${total.toLocaleString("en-US")} cards…`;
}

/** A Spread tile's accessible name and hover title. */
export function surplusCopyLabel(card: SurplusCard, ordinal: number): string {
  return `${card.name}, ${card.edition}, surplus copy ${ordinal} of ${card.quantity}: in this Deck, not on the Deck List`;
}

/** One other Deck in a competition warning. */
export type CompetingDeckNote = {
  deckId: string;
  name: string;
  /** Copies that Deck holds for its own line: never spare. */
  inDeck: bigint;
  /** Copies that Deck counts as owned elsewhere, as this Deck does. */
  elsewhere: bigint;
};

/** One line of this Deck whose owned-elsewhere copies other Decks count too. */
export type CompetitionNote = {
  editionId: string;
  name: string;
  /** "Alpha Set · 25 · Normal", or "" when the line isn't in the read (never, in practice). */
  edition: string;
  /** Copies no Deck's line holds: loose copies and copies Decks hold beyond their lines. */
  spare: bigint;
  /** Copies every Deck listing the Edition counts as owned elsewhere, this Deck included; more than `spare`. */
  counted: bigint;
  decks: CompetingDeckNote[];
};

/** The competition warnings, by the line's name and Edition, each naming the other Decks in the server's order. */
export function competitionNotes(
  warnings: readonly CompetitionWarning[],
  lines: readonly DeckLine[]
): CompetitionNote[] {
  const byEdition = new Map(lines.map((line) => [line.line.edition_id, line]));
  return warnings
    .map((warning) => {
      const line = byEdition.get(warning.edition_id);
      return {
        editionId: warning.edition_id,
        name: line?.line.name ?? "A card",
        edition: line
          ? `${line.line.set_name} · ${line.line.collector_number} · ${line.variant}`
          : "",
        spare: BigInt(warning.spare),
        counted: BigInt(warning.counted_elsewhere),
        decks: warning.decks.map((deck) => ({
          deckId: deck.deck_id,
          name: deck.name,
          inDeck: BigInt(deck.in_deck),
          elsewhere: BigInt(deck.elsewhere),
        })),
      };
    })
    .sort(
      (a, b) =>
        collator.compare(a.name, b.name) ||
        collator.compare(a.edition, b.edition) ||
        a.editionId.localeCompare(b.editionId)
    );
}

/** "4 copies are counted as owned elsewhere, but only 3 are spare." */
export function competitionSummary(note: CompetitionNote): string {
  const counted = `${copiesText(note.counted)} ${note.counted === 1n ? "is" : "are"} counted as owned elsewhere`;
  const spare =
    note.spare === 0n
      ? "none are spare"
      : note.spare === 1n
        ? "only 1 is spare"
        : `only ${note.spare.toLocaleString("en-US")} are spare`;
  return `${counted}, but ${spare}.`;
}

/** What the other Deck does with the copies: "Deck B also counts 2 as owned elsewhere", "Deck C holds 1 for its own
 * Deck List", or both. */
export function competingDeckText(deck: CompetingDeckNote): string {
  const parts = [
    deck.elsewhere > 0n &&
      `also counts ${deck.elsewhere.toLocaleString("en-US")} as owned elsewhere`,
    deck.inDeck > 0n &&
      `holds ${deck.inDeck.toLocaleString("en-US")} for its own Deck List`,
  ].filter(Boolean);
  return `${deck.name} ${parts.length ? parts.join(" and ") : "lists this card too"}`;
}
