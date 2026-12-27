import { afterEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { CatalogReadError, emptyQuery, failureKind } from "../catalog";
import { supportedView } from "../navigation";
import { parseView } from "../navigation";
import { connectedReader, finishLabel, MAX_PAGE, toEdition } from "./reader";

const signal = () => new AbortController().signal;
const edition = (over = {}) => ({
  id: "e1",
  printing_id: "p1",
  name: "Card",
  set: { id: "s1", name: "Set", code: "" },
  number: "001/100",
  finish: "normal",
  art: null,
  card_types: [] as string[],
  domains: [] as string[],
  energy_cost: null,
  power_cost: null,
  ...over,
});
const body = (over = {}) => ({
  editions: [edition()],
  total: 1,
  pages: 1,
  catalog_empty: false,
  ...over,
});
const reply = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status });
const stub = (...responses: Array<Response | Error>) => {
  const fn = vi.fn(async () => {
    const next = responses.shift()!;
    if (next instanceof Error) throw next;
    return next;
  });
  vi.stubGlobal("fetch", fn);
  return fn;
};
const urls = (fn: ReturnType<typeof stub>) =>
  fn.mock.calls.map((c) => (c as unknown as [string])[0]);
const kind = async (run: () => Promise<unknown>) =>
  run().then(
    () => "resolved",
    (e) => (e instanceof CatalogReadError ? e.kind : "other:" + e)
  );

afterEach(() => vi.unstubAllGlobals());

describe("connected reader", () => {
  it("maps an API page to the UI shape", async () => {
    stub(
      reply(
        body({
          editions: [
            edition({
              finish: "unspecified",
              card_types: ["Champion Unit"],
              domains: ["Fury", "Mind"],
              energy_cost: 5,
              power_cost: 0,
            }),
            edition({ id: "e2", finish: "holo_alt" }),
            edition({ id: "e3", finish: "foil" }),
          ],
          total: 3,
        })
      )
    );
    const page = await connectedReader().list(emptyQuery, signal());
    expect(page.editions.map((e) => e.finish)).toEqual([
      "Unspecified Variant",
      "Holo Alt",
      "Foil",
    ]);
    const first = page.editions[0];
    expect(first.art).toBeNull();
    expect(first.set.code).toBe("");
    expect(first).toMatchObject({
      domains: ["Fury", "Mind"],
      types: ["Champion Unit"],
      energy: 5,
      power: 0,
      orientation: null,
    });
    expect(page.editions[1]).toMatchObject({
      domains: [],
      types: [],
      energy: null,
      power: null,
    });
    expect(first.printingId).toBe("p1");
    expect(page).toMatchObject({ catalogEmpty: false, total: 3, next: null });
    expect(finishLabel("")).toBe("Unspecified Variant");
    expect(toEdition(edition()).finish).toBe("Normal");
  });

  it("keeps a picture on Riftbound's own route and drops any other address", () => {
    const id = "00000000-0000-4000-8000-0000000000c3";
    const own = `/api/riftbound/art/${id}/small`;
    expect(toEdition(edition({ art: own })).art).toBe(own);
    for (const art of [
      null,
      "",
      `/api/art/${id}/small?v=abcd1234`,
      "https://example.test/p1.jpg",
      `https://example.test${own}`,
      `/${own}`,
      `/api/riftbound/art/${id}`,
      `/api/riftbound/art/${id}/other`,
      `${own}/`,
      `${own}/more`,
      `${own}?v=1`,
      `${own}#top`,
      `${own}\n`,
      "/api/riftbound/art/../decks",
      "/api/riftbound/art/../small",
      `/api/riftbound/art/${id}/../small`,
      "/api/riftbound/art/%2e%2e/small",
      "/api/riftbound/art/.%2E/small",
      `/api/riftbound/art/..%2f${id}/small`,
      `/api/riftbound/art/${id}%2Fsmall`,
      `/api/riftbound/art/${id}%5csmall`,
      `/api/riftbound/art/..\\${id}/small`,
      `/api/riftbound/art/%252e%252e/small`,
    ])
      expect(toEdition(edition({ art })).art).toBeNull();
  });

  it("requests only the Riftbound prefix and the served filters", async () => {
    const wide = () => reply(body({ total: 99, pages: 9 }));
    const fn = stub(wide(), wide(), wide(), wide());
    const reader = connectedReader();
    await reader.list(
      {
        search: "  knight\u0000 ",
        set: "syn01",
        domain: "Fury",
        type: "Unit",
        legal: true,
        energy: { min: 0, max: 5 },
        power: { min: null, max: 0 },
        owned: false,
      },
      signal()
    );
    await reader.list({ ...emptyQuery, set: "" }, signal());
    await reader.list({ ...emptyQuery, set: "x".repeat(81) }, signal());
    await reader.list({ ...emptyQuery, set: "a\u0000b" }, signal());
    const [a, b, c, d] = urls(fn);
    const sent = new URL(a, "http://localhost");
    expect(sent.pathname).toBe("/api/riftbound/catalog/editions");
    expect(Object.fromEntries(sent.searchParams)).toEqual({
      q: "knight",
      set: "syn01",
      type: "Unit",
      domain: "Fury",
      energy_min: "0",
      energy_max: "5",
      power_max: "0",
      legal_in: "standard",
      page: "1",
    });
    expect(b).toBe("/api/riftbound/catalog/editions?page=1");
    expect(c).toBe("/api/riftbound/catalog/editions?page=1");
    expect(d).toBe("/api/riftbound/catalog/editions?page=1");
  });

  it("goes on page by page from where a step ended", async () => {
    const at = (id: string) =>
      reply(body({ editions: [edition({ id })], total: 50, pages: 3 }));
    const fn = stub(at("e1"), at("e2"), at("e3"), at("e2"));
    const reader = connectedReader();
    const first = await reader.list(emptyQuery, signal());
    const second = await reader.list(emptyQuery, signal(), first.next!);
    const third = await reader.list(emptyQuery, signal(), second.next!);
    expect(third.next).toBeNull();
    // The same step can be read again, as Retry does.
    expect(await reader.list(emptyQuery, signal(), first.next!)).toEqual(
      second
    );
    expect(urls(fn).map((url) => url.split("?")[1])).toEqual([
      "page=1",
      "page=2",
      "page=3",
      "page=2",
    ]);
  });

  it("ends at the last page the API serves", async () => {
    const wide = Array.from({ length: 2 }, () =>
      reply(body({ total: 9_000_000, pages: 200_000 }))
    );
    const fn = stub(...wide);
    const reader = connectedReader();
    const { next } = await reader.list(emptyQuery, signal());
    const last = await reader.list(emptyQuery, signal(), {
      ...next!,
      page: MAX_PAGE,
    });
    expect(urls(fn)[1]).toContain(`page=${MAX_PAGE}`);
    expect(last.next).toBeNull();
  });

  it("notices a Catalog whose card count changed between steps", async () => {
    stub(
      reply(body({ total: 50, pages: 3 })),
      reply(body({ total: 51, pages: 3 }))
    );
    const reader = connectedReader();
    const { next } = await reader.list(emptyQuery, signal());
    await expect(
      reader.list(emptyQuery, signal(), next!)
    ).rejects.toMatchObject({ name: "ListingChanged", what: "catalog" });
  });

  it("notices a Collection that changed between steps of Owned cards, though their count is the same", async () => {
    const at = (owner_revision: number) => reply({ owner_revision });
    const cards = () => reply(body({ total: 50, pages: 3 }));
    const fn = stub(at(7), cards(), cards(), at(7), cards(), at(8));
    const reader = connectedReader();
    const owned = { ...emptyQuery, owned: true };
    const first = await reader.list(owned, signal());
    expect(first.ownerRevision).toBe(7);
    const second = await reader.list(owned, signal(), first.next!);
    await expect(
      reader.list(owned, signal(), second.next!)
    ).rejects.toMatchObject({ name: "ListingChanged", what: "collection" });
    // The revision is read before the first page and after each later one.
    expect(urls(fn).map((url) => url.split("?")[0].split("/").at(-1))).toEqual([
      "revision",
      "editions",
      "editions",
      "revision",
      "editions",
      "revision",
    ]);
    expect(urls(fn)[1]).toContain("owned=true");
  });

  it("says that a signed-out Owned listing needs a sign-in", async () => {
    stub(reply({ detail: "Not signed in" }, 401));
    expect(
      await kind(() =>
        connectedReader().list({ ...emptyQuery, owned: true }, signal())
      )
    ).toBe("denied");
  });

  it("refuses an over-long search without a request", async () => {
    const fn = stub();
    const run = () =>
      connectedReader().list(
        { ...emptyQuery, search: "x".repeat(121) },
        signal()
      );
    expect(await kind(run)).toBe("invalid");
    expect(fn).not.toHaveBeenCalled();
  });

  it("counts code points, as the API does, for the search limit", async () => {
    const astral = "\u{1F409}"; // two UTF-16 code units, one code point
    const at = stub(reply(body()));
    await connectedReader().list(
      { ...emptyQuery, search: astral.repeat(120) },
      signal()
    );
    expect(at).toHaveBeenCalledTimes(1);
    const over = stub();
    const run = () =>
      connectedReader().list(
        { ...emptyQuery, search: astral.repeat(121) },
        signal()
      );
    expect(await kind(run)).toBe("invalid");
    expect(over).not.toHaveBeenCalled();
    const ascii = stub(reply(body()));
    await connectedReader().list(
      { ...emptyQuery, search: "x".repeat(120) },
      signal()
    );
    expect(ascii).toHaveBeenCalledTimes(1);
  });

  it("counts code points for the set limit", async () => {
    const astral = "\u{1F409}";
    const fn = stub(reply(body()), reply(body()), reply(body()), reply(body()));
    const reader = connectedReader();
    await reader.list({ ...emptyQuery, set: astral.repeat(80) }, signal());
    await reader.list({ ...emptyQuery, set: astral.repeat(81) }, signal());
    await reader.list({ ...emptyQuery, set: "x".repeat(80) }, signal());
    await reader.list({ ...emptyQuery, set: "x".repeat(81) }, signal());
    const [a, b, c, d] = urls(fn);
    expect(a).toBe(
      `/api/riftbound/catalog/editions?set=${encodeURIComponent(astral.repeat(80))}&page=1`
    );
    expect(b).toBe("/api/riftbound/catalog/editions?page=1");
    expect(c).toBe(
      `/api/riftbound/catalog/editions?set=${"x".repeat(80)}&page=1`
    );
    expect(d).toBe("/api/riftbound/catalog/editions?page=1");
  });

  it("drops a card type or domain the API would refuse", async () => {
    const fn = stub(reply(body()), reply(body()));
    const reader = connectedReader();
    await reader.list(
      { ...emptyQuery, type: "x".repeat(81), domain: "a\u0000b" },
      signal()
    );
    await reader.list({ ...emptyQuery, type: "x".repeat(80) }, signal());
    const [refused, longest] = urls(fn);
    expect(refused).toBe("/api/riftbound/catalog/editions?page=1");
    expect(longest).toContain(`type=${"x".repeat(80)}`);
  });

  it("reads what the loaded cards can be filtered by", async () => {
    const fn = stub(
      reply({
        card_types: ["Spell", "Unit"],
        domains: ["Calm"],
        energy_cost: { min: 0, max: 12 },
        power_cost: null,
      })
    );
    expect(await connectedReader().facets(signal())).toEqual({
      types: ["Spell", "Unit"],
      domains: ["Calm"],
      energy: { min: 0, max: 12 },
      power: null,
    });
    expect(urls(fn)).toEqual(["/api/riftbound/catalog/facets"]);
  });

  it("maps statuses", async () => {
    const reader = connectedReader();
    const calls: Record<string, () => Promise<unknown>> = {
      list: () => reader.list(emptyQuery, signal()),
      sets: () => reader.sets(signal()),
      facets: () => reader.facets(signal()),
      detail: () => reader.detail("e1", signal()),
    };
    const expected: Array<[number, string]> = [
      [401, "denied"],
      [403, "denied"],
      [422, "invalid"],
      [500, "unavailable"],
      [502, "unavailable"],
      [503, "unavailable"],
    ];
    for (const [name, run] of Object.entries(calls))
      for (const [status, want] of expected) {
        stub(reply({}, status));
        expect(await kind(run), `${name} ${status}`).toBe(want);
      }
    stub(reply({}, 404));
    expect(await kind(calls.list)).toBe("unavailable");
    stub(reply({ detail: "Edition not found" }, 404));
    expect(await reader.detail("e1", signal())).toBeNull();
    expect(await reader.detail("", signal())).toBeNull();
    for (const run of Object.values(calls)) {
      stub(new TypeError("Failed to fetch"));
      expect(await kind(run)).toBe("unavailable");
    }
  });

  it("maps a card's details and every Edition's own copies", async () => {
    const mine = { ...edition(), rarity: "Epic", owned: "9007199254740993" };
    const other = { ...edition({ id: "e2" }), rarity: null, owned: "0" };
    stub(
      reply({
        ...mine,
        might: 4,
        rules_text: ["Draw 1."],
        editions: [mine, other],
      })
    );
    expect(await connectedReader().detail("e1", signal())).toMatchObject({
      id: "e1",
      rarity: "Epic",
      owned: "9007199254740993",
      might: 4,
      rulesText: ["Draw 1."],
      editions: [{ id: "e1" }, { id: "e2", rarity: null, owned: "0" }],
    });
  });

  it("propagates abort", async () => {
    const controller = new AbortController();
    controller.abort();
    stub(new DOMException("aborted", "AbortError"));
    const error = await connectedReader()
      .list(emptyQuery, controller.signal)
      .catch((e) => e);
    expect(error.name).toBe("AbortError");
    expect(error).not.toBeInstanceOf(CatalogReadError);
  });

  it("failureKind treats unknown errors as unavailable", () => {
    expect(failureKind(new Error("x"))).toBe("unavailable");
    expect(failureKind(undefined)).toBe("unavailable");
    expect(failureKind(new CatalogReadError("denied"))).toBe("denied");
  });

  it("the connected entry never imports fixtures", () => {
    for (const file of ["main.tsx", "reader.ts", "collection.ts"]) {
      const text = readFileSync(
        `web/src/games/riftbound/connected/${file}`,
        "utf8"
      );
      expect(text).not.toContain("local/");
      expect(text).not.toContain("fixtures");
    }
  });

  it("supportedView drops Owned only without a Collection", () => {
    const view = parseView("#riftbound:owned=1&search=a");
    expect(view.query.owned).toBe(true);
    expect(supportedView(view, { collection: false }).query).toMatchObject({
      owned: false,
      search: "a",
    });
    expect(supportedView(view, { collection: true })).toBe(view);
  });
});
