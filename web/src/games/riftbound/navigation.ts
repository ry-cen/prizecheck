import { emptyCollectionQuery, type CollectionQuery } from "./collection";
import { emptyQuery, type Query } from "./catalog";
import { SORT_OPTIONS } from "../../workspace/galleryModel";
/** The Deck List's views, as Pokémon's deck builder has them (#878): Rows (the default), Spread and Piles. */
export const DECK_LAYOUTS = ["rows", "spread", "piles"] as const;
export type DeckLayout = (typeof DECK_LAYOUTS)[number];
export type View = {
  query: Query;
  edition: string;
  home: boolean;
  /** "import" is Collection Import, shown in Collection's place. */
  section?: "catalog" | "collection" | "import" | "decks";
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
                  : ("catalog" as const),
          collection: {
            ...emptyCollectionQuery,
            location: p.get("location") ?? "all",
            search: p.get("collectionSearch") ?? "",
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
    edition: p.get("edition") ?? "",
    home: p.get("view") === "home",
  };
}
export function viewHash(view: View): string {
  const { owned, ...query } = view.query;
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
            location: view.collection?.location ?? "all",
            collectionSearch: view.collection?.search ?? "",
            collectionPage: String(view.collection?.page ?? 1),
            collectionSort: view.collection?.sort ?? emptyCollectionQuery.sort,
          }
        : {}),
      ...query,
      ...(owned ? { owned: "1" } : {}),
      page: String(query.page),
      edition: view.edition,
      view: view.home ? "home" : "catalog",
    })
  );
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
  facets?: boolean;
  collection?: boolean;
  imports?: boolean;
  decks?: boolean;
  wants?: boolean;
};
export function supportedView(view: View, supports: Supports): View {
  let next = view;
  // An entry without Collection Import shows the Collection it would have opened from.
  if (supports.imports === false && next.section === "import")
    next = { ...next, section: "collection" };
  if (
    (supports.collection === false && next.section === "collection") ||
    (supports.decks === false && next.section === "decks")
  ) {
    const {
      section: _s,
      collection: _c,
      deck: _d,
      deckTab: _t,
      deckLayout: _l,
      want: _w,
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
  return supports.facets === false && (next.query.domain || next.query.type)
    ? { ...next, query: { ...next.query, domain: "", type: "" } }
    : next;
}
