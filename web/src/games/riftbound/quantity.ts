declare const brand: unique symbol;
/** A count of copies in canonical decimal form, as the Riftbound API sends it: exact at any size, so it never passes through a JavaScript number. */
export type Quantity = string & { readonly [brand]: "Quantity" };

export const ZERO = "0" as Quantity;
export const ONE = "1" as Quantity;

/** A whole number of copies written in decimal digits, with surrounding spaces and leading zeros allowed; anything else is null. */
export function parseQuantity(text: string): Quantity | null {
  const digits = text.trim();
  return /^[0-9]+$/.test(digits) ? from(BigInt(digits)) : null;
}

/** A count the code already holds as a whole number, such as a Stepper value or a fixture's stored count. */
export function quantity(count: number | bigint): Quantity {
  if (typeof count === "number" && !Number.isSafeInteger(count))
    throw new RangeError(`Not a whole number of copies: ${count}`);
  return from(BigInt(count));
}

function from(count: bigint): Quantity {
  if (count < 0n) throw new RangeError("A quantity can't be negative");
  return count.toString() as Quantity;
}

export const add = (a: Quantity, b: Quantity) => from(BigInt(a) + BigInt(b));

/** Throws when b is more than a: no count of copies is negative. */
export const subtract = (a: Quantity, b: Quantity) =>
  from(BigInt(a) - BigInt(b));

export const compare = (a: Quantity, b: Quantity): -1 | 0 | 1 =>
  BigInt(a) < BigInt(b) ? -1 : BigInt(a) > BigInt(b) ? 1 : 0;

export function sum(counts: Iterable<Quantity>): Quantity {
  let total = 0n;
  for (const count of counts) total += BigInt(count);
  return from(total);
}
