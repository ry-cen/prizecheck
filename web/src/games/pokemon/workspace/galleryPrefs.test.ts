import { expect, test } from "vitest";
import { DEFAULT_PREFS, mergePrefs, parsePrefs } from "./galleryPrefs";

const layoutOf = (display: unknown) =>
  parsePrefs(JSON.stringify({ display })).display.layout;

test("Spread is the layout until a collector chooses Piles, and for anything unreadable", () => {
  expect(parsePrefs(null).display.layout).toBe("spread");
  // Stored before the layout was a choice.
  expect(layoutOf({ size: "medium", names: true, prices: false })).toBe(
    "spread"
  );
  expect(layoutOf({ layout: "stacked" })).toBe("spread");
  expect(layoutOf({ layout: "piles" })).toBe("piles");
});

test("the layout is stored with the display choices and keeps what a newer release stored", () => {
  const stored = mergePrefs(
    JSON.stringify({ display: { layout: "spread", future: 1 } }),
    {
      ...DEFAULT_PREFS,
      display: { ...DEFAULT_PREFS.display, layout: "piles" },
    }
  );
  expect(JSON.parse(stored).display).toEqual({
    layout: "piles",
    size: "small",
    names: false,
    prices: false,
    future: 1,
  });
  expect(parsePrefs(stored).display.layout).toBe("piles");
});
