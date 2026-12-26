import type { ReadDeckCost } from "../../../prices/useDeckCost";
import type { Quantity } from "../quantity";
import {
  collectionFixtureStore,
  type CollectionScenario,
} from "./collectionFixtures";
import { deckListHeaders } from "./deckListFixtures";
import { answerPrices, figure, type PriceScenario } from "./priceFixtures";
import { wantsFixture } from "./wantFixtures";

/** The costs of the fixture Decks, worked out from their cards, their Deck Lists and what those still need. */
export function fixtureDeckCost(
  owner: "a" | "b",
  collection: CollectionScenario,
  prices: PriceScenario
): ReadDeckCost {
  const store = collectionFixtureStore(owner, collection);
  const wants = wantsFixture(owner, collection);
  return (deckId, signal) =>
    answerPrices(prices, signal, async () => {
      const want = await wants.wantList(deckId, signal);
      if (!want) throw new Error("No such Deck");
      const { revision, lines } = deckListHeaders(store).get(deckId)!;
      return {
        ...figure(
          store.rows
            .filter((row) => row.locationId === deckId)
            .map((row) => ({ editionId: row.edition.id, copies: row.quantity }))
        ),
        owner_revision: want.ownerRevision,
        deck_list_revision: revision,
        settings_revision: want.settingsRevision,
        deck_list_cost: figure(
          lines.map((line) => ({
            editionId: line.edition.id,
            copies: line.quantity,
          }))
        ),
        cost_to_complete: figure(
          want.sections[0].lines.map((line) => ({
            editionId: line.editionId,
            copies: line.need,
          }))
        ),
      };
    });
}
