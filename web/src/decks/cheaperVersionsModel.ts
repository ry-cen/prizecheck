import type { DeckListChange } from "../decks_generated";
import type { CheaperLine, CheaperSaving } from "../prices_generated";

/**
 * "Save $9.50 with cheaper versions" for a saving the server worked out (#794), with "(5/6 priced)" when some of the
 * copies still needed have no price, as the Deck's cost line marks it. Null when there is nothing to save or the
 * prices couldn't be read.
 */
export function savingText(saving: CheaperSaving | undefined): string | null {
  if (!saving || saving.status !== "priced" || saving.amount === "0")
    return null;
  const priced = saving.priced_copies ?? "0";
  const total = saving.total_copies ?? "0";
  const coverage = priced === total ? "" : ` (${priced}/${total} priced)`;
  return `Save ${saving.display_amount} with cheaper versions${coverage}`;
}

/** Per Edition, the change in copies the chosen switches make: each named line less its copies, each cheaper line
 * plus them. */
export function switchDeltas(
  lines: readonly CheaperLine[]
): Map<string, bigint> {
  const deltas = new Map<string, bigint>();
  for (const line of lines) {
    const copies = BigInt(line.copies);
    const named = line.named.edition_id;
    const cheaper = line.cheaper.edition_id;
    deltas.set(named, (deltas.get(named) ?? 0n) - copies);
    deltas.set(cheaper, (deltas.get(cheaper) ?? 0n) + copies);
  }
  return deltas;
}

/** The chosen switches as one Deck List batch of totals, from the copies each Edition is listed for now, and the
 * inverse batch Undo sends. */
export function switchChanges(lines: readonly CheaperLine[]): {
  changes: DeckListChange[];
  inverse: DeckListChange[];
} {
  const listed = new Map<string, bigint>();
  for (const line of lines)
    for (const side of [line.named, line.cheaper])
      listed.set(side.edition_id, BigInt(side.listed));
  const changes: DeckListChange[] = [];
  const inverse: DeckListChange[] = [];
  for (const [edition, delta] of switchDeltas(lines)) {
    const was = listed.get(edition)!;
    changes.push({ edition_id: edition, quantity: (was + delta).toString() });
    inverse.push({ edition_id: edition, quantity: was.toString() });
  }
  return { changes, inverse };
}

const MICRO = 1_000_000n;

function micros(amount: string): bigint {
  const [whole, fraction = ""] = amount.split(".");
  return BigInt(whole) * MICRO + BigInt(fraction.padEnd(6, "0"));
}

/** "$9.50" for the chosen switches' exact savings, rounded once, half up to cents, as the server rounds them. */
export function totalSaving(lines: readonly CheaperLine[]): string {
  const sum = lines.reduce((total, line) => total + micros(line.saving), 0n);
  if (sum > 0n && sum < MICRO / 100n) return "<$0.01";
  const cents = (sum + MICRO / 200n) / (MICRO / 100n);
  const dollars = (cents / 100n).toLocaleString("en-US");
  return `$${dollars}.${(cents % 100n).toString().padStart(2, "0")}`;
}

/** The toast's words for an applied set of switches. */
export function switchedMessage(
  lines: readonly CheaperLine[],
  deckName?: string
): string {
  const copies = lines.reduce((total, line) => total + BigInt(line.copies), 0n);
  const words = `${copies} ${copies === 1n ? "copy" : "copies"}`;
  return `Switched ${words} to cheaper versions${deckName ? ` in ${deckName}` : ""}.`;
}
