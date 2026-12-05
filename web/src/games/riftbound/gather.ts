import type { GatherItem, PickRow, PickSource } from "./decks";
import { quantity, type Quantity } from "./quantity";

/**
 * Gather's rows as the dialog draws and confirms them, mirrored from Pokémon's gatherModel over Riftbound's Pick List.
 * Each row is a Deck List line with copies owned elsewhere. Its source picker offers the server's suggestion, which may
 * take copies from several Locations, and each Location that holds the card. One Location gives as many copies as the
 * row needs, up to what it holds; copies it can't cover stay where they are for a later Gather. Counts are BigInts.
 */

/** The picker's value: the server's suggestion, or one source's Location id. */
export type GatherChoice = typeof SUGGESTED | string;
export const SUGGESTED = "suggested";

/** Copies one source gives for a row, and copies another Deck would newly lack for its own Deck List. */
export type GatherTake = {
  source: PickSource;
  copies: bigint;
  shortBy: bigint;
};

const suggestedSources = (row: PickRow) =>
  row.sources.filter((source) => source.suggested !== "0");

/** The picker's starting value: the suggestion when it uses several Locations, otherwise its one Location. */
export function defaultChoice(row: PickRow): GatherChoice {
  const used = suggestedSources(row);
  return used.length === 1 ? used[0].locationId : SUGGESTED;
}

/** Whether the picker offers the suggestion as its own option (it uses more than one Location). */
export const offersSuggestion = (row: PickRow) =>
  suggestedSources(row).length > 1;

/** Whether a choice kept from an earlier read still names an option of this row. */
export const stillOffered = (row: PickRow, choice: GatherChoice) =>
  choice === SUGGESTED
    ? offersSuggestion(row)
    : row.sources.some((source) => source.locationId === choice);

/** What each source gives for a row under a choice, leaving out sources that give nothing. */
export function takesFor(row: PickRow, choice: GatherChoice): GatherTake[] {
  if (choice === SUGGESTED)
    return suggestedSources(row).map((source) => ({
      source,
      copies: BigInt(source.suggested),
      shortBy: BigInt(source.shortBy),
    }));
  const source = row.sources.find((item) => item.locationId === choice);
  if (!source) return takesFor(row, defaultChoice(row));
  const available = BigInt(source.available);
  const copies =
    BigInt(row.elsewhere) < available ? BigInt(row.elsewhere) : available;
  if (copies <= 0n) return [];
  const spare = available - BigInt(source.committed);
  return [
    {
      source,
      copies,
      shortBy: source.deck && copies > spare ? copies - spare : 0n,
    },
  ];
}

export const rowCopies = (takes: readonly GatherTake[]) =>
  takes.reduce((total, take) => total + take.copies, 0n);

/** The Gather items for these rows, each under its choice. */
export function gatherItems(
  rows: readonly PickRow[],
  choices: ReadonlyMap<string, GatherChoice>
): GatherItem[] {
  return rows.flatMap((row) =>
    takesFor(row, choices.get(row.editionId) ?? defaultChoice(row)).map(
      (take) => ({
        sourceId: take.source.locationId,
        editionId: row.editionId,
        quantity: quantity(take.copies),
        expectedVersion: take.source.version,
      })
    )
  );
}

/** A source as Gather names it: its path, with "(Deck)" after another Deck's. */
export const sourceLabel = (source: PickSource) =>
  source.deck ? `${source.path} (Deck)` : source.path;

/** Where a row's copies come from: "2 from Binder · 1 from Box". */
export const takesText = (takes: readonly GatherTake[]) =>
  takes
    .map((take) => `${take.copies} from ${sourceLabel(take.source)}`)
    .join(" · ");

/** "1 copy" or "3 copies". */
export const copiesText = (count: bigint | Quantity) =>
  `${count} ${count.toString() === "1" ? "copy" : "copies"}`;

/** "1 Location" or "6 Locations". */
export const locationsText = (count: number) =>
  `${count} ${count === 1 ? "Location" : "Locations"}`;
