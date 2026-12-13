import { expect, test } from "vitest";
import { POKEMON_DECK_GROUPING } from "../deckGroups";
import { deckLine, groupLines, deckListModel } from "./deckListModel";
import type { DeckListLine, DeckDetail } from "../decks_generated";

function line(
  name: string,
  quantity: string,
  card_kind: DeckListLine["card_kind"]
) {
  return deckLine(
    {
      edition_id: name,
      identity_id: name,
      name,
      quantity,
      in_deck: "0",
      set_name: "Set",
      collector_number: "1",
      descriptor: {},
      card_kind,
      trainer_type: null,
      evolves_from: "Charmander",
      evolution_root: "Charmander",
      evolution_stage: 1,
    } as DeckListLine,
    undefined
  );
}

test("Pokémon share a fixed group in the Deck List's order, regardless of copies or evolution", () => {
  const groups = groupLines(
    [
      line("Charizard", "1", "pokemon"),
      line("Energy", "10", "energy"),
      line("Pikachu", "2", "pokemon"),
      line("Charmander", "2", "pokemon"),
    ],
    POKEMON_DECK_GROUPING
  );
  expect(groups.map(({ title }) => title)).toEqual(["Pokémon", "Energy"]);
  expect(groups[0].lines.map(({ line }) => line.name)).toEqual([
    "Charizard",
    "Pikachu",
    "Charmander",
  ]);
  expect(groups[0].copies).toBe(5n);
});

const names = (groups: ReturnType<typeof groupLines>) =>
  groups[0].lines.map((l) => l.line.name);
test("deckListModel shows the lines in the order the Deck detail returns them (#880)", () => {
  const detail = {
    deck_list: {
      lines: [line("A", "2", "pokemon").line, line("B", "3", "pokemon").line],
    },
    ownership: [],
  } as unknown as DeckDetail;
  expect(names(deckListModel(detail, POKEMON_DECK_GROUPING).groups)).toEqual([
    "A",
    "B",
  ]);
});
