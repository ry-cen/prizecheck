/**
 * The price of `quantity` copies at a quote's exact `amount` (decimal text with up to six places), rounded
 * once, half-up to cents, as the server rounds Deck cost: "$12.40", or "<$0.01" for a positive sub-cent
 * total.
 */
export function lineTotal(amount: string, quantity: string | bigint): string {
  const [whole, fraction = ""] = amount.split(".");
  const micros =
    BigInt(whole) * 1_000_000n + BigInt((fraction + "000000").slice(0, 6));
  const total = micros * BigInt(quantity);
  if (total > 0n && total < 10_000n) return "<$0.01";
  const cents = (total + 5_000n) / 10_000n;
  return `$${(cents / 100n).toLocaleString("en-US")}.${(cents % 100n)
    .toString()
    .padStart(2, "0")}`;
}
