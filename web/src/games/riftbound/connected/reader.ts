import {
  CatalogReadError,
  type CardDetail,
  type CardEdition,
  type CatalogReader,
  type CatalogSet,
  type Edition,
  type CatalogStep,
  type Facets,
  type Query,
} from "../catalog";
import {
  getRiftboundCatalogFacets,
  getRiftboundCatalogSets,
  getRiftboundEdition,
  listRiftboundEditions,
  RiftboundCatalogError,
  type CatalogCardEdition,
  type CatalogEdition,
  type CatalogEditionDetail,
} from "../catalog_generated";
import {
  getRiftboundCollectionRevision,
  RiftboundInventoryError,
} from "../inventory_generated";
import { ListingChanged } from "../listing";
import { quantity } from "../quantity";
import { UNSPECIFIED_VARIANT } from "../../../ui/unspecifiedVariant";

export const MAX_SEARCH = 120;
/** The API's limit for a set, a card type and a domain. */
export const MAX_FILTER = 80;
export const MAX_PAGE = 100000;

/** The collector-facing name of a finish key; an unknown key is made readable, never shown raw. */
export function finishLabel(key: string): string {
  if (key === "normal") return "Normal";
  if (key === "foil") return "Foil";
  if (key === "unspecified") return UNSPECIFIED_VARIANT;
  const words = key.split(/[_\-\s]+/).filter(Boolean);
  return words.length
    ? words.map((w) => w[0].toUpperCase() + w.slice(1)).join(" ")
    : UNSPECIFIED_VARIANT;
}

/** The one form of address the API gives a card's picture; `largeArtUrl` makes the larger one from it. */
const PICTURE = /^\/api\/riftbound\/art\/[0-9a-f-]{36}\/small$/;

/** A picture's address when it is Riftbound's own. An older backend beside a newer database names Pokémon's art route,
 * which has no Riftbound card, so any other address is no picture. */
export const picture = (address: string | null | undefined) =>
  address && PICTURE.test(address) ? address : null;

/** The API serves no orientation yet, so none is invented. */
export function toEdition(api: CatalogEdition): Edition {
  return {
    id: api.id,
    printingId: api.printing_id,
    name: api.name,
    set: { id: api.set.id, name: api.set.name, code: api.set.code },
    number: api.number,
    finish: finishLabel(api.finish),
    art: picture(api.art),
    domains: api.domains,
    types: api.card_types,
    energy: api.energy_cost,
    power: api.power_cost,
    orientation: null,
  };
}

const toCardEdition = (api: CatalogCardEdition): CardEdition => ({
  ...toEdition(api),
  rarity: api.rarity,
  owned: quantity(BigInt(api.owned)),
  standing: api.standing,
});

export const toDetail = (api: CatalogEditionDetail): CardDetail => ({
  ...toCardEdition(api),
  might: api.might,
  rulesText: api.rules_text,
  editions: api.editions.map(toCardEdition),
});

function failure(error: unknown, signal: AbortSignal): unknown {
  if (
    signal.aborted ||
    (error as { name?: string } | null)?.name === "AbortError"
  )
    return error;
  if (error instanceof CatalogReadError || error instanceof ListingChanged)
    return error;
  if (
    error instanceof RiftboundCatalogError ||
    error instanceof RiftboundInventoryError
  ) {
    if (error.status === 401 || error.status === 403)
      return new CatalogReadError("denied");
    if (error.status === 422) return new CatalogReadError("invalid");
  }
  return new CatalogReadError("unavailable");
}

async function guarded<T>(run: () => Promise<T>, signal: AbortSignal) {
  try {
    return await run();
  } catch (error) {
    throw failure(error, signal);
  }
}

const hasNul = (value: string) => value.includes("\u0000");
// The API counts Unicode code points (Pydantic max_length), not UTF-16 code units, so an astral character is one.
const length = (value: string) => {
  let count = 0;
  for (const _ of value) count += 1;
  return count;
};

/** A filter value the API would take, or undefined, which filters by nothing. */
export const filterValue = (value: string) =>
  value && length(value) <= MAX_FILTER && !hasNul(value) ? value : undefined;

/** The next page, and what the pages before it were cut from. */
type PageCursor = Pick<CatalogStep, "total" | "ownerRevision"> & {
  page: number;
};

export function connectedReader(): CatalogReader {
  return {
    scope: "riftbound",
    facets: (signal): Promise<Facets> =>
      guarded(async () => {
        const facets = await getRiftboundCatalogFacets(signal);
        return {
          types: facets.card_types,
          domains: facets.domains,
          energy: facets.energy_cost,
          power: facets.power_cost,
        };
      }, signal),
    sets: (signal) =>
      guarded(async () => {
        const sets = await getRiftboundCatalogSets(signal);
        return sets.map((s): CatalogSet => ({
          id: s.id,
          name: s.name,
          code: s.code,
        }));
      }, signal),
    list: (query: Query, signal, after): Promise<CatalogStep> =>
      guarded(async () => {
        const search = query.search.replaceAll("\u0000", "").trim();
        if (length(search) > MAX_SEARCH) throw new CatalogReadError("invalid");
        const from = after as PageCursor | undefined;
        const page = from?.page ?? 1;
        // Pages are cut by position and name no revision. Owned cards follow the Collection, so its revision is read
        // before the first page and after each later one: a change between any two of them shows.
        const collection = async () =>
          query.owned
            ? (await getRiftboundCollectionRevision(signal)).owner_revision
            : undefined;
        const ownerRevision = from ? from.ownerRevision : await collection();
        const result = await listRiftboundEditions(
          {
            q: search,
            set: filterValue(query.set),
            type: filterValue(query.type),
            domain: filterValue(query.domain),
            energy_min: query.energy.min ?? undefined,
            energy_max: query.energy.max ?? undefined,
            power_min: query.power.min ?? undefined,
            power_max: query.power.max ?? undefined,
            legal_in: query.legal ? "standard" : undefined,
            page,
            owned: query.owned,
          },
          signal
        );
        const { total } = result;
        if (from && (await collection()) !== ownerRevision)
          throw new ListingChanged("collection");
        if (from && total !== from.total) throw new ListingChanged("catalog");
        const next: PageCursor = { page: page + 1, total, ownerRevision };
        return {
          editions: result.editions.map(toEdition),
          total,
          catalogEmpty: result.catalog_empty,
          ownerRevision,
          next: page < Math.min(result.pages, MAX_PAGE) ? next : null,
        };
      }, signal),
    detail: async (id, signal) => {
      if (!id) return null;
      try {
        return toDetail(await getRiftboundEdition(id, signal));
      } catch (error) {
        if (error instanceof RiftboundCatalogError && error.status === 404)
          return null;
        throw failure(error, signal);
      }
    },
  };
}
