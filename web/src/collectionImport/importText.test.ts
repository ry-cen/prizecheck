import { expect, it } from "vitest";
import type { CollectionImportRow } from "../collection_import_generated";
import { searchStart } from "./importText";

const start = (name: string) =>
  searchStart({ source: { name } } as CollectionImportRow);

// The same answers as matching's card_name (api/tests/test_collection_import_reading_time.py).
it.each([
  ["Raichu GX - 20/68 (#60 Pikachu Stamped)", "Raichu GX"],
  ["Pikachu - 25 - 26", "Pikachu - 25"],
  ["Pikachu - Red", "Pikachu - Red"],
  ["Pikachu -25", "Pikachu -25"],
  ["(Promo) - 12", ""],
  ["- 12", "- 12"],
  ["Mr.  Mime\t-  a1b  ", "Mr. Mime"],
  ["Charizard [Holo] [x (y) z", "Charizard [x z"],
  ["", ""],
])("a search starts from %j as %j", (name, expected) => {
  expect(start(name)).toBe(expected);
});

// Far above the few milliseconds a name this long takes, and far below what reading it again at each character takes.
it.each([
  ["open brackets", "[".repeat(200_000)],
  ["spaces", `a${" ".repeat(200_000)}b`],
  ["digits", `a - ${"1".repeat(200_000)} x`],
])("a very long name with %s doesn't hold up the page", (_, name) => {
  const began = performance.now();
  start(name);
  expect(performance.now() - began).toBeLessThan(3_000);
});
