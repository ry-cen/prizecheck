import { describe, expect, it, vi } from "vitest";
import {
  fixesFor,
  noteText,
  plural,
  replaceMoves,
  sectionsOf,
  statusText,
  type DecklistLine,
} from "./decklist";
import { DeckEdits } from "./deckEdits";
import type { DeckDetail, DeckWriter } from "./decks";
import { quantity } from "./quantity";

const line = (overrides: Partial<DecklistLine>): DecklistLine => ({
  line: 1,
  text: "3 Fiery Blade",
  section: "main",
  quantity: quantity(3),
  name: "Fiery Blade",
  setCode: null,
  number: null,
  status: "matched",
  card: null,
  candidates: [],
  editions: [],
  editionId: null,
  ...overrides,
});

describe("the decklist review's words", () => {
  it("groups lines by section in a fixed order and counts cards from the lines, dropped ones left out", () => {
    const sections = sectionsOf([
      line({ line: 2, section: "main", quantity: quantity(3) }),
      line({ line: 3, section: "legend", quantity: quantity(1) }),
      line({
        line: 4,
        section: "main",
        quantity: quantity(2),
        status: "dropped",
      }),
      line({ line: 5, section: null, quantity: quantity(4) }),
    ]);
    expect(
      sections.map(({ label, cards, lines }) => [
        label,
        cards,
        lines.map((l) => l.line),
      ])
    ).toEqual([
      ["Legend", "1", [3]],
      ["Main Deck", "3", [2, 4]],
      ["No Section", "4", [5]],
    ]);
  });

  it("adds a section's cards exactly above 2^53, and says one card as one", () => {
    const [section] = sectionsOf([
      line({ quantity: quantity(9007199254740993n) }),
      line({ line: 2, quantity: quantity(2) }),
    ]);
    expect(plural(section.cards, "card")).toBe("9007199254740995 cards");
    expect(plural(quantity(1), "card")).toBe("1 card");
    expect(plural(1, "line")).toBe("1 line");
  });

  it("names a name match only when the line's set code didn't find the card", () => {
    expect(statusText(line({ status: "by_name" }))).toBeNull();
    expect(noteText(line({ status: "by_name" }))).toBeNull();
    const coded = line({ status: "by_name", setCode: "OGN", number: "999" });
    expect(statusText(coded)).toBe("Matched by name");
    expect(noteText(coded)).toBe(
      "Matched by name, because no card has OGN 999."
    );
    expect(
      noteText(
        line({
          status: "not_found",
          name: "Nobody",
          setCode: "OGN",
          number: "9",
        })
      )
    ).toBe(
      "Nobody OGN 9 isn't in the Catalog. Drop the line to save the rest."
    );
    expect(statusText(line({ status: "ambiguous" }))).toBe("Pick one");
  });

  it("sends a dropped line's drop alone, so Restore brings back its pick", () => {
    expect(
      fixesFor(
        new Map([
          [6, { printingId: "p" }],
          [4, { editionId: "e" }],
        ]),
        new Set([6, 8])
      )
    ).toEqual([
      { line: 4, editionId: "e" },
      { line: 6, drop: true },
      { line: 8, drop: true },
    ]);
  });
});

describe("a saved Replace on the Deck screen", () => {
  const edition = (id: string) => ({
    id,
    printingId: `p-${id}`,
    name: `Card ${id}`,
    set: { id: "s", name: "Set", code: "S" },
    number: "1",
    finish: "Normal",
    art: null,
    domains: [],
    types: [],
    energy: null,
    power: null,
    orientation: null,
  });
  const detail = (
    revision: number,
    lines: [string, number | bigint][]
  ): DeckDetail => ({
    location: {
      id: "deck",
      name: "Burn",
      kind: "deck",
      parent_id: null,
      depth: 1,
      version: 1,
    },
    listRevision: revision,
    coverId: null,
    ownerRevision: 1,
    lines: lines.map(([id, copies]) => ({
      edition: edition(id),
      quantity: quantity(copies),
      inDeck: quantity(0),
      elsewhere: quantity(0),
      notOwned: quantity(copies),
    })),
  });

  it("shows the new list and offers one Undo, the inverse batch at the revision the Replace answered", async () => {
    const change = vi.fn<DeckWriter["changeDeckList"]>(async () =>
      detail(4, [
        ["a", 3],
        ["b", 1],
      ])
    );
    const edits = new DeckEdits(
      detail(2, [
        ["a", 3],
        ["b", 1],
      ]),
      { changeDeckList: change },
      () => {}
    );
    const said: string[] = [];
    edits.onSay = (feedback) => feedback && said.push(feedback.message);
    edits.replaced(
      {
        deckId: "deck",
        listRevision: 2,
        changes: [
          { editionId: "c", quantity: quantity(2) },
          { editionId: "a", quantity: quantity(0) },
          { editionId: "b", quantity: quantity(0) },
        ],
      },
      [
        { editionId: "a", quantity: quantity(3) },
        { editionId: "b", quantity: quantity(1) },
      ],
      detail(3, [["c", 2]]),
      "Burn"
    );
    expect(edits.detail.lines.map((l) => [l.edition.id, l.quantity])).toEqual([
      ["c", "2"],
    ]);
    expect(said).toEqual(["Replaced Burn's Deck List."]);
    edits.undo();
    await vi.waitFor(() => expect(edits.busy).toBe(false));
    expect(change).toHaveBeenCalledWith(
      {
        deckId: "deck",
        listRevision: 3,
        changes: [
          { editionId: "c", quantity: quantity(0) },
          { editionId: "a", quantity: quantity(3) },
          { editionId: "b", quantity: quantity(1) },
        ],
      },
      expect.anything()
    );
    expect(said.at(-1)).toBe("Deck List restored.");
    expect(edits.detail.listRevision).toBe(4);
    edits.dispose();
  });

  it("restores a count above 2^53 exactly", async () => {
    const HUGE = 9007199254740993n;
    const change = vi.fn<DeckWriter["changeDeckList"]>(async () =>
      detail(4, [["a", HUGE]])
    );
    const edits = new DeckEdits(
      detail(2, [["a", HUGE]]),
      { changeDeckList: change },
      () => {}
    );
    edits.replaced(
      {
        deckId: "deck",
        listRevision: 2,
        changes: [{ editionId: "a", quantity: quantity(HUGE - 1n) }],
      },
      [{ editionId: "a", quantity: quantity(HUGE) }],
      detail(3, [["a", HUGE - 1n]]),
      "Burn"
    );
    edits.undo();
    await vi.waitFor(() => expect(edits.busy).toBe(false));
    expect(change.mock.calls[0][0]).toEqual({
      deckId: "deck",
      listRevision: 3,
      changes: [{ editionId: "a", quantity: "9007199254740993" }],
    });
    expect(edits.quantity("a")).toBe(HUGE);
    edits.dispose();
  });

  it("replaces a change still waiting for Retry: the new count shows, the error goes and its Undo is sent", async () => {
    const change = vi
      .fn<DeckWriter["changeDeckList"]>()
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce(detail(4, [["a", 2]]));
    const edits = new DeckEdits(
      detail(2, [["a", 2]]),
      { changeDeckList: change },
      () => {}
    );
    const said: string[] = [];
    edits.onSay = (feedback) => feedback && said.push(feedback.message);
    edits.adjust("a", 1n);
    await vi.waitFor(() => expect(edits.canRetry).toBe(true));
    expect(edits.quantity("a")).toBe(3n);
    expect(edits.error).not.toBe("");
    edits.replaced(
      {
        deckId: "deck",
        listRevision: 2,
        changes: [
          { editionId: "a", quantity: quantity(0) },
          { editionId: "c", quantity: quantity(1) },
        ],
      },
      [{ editionId: "a", quantity: quantity(2) }],
      detail(3, [["c", 1]]),
      "Burn"
    );
    expect(edits.quantity("a")).toBe(0n);
    expect(edits.quantity("c")).toBe(1n);
    expect(edits.error).toBe("");
    expect(edits.canRetry).toBe(false);
    expect(said.at(-1)).toBe("Replaced Burn's Deck List.");
    edits.undo();
    await vi.waitFor(() => expect(change).toHaveBeenCalledTimes(2));
    expect(change).toHaveBeenLastCalledWith(
      {
        deckId: "deck",
        listRevision: 3,
        changes: [
          { editionId: "a", quantity: quantity(2) },
          { editionId: "c", quantity: quantity(0) },
        ],
      },
      expect.anything()
    );
    await vi.waitFor(() => expect(said.at(-1)).toBe("Deck List restored."));
    expect(edits.quantity("a")).toBe(2n);
    edits.dispose();
  });

  it("saves a pasted list in its order, and its Undo puts the Deck List back in its order before (#880)", async () => {
    const replace = {
      deckId: "deck",
      name: "Burn",
      listRevision: 2,
      current: [
        { editionId: "a", quantity: quantity(3) },
        { editionId: "b", quantity: quantity(1) },
      ],
      changes: [
        { editionId: "b", quantity: quantity(1) },
        { editionId: "a", quantity: quantity(3) },
      ],
    };
    const moves = replaceMoves(replace);
    expect(moves).toEqual([
      { edition_id: "a", side: "after", anchor_edition_id: "b" },
    ]);
    const change = vi.fn<DeckWriter["changeDeckList"]>(async () =>
      detail(4, [
        ["a", 3],
        ["b", 1],
      ])
    );
    const edits = new DeckEdits(
      detail(2, [
        ["a", 3],
        ["b", 1],
      ]),
      { changeDeckList: change },
      () => {}
    );
    edits.replaced(
      { deckId: "deck", listRevision: 2, changes: replace.changes, moves },
      replace.current,
      detail(3, [
        ["b", 1],
        ["a", 3],
      ]),
      "Burn"
    );
    edits.undo();
    await vi.waitFor(() => expect(edits.busy).toBe(false));
    expect(change).toHaveBeenCalledWith(
      {
        deckId: "deck",
        listRevision: 3,
        changes: [],
        moves: [{ edition_id: "b", side: "after", anchor_edition_id: "a" }],
      },
      expect.anything()
    );
    edits.dispose();
  });
});
