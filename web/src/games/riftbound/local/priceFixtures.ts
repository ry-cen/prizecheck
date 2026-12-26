import {
  createEditionPrices,
  type EditionPriceRow,
} from "../../../prices/EditionPrice";
import { MAX_PRICE_EDITIONS } from "../prices_generated";

export type PriceScenario = "normal" | "failure" | "slow";

/** The fixture cards with a price, by Edition id; the rest have none. */
export const amounts: Record<string, string> = {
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
