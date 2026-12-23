import { afterEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { CatalogReadError, emptyQuery, failureKind } from "../catalog";
import { supportedView } from "../navigation";
import { parseView } from "../navigation";
import { connectedReader, finishLabel, toEdition } from "./reader";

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
    expect(page).toMatchObject({ catalogEmpty: false, page: 1, total: 3 });
    expect(finishLabel("")).toBe("Unspecified Variant");
    expect(toEdition(edition()).finish).toBe("Normal");
  });

  it("keeps a picture on Riftbound's own route and drops any other address", () => {
    const own = "/api/riftbound/art/p1/small";
    expect(toEdition(edition({ art: own })).art).toBe(own);
    for (const art of [
      null,
      "",
      "/api/art/p1/small?v=abcd1234",
      "https://example.test/p1.jpg",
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
        owned: true,
        page: 2,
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
      page: "2",
      owned: "true",
    });
    expect(b).toBe("/api/riftbound/catalog/editions?page=1");
    expect(c).toBe("/api/riftbound/catalog/editions?page=1");
    expect(d).toBe("/api/riftbound/catalog/editions?page=1");
  });

  it("clamps a stale page against a positive total", async () => {
    const fn = stub(
      reply(body({ editions: [], total: 30, pages: 2 })),
      reply(body({ total: 30, pages: 2 }))
    );
    const page = await connectedReader().list(
      { ...emptyQuery, page: 9 },
      signal()
    );
    expect(urls(fn)[1]).toContain("page=2");
    expect(page.page).toBe(2);
    const empty = stub(
      reply(body({ editions: [], total: 0, pages: 0, catalog_empty: true }))
    );
    const result = await connectedReader().list(
      { ...emptyQuery, page: 9 },
      signal()
    );
    expect(empty).toHaveBeenCalledTimes(1);
    expect(result.catalogEmpty).toBe(true);
  });

  it("caps the page at 100000", async () => {
    const fn = stub(reply(body({ total: 9, pages: 200000 })));
    await connectedReader().list({ ...emptyQuery, page: 10_000_000 }, signal());
    expect(urls(fn)[0]).toContain("page=100000");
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
