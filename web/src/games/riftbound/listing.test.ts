// @vitest-environment jsdom
// A gallery's listing, read a step at a time (#949): what is on screen while steps load, fail, or no longer belong to
// one listing. The reader here is a numbered shelf whose answers the test gives by hand.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import {
  ListingCache,
  ListingChanged,
  useListing,
  type ReadStep,
} from "./listing";

type Head = { total: number };
type At = { from: number; of: string };
type Asked = {
  shelf: string;
  from: number;
  signal: AbortSignal;
  answer: () => Promise<void>;
  refuse: (error?: unknown) => Promise<void>;
};

let root: Root;
let shelves: Record<string, string[]>;
let asked: Asked[];
let seen: ReturnType<typeof useListing<Head, string>>;
/** Every rendered state, to catch a frame that says too much. */
let frames: { key: string; rows: string; refreshing: boolean }[];

/** Two rows to a step. A cursor remembers the rows it was cut from, so a changed shelf is noticed as a reader would. */
const shelf =
  (name: string): ReadStep<Head, string> =>
  (signal, after) => {
    const { from, of } = (after as At | undefined) ?? { from: 0, of: "" };
    return new Promise((resolve, reject) => {
      asked.push({
        shelf: name,
        from,
        signal,
        answer: () =>
          act(async () => {
            const rows = shelves[name];
            const now = rows.join();
            if (after && of !== now)
              return reject(new ListingChanged("collection"));
            const next: At = { from: from + 2, of: now };
            resolve({
              head: { total: rows.length },
              rows: rows.slice(from, from + 2),
              next: from + 2 < rows.length ? next : null,
            });
          }),
        refuse: (error = new Error("offline")) =>
          act(async () => reject(error)),
      });
    });
  };
const readers: Record<string, ReadStep<Head, string>> = {};
let props: {
  key: string;
  active: boolean;
  refreshOn: number;
  cache: ListingCache;
};
function Probe(given: { listing: typeof props }) {
  const { key, active, refreshOn, cache } = given.listing;
  seen = useListing<Head, string>({
    key,
    read: (readers[key] ??= shelf(key)),
    id: (row) => row,
    active,
    refreshOn,
    cache,
  });
  frames.push({
    key,
    rows: seen.rows.join(""),
    refreshing: seen.refreshing,
  });
  return null;
}
const show = (patch: Partial<typeof props> = {}) =>
  act(async () => {
    props = { ...props, ...patch };
    root.render(createElement(Probe, { listing: props }));
  });
const rows = () => seen.rows.join("");
const last = () => asked[asked.length - 1];
const more = () => act(async () => seen.loadMore());

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  for (const key of Object.keys(readers)) delete readers[key];
  shelves = { one: [..."abcdefg"], two: [..."xyz"] };
  asked = [];
  frames = [];
  props = { key: "one", active: true, refreshOn: 1, cache: new ListingCache() };
  root = createRoot(document.createElement("div"));
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});
/** Shows `steps` steps of the listing. */
async function reach(steps: number) {
  await show();
  await last().answer();
  for (let step = 1; step < steps; step++) {
    await more();
    await last().answer();
  }
}

describe("loading more", () => {
  it("adds each step after the last until the end", async () => {
    await show();
    expect([rows(), seen.head, seen.canLoad]).toEqual(["", undefined, false]);
    await last().answer();
    expect([rows(), seen.head]).toEqual(["ab", { total: 7 }]);
    expect(seen.grew).toBe(false);
    for (const now of ["abcd", "abcdef", "abcdefg"]) {
      expect(seen.canLoad).toBe(true);
      await more();
      expect(seen.loadingMore).toBe(true);
      await last().answer();
      expect(rows()).toBe(now);
    }
    expect([seen.canLoad, seen.unfinished, seen.grew]).toEqual([
      false,
      false,
      true,
    ]);
    await more();
    expect(asked.map((each) => each.from)).toEqual([0, 2, 4, 6]);
  });

  it("asks for one step at a time", async () => {
    await reach(1);
    await act(async () => {
      seen.loadMore();
      seen.loadMore();
    });
    await more();
    expect(asked).toHaveLength(2);
  });

  it("keeps the rows when a step fails, and asks for it again only on Retry", async () => {
    await reach(2);
    await more();
    await last().refuse();
    expect([rows(), seen.failed, seen.failedMore]).toEqual([
      "abcd",
      false,
      true,
    ]);
    await more();
    expect(asked).toHaveLength(3);
    await act(async () => seen.retry());
    expect([seen.failedMore, last().from]).toEqual([false, 4]);
    await last().answer();
    expect(rows()).toBe("abcdef");
  });

  it("drops a step of the listing left behind, whenever it arrives", async () => {
    await reach(1);
    await more();
    const late = last();
    await show({ key: "two" });
    expect(late.signal.aborted).toBe(true);
    expect(rows()).toBe("");
    await late.answer();
    expect(rows()).toBe("");
    await last().answer();
    expect(rows()).toBe("xy");
    expect(frames.some((f) => f.key === "two" && /[a-g]/.test(f.rows))).toBe(
      false
    );
  });
});

describe("a first read", () => {
  it("fails with nothing shown, and Retry reads it again", async () => {
    await show();
    const error = new Error("offline");
    await last().refuse(error);
    expect([seen.failed, seen.error, rows()]).toEqual([true, error, ""]);
    await act(async () => seen.retry());
    expect(seen.failed).toBe(false);
    await last().answer();
    expect(rows()).toBe("ab");
  });
});

describe("a change elsewhere, found by a step", () => {
  it("keeps the rows until as many steps are read again, then changes them once and says what changed", async () => {
    await reach(2);
    shelves.one = [..."aBcdefg"];
    await more();
    await last().answer();
    expect([rows(), seen.refreshing, seen.changed]).toEqual([
      "abcd",
      true,
      null,
    ]);
    await last().answer();
    expect(rows()).toBe("abcd");
    await more();
    await last().answer();
    expect([rows(), seen.refreshing, seen.changed]).toEqual([
      "aBcd",
      false,
      "collection",
    ]);
    // No step was asked for while it was read again.
    expect(asked.map((each) => each.from)).toEqual([0, 2, 4, 0, 2]);
    await more();
    await last().answer();
    expect(rows()).toBe("aBcdef");
  });

  it("treats a row it already has as a change", async () => {
    readers.three = async (_signal, after) => ({
      head: { total: 4 },
      rows: after ? ["b", "c"] : ["a", "b"],
      next: after ? null : {},
    });
    await show({ key: "three" });
    await more();
    expect([rows(), seen.changed]).toEqual(["ab", "catalog"]);
  });

  it("fails when it changes twice while it is read again, and Retry reads to the same depth", async () => {
    await reach(2);
    const change = (to: string) => (shelves.one = [...to]);
    change("Abcdefg");
    await more();
    await last().answer();
    // Read again from the start, it changes before the second step, twice.
    await last().answer();
    change("ABcdefg");
    await last().answer();
    expect([seen.failed, rows()]).toEqual([false, "abcd"]);
    await last().answer();
    change("ABCdefg");
    await last().answer();
    expect([seen.failed, rows()]).toEqual([true, ""]);
    await act(async () => seen.retry());
    await last().answer();
    await last().answer();
    expect([seen.failed, rows()]).toEqual([false, "ABCd"]);
  });
});

describe("the collector's own change", () => {
  it("keeps the rows, never as current, until the same depth is read again, and says nothing", async () => {
    await reach(2);
    shelves.one = [..."acdefg"];
    frames = [];
    await show({ refreshOn: 2 });
    expect(frames.every((f) => f.refreshing && f.rows === "abcd")).toBe(true);
    await last().answer();
    expect(rows()).toBe("abcd");
    await last().answer();
    expect([rows(), seen.refreshing, seen.changed]).toEqual([
      "acde",
      false,
      null,
    ]);
  });

  it("replaces a step on its way", async () => {
    await reach(1);
    await more();
    const late = last();
    await show({ refreshOn: 2 });
    await late.answer();
    expect(rows()).toBe("ab");
    await last().answer();
    expect(rows()).toBe("ab");
    expect(seen.canLoad).toBe(true);
  });

  it("says so when it can't be read again", async () => {
    await reach(2);
    await show({ refreshOn: 2 });
    await last().refuse();
    expect([seen.failed, rows()]).toEqual([true, ""]);
  });
});

describe("a listing shown again", () => {
  it("shows its rows at once and checks only the first step when nothing changed", async () => {
    await reach(2);
    await show({ key: "two" });
    await last().answer();
    asked = [];
    await show({ key: "one" });
    expect([rows(), seen.refreshing]).toEqual(["abcd", true]);
    await last().answer();
    expect([rows(), seen.refreshing]).toEqual(["abcd", false]);
    expect(asked.map((each) => each.from)).toEqual([0]);
    await more();
    await last().answer();
    expect(rows()).toBe("abcdef");
  });

  it("reads to the same depth after another tab when the first step differs", async () => {
    await reach(2);
    await show({ active: false });
    shelves.one = [..."Abcdefg"];
    asked = [];
    frames = [];
    await show({ active: true });
    expect(frames.every((f) => f.refreshing)).toBe(true);
    await last().answer();
    expect(rows()).toBe("abcd");
    await last().answer();
    expect([rows(), seen.changed]).toEqual(["Abcd", null]);
    expect(asked.map((each) => each.from)).toEqual([0, 2]);
  });

  it("reads all of one kept from before the collector's own change", async () => {
    await reach(2);
    await show({ key: "two" });
    await last().answer();
    // Past the first step, which stays the same.
    shelves.one = [..."abcDefg"];
    asked = [];
    await show({ key: "one", refreshOn: 2 });
    expect([rows(), seen.refreshing]).toEqual(["abcd", true]);
    await last().answer();
    await last().answer();
    expect(rows()).toBe("abcD");
  });

  it("outlives the gallery, in the visit's cache", async () => {
    await reach(2);
    await act(async () => root.unmount());
    root = createRoot(document.createElement("div"));
    await show();
    expect(rows()).toBe("abcd");
  });
});

it("keeps the listings read last", () => {
  const kept = new ListingCache(2);
  const listing = (rows: string) => ({
    first: { head: 0, rows: [], next: null },
    rows: [rows],
    next: null,
    steps: 1,
    at: 1,
  });
  kept.set("a", listing("a"));
  kept.set("b", listing("b"));
  kept.set("a", listing("a again"));
  kept.set("c", listing("c"));
  expect(["a", "b", "c"].map((key) => kept.get(key)?.rows[0])).toEqual([
    "a again",
    undefined,
    "c",
  ]);
});
