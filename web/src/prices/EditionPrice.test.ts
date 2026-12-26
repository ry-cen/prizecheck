import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  createEditionPrices,
  type EditionPriceRow,
  type PriceSettled,
} from "./EditionPrice";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

const quote = (edition_id: string, amount: string): EditionPriceRow => ({
  edition_id,
  status: "quote",
  reason: null,
  amount,
  display_amount: `$${amount}`,
});
/** A store whose every Edition costs `amount`, and what it was asked for. */
function priced(amount: string, limit = 64) {
  const read = vi.fn(async (ids: string[]) => ({
    prices: ids.map((id) => quote(id, amount)),
  }));
  return { read, prices: createEditionPrices({ read, limit }) };
}

it("keeps each store's prices and requests to itself, even for the same Edition", async () => {
  const [one, two] = [priced("1.00"), priced("2.00")];
  const heard: [string, PriceSettled][] = [];
  one.prices.request("edition", (settled) => heard.push(["one", settled]));
  await vi.advanceTimersByTimeAsync(15);
  expect(two.prices.cached("edition")).toBeUndefined();
  two.prices.request("edition", (settled) => heard.push(["two", settled]));
  await vi.advanceTimersByTimeAsync(15);
  expect(heard).toEqual([
    ["one", { kind: "row", row: quote("edition", "1.00") }],
    ["two", { kind: "row", row: quote("edition", "2.00") }],
  ]);
  expect(one.prices.cached("edition")?.amount).toBe("1.00");
  expect([one.read, two.read].map((r) => r.mock.calls.length)).toEqual([1, 1]);
});

it("asks for no more Editions at once than its limit", async () => {
  const { read, prices } = priced("1.00", 2);
  for (const id of ["a", "b", "c"]) prices.request(id, () => {});
  await vi.advanceTimersByTimeAsync(15);
  expect(read.mock.calls.map(([ids]) => ids)).toEqual([["a", "b"], ["c"]]);
});

it.each([
  ["late", "timeout"],
  ["broken", "error"],
])("settles a %s read as its store reads the failure", async (why, kind) => {
  const prices = createEditionPrices({
    read: () => Promise.reject(new Error(why)),
    limit: 64,
    isLate: (cause) => (cause as Error).message === "late",
  });
  const heard = vi.fn();
  prices.request("edition", heard);
  await vi.advanceTimersByTimeAsync(15);
  expect(heard).toHaveBeenCalledExactlyOnceWith({ kind });
});
