import type {
  CardDetail,
  CardStandings,
  CatalogReader,
  CatalogSet,
  CostRange,
  Edition,
  Facets,
  Query,
} from "../catalog";
import { ListingChanged } from "../listing";
import { ZERO, type Quantity } from "../quantity";
import { laterStep } from "./laterSteps";
const sets: CatalogSet[] = [
  { id: "1", name: "First Light", code: "FL" },
  { id: "2", name: "Distant Shores", code: "DS" },
];
// Original schematic art, delivered inline: no remote art or source identifiers.
const battlefield = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 350 250"><rect width="350" height="250" fill="midnightblue"/><path d="M0 200 95 60 165 175 240 80 350 200Z" fill="slateblue"/><text x="175" y="230" text-anchor="middle" fill="white">Moonlit Crossing</text></svg>')}`;
export const editions: Edition[] = [
  {
    id: "1",
    printingId: "1",
    name: "Ember Scout",
    set: sets[0],
    number: "001",
    domains: ["Fury"],
    types: ["Unit"],
    energy: 2,
    power: 1,
    finish: "Standard",
    art: null,
    orientation: "portrait",
  },
  {
    id: "2",
    printingId: "1",
    name: "Ember Scout",
    set: sets[0],
    number: "001",
    domains: ["Fury"],
    types: ["Unit"],
    energy: 2,
    power: 1,
    finish: "Foil",
    art: null,
    orientation: "portrait",
  },
  {
    id: "3",
    printingId: "2",
    name: "Quiet Resolve",
    set: sets[0],
    number: "002",
    domains: ["Calm"],
    types: ["Spell"],
    energy: 1,
    power: 0,
    finish: "Standard",
    art: null,
    orientation: "portrait",
  },
  {
    id: "4",
    printingId: "3",
    name: "Moonlit Crossing",
    set: sets[0],
    number: "003",
    domains: [],
    types: ["Battlefield"],
    energy: null,
    power: null,
    finish: "Standard",
    art: battlefield,
    orientation: "landscape",
  },
  {
    id: "5",
    printingId: "4",
    name: "Ember Scout",
    set: sets[1],
    number: "004",
    domains: ["Calm", "Fury"],
    types: ["Unit"],
    energy: 2,
    power: 1,
    finish: "Showcase",
    art: null,
    orientation: "portrait",
  },
  ...Array.from({ length: 9 }, (_, i): Edition => ({
    id: String(i + 6),
    printingId: String(i + 5),
    name: `Shore Guardian ${i + 1}`,
    set: sets[1],
    number: String(i + 5).padStart(3, "0"),
    domains: ["Calm"],
    types: ["Unit"],
    energy: i + 1,
    power: i % 3,
    finish: "Standard",
    art: null,
    orientation: "portrait",
  })),
];
/** Enough cards for a gallery that scrolls. */
export const longEditions: Edition[] = [
  ...editions,
  ...Array.from({ length: 106 }, (_, i): Edition => ({
    ...editions[5],
    id: `long-${i + 1}`,
    printingId: `long-${i + 1}`,
    name: `Tide Caller ${String(i + 1).padStart(3, "0")}`,
    number: String(i + 100),
    domains: [i % 2 ? "Calm" : "Fury"],
  })),
];
const legal: CardStandings = { standard: { status: "legal", reasons: [] } };
/** The fixture cards that aren't legal, by name. */
const standings: Record<string, CardStandings> = {
  "Moonlit Crossing": {
    standard: {
      status: "not_legal",
      reasons: ["Banned in Standard since November 23, 2026"],
    },
  },
  "Quiet Resolve": { standard: { status: "unknown", reasons: [] } },
};
const standingOf = (name: string) => standings[name] ?? legal;
/** What the card popup adds to each fixture card, by name; the rest have nothing more known. */
const details: Record<
  string,
  Pick<CardDetail, "might" | "rarity" | "rulesText">
> = {
  "Ember Scout": {
    might: 2,
    rarity: "Common",
    rulesText: [
      "[ACCELERATE] (You may pay 1 as an additional cost to have me enter ready.)",
      "When I attack, draw 1.",
    ],
  },
  "Moonlit Crossing": {
    might: null,
    rarity: "Uncommon",
    rulesText: ["Units here have +1 Might."],
  },
};
/** A card's details with every Edition of the same name, as the API gives them. */
function detailOf(
  rows: Edition[],
  id: string,
  copies: (id: string) => Quantity
): CardDetail | null {
  const edition = rows.find((e) => e.id === id);
  if (!edition) return null;
  const { might, rarity, rulesText } = details[edition.name] ?? {
    might: null,
    rarity: null,
    rulesText: [],
  };
  const versions = rows
    .filter((e) => e.name === edition.name)
    .map((e) => ({
      ...e,
      rarity,
      owned: copies(e.id),
      standing: standingOf(e.name),
    }));
  const own = versions.find((e) => e.id === id)!;
  return { ...own, might, rulesText, editions: versions };
}
const known = (costs: (number | null)[]) =>
  costs.filter((cost) => cost !== null);
const distinct = (values: string[]) => [...new Set(values)].sort();
const limits = (costs: number[]) =>
  costs.length ? { min: Math.min(...costs), max: Math.max(...costs) } : null;
const facetsOf = (rows: Edition[]): Facets => ({
  types: distinct(rows.flatMap((e) => e.types)),
  domains: distinct(rows.flatMap((e) => e.domains)),
  energy: limits(known(rows.map((e) => e.energy))),
  power: limits(known(rows.map((e) => e.power))),
});
export const within = (cost: number | null, { min, max }: CostRange) =>
  (min === null && max === null) ||
  (cost !== null && cost >= (min ?? cost) && cost <= (max ?? cost));
export type Scenario =
  | "normal"
  | "long"
  | "empty"
  | "failure"
  | "detail-failure"
  | "facets-failure"
  | "slow";
/** Tiles to a step: fewer than the Riftbound API's 24, so the usual fixture cards take two. */
const STEP = 8;
/** Where the next step starts, and the ids of the cards the steps before it were cut from. */
type FixtureCursor = { from: number; ids: string };
/** `owned` gives the copies the fixture Collection holds of each Edition when a list or a card is read. */
export function fixtureReader(
  scenario: Scenario = "normal",
  owned: () => ReadonlyMap<string, Quantity> = () => new Map()
): CatalogReader {
  let failed = false;
  async function read<T>(
    value: T,
    signal: AbortSignal,
    operation: string
  ): Promise<T> {
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(
        () => {
          signal.removeEventListener("abort", abort);
          resolve();
        },
        scenario === "slow" ? 900 : 120
      );
      function abort() {
        clearTimeout(timer);
        reject(new DOMException("Aborted", "AbortError"));
      }
      if (signal.aborted) abort();
      else signal.addEventListener("abort", abort, { once: true });
    });
    if (
      !failed &&
      ((scenario === "failure" && operation === "list") ||
        scenario === `${operation}-failure`)
    ) {
      failed = true;
      throw new Error("Synthetic read failure");
    }
    return value;
  }
  const rows =
    scenario === "empty" ? [] : scenario === "long" ? longEditions : editions;
  return {
    scope: "riftbound",
    facets: (signal) => read(facetsOf(rows), signal, "facets"),
    sets: (signal) => read(sets, signal, "sets"),
    list: async (q: Query, signal, after) => {
      const search = q.search.trim().toLowerCase();
      const held = q.owned ? owned() : null;
      const matches = rows.filter(
        (e) =>
          (!search ||
            e.name.toLowerCase().includes(search) ||
            e.number.toLowerCase().includes(search)) &&
          (!q.set || e.set.id === q.set) &&
          (!q.domain || e.domains.includes(q.domain)) &&
          (!q.type || e.types.includes(q.type)) &&
          within(e.energy, q.energy) &&
          within(e.power, q.power) &&
          (!q.legal || standingOf(e.name).standard.status === "legal") &&
          (!held || held.has(e.id))
      );
      const ids = matches.map((e) => e.id).join();
      const { from, ids: earlier } = (after as FixtureCursor | undefined) ?? {
        from: 0,
        ids,
      };
      const next: FixtureCursor = { from: from + STEP, ids };
      const step = await read(
        {
          editions: matches.slice(from, next.from),
          total: matches.length,
          catalogEmpty: rows.length === 0,
          next: next.from < matches.length ? next : null,
        },
        signal,
        "list"
      );
      if (after) await laterStep();
      if (ids !== earlier)
        throw new ListingChanged(q.owned ? "collection" : "catalog");
      return step;
    },
    detail: (id, signal) =>
      read(
        detailOf(rows, id, (edition) => owned().get(edition) ?? ZERO),
        signal,
        "detail"
      ),
  };
}
