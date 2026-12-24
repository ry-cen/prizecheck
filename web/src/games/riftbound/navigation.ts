import { emptyCollectionQuery, type CollectionQuery } from "./collection";
import { emptyQuery, type CostRange, type Query } from "./catalog";
import { SORT_OPTIONS } from "../../workspace/galleryModel";
/** The Deck List's views, as Pokémon's deck builder has them (#878): Rows (the default), Spread and Piles. */
export const DECK_LAYOUTS = ["rows", "spread", "piles"] as const;
export type DeckLayout = (typeof DECK_LAYOUTS)[number];
/** The Settings sections a link can open the page at. */
const SETTINGS_SECTIONS = ["decks", "sign-ins"] as const;
export type View = {
  query: Query;
  edition: string;
  home: boolean;
  /** "import" is Collection Import, shown in Collection's place. */
  section?: "catalog" | "collection" | "import" | "decks" | "settings";
  /** The Settings section the page opens at, from a link to it; every section starts folded without one. */
  settings?: (typeof SETTINGS_SECTIONS)[number];
  deck?: string;
  deckTab?: string;
  /** The Deck List view the collector picked, kept in the address so Back and a reload keep it; Rows until one is. */
  deckLayout?: DeckLayout;
  /** The Want List, inside Decks: "" for All Decks, or the id of the one Deck it is scoped to. */
  want?: string;
  collection?: CollectionQuery;
};
const layoutOf = (value: string | null): { deckLayout?: DeckLayout } => {
  const layout = DECK_LAYOUTS.find((name) => name === value);
  return layout ? { deckLayout: layout } : {};
};
const settingsOf = (value: string | null): Pick<View, "settings"> => {
  const settings = SETTINGS_SECTIONS.find((name) => name === value);
  return settings ? { settings } : {};
};
/** A cost range in the address: "2-5", "2-", "-5", or "" while it is open. */
const costText = ({ min, max }: CostRange) =>
  min === null && max === null ? "" : `${min ?? ""}-${max ?? ""}`;
/** The API takes costs of at most two digits; anything it would refuse reads as open. */
function parseCost(text: string | null): CostRange {
  const [, low, high] = /^(\d{0,2})-(\d{0,2})$/.exec(text ?? "") ?? [];
  const min = low ? Number(low) : null;
  const max = high ? Number(high) : null;
  return min !== null && max !== null && min > max
    ? { min: null, max: null }
    : { min, max };
}
export function parseView(hash: string): View {
  const p = new URLSearchParams(
    hash.startsWith("#riftbound:") ? hash.slice(11) : ""
  );
  const raw = Number(p.get("page"));
  const collectionPage = Number(p.get("collectionPage"));
  const sort = SORT_OPTIONS.find(
    (option) => option.value === p.get("collectionSort")
  );
  return {
    ...(p.has("section")
      ? {
          section:
            p.get("section") === "decks"
              ? ("decks" as const)
              : p.get("section") === "collection"
                ? ("collection" as const)
                : p.get("section") === "import"
                  ? ("import" as const)
                  : p.get("section") === "settings"
                    ? ("settings" as const)
                    : ("catalog" as const),
          collection: {
            ...emptyCollectionQuery,
            location: p.get("location") ?? "all",
            search: p.get("collectionSearch") ?? "",
            set: p.get("collectionSet") ?? "",
            domain: p.get("collectionDomain") ?? "",
            type: p.get("collectionType") ?? "",
            energy: parseCost(p.get("collectionEnergy")),
            power: parseCost(p.get("collectionPower")),
            page:
              Number.isSafeInteger(collectionPage) && collectionPage > 0
                ? collectionPage
                : 1,
            sort: sort?.value ?? emptyCollectionQuery.sort,
          },
        }
      : {}),
    query: {
      ...emptyQuery,
      search: p.get("search") ?? "",
      set: p.get("set") ?? "",
      domain: p.get("domain") ?? "",
      type: p.get("type") ?? "",
      energy: parseCost(p.get("energy")),
      power: parseCost(p.get("power")),
      legal: p.get("legal") === "1",
      owned: p.get("owned") === "1",
      page: Number.isSafeInteger(raw) && raw > 0 ? raw : 1,
    },
    ...(p.get("section") === "decks"
      ? {
          deck: p.get("deck") ?? "",
          deckTab: p.get("deckTab") === "library" ? "library" : "deck",
          ...layoutOf(p.get("layout")),
          ...(p.has("want") ? { want: p.get("want") ?? "" } : {}),
        }
      : {}),
    ...(p.get("section") === "settings" ? settingsOf(p.get("settings")) : {}),
    edition: p.get("edition") ?? "",
    home: p.get("view") === "home",
  };
}
/** The Collection's filters that are on, for the address. */
function collectionFilters(query: CollectionQuery) {
  const filters = {
    collectionSet: query.set,
    collectionDomain: query.domain,
    collectionType: query.type,
    collectionEnergy: costText(query.energy),
    collectionPower: costText(query.power),
  };
  return Object.fromEntries(
    Object.entries(filters).filter(([, value]) => value)
  );
}
export function viewHash(view: View): string {
  const { owned, legal, energy, power, ...query } = view.query;
  return (
    "#riftbound:" +
    new URLSearchParams({
      ...(view.section
        ? {
            section: view.section,
            ...(view.section === "decks"
              ? {
                  deck: view.deck ?? "",
                  deckTab: view.deckTab ?? "deck",
                  ...(view.deckLayout ? { layout: view.deckLayout } : {}),
                  ...(view.want !== undefined ? { want: view.want } : {}),
                }
              : {}),
            ...(view.section === "settings" && view.settings
              ? { settings: view.settings }
              : {}),
            location: view.collection?.location ?? "all",
            collectionSearch: view.collection?.search ?? "",
            collectionPage: String(view.collection?.page ?? 1),
            collectionSort: view.collection?.sort ?? emptyCollectionQuery.sort,
            ...(view.collection ? collectionFilters(view.collection) : {}),
          }
        : {}),
      ...query,
      energy: costText(energy),
      power: costText(power),
      ...(legal ? { legal: "1" } : {}),
      ...(owned ? { owned: "1" } : {}),
      page: String(query.page),
      edition: view.edition,
      view: view.home ? "home" : "catalog",
    })
  );
}
/** The query and hash that open Settings at Sign-Ins, for the address a Connect returns to: `/riftbound?settings=sign-ins`
 * (auth/src/signIns.ts), with `provider` and `error` when it failed. They stay in the query, where the section reads
 * them. Null for any other address. */
export function signInsReturn(search: string): string | null {
  const p = new URLSearchParams(search);
  if (p.getAll("settings").join() !== "sign-ins") return null;
  p.delete("settings");
  const query = p.toString();
  const hash = viewHash({
    ...parseView(""),
    section: "settings",
    settings: "sign-ins",
  });
  return `${query && `?${query}`}${hash}`;
}
/** A link from before #775 may carry the Catalog's old Browse / Add to a Location `mode`: the hash without it, or null
 * when it has none. */
export function withoutMode(hash: string): string | null {
  if (!hash.startsWith("#riftbound:")) return null;
  const p = new URLSearchParams(hash.slice(11));
  if (!p.has("mode")) return null;
  p.delete("mode");
  return "#riftbound:" + p;
}
/** What the entry supplies: a view asking for anything else falls back to the Catalog. */
export type Supports = {
  collection?: boolean;
  imports?: boolean;
  decks?: boolean;
  wants?: boolean;
  settings?: boolean;
};
export function supportedView(view: View, supports: Supports): View {
  let next = view;
  // An entry without Collection Import shows the Collection it would have opened from.
  if (supports.imports === false && next.section === "import")
    next = { ...next, section: "collection" };
  if (
    (supports.collection === false && next.section === "collection") ||
    (supports.decks === false && next.section === "decks") ||
    (supports.settings === false && next.section === "settings")
  ) {
    const {
      section: _s,
      collection: _c,
      deck: _d,
      deckTab: _t,
      deckLayout: _l,
      want: _w,
      settings: _n,
      ...rest
    } = next;
    next = rest;
  }
  if (supports.wants === false && next.want !== undefined) {
    const { want: _w, ...rest } = next;
    next = rest;
  }
  // Owned only reads the signed-in collector's Collection.
  if (supports.collection === false && next.query.owned)
    next = { ...next, query: { ...next.query, owned: false } };
  return next;
}
