import { describe, expect, it } from "vitest";
import type { CheaperLine, CheaperSaving } from "../prices_generated";
import {
  savingText,
  switchChanges,
  switchDeltas,
  switchedMessage,
  totalSaving,
} from "./cheaperVersionsModel";

const edition = (id: string, listed: string, price = "$1.00") => ({
  edition_id: id,
  name: "Furret",
  set_name: "Darkness Ablaze",
  collector_number: "136",
  descriptor: {},
  price_each: price,
  listed,
});

const line = (
  named: string,
  cheaper: string,
  copies: string,
  saving: string,
  listed: [string, string] = ["4", "0"]
): CheaperLine => ({
  named: edition(named, listed[0]),
  cheaper: edition(cheaper, listed[1]),
  copies,
  saving,
  display_saving: "",
});

const saving = (overrides: Partial<CheaperSaving>): CheaperSaving => ({
  status: "priced",
  reason: null,
  total_copies: "3",
  priced_copies: "3",
  amount: "9.5",
  display_amount: "$9.50",
  ...overrides,
});

describe("savingText", () => {
  it("states the saving, and the coverage only when some copies have no price", () => {
    expect(savingText(saving({}))).toBe("Save $9.50 with cheaper versions");
    expect(savingText(saving({ priced_copies: "2" }))).toBe(
      "Save $9.50 with cheaper versions (2/3 priced)"
    );
  });

  it("marks unpriced copies the way the Want List's costs do", () => {
    expect(savingText(saving({}), "unpriced")).toBe(
      "Save $9.50 with cheaper versions"
    );
    expect(savingText(saving({ priced_copies: "2" }), "unpriced")).toBe(
      "Save $9.50 with cheaper versions + 1 unpriced"
    );
  });

  it("says nothing when there is nothing to save or the prices couldn't be read", () => {
    expect(savingText(saving({ amount: "0", display_amount: "$0.00" }))).toBe(
      null
    );
    expect(
      savingText(
        saving({ status: "incomplete", reason: "deadline", amount: null })
      )
    ).toBe(null);
    expect(savingText(undefined)).toBe(null);
    expect(savingText(null)).toBe(null);
  });
});

describe("switchChanges", () => {
  it("lowers each named line by its copies and raises the cheaper one, with the inverse for Undo", () => {
    // 4 listed and 2 owned: the 2 still needed switch, so the line splits into 2 and 2.
    expect(switchChanges([line("R", "N", "2", "9.5")])).toEqual({
      changes: [
        { edition_id: "R", quantity: "2" },
        { edition_id: "N", quantity: "2" },
      ],
      // N, new to the list, goes just after R, which keeps 2 copies (#880).
      moves: [{ edition_id: "N", side: "after", anchor_edition_id: "R" }],
      inverse: [
        { edition_id: "R", quantity: "4" },
        { edition_id: "N", quantity: "0" },
      ],
      inverseMoves: [],
    });
  });

  it("keeps a switched line's place, and its Undo puts the line back in the cheaper version's place", () => {
    // Every copy switches: N takes R's place, and Undo puts R back where N is.
    const batch = switchChanges([line("R", "N", "4", "9.5")]);
    expect(batch.moves).toEqual([
      { edition_id: "N", side: "after", anchor_edition_id: "R" },
    ]);
    expect(batch.inverseMoves).toEqual([
      { edition_id: "R", side: "after", anchor_edition_id: "N" },
    ]);
    // A cheaper version already listed keeps its own place, and so does the line on Undo.
    const listed = switchChanges([line("R", "N", "4", "9.5", ["4", "1"])]);
    expect([listed.moves, listed.inverseMoves]).toEqual([[], []]);
  });

  it("moves a cheaper version two lines switch to once, and its Undo puts both lines back in order in its place", () => {
    const batch = switchChanges([
      line("R1", "N", "4", "1"),
      line("R2", "N", "4", "1"),
    ]);
    expect(batch.moves).toEqual([
      { edition_id: "N", side: "after", anchor_edition_id: "R1" },
    ]);
    expect(batch.inverseMoves).toEqual([
      { edition_id: "R1", side: "after", anchor_edition_id: "N" },
      { edition_id: "R2", side: "after", anchor_edition_id: "R1" },
    ]);
  });

  it("adds to a line that already names the cheaper version, once for every switch into it", () => {
    const lines = [
      line("R1", "N", "2", "1", ["2", "1"]),
      line("R2", "N", "3", "1", ["3", "1"]),
    ];
    expect(switchChanges(lines).changes).toEqual([
      { edition_id: "R1", quantity: "0" },
      { edition_id: "N", quantity: "6" },
      { edition_id: "R2", quantity: "0" },
    ]);
    expect(switchDeltas(lines)).toEqual(
      new Map([
        ["R1", -2n],
        ["N", 5n],
        ["R2", -3n],
      ])
    );
  });
});

describe("totalSaving", () => {
  it("adds the exact savings and rounds once, half up to cents", () => {
    expect(
      totalSaving([line("A", "B", "1", "0.005"), line("C", "D", "1", "1.1")])
    ).toBe("$1.11");
    expect(totalSaving([line("A", "B", "1", "1234.5")])).toBe("$1,234.50");
    expect(totalSaving([line("A", "B", "1", "0.004")])).toBe("<$0.01");
  });
});

describe("switchedMessage", () => {
  it("counts the copies and names the Deck when asked", () => {
    expect(switchedMessage([line("A", "B", "1", "1")])).toBe(
      "Switched 1 copy to cheaper versions."
    );
    expect(
      switchedMessage(
        [line("A", "B", "2", "1"), line("C", "D", "1", "1")],
        "Gardevoir ex"
      )
    ).toBe("Switched 3 copies to cheaper versions in Gardevoir ex.");
  });
});
