import { expect, test } from "vitest";
import {
  applyMoves,
  effectiveMoves,
  movable,
  movesBetween,
  orderAfterChanges,
} from "./deckListOrder";

test("a batch's changes keep each line's place, drop a line set to 0 and add new lines at the end in order", () => {
  expect(
    orderAfterChanges(
      ["a", "b", "c"],
      [
        ["e", true],
        ["b", false],
        ["a", true],
        ["d", true],
      ]
    )
  ).toEqual(["a", "c", "e", "d"]);
});

test("moves apply in turn, before or after their anchor, and one the server would refuse is skipped", () => {
  expect(
    applyMoves(
      ["a", "b", "c", "d"],
      [
        { edition_id: "d", side: "before", anchor_edition_id: "b" },
        { edition_id: "a", side: "after", anchor_edition_id: "c" },
        { edition_id: "x", side: "after", anchor_edition_id: "c" },
        { edition_id: "b", side: "after", anchor_edition_id: "b" },
      ]
    )
  ).toEqual(["d", "b", "c", "a"]);
  expect(
    movable(["a"], { edition_id: "a", side: "after", anchor_edition_id: "a" })
  ).toBe(false);
});

test("one move puts back a line that was moved alone, wherever it went", () => {
  const order = ["a", "b", "c", "d", "e"];
  for (const id of order)
    for (const anchor of order)
      for (const side of ["before", "after"] as const) {
        if (id === anchor) continue;
        const moved = applyMoves(order, [
          { edition_id: id, side, anchor_edition_id: anchor },
        ]);
        const back = movesBetween(moved, order);
        expect(applyMoves(moved, back)).toEqual(order);
        expect(back.length).toBeLessThanOrEqual(1);
      }
});

test("a line removed and listed again, which the server puts at the end, goes back to its place in one move", () => {
  const relisted = orderAfterChanges(
    orderAfterChanges(["a", "b", "c"], [["a", false]]),
    [["a", true]]
  );
  expect(relisted).toEqual(["b", "c", "a"]);
  expect(movesBetween(relisted, ["a", "b", "c"])).toEqual([
    { edition_id: "a", side: "before", anchor_edition_id: "b" },
  ]);
});

test("any order turns into any other order of the same lines", () => {
  let seed = 7;
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const shuffled = (items: string[]) => {
    const copy = [...items];
    for (let index = copy.length - 1; index > 0; index--) {
      const other = Math.floor(random() * (index + 1));
      [copy[index], copy[other]] = [copy[other], copy[index]];
    }
    return copy;
  };
  for (let run = 0; run < 300; run++) {
    const lines = Array.from({ length: 1 + (run % 12) }, (_, i) => `l${i}`);
    const from = shuffled(lines);
    const to = shuffled(lines);
    const moves = movesBetween(from, to);
    expect(applyMoves(from, moves)).toEqual(to);
    expect(moves.length).toBeLessThan(Math.max(lines.length, 1));
  }
  expect(movesBetween(["a", "b"], ["a", "b"])).toEqual([]);
  expect(movesBetween([], [])).toEqual([]);
});

test("only moves that change the order are kept, up to the limit, counting every move looked at", () => {
  const order = ["a", "b", "c"];
  expect(
    effectiveMoves(
      order,
      [
        { edition_id: "b", side: "after", anchor_edition_id: "a" },
        { edition_id: "x", side: "after", anchor_edition_id: "a" },
        { edition_id: "c", side: "before", anchor_edition_id: "a" },
        { edition_id: "a", side: "after", anchor_edition_id: "b" },
        { edition_id: "b", side: "before", anchor_edition_id: "c" },
      ],
      1
    )
  ).toEqual({
    moves: [{ edition_id: "c", side: "before", anchor_edition_id: "a" }],
    taken: 3,
  });
});

test("moves that together leave the order as it is are all left out", () => {
  expect(
    effectiveMoves(
      ["a", "b", "c"],
      [
        { edition_id: "a", side: "after", anchor_edition_id: "b" },
        { edition_id: "a", side: "before", anchor_edition_id: "b" },
      ]
    )
  ).toEqual({ moves: [], taken: 2 });
});
