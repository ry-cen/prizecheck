import { describe, expect, it } from "vitest";
import { indexLocations, type StockedNode } from "../../workspace/locationTree";
import { defaultChoices, planSort } from "../../workspace/sortLocation";
import { SORT_SETUPS, type PileType, type RiftboundSortCard } from "./sorting";

const [bySet, byType] = SORT_SETUPS;
const tree = indexLocations<StockedNode>([
  {
    id: "unsorted",
    name: "Unsorted",
    kind: "storage_leaf",
    parent_id: null,
    version: 1,
    depth: 1,
    copy_count: "9",
  },
]);
const card = (
  editionId: string,
  type: PileType | null,
  copies = 1n,
  set = "origins"
): RiftboundSortCard => ({
  editionId,
  version: 3,
  copies,
  setName: `Set ${set}`,
  imageUrl: null,
  facts: { set_id: set, type },
});
const plan = (setup: typeof bySet, cards: RiftboundSortCard[]) =>
  planSort(setup, defaultChoices(setup), cards, "unsorted", tree);

describe("Riftbound's Sorting Setups", () => {
  it("sends each card type to its own Location, and a card with another type or none to Other Cards", () => {
    const cards = [
      card("rune", "Rune"),
      card("unknown", null),
      card("legend", "Legend"),
      card("unit", "Unit"),
      card("gear", "Gear"),
      card("spell", "Spell"),
      card("field", "Battlefield"),
    ];
    const { items, create, ready } = plan(byType, cards);
    const names = new Map(create.map(({ key, name }) => [key, name]));
    expect(ready).toBe(true);
    expect(
      items.map(({ editionId, to }) => [
        editionId,
        "key" in to ? names.get(to.key) : to.id,
      ])
    ).toEqual([
      ["legend", "Legends"],
      ["unit", "Units"],
      ["spell", "Spells"],
      ["gear", "Gear"],
      ["field", "Battlefields"],
      ["rune", "Runes"],
      ["unknown", "Other Cards"],
    ]);
  });

  it("puts one Location per set in a Binder", () => {
    const { create, items } = plan(bySet, [
      card("a", "Unit", 2n, "origins"),
      card("b", null, 1n, "spirit"),
      card("c", "Rune", 1n, "origins"),
    ]);
    const [binder, ...sets] = create;
    expect(binder).toMatchObject({ name: "Binder", parent: null });
    expect(sets.map(({ name, parent }) => [name, parent])).toEqual([
      ["Set origins", { key: binder.key }],
      ["Set spirit", { key: binder.key }],
    ]);
    expect(items.map(({ editionId, to }) => [editionId, to])).toEqual([
      ["a", { key: sets[0].key }],
      ["b", { key: sets[1].key }],
      ["c", { key: sets[0].key }],
    ]);
  });

  it("moves the largest quantity a Holding can have, exactly", () => {
    const most = 9223372036854775807n;
    for (const setup of SORT_SETUPS) {
      const { items, moving } = plan(setup, [
        card("a", "Unit", most),
        card("b", "Unit", 1n),
      ]);
      expect(items.map((item) => item.quantity)).toEqual([most, 1n]);
      expect(moving).toBe(most + 1n);
    }
  });

  it("offers nothing about price, trading or Decks", () => {
    const words = SORT_SETUPS.flatMap(({ name, piles }) => [
      name,
      ...piles.flatMap((pile) => [pile.label, pile.location_name]),
    ]).join(" ");
    expect(words).not.toMatch(/trade|price|value|deck|rarity/i);
    expect(plan(byType, [card("a", "Unit")]).deckNeed).toBe(0n);
  });
});
