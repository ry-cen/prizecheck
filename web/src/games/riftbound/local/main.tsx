import { deckFixture, type DeckScenario } from "./deckFixtures";
import { createRoot } from "react-dom/client";
import "../../../tokens.css";
import "../../../tailwind.css";
import { RiftboundApp } from "../RiftboundApp";
import { fixtureReader, type Scenario } from "./fixtures";
import {
  collectionFixtureReader,
  collectionFixtureStore,
  collectionFixtureWriter,
  type CollectionScenario,
} from "./collectionFixtures";
import { add, quantity, ZERO, type Quantity } from "../quantity";
import { wantsFixture } from "./wantFixtures";
import { RiftboundPrices } from "../EditionPrice";
import { fixturePrices, type PriceScenario } from "./priceFixtures";
import { RiftboundDeckCost } from "../deckCost";
import { fixtureDeckCost } from "./deckCostFixtures";
const params = new URLSearchParams(location.search);
const scenario = new URLSearchParams(location.search).get(
  "scenario"
) as Scenario | null;
const prices = (params.get("prices") ?? "normal") as PriceScenario;
// This HTML is a dev-server entry only, absent from the production Rollup inputs.
createRoot(document.getElementById("root")!).render(
  <RiftboundPrices value={fixturePrices(prices)}>
    <RiftboundDeckCost
      value={fixtureDeckCost(
        params.get("owner") === "b" ? "b" : "a",
        (params.get("collection") ?? "normal") as CollectionScenario,
        prices
      )}
    >
      <RiftboundApp
        decks={deckFixture(
          params.get("owner") === "b" ? "b" : "a",
          (params.get("decks") ?? "normal") as DeckScenario,
          (params.get("collection") ?? "normal") as CollectionScenario
        )}
        // ?wants=1 adds the Want List, Complete Deck and Buy; the page has none of them without it.
        wants={
          params.has("wants")
            ? wantsFixture(
                params.get("owner") === "b" ? "b" : "a",
                (params.get("collection") ?? "normal") as CollectionScenario,
                prices
              )
            : undefined
        }
        reader={fixtureReader(scenario ?? "normal", () => {
          const copies = new Map<string, Quantity>();
          for (const { edition, quantity: held } of collectionFixtureStore(
            params.get("owner") === "b" ? "b" : "a",
            (params.get("collection") ?? "normal") as CollectionScenario
          ).rows)
            copies.set(
              edition.id,
              add(copies.get(edition.id) ?? ZERO, quantity(held))
            );
          return copies;
        })}
        writer={collectionFixtureWriter(
          params.get("owner") === "b" ? "b" : "a",
          (params.get("collection") ?? "normal") as CollectionScenario
        )}
        collection={collectionFixtureReader(
          params.get("owner") === "b" ? "b" : "a",
          (params.get("collection") ?? "normal") as CollectionScenario
        )}
      />
    </RiftboundDeckCost>
  </RiftboundPrices>
);
