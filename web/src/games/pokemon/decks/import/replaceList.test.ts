import { expect, test } from "vitest";
import type { ImportReplace } from "../../decks_generated";
import { replaceMoves, undoChanges, undoMoves } from "./replaceList";

const line = (edition_id: string, quantity: string) => ({
  edition_id,
  quantity,
});

// The Deck List reads a, b, c; the pasted list reads d, c, a, and drops b.
const replace = {
  deck_id: "deck",
  name: "Deck",
  deck_list_revision: 3,
  current: [line("a", "1"), line("b", "2"), line("c", "1")],
  changes: [line("d", "1"), line("c", "1"), line("a", "2"), line("b", "0")],
  surplus: [],
} as unknown as ImportReplace;

test("saving moves the Deck List into the pasted list's order", () => {
  // After the changes the list reads a, c, d (d added at the end, b gone); two moves make it d, c, a.
  expect(replaceMoves(replace)).toEqual([
    { edition_id: "c", side: "after", anchor_edition_id: "d" },
    { edition_id: "a", side: "after", anchor_edition_id: "c" },
  ]);
});

test("a paste already in the Deck List's order sends no moves", () => {
  expect(
    replaceMoves({
      ...replace,
      changes: [line("a", "4"), line("b", "2"), line("c", "1")],
    })
  ).toEqual([]);
});

test("Undo puts back every total and the order before", () => {
  expect(undoChanges(replace)).toEqual([
    line("d", "0"),
    line("c", "1"),
    line("a", "1"),
    line("b", "2"),
  ]);
  // Undo's changes leave c, a, b (d gone, b re-added at the end); one move makes it a, b, c.
  expect(undoMoves(replace, ["d", "c", "a"])).toEqual([
    { edition_id: "c", side: "after", anchor_edition_id: "b" },
  ]);
});
