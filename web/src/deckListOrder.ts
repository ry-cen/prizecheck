/**
 * Deck List order (#880), for both games' deck builders. The server keeps each line where it was added: a new line goes
 * to the end, a quantity change keeps its place, and a line removed and added again goes to the end. A batch Deck List
 * change (POST /decks/{id}/deck-list/changes) may also carry `moves`, each putting one line just before or just after
 * another, applied in turn after its changes. These pure helpers work out what a batch does to the order, so an Undo
 * can put every line back where it was.
 */

/** One reorder: the wire shape of both games' `DeckListMove`. */
export type LineMove = {
  edition_id: string;
  side: "before" | "after";
  anchor_edition_id: string;
};

/** A batch's changes, in its order: each changed Edition and whether it stays listed. */
export type ListedChanges = readonly (readonly [
  editionId: string,
  listed: boolean,
])[];

/** The most moves one batch takes (the API's MAX_DECK_LIST_CHANGES, which caps the changes too). */
export const MAX_MOVES = 200;

/** `order` after a batch's changes, as the server applies them. `changes` names each changed Edition, in the batch's
 * order, and whether it stays listed: a line that doesn't leaves, a new line goes to the end in the order named, and any
 * other line keeps its place. */
export function orderAfterChanges(
  order: readonly string[],
  changes: ListedChanges
): string[] {
  const leaving = new Set(
    changes.filter(([, listed]) => !listed).map(([id]) => id)
  );
  const result = order.filter((id) => !leaving.has(id));
  const present = new Set(result);
  for (const [id, listed] of changes)
    if (listed && !present.has(id)) {
      result.push(id);
      present.add(id);
    }
  return result;
}

/** Whether the server would take `move` on `order`: both lines are there, and they are two lines. */
export function movable(order: readonly string[], move: LineMove): boolean {
  return (
    move.edition_id !== move.anchor_edition_id &&
    order.includes(move.edition_id) &&
    order.includes(move.anchor_edition_id)
  );
}

/** `order` after each move in turn, as the server applies them. A move the server would refuse (`movable`) is skipped
 * here; the server refuses the whole batch. */
export function applyMoves(
  order: readonly string[],
  moves: readonly LineMove[]
): string[] {
  const result = [...order];
  for (const move of moves) {
    if (!movable(result, move)) continue;
    result.splice(result.indexOf(move.edition_id), 1);
    const anchor = result.indexOf(move.anchor_edition_id);
    result.splice(
      move.side === "after" ? anchor + 1 : anchor,
      0,
      move.edition_id
    );
  }
  return result;
}

/** The positions in `values` of one longest strictly increasing run (patience sorting). */
function longestIncreasing(values: readonly number[]): Set<number> {
  const tails: number[] = []; // index in `values` of the smallest tail of each run length
  const previous: number[] = new Array(values.length).fill(-1);
  values.forEach((value, index) => {
    let low = 0;
    let high = tails.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (values[tails[middle]] < value) low = middle + 1;
      else high = middle;
    }
    if (low > 0) previous[index] = tails[low - 1];
    tails[low] = index;
  });
  const kept = new Set<number>();
  for (
    let index = tails.length ? tails[tails.length - 1] : -1;
    index >= 0;
    index = previous[index]
  )
    kept.add(index);
  return kept;
}

/**
 * Moves that turn `from` into `to`, two orders of the same lines. The longest run of lines already in `to`'s order stays
 * where it is; each other line, in `to`'s order, goes just after the line before it in `to`, or before the first line.
 * So one move puts back a line that was moved alone, and a line removed and listed again goes back to its place.
 */
export function movesBetween(
  from: readonly string[],
  to: readonly string[]
): LineMove[] {
  const rank = new Map(to.map((id, index) => [id, index]));
  const staying = longestIncreasing(from.map((id) => rank.get(id) ?? -1));
  const kept = new Set(from.filter((_, index) => staying.has(index)));
  const moves: LineMove[] = [];
  let current = [...from];
  to.forEach((id, index) => {
    if (kept.has(id)) return;
    const at = current.indexOf(id);
    const move: LineMove | null =
      index > 0
        ? current[at - 1] === to[index - 1]
          ? null
          : { edition_id: id, side: "after", anchor_edition_id: to[index - 1] }
        : at === 0
          ? null
          : { edition_id: id, side: "before", anchor_edition_id: current[0] };
    if (!move) return;
    moves.push(move);
    current = applyMoves(current, [move]);
  });
  return moves;
}

/** The moves a batch sends after `changes` so that `order` reads as `target` (a Replace: the pasted list's order). */
export function movesAfterChanges(
  order: readonly string[],
  changes: ListedChanges,
  target: readonly string[]
): LineMove[] {
  return movesBetween(orderAfterChanges(order, changes), target);
}

/** An Undo's moves: after its inverse `changes` on the order the batch answered (`after`), every line back in its place
 * `before`. None when that takes more moves than one batch takes; the Undo then restores the copies only. */
export function restoringMoves(
  after: readonly string[],
  changes: ListedChanges,
  before: readonly string[]
): LineMove[] {
  const moves = movesAfterChanges(after, changes, before);
  return moves.length <= MAX_MOVES ? moves : [];
}

/** The moves of `moves` the server would take on `order`, in turn, leaving out any that would leave the order as it is,
 * at most `limit` of them; none when together they leave it as it is. `taken` counts the moves looked at, kept or left
 * out. */
export function effectiveMoves(
  order: readonly string[],
  moves: readonly LineMove[],
  limit = MAX_MOVES
): { moves: LineMove[]; taken: number } {
  let current = [...order];
  const kept: LineMove[] = [];
  let taken = 0;
  for (const move of moves) {
    if (kept.length === limit) break;
    taken++;
    if (!movable(current, move)) continue;
    const next = applyMoves(current, [move]);
    if (next.every((id, index) => id === current[index])) continue;
    kept.push(move);
    current = next;
  }
  const same = current.every((id, index) => id === order[index]);
  return { moves: same ? [] : kept, taken };
}
