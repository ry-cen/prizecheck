/**
 * Deck List order (#880), for both games' deck builders. The server keeps each line where it was added: a new line goes
 * to the end, a quantity change keeps its place, and a line removed and added again goes to the end. A batch Deck List
 * change (POST /decks/{id}/deck-list/changes) may also carry `moves`, each putting one line just before or just after
 * another, applied in turn after its changes; a line the batch removes may still be a move's anchor, and the moved line
 * then takes its place, which is how a swap keeps the line's place. These pure helpers work out what a batch does to the
 * order, so an Undo can put every line back where it was, and what a reorder in the deck builder sends.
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

/** The move that keeps a switched line's place (a swap, a switch to a cheaper version): the Edition switched `to`, which
 * the same batch adds, goes just after the one switched `from`, and so takes its place when the batch removes it. An
 * Undo keeps the place the other way round: `keepPlace(to, from)`. */
export function keepPlace(from: string, to: string): LineMove {
  return { edition_id: to, side: "after", anchor_edition_id: from };
}

/** The most moves one batch takes (the API's MAX_DECK_LIST_CHANGES, which caps the changes too). */
export const MAX_MOVES = 200;

/** The order a batch's moves apply to, as the server builds it: `order` with the batch's new lines at the end, in the
 * order named, and the lines it removes still in their places (`gone`), so a move may anchor on one. `changes` names
 * each changed Edition, in the batch's order, and whether it stays listed. */
export function orderBeforeMoves(
  order: readonly string[],
  changes: ListedChanges
): { order: string[]; gone: ReadonlySet<string> } {
  const result = [...order];
  const present = new Set(order);
  const gone = new Set<string>();
  for (const [id, listed] of changes)
    if (!listed) {
      if (present.has(id)) gone.add(id);
    } else if (!present.has(id)) {
      result.push(id);
      present.add(id);
    }
  return { order: result, gone };
}

const without = (order: readonly string[], gone: ReadonlySet<string>) =>
  gone.size ? order.filter((id) => !gone.has(id)) : [...order];

const sameOrder = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((id, index) => id === b[index]);

/** `order` after a batch's changes, as the server applies them: a line that doesn't stay listed leaves, a new line goes
 * to the end in the order named, and any other line keeps its place. */
export function orderAfterChanges(
  order: readonly string[],
  changes: ListedChanges
): string[] {
  const before = orderBeforeMoves(order, changes);
  return without(before.order, before.gone);
}

/** Whether the server would take `move` on `order`: both lines are there, they are two lines, and the moved one isn't
 * `gone` (a line the batch removes, there only to anchor a move). */
export function movable(
  order: readonly string[],
  move: LineMove,
  gone: ReadonlySet<string> = NONE
): boolean {
  return (
    move.edition_id !== move.anchor_edition_id &&
    !gone.has(move.edition_id) &&
    order.includes(move.edition_id) &&
    order.includes(move.anchor_edition_id)
  );
}

const NONE: ReadonlySet<string> = new Set();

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

/** The moves of `moves` a batch with `changes` can send after them on `order`: those the server would take, in turn,
 * leaving out any that would leave the order as it is, at most `limit` of them; none when together they leave it as it
 * is. `taken` counts the moves looked at, kept or left out. */
export function batchMoves(
  order: readonly string[],
  changes: ListedChanges,
  moves: readonly LineMove[],
  limit = MAX_MOVES
): { moves: LineMove[]; taken: number } {
  const { order: start, gone } = orderBeforeMoves(order, changes);
  let current = start;
  const kept: LineMove[] = [];
  let taken = 0;
  for (const move of moves) {
    if (kept.length === limit) break;
    taken++;
    if (!movable(current, move, gone)) continue;
    const next = applyMoves(current, [move]);
    if (sameOrder(without(next, gone), without(current, gone))) continue;
    kept.push(move);
    current = next;
  }
  const same = sameOrder(without(current, gone), without(start, gone));
  return { moves: same ? [] : kept, taken };
}

/** A reorder in the deck builder: one line of a card-type group, just before or just after `anchor`, another line of
 * that group. Lines never move between groups. */
export type GroupMove = { side: LineMove["side"]; anchor: string };

/** The move that takes `id` one place earlier (`-1`) or later (`1`) in `group` (its lines' Edition ids, in order); null
 * at the group's start or end. */
export function stepMove(
  group: readonly string[],
  id: string,
  step: -1 | 1
): GroupMove | null {
  const at = group.indexOf(id);
  const anchor = at < 0 ? undefined : group[at + step];
  return anchor === undefined
    ? null
    : { side: step < 0 ? "before" : "after", anchor };
}

/** `move` for `id` in `group`, or null when it would leave the line where it is (a drop just beside itself). */
export function changingMove(
  group: readonly string[],
  id: string,
  move: GroupMove
): GroupMove | null {
  const line: LineMove = {
    edition_id: id,
    side: move.side,
    anchor_edition_id: move.anchor,
  };
  if (!movable(group, line)) return null;
  return sameOrder(applyMoves(group, [line]), group) ? null : move;
}

/** What a reorder says for a screen reader, from the group's order after it: "Moved Iono after Boss's Orders.", or
 * "Moved Iono before Arven." once it is first. */
export function movedText(
  group: readonly string[],
  id: string,
  name: (id: string) => string
): string {
  const at = group.indexOf(id);
  return at > 0
    ? `Moved ${name(id)} after ${name(group[at - 1])}.`
    : `Moved ${name(id)} before ${name(group[at + 1])}.`;
}
