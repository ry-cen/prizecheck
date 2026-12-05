import { describe, expect, it } from "vitest";
import {
  add,
  compare,
  ONE,
  parseQuantity,
  quantity,
  subtract,
  sum,
  ZERO,
} from "./quantity";

const above = parseQuantity("9007199254740993")!;
const safe = parseQuantity("9007199254740992")!;

describe("Quantity", () => {
  it("parses whole decimal numbers into one canonical form", () => {
    expect(parseQuantity("42")).toBe("42");
    expect(parseQuantity(" 007 ")).toBe("7");
    expect(parseQuantity("000")).toBe(ZERO);
    expect(parseQuantity("18446744073709551616")).toBe("18446744073709551616");
  });
  it.each(["", " ", "-1", "+1", "1.5", "1e3", "0x10", "1 2", "١٢", "Infinity"])(
    "refuses %j",
    (text) => expect(parseQuantity(text)).toBeNull()
  );
  it("counts above 2^53 exactly", () => {
    expect(above).toBe("9007199254740993");
    expect(add(above, ONE)).toBe("9007199254740994");
    expect(subtract(above, ONE)).toBe("9007199254740992");
    expect(sum([above, above, ONE])).toBe("18014398509481987");
    expect(compare(above, safe)).toBe(1);
    expect(compare(safe, above)).toBe(-1);
    expect(compare(above, parseQuantity("09007199254740993")!)).toBe(0);
  });
  it("sums nothing to zero", () => {
    expect(sum([])).toBe(ZERO);
  });
  it("never goes below zero", () => {
    expect(subtract(ONE, ONE)).toBe(ZERO);
    expect(() => subtract(ZERO, ONE)).toThrow(RangeError);
  });
  it("takes only whole, non-negative counts from numbers", () => {
    expect(quantity(3)).toBe("3");
    expect(quantity(2n ** 64n)).toBe("18446744073709551616");
    for (const count of [1.5, -1, Number.MAX_SAFE_INTEGER + 1, Number.NaN])
      expect(() => quantity(count)).toThrow(RangeError);
    expect(() => quantity(-1n)).toThrow(RangeError);
  });
});
