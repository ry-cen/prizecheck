import { describe, expect, it } from "vitest";
import { revealSection, toggleSection } from "./foldState";

const none = new Set<string>();

describe("folded Settings sections", () => {
  it("keeps one section open at a time", () => {
    const open = toggleSection(none, "decks", none);
    expect([...toggleSection(open, "privacy", none)]).toEqual(["privacy"]);
  });

  it("closes an open section on a second press", () => {
    expect([...toggleSection(new Set(["decks"]), "decks", none)]).toEqual([]);
  });

  it("keeps a section with unsaved edits open when another opens", () => {
    const unsaved = new Set(["privacy"]);
    const open = toggleSection(new Set(["privacy"]), "decks", unsaved);
    expect([...open]).toEqual(["privacy", "decks"]);
    expect([...toggleSection(open, "decks", unsaved)]).toEqual(["privacy"]);
  });

  it("folds every section but an unsaved one when none is requested", () => {
    const open = new Set(["decks", "privacy"]);
    expect([...revealSection(open, undefined, none)]).toEqual([]);
    expect([...revealSection(open, undefined, new Set(["privacy"]))]).toEqual([
      "privacy",
    ]);
  });

  it("opens a requested section and never closes it", () => {
    expect([...revealSection(new Set(["decks"]), "sign-ins", none)]).toEqual([
      "sign-ins",
    ]);
    expect([...revealSection(new Set(["decks"]), "decks", none)]).toEqual([
      "decks",
    ]);
  });
});
