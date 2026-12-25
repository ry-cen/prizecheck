import { useCallback } from "react";
import {
  listKey,
  type CatalogReader,
  type CatalogStep,
  type Edition,
  type Query,
} from "./catalog";
import { useListing, type ListingCache, type Step } from "./listing";

type Head = Omit<CatalogStep, "editions" | "next">;

const id = (edition: Edition) => edition.id;

/** The cards of one Catalog query, for the Catalog and a deck builder's Library. `name` keeps their listings apart. */
export function useCatalogListing({
  name,
  reader,
  query,
  active,
  reads,
  cache,
}: {
  name: string;
  reader: CatalogReader;
  query: Query;
  active: boolean;
  /** Changes with the collector's Collection, which only a listing of owned cards follows. */
  reads: number;
  cache?: ListingCache;
}) {
  const key = `${name}:${listKey(query)}`;
  return useListing<Head, Edition>({
    key,
    read: useCallback(
      async (signal, after): Promise<Step<Head, Edition>> => {
        const {
          editions: rows,
          next,
          ...head
        } = await reader.list(query, signal, after);
        return { head, rows, next };
      },
      // The key names everything in `query`.
      [reader, key]
    ),
    id,
    active,
    refreshOn: query.owned ? reads : null,
    cache,
  });
}
