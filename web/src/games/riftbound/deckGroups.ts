import type { ReorderGroup } from "../../ui/useLineReorder";
import type { DeckLine } from "./decks";

/** The Deck List's card-type groups (#950), in order. A card with several types goes to the first group here that takes
 * one of them. */
const GROUPS = [
  { kind: "legend", title: "Legend", types: ["Legend"] },
  { kind: "champion", title: "Champion Units", types: ["Champion Unit"] },
  { kind: "unit", title: "Units", types: ["Unit", "Signature Unit"] },
  { kind: "gear", title: "Gear", types: ["Gear", "Signature Gear"] },
  { kind: "spell", title: "Spells", types: ["Spell", "Signature Spell"] },
  { kind: "battlefield", title: "Battlefields", types: ["Battlefield"] },
  { kind: "rune", title: "Runes", types: ["Rune"] },
  { kind: "other", title: "Other Cards", types: [] },
  { kind: "unknown", title: "Card Type Unknown", types: [] },
] as const satisfies readonly {
  kind: string;
  title: string;
  types: readonly string[];
}[];

export type DeckGroupKind = (typeof GROUPS)[number]["kind"];

export type DeckGroup = {
  kind: DeckGroupKind;
  title: string;
  lines: DeckLine[];
};

function kindOf(types: readonly string[]): DeckGroupKind {
  if (!types.length) return "unknown";
  return (
    GROUPS.find((group) =>
      (group.types as readonly string[]).some((type) => types.includes(type))
    )?.kind ?? "other"
  );
}

/** The lines by card type: every line in one group, in the order given, and no empty group. */
export function deckGroups(lines: readonly DeckLine[]): DeckGroup[] {
  return GROUPS.map(({ kind, title }) => ({
    kind,
    title,
    lines: lines.filter((line) => kindOf(line.edition.types) === kind),
  })).filter((group) => group.lines.length > 0);
}

/** A group's lines as a reorder names them (#880), with the finish, as every line's controls are: two finishes of one
 * card are two lines. */
export function reorderGroup(group: DeckGroup): ReorderGroup {
  return {
    key: group.kind,
    lines: group.lines.map((l) => ({
      id: l.edition.id,
      name: `${l.edition.name} ${l.edition.finish}`,
    })),
  };
}
