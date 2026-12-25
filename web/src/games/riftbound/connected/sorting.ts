import { scopedPrefix } from "../../../gameScope";
import { readAtOneRevision } from "../../../workspace/sortLocation";
import {
  createRiftboundLocations,
  getRiftboundCollectionHoldings,
  getRiftboundLocationTree,
  RiftboundInventoryError,
  sortRiftboundHoldings,
  type HoldingView,
  type RiftboundHoldingQuery,
} from "../inventory_generated";
import {
  PILE_TYPES,
  SORT_SETUPS,
  type CollectionSorter,
  type PileType,
  type RiftboundSortCard,
} from "../sorting";
import { count, offered, restartable } from "./collection";
import { picture } from "./reader";

/** Every card in the Location, with the Card Type its Pile goes by: a listing's rows carry no types, so each type is
 * asked for on its own. */
const readSource = (locationId: string) =>
  readAtOneRevision<RiftboundSortCard>(async (page) => {
    const listing = async (type?: PileType) => {
      const filter: RiftboundHoldingQuery = {
        location_id: locationId,
        sort: "set-asc",
        type,
      };
      const holdings: HoldingView[] = [];
      let cursor: string | undefined;
      do {
        const read = await getRiftboundCollectionHoldings(filter, cursor);
        page(read.owner_revision);
        holdings.push(...read.holdings);
        cursor = read.next_cursor ?? undefined;
      } while (cursor !== undefined);
      return holdings;
    };
    const [holdings, ...typed] = await Promise.all([
      listing(),
      ...PILE_TYPES.map(listing),
    ]);
    const types = new Map<string, PileType>();
    typed.forEach((rows, at) => {
      for (const { edition_id } of rows)
        if (!types.has(edition_id)) types.set(edition_id, PILE_TYPES[at]);
    });
    return holdings.map((holding) => ({
      editionId: holding.edition_id,
      version: holding.version,
      copies: BigInt(count(holding.quantity)),
      setName: holding.set_name,
      imageUrl: picture(holding.image_url),
      facts: {
        set_id: holding.set_id,
        type: types.get(holding.edition_id) ?? null,
      },
    }));
  }, restartable);

export const connectedSorter = (owner: string): CollectionSorter => ({
  setups: SORT_SETUPS,
  rememberedKey: scopedPrefix("riftbound", "sorting-setup") + owner,
  read: readSource,
  readLocations: async () => (await getRiftboundLocationTree()).locations,
  createLocations: async (locations, idempotency_key) =>
    (await createRiftboundLocations({ locations, idempotency_key })).locations,
  sort: async (source, items, key) => {
    const moved = await sortRiftboundHoldings(source, items, key);
    return {
      ownerRevision: moved.owner_revision,
      copies: count(moved.copy_count),
      // Never aborted: once sent, the sort is confirmed even if the dialog has closed.
      undo: await offered(moved.undo_id ?? null, new AbortController().signal),
    };
  },
  refusalCode: (cause) =>
    cause instanceof RiftboundInventoryError && cause.status < 500
      ? cause.code
      : null,
});
