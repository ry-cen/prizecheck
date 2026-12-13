// A Riftbound link from before #775 may carry the Catalog's old Browse / Add to a Location `mode`; it opens the same
// view without it, and any other hash is left alone.
import { expect, it } from "vitest";
import { parseView, viewHash, withoutMode } from "./navigation";

it.each(["add", "browse"])(
  "drops mode=%s and keeps the rest of the view",
  (mode) => {
    const old = `#riftbound:search=Jinx&page=2&edition=e-1&mode=${mode}&view=catalog`;
    const bare = withoutMode(old);
    expect(bare).toBe("#riftbound:search=Jinx&page=2&edition=e-1&view=catalog");
    expect(parseView(bare!)).toEqual(parseView(old));
  }
);

it.each([
  ["a Riftbound hash with no mode", "#riftbound:search=Jinx&page=2"],
  ["another game's hash", "#pokemon:mode=add"],
  ["another route's hash", "#/collection?mode=add"],
  ["no hash", ""],
])("leaves %s alone", (_, hash) => {
  expect(withoutMode(hash)).toBeNull();
});

it("keeps a Deck List view in a Decks address, leaving it out until one is picked (#878)", () => {
  const view = parseView("#riftbound:section=decks&deck=d-1&deckTab=deck");
  expect(view.deckLayout).toBeUndefined();
  expect(viewHash(view)).not.toContain("layout=");
  for (const deckLayout of ["rows", "spread", "piles"] as const) {
    const hash = viewHash({ ...view, deckLayout });
    expect(hash).toContain(`layout=${deckLayout}`);
    expect(parseView(hash).deckLayout).toBe(deckLayout);
  }
  expect(
    parseView("#riftbound:section=decks&deck=d-1&layout=list").deckLayout
  ).toBeUndefined();
});
