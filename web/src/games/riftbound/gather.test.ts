import { describe, expect, it } from "vitest";
import type { PickRow, PickSource } from "./decks";
import { defaultChoice, gatherItems, SUGGESTED, takesFor } from "./gather";
import { parseQuantity, type Quantity } from "./quantity";

const q = (text: string) => parseQuantity(text) as Quantity;
const source = (
  locationId: string,
  available: string,
  suggested: string,
  extra: Partial<PickSource> = {}
): PickSource => ({
  locationId,
  path: locationId,
  deck: false,
  available: q(available),
  committed: q("0"),
  version: 7,
  suggested: q(suggested),
  shortBy: q("0"),
  ...extra,
});
const row = (elsewhere: string, sources: PickSource[]): PickRow => ({
  editionId: "sprite",
  elsewhere: q(elsewhere),
  sources,
});

describe("Gather", () => {
  it("starts on the suggestion when it takes from several Locations, and confirms its copies from each", () => {
    const picks = row("4", [
      source("Unsorted", "3", "3"),
      source("Shelf", "2", "1"),
    ]);
    expect(defaultChoice(picks)).toBe(SUGGESTED);
    expect(gatherItems([picks], new Map())).toEqual([
      {
        sourceId: "Unsorted",
        editionId: "sprite",
        quantity: "3",
        expectedVersion: 7,
      },
      {
        sourceId: "Shelf",
        editionId: "sprite",
        quantity: "1",
        expectedVersion: 7,
      },
    ]);
  });

  it("starts on the one Location a suggestion uses", () => {
    const picks = row("2", [
      source("Shelf", "5", "2"),
      source("Box", "1", "0"),
    ]);
    expect(defaultChoice(picks)).toBe("Shelf");
  });

  it("takes as many copies as the line needs from one chosen Location, up to what it holds", () => {
    const picks = row("4", [
      source("Unsorted", "3", "3"),
      source("Shelf", "2", "1"),
    ]);
    expect(gatherItems([picks], new Map([["sprite", "Shelf"]]))).toEqual([
      {
        sourceId: "Shelf",
        editionId: "sprite",
        quantity: "2",
        expectedVersion: 7,
      },
    ]);
    expect(
      gatherItems([row("1", picks.sources)], new Map([["sprite", "Unsorted"]]))
    ).toEqual([
      {
        sourceId: "Unsorted",
        editionId: "sprite",
        quantity: "1",
        expectedVersion: 7,
      },
    ]);
  });

  it("says how short another Deck is left, and never for loose storage", () => {
    const evening = source("Evening deck", "3", "0", {
      deck: true,
      committed: q("2"),
    });
    const loose = source("Shelf", "3", "3", { committed: q("2") });
    const picks = row("3", [loose, evening]);
    expect(takesFor(picks, "Evening deck")).toMatchObject([
      { copies: 3n, shortBy: 2n },
    ]);
    expect(takesFor(picks, "Shelf")).toMatchObject([
      { copies: 3n, shortBy: 0n },
    ]);
  });

  it("counts copies above 2^53 exactly", () => {
    const huge = "9007199254740993";
    const picks = row(huge, [source("Unsorted", huge, huge)]);
    expect(gatherItems([picks], new Map())[0].quantity).toBe(huge);
  });
});
