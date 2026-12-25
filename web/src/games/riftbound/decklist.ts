import type { TreeNode } from "../../location_generated";
import type { WriteOptions } from "./collection";
import { sum, ZERO, type Quantity } from "./quantity";
import { movesAfterChanges, type LineMove } from "../../deckListOrder";

/**
 * Decklist Import and the Deck List's text export, as Pokémon's (web/src/games/pokemon/decks/import) without a Target
 * Format, owned copies, prices or a marketplace format. The API reads the paste (api/app/core/decks/decklist_import.py with
 * Riftbound's grammar and matcher); nothing here parses text. A review is stateless: the dialog posts the text again
 * with the collector's fixes after every fix. Creating sends the reviewed Editions; Replace sends the review's batch
 * through the Deck List changes route at the reviewed revision, with the moves that put the Deck List in the pasted
 * list's order (#880), and its Undo is the inverse batch.
 */

export type DecklistCard = {
  printingId: string;
  name: string;
  setCode: string;
  setName: string;
  number: string;
};
export type DecklistStatus =
  "matched" | "by_name" | "picked" | "ambiguous" | "not_found" | "dropped";
export type DecklistLine = {
  line: number;
  text: string;
  section: string | null;
  quantity: Quantity;
  name: string;
  setCode: string | null;
  number: string | null;
  status: DecklistStatus;
  card: DecklistCard | null;
  candidates: DecklistCard[];
  editions: { editionId: string; finish: string }[];
  editionId: string | null;
};
export type DecklistEntry = { editionId: string; quantity: Quantity };
export type DecklistReplace = {
  deckId: string;
  name: string;
  listRevision: number;
  /** The Deck List at that revision; Undo restores it. */
  current: DecklistEntry[];
  /** The batch saving sends: the new list's totals, then 0 for each current line it doesn't name. */
  changes: DecklistEntry[];
};
export type DecklistReview = {
  lines: DecklistLine[];
  ignored: { line: number; text: string }[];
  /** What creating sends: the resolved lines merged by Edition. */
  deckList: DecklistEntry[];
  cards: Quantity;
  toResolve: number;
  replace: DecklistReplace | null;
};
export type DecklistFix = { line: number } & (
  { drop: true } | { printingId: string } | { editionId: string }
);
/** A collector's choice for one line: a card (at its default Edition) or one Edition. */
export type Pick = { printingId: string } | { editionId: string };

/** The API refused a review and read nothing: `code` is its error code. */
export class DecklistRefused extends Error {
  constructor(readonly code: string) {
    super(code);
  }
}

export interface DeckLists {
  readonly owner: string;
  review(
    input: { text: string; fixes: DecklistFix[]; deckId?: string },
    signal: AbortSignal
  ): Promise<DecklistReview>;
  importDeck(
    input: { name: string; lines: DecklistEntry[] },
    options: WriteOptions
  ): Promise<{ location: TreeNode; ownerRevision: number }>;
  /** The Deck List as text, and its copies, exact. */
  exportText(
    deckId: string,
    signal: AbortSignal
  ): Promise<{ text: string; copies: Quantity }>;
}

/** The most changes one Deck List batch takes (the API's MAX_DECK_LIST_CHANGES): new lines plus removed lines. */
export const MAX_DECK_LIST_CHANGES = 200;

export const needsYou = (line: DecklistLine) =>
  line.status === "ambiguous" || line.status === "not_found";

const SECTIONS: readonly [string, string][] = [
  ["legend", "Legend"],
  ["champion", "Champion"],
  ["main", "Main Deck"],
  ["battlefield", "Battlefields"],
  ["rune", "Runes"],
  ["sideboard", "Sideboard"],
  ["none", "No Section"],
];

/** The sections in a fixed order, each with its lines in paste order and its cards (lines not dropped, from the
 * lines, never a header's number). Sections with no line are left out. */
export function sectionsOf(lines: readonly DecklistLine[]) {
  return SECTIONS.map(([key, label]) => {
    const inSection = lines.filter((line) => (line.section ?? "none") === key);
    const cards = sum(
      inSection
        .filter((line) => line.status !== "dropped")
        .map((line) => line.quantity)
    );
    return { key, label, cards, lines: inSection };
  }).filter((section) => section.lines.length > 0);
}

export const plural = (
  count: number | Quantity,
  one: string,
  many = `${one}s`
) => `${count} ${String(count) === "1" ? one : many}`;

/** A card as the review names it: "Fiery Blade · OGN 027/298". */
export const cardText = (card: DecklistCard) =>
  `${card.name} · ${card.setCode || card.setName} ${card.number}`;

const pasted = (line: DecklistLine) =>
  [line.setCode, line.number].filter(Boolean).join(" ");

/** The pill beside a line, or null for a plain match. A name match is plain when the line named no set: that is how
 * most lists name their cards. */
export function statusText(line: DecklistLine): string | null {
  switch (line.status) {
    case "by_name":
      return line.setCode ? "Matched by name" : null;
    case "picked":
      return "Picked";
    case "ambiguous":
      return "Pick one";
    case "not_found":
      return "Not found";
    case "dropped":
      return "Dropped";
    default:
      return null;
  }
}

/** Why a line needs the collector, or how it was matched when that isn't what the line said. */
export function noteText(line: DecklistLine): string | null {
  const named = [line.name, pasted(line)].filter(Boolean).join(" ");
  switch (line.status) {
    case "not_found":
      return `${named} isn't in the Catalog. Drop the line to save the rest.`;
    case "ambiguous":
      return `${named} could be ${plural(line.candidates.length, "card")}: pick the one on your list.`;
    case "by_name":
      return line.setCode
        ? `Matched by name, because no card has ${pasted(line)}.`
        : null;
    default:
      return null;
  }
}

/** The fixes the review is posted with, in line order: a dropped line sends only its drop, so Restore brings back the
 * card it was picked as. */
export function fixesFor(
  picks: ReadonlyMap<number, Pick>,
  drops: ReadonlySet<number>
): DecklistFix[] {
  const lines = [...new Set([...picks.keys(), ...drops])].sort((a, b) => a - b);
  return lines.map((line) =>
    drops.has(line)
      ? { line, drop: true as const }
      : { line, ...picks.get(line)! }
  );
}

/** Characters as the API counts them (code points), so an emoji counts once. */
export const characters = (text: string) => Array.from(text).length;
/** The API's IMPORT_TOO_LONG limit. */
export const MAX_PASTE_CHARACTERS = 20_000;

/** A review the gateway refused for its size (413), whose limit isn't the API's character count. */
export const BODY_TOO_LARGE = "BODY_TOO_LARGE";

/** What the collector reads when a review is refused, by the API's error code. */
export function reviewErrorText(code: string): string {
  switch (code) {
    case "IMPORT_TOO_LONG":
      return "This paste is over 20,000 characters. Paste one decklist at a time.";
    case BODY_TOO_LARGE:
      return "This paste is too long to check. Paste one decklist at a time.";
    case "IMPORT_TOO_MANY_LINES":
      return "This paste has more than 200 card lines, more than a Deck List can hold.";
    case "INVALID_FIX":
    case "EDITION_UNAVAILABLE":
    case "PRINTING_UNAVAILABLE":
      return "That card can't be used any more. Pick another.";
    case "DECK_NOT_FOUND":
      return "This Deck doesn't exist, or it was deleted.";
    default:
      return "The list couldn't be checked. Try again.";
  }
}

/** True when a refused review was the collector's last fix, which the dialog takes back. */
export const fixRefused = (code: string) =>
  code === "INVALID_FIX" ||
  code === "EDITION_UNAVAILABLE" ||
  code === "PRINTING_UNAVAILABLE";

/** The moves a Replace sends after its changes, so the Deck List reads in the pasted list's order. */
export const replaceMoves = (replace: DecklistReplace): LineMove[] =>
  movesAfterChanges(
    replace.current.map((row) => row.editionId),
    replace.changes.map((row) => [row.editionId, row.quantity !== ZERO]),
    replace.changes
      .filter((row) => row.quantity !== ZERO)
      .map((row) => row.editionId)
  );

/** Why saving a Replace is unavailable: the batch is over the cap. */
export const tooManyText = (replace: DecklistReplace) =>
  `This replaces ${replace.changes.length} Deck List lines; one save changes at most ${MAX_DECK_LIST_CHANGES}.`;

/** What a Replace answered STALE_DECK_LIST says, above the review it read again. */
export const STALE_REPLACE_TEXT =
  "This Deck's list changed after you checked it. The review is up to date now: check it and save again.";
