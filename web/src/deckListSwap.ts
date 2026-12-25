import { keepPlace, type LineMove } from "./deckListOrder";

/** One total of a batch Deck List change, in the wire's shape. */
type LineTotal = { edition_id: string; quantity: string };

/** A swap's batch and the inverse batch that Undo sends: totals, as the batch route takes them, and the moves that keep a
 * switched line's place (#880). */
export type SwapBatch = {
  changes: LineTotal[];
  moves: LineMove[];
  inverse: LineTotal[];
  inverseMoves: LineMove[];
};

/** A swap's batch, for both games: the line lowered by `count` copies (0 removes it) and the owned Edition's line, `listed`
 * on the Deck List now, raised by as many (from 0 adds it, in the line's place, or just after it while it keeps copies).
 * Its Undo puts a removed line back in the place of a line the swap added. */
export function swapChanges(
  line: LineTotal,
  owned: { edition_id: string; count: string; listed: string }
): SwapBatch {
  const count = BigInt(owned.count);
  const quantity = BigInt(line.quantity);
  const listed = BigInt(owned.listed);
  const added = listed === 0n;
  return {
    changes: [
      { edition_id: line.edition_id, quantity: (quantity - count).toString() },
      { edition_id: owned.edition_id, quantity: (listed + count).toString() },
    ],
    moves: added ? [keepPlace(line.edition_id, owned.edition_id)] : [],
    inverse: [
      { edition_id: line.edition_id, quantity: line.quantity },
      { edition_id: owned.edition_id, quantity: owned.listed },
    ],
    inverseMoves:
      added && quantity === count
        ? [keepPlace(owned.edition_id, line.edition_id)]
        : [],
  };
}
