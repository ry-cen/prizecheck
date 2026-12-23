import { describe, expect, it } from "vitest";
import type { FormatIssue } from "../../ui/formatResult";
import { groupUnknown } from "./deckCheck";

const cards = (count: number, from = 1) =>
  Array.from({ length: count }, (_, index) => `card-${from + index}`);
const unchecked = (lines: string[]): FormatIssue => ({
  code: "card_unknown",
  reason: "We can't check this card yet",
  kind: "card",
  effect: "unknown",
  lines,
});
const unsettled = (lines: string[]): FormatIssue => ({
  code: "set_legality_unknown",
  reason: "We don't know yet whether this card is legal in Standard",
  kind: "card",
  effect: "unknown",
  lines,
});
const uncounted = (section: string, lines: string[]): FormatIssue => ({
  code: "count_unknown",
  reason: `We can't count the ${section} yet, because we can't check every card`,
  kind: "deck",
  effect: "unknown",
  lines,
});
const banned: FormatIssue = {
  code: "banned",
  reason: "Banned in Standard since November 23, 2026",
  kind: "card",
  effect: "not_legal",
  lines: ["card-1"],
};

describe("groupUnknown", () => {
  it("keeps a gap about one card, and one section that can't be counted, in their own words", () => {
    const issues = [
      uncounted("Runes", ["card-1"]),
      unchecked(["card-1"]),
      unsettled(["card-2"]),
    ];
    expect(groupUnknown(issues)).toEqual(issues);
  });

  it("counts the cards of a gap about several, and names up to 3 of them outright", () => {
    expect(groupUnknown([unchecked(cards(3)), unsettled(cards(2))])).toEqual([
      { ...unchecked(cards(3)), reason: "We can't check 3 cards yet" },
      {
        ...unsettled(cards(2)),
        reason: "We don't know yet whether 2 cards are legal in Standard",
      },
    ]);
  });

  it("puts more than 3 cards behind a click", () => {
    expect(groupUnknown([unchecked(cards(4)), unsettled(cards(12))])).toEqual([
      {
        ...unchecked(cards(4)),
        reason: "We can't check 4 cards yet",
        more: { label: "Show 4 Cards" },
      },
      {
        ...unsettled(cards(12)),
        reason: "We don't know yet whether 12 cards are legal in Standard",
        more: { label: "Show 12 Cards" },
      },
    ]);
  });

  it("counts a card once when two issues of one kind name it", () => {
    const [issue, ...others] = groupUnknown([
      unchecked(["card-1", "card-2"]),
      { ...unchecked(["card-2", "card-3"]), reason: "Another reason" },
    ]);
    expect(others).toEqual([]);
    expect(issue).toMatchObject({
      reason: "We can't check 3 cards yet",
      lines: cards(3),
    });
  });

  it("says once that several sections can't be counted, with which ones behind a click", () => {
    expect(
      groupUnknown([
        uncounted("Main Deck", cards(2)),
        uncounted("Runes", cards(2, 2)),
      ])
    ).toEqual([
      {
        code: "count_unknown",
        reason:
          "We can't count every part of this deck yet, because we can't check every card",
        kind: "deck",
        effect: "unknown",
        lines: cards(3),
        more: {
          label: "Show What We Can't Count",
          reasons: [
            "We can't count the Main Deck yet, because we can't check every card",
            "We can't count the Runes yet, because we can't check every card",
          ],
        },
      },
    ]);
  });

  it("leaves broken rules and other gaps as they are, and puts a group where its first member was", () => {
    const legend: FormatIssue = {
      code: "legend_unknown",
      reason: "We can't check cards against your Legend yet",
      kind: "deck",
      effect: "unknown",
      lines: ["card-9"],
    };
    // Broken rules aren't grouped even when several share a code.
    const other = { ...banned, reason: "Another ban", lines: ["card-2"] };
    const grouped = groupUnknown([
      banned,
      other,
      uncounted("Main Deck", cards(1)),
      legend,
      uncounted("Runes", cards(1)),
      unchecked(cards(5)),
    ]);
    expect(grouped.map((issue) => issue.code)).toEqual([
      "banned",
      "banned",
      "count_unknown",
      "legend_unknown",
      "card_unknown",
    ]);
    expect(grouped[0]).toEqual(banned);
    expect(grouped[1]).toEqual(other);
    expect(grouped[3]).toEqual(legend);
  });
});
