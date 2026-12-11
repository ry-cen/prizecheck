import type { DeckCost } from "../../src/games/pokemon/prices_generated";

/**
 * Matches a Deck's cost request (GET /api/decks/{id}/cost) for `page.route`, with or without a query: the deck builder
 * asks for `?cheaper=true`. Playwright tests a glob or a regular expression against the whole URL, so one that ends in
 * `/cost` never sees that request and the page gets the real answer instead of the stub.
 */
export const isDeckCost = (url: URL) =>
  /^\/api\/decks\/[^/]+\/cost$/.test(url.pathname);

type Extras =
  | "want_list_counting"
  | "settings_revision"
  | "cheaper_versions"
  | "cheapest_versions";

/** A stubbed cost answer holding every field the API always sends, so a page that reads one of them doesn't crash. */
export const deckCostAnswer = (answer: Omit<DeckCost, Extras>): DeckCost => ({
  want_list_counting: null,
  settings_revision: null,
  cheaper_versions: null,
  cheapest_versions: [],
  ...answer,
});
