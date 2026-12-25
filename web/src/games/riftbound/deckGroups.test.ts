import { expect, test } from "vitest";
import type { Edition } from "./catalog";
import { deckGroups, reorderGroup } from "./deckGroups";
import type { DeckLine } from "./decks";
import { quantity } from "./quantity";

const line = (id: string, ...types: string[]): DeckLine => ({
  edition: { id, name: id, finish: "Normal", types } as Edition,
  quantity: quantity(1),
  inDeck: quantity(0),
  elsewhere: quantity(0),
  notOwned: quantity(1),
});
const grouped = (lines: DeckLine[]) =>
  deckGroups(lines).map((group) => [
    group.title,
    group.lines.map((l) => l.edition.id),
  ]);

test("each Card Type has its group, in the fixed order, and a Signature card joins its broad type's", () => {
  expect(
    grouped([
      line("unknown"),
      line("token", "Token"),
      line("rune", "Rune"),
      line("field", "Battlefield"),
      line("signature spell", "Signature Spell"),
      line("spell", "Spell"),
      line("signature gear", "Signature Gear"),
      line("gear", "Gear"),
      line("signature unit", "Signature Unit"),
      line("unit", "Unit"),
      line("champion", "Champion Unit"),
      line("legend", "Legend"),
    ])
  ).toEqual([
    ["Legend", ["legend"]],
    ["Champion Units", ["champion"]],
    ["Units", ["signature unit", "unit"]],
    ["Gear", ["signature gear", "gear"]],
    ["Spells", ["signature spell", "spell"]],
    ["Battlefields", ["field"]],
    ["Runes", ["rune"]],
    ["Other Cards", ["token"]],
    ["Card Type Unknown", ["unknown"]],
  ]);
});

test("a card with several types is in the first group that takes one, whatever order they come in", () => {
  expect(
    grouped([
      line("a", "Unit", "Champion Unit"),
      line("b", "Spell", "Gear"),
      line("c", "Token", "Rune"),
    ])
  ).toEqual([
    ["Champion Units", ["a"]],
    ["Gear", ["b"]],
    ["Runes", ["c"]],
  ]);
});

test("every line is in exactly one group, in the order given", () => {
  const types = [["Spell"], ["Unit"], [], ["Token"], ["Unit", "Gear"]];
  const lines = Array.from({ length: 30 }, (_, i) =>
    line(String(i), ...types[i % types.length])
  );
  const groups = deckGroups(lines);
  expect(
    groups
      .flatMap((group) => group.lines)
      .map((l) => Number(l.edition.id))
      .sort((a, b) => a - b)
  ).toEqual(lines.map((_, i) => i));
  for (const group of groups) {
    const order = group.lines.map((l) => lines.indexOf(l));
    expect(order).toEqual([...order].sort((a, b) => a - b));
  }
  expect(deckGroups([])).toEqual([]);
});

test("a reorder names a line with its finish, among its own group only", () => {
  const [units] = deckGroups([line("Scout", "Unit"), line("Bolt", "Spell")]);
  expect(reorderGroup(units)).toEqual({
    key: "unit",
    lines: [{ id: "Scout", name: "Scout Normal" }],
  });
});
