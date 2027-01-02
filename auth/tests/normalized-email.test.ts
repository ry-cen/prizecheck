import { expect, it } from "vitest";
import { normalizedEmail } from "../src/emailSignIn";

const LONGEST = `${"a".repeat(242)}@example.test`;

it.each([
  ["  Ash@Example.test ", "ash@example.test"],
  ["ash@mail.example.test", "ash@mail.example.test"],
  ["ash@example", null],
  ["ash@@example.test", null],
  ["ash ketchum@example.test", null],
  ["", null],
  [7, null],
  [LONGEST.slice(1), LONGEST.slice(1)],
  [LONGEST, null],
])("reads %j as %j", (value, expected) => {
  expect(normalizedEmail(value)).toBe(expected);
});

// Refused in well under a millisecond by its length; the pattern alone would need many seconds.
it("refuses a very long address at once", () => {
  const address = `ash@${".".repeat(200_000)}@`;
  const began = performance.now();
  expect(normalizedEmail(address)).toBeNull();
  expect(performance.now() - began).toBeLessThan(2_000);
});
