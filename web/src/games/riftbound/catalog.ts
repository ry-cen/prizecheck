import type { Cursor } from "./listing";
import type { Quantity } from "./quantity";
import type { Standing } from "../../ui/formatResult";
import type { Limits, RangeValue } from "../../ui/RangeSlider";

/** Game-owned read seam. #661 can implement this without changing the view or using Pokémon clients. */
export type CatalogSet = { id: string; name: string; code: string };
export type Edition = {
  id: string;
  printingId: string;
  name: string;
  set: CatalogSet;
  number: string;
  domains: string[];
  types: string[];
  /** null: the card has no such cost. */
  energy: number | null;
  power: number | null;
  finish: string;
  art: string | null;
  orientation: "portrait" | "landscape" | null;
};
/** Whether a card may be in a Deck today, and why not. Standard is Riftbound's only Format. */
export type CardStandings = {
  standard: { status: Standing; reasons: string[] };
};
/** An Edition in its card's list. */
export type CardEdition = Edition & {
  rarity: string | null;
  /** Copies the signed-in collector owns, in every Location. */
  owned: Quantity;
  standing: CardStandings;
};
/** One Edition with what the card popup shows about its card; a fact nobody knows is null or empty. */
export type CardDetail = CardEdition & {
  might: number | null;
  /** The rules text's paragraphs, in order. */
  rulesText: string[];
  /** Every Edition of the card, this one included, in Catalog order. */
  editions: CardEdition[];
};
/** Where an Edition sits in its set: the set code and collector number, leaving out an empty code. */
export const place = (e: Edition, between = " ") =>
  [e.set.code, e.number].filter(Boolean).join(between);
/** The costs to show; null leaves that end open. With both ends open, cards with no cost show too. */
export type CostRange = RangeValue;
export type Query = {
  search: string;
  set: string;
  domain: string;
  type: string;
  energy: CostRange;
  power: CostRange;
  /** Only cards that are legal in Standard today, which leaves out a card nobody can check yet. */
  legal: boolean;
  /** Only Editions the signed-in collector holds a copy of. */
  owned: boolean;
};
/** Some of the cards a query lists, in the Catalog's order. */
export type CatalogStep = {
  editions: Edition[];
  /** Every card the query lists. */
  total: number;
  catalogEmpty: boolean;
  /** Under `owned`, the owner revision the listing was started at. */
  ownerRevision?: number;
  next: Cursor | null;
};
/** What the loaded cards can be filtered by; a cost is null when no card has one. */
export type Facets = {
  types: string[];
  domains: string[];
  energy: Limits | null;
  power: Limits | null;
};
export interface CatalogReader {
  readonly scope: "riftbound";
  facets(signal: AbortSignal): Promise<Facets>;
  sets(signal: AbortSignal): Promise<CatalogSet[]>;
  /** The step after `after`, or the first. Throws ListingChanged when it doesn't continue the same listing. */
  list(query: Query, signal: AbortSignal, after?: Cursor): Promise<CatalogStep>;
  detail(id: string, signal: AbortSignal): Promise<CardDetail | null>;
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
const anyCost: CostRange = { min: null, max: null };
export const emptyQuery: Query = {
  search: "",
  set: "",
  domain: "",
  type: "",
  energy: anyCost,
  power: anyCost,
  legal: false,
  owned: false,
};
/** A deck builder's Library filters. The chosen set keeps its name, so its chip reads right even when the set list can't
 * be read. `panel`: whether the Filters panel is open, since the cards' place on the page depends on it. */
export type LibraryFilters = Omit<Query, "set"> & {
  set: CatalogSet | null;
  panel: boolean;
};
/** Starts on Legal in Standard, as Pokémon's Library starts on the Deck's Target Format; the Catalog starts on Any. */
export const freshLibrary: LibraryFilters = {
  ...emptyQuery,
  set: null,
  legal: true,
  panel: false,
};
export function listKey(query: Query): string {
  return JSON.stringify([
    "riftbound",
    "catalog",
    query.search,
    query.set,
    query.domain,
    query.type,
    query.energy,
    query.power,
    query.legal,
    query.owned,
  ]);
}
