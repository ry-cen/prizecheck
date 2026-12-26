import {
  createEditionPrices,
  type EditionPriceRow,
} from "../../../prices/EditionPrice";
import { lineTotal } from "../../../prices/lineTotal";
import type { DeckCostFigures } from "../../../prices/useDeckCost";
import { MAX_PRICE_EDITIONS } from "../prices_generated";
import type { Quantity } from "../quantity";

export type PriceScenario = "normal" | "failure" | "slow";

/** The fixture cards with a price, by Edition id; the rest have none. */
const amounts: Record<string, string> = {
  "1": "0.25",
  "2": "1234.50",
  "4": "12.34",
  "6": "3.10",
};
const usd = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
});
const rowOf = (edition_id: string): EditionPriceRow => {
  const amount = amounts[edition_id] ?? null;
  return {
    edition_id,
    status: amount ? "quote" : "unavailable",
    reason: amount ? null : "no_price",
    amount,
    display_amount: amount && usd.format(Number(amount)),
  };
};

/** One copy's price, or null for a card without one. */
export const priceEach = (id: string) => rowOf(id).display_amount;

type Copies = { editionId: string; copies: Quantity | number };

/** The figure for these copies, at the fixture amounts, as the API works it out. */
export function figure(rows: readonly Copies[]): DeckCostFigures {
  let total = 0n,
    priced = 0n,
    micros = 0n;
  for (const { editionId, copies } of rows) {
    const amount = amounts[editionId];
    total += BigInt(copies);
    if (!amount) continue;
    priced += BigInt(copies);
    micros += BigInt(copies) * BigInt(Math.round(Number(amount) * 1_000_000));
  }
  return {
    status: !total ? "empty" : priced ? "priced" : "no_quotes",
    total_copies: total.toString(),
    priced_copies: priced.toString(),
    display_amount: total && !priced ? null : lineTotal("0.000001", micros),
  };
}

/** Answers a price read as `scenario` says. A slow read outlasts the page's time limit. */
export const answerPrices = <T>(
  scenario: PriceScenario,
  signal: AbortSignal,
  answer: () => T | Promise<T>
) =>
  new Promise<T>((resolve, reject) => {
    signal.addEventListener("abort", () =>
      reject(new DOMException("Aborted", "AbortError"))
    );
    if (scenario === "slow") return;
    setTimeout(
      () =>
        scenario === "failure"
          ? reject(new Error("Synthetic price failure"))
          : resolve(answer()),
      120
    );
  });

/** Prices for the fixture app. */
export const fixturePrices = (scenario: PriceScenario) =>
  createEditionPrices({
    limit: MAX_PRICE_EDITIONS,
    read: (ids, signal) =>
      answerPrices(scenario, signal, () => ({ prices: ids.map(rowOf) })),
  });
