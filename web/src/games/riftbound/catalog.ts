/** Game-owned read seam. #661 can implement this without changing the view or using Pokémon clients. */
export type Domain = "Fury" | "Calm";
export type CardType = "Unit" | "Spell" | "Battlefield";
export type CatalogSet = { id: string; name: string; code: string };
export type Edition = {
  id: string;
  printingId: string;
  name: string;
  set: CatalogSet;
  number: string;
  domain: Domain | null;
  type: CardType | null;
  finish: string;
  art: string | null;
  orientation: "portrait" | "landscape" | null;
};
/** Where an Edition sits in its set: the set code and collector number, leaving out an empty code. */
export const place = (e: Edition, between = " ") =>
  [e.set.code, e.number].filter(Boolean).join(between);
export type Query = {
  search: string;
  set: string;
  domain: string;
  type: string;
  /** Only Editions the signed-in collector holds a copy of. */
  owned: boolean;
  page: number;
};
export type Page = {
  editions: Edition[];
  total: number;
  pages: number;
  catalogEmpty: boolean;
  /** The page actually returned; when absent the view uses the query page. */
  page?: number;
};
export interface CatalogReader {
  readonly scope: "riftbound";
  /** false: domain and type are not served; absent means true. */
  readonly facets?: boolean;
  sets(signal: AbortSignal): Promise<CatalogSet[]>;
  list(query: Query, signal: AbortSignal): Promise<Page>;
  detail(id: string, signal: AbortSignal): Promise<Edition | null>;
}
export type ReadFailure = "denied" | "invalid" | "unavailable";
export class CatalogReadError extends Error {
  constructor(public kind: ReadFailure) {
    super(kind);
    this.name = "CatalogReadError";
  }
}
export function failureKind(error: unknown): ReadFailure {
  return error instanceof CatalogReadError ? error.kind : "unavailable";
}
export const emptyQuery: Query = {
  search: "",
  set: "",
  domain: "",
  type: "",
  owned: false,
  page: 1,
};
export function listKey(query: Query): string {
  return JSON.stringify([
    "riftbound",
    "catalog",
    query.search,
    query.set,
    query.domain,
    query.type,
    query.owned,
    query.page,
  ]);
}
