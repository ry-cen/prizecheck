import {
  applyRiftboundUndo,
  batchAddRiftboundHoldings,
  commitRiftboundMove,
  createRiftboundLocation,
  createRiftboundLocations,
  deleteRiftboundLocation,
  dismissRiftboundUndo,
  editRiftboundLocation,
  getRiftboundCollectionHoldings,
  getRiftboundCollectionRevision,
  getRiftboundCollectionSets,
  getRiftboundEditionDistribution,
  getRiftboundLocationTree,
  listRiftboundUndo,
  removeRiftboundInventory,
  RiftboundInventoryError,
  stageRiftboundMove,
  startRiftboundMove,
  type HoldingView,
  type LocationCommandResult,
  type MoveResult,
  type RiftboundHoldingQuery,
  type RiftboundUndoEntry,
} from "../inventory_generated";
import { editRiftboundDeck, RiftboundDeckError } from "../decks_generated";
import { indexLocations, inTreeOrder } from "../../../workspace/locationTree";
import type { Edition } from "../catalog";
import {
  CollectionError,
  isCollectionErrorCode,
  STEP_TILES,
  takeTiles,
  tilesLeft,
  type CollectionQuery,
  type CollectionReader,
  type CollectionStep,
  type CollectionWriter,
  type HoldingRow,
  type LocationNode,
  type LocationResult,
  type SelectionItem,
  type SelectionResult,
  type UndoRecord,
  type Unshown,
  type WriteOptions,
} from "../collection";
import { ListingChanged } from "../listing";
import { parseQuantity, ZERO, type Quantity } from "../quantity";
import { filterValue, finishLabel, picture } from "./reader";

/** An answer that breaks the API's contract, such as a quantity that isn't a whole number: a failed read. */
export class UnreadableAnswer extends Error {}

/** The API's search limit (Pydantic max_length, in code points). No card name is longer, so a longer search matches nothing. */
export const MAX_SEARCH = 120;
/** Staged Move items per request. The gateway refuses bodies over 16 KiB; the largest item is under 180 bytes. */
export const STAGE_ITEMS = 80;

export function count(text: string): Quantity {
  const parsed = parseQuantity(text);
  if (parsed === null) throw new UnreadableAnswer();
  return parsed;
}

/** The card display fields a Holding carries, and a Deck List line with it. */
type CardDisplay = Pick<
  HoldingView,
  | "edition_id"
  | "printing_id"
  | "printing_name"
  | "set_id"
  | "set_name"
  | "set_code"
  | "collector_number"
  | "descriptor"
  | "image_url"
>;

export function edition(card: CardDisplay): Edition {
  const finish = card.descriptor.finish;
  return {
    id: card.edition_id,
    printingId: card.printing_id,
    name: card.printing_name,
    set: { id: card.set_id, name: card.set_name, code: card.set_code },
    number: card.collector_number,
    finish: finishLabel(
      typeof finish === "string" && finish ? finish : "unspecified"
    ),
    art: picture(card.image_url),
    domains: [],
    types: [],
    energy: null,
    power: null,
    orientation: null,
  };
}

const row = (holding: HoldingView): HoldingRow => ({
  edition: edition(holding),
  locationId: holding.location_id,
  quantity: count(holding.quantity),
  version: holding.version,
});

const codePoints = (text: string) => [...text].length;

/** Where a step left off: the Holdings read ahead of the tiles shown, where the API's next page starts, and what the
 * first page said of the whole listing. */
type HoldingCursor = {
  unshown: Unshown;
  page: string | null;
  head: Omit<CollectionStep, "rows" | "next">;
};

/** The listing's next tiles, reading Holdings page by page only until they cover the step. */
async function readStep(
  query: CollectionQuery,
  signal: AbortSignal,
  after?: HoldingCursor
): Promise<CollectionStep> {
  const search = query.search.replaceAll("\u0000", "").trim();
  const filter: RiftboundHoldingQuery = {
    location_id: query.location === "all" ? undefined : query.location,
    name: search || undefined,
    set_id: filterValue(query.set),
    type: filterValue(query.type),
    domain: filterValue(query.domain),
    energy_min: query.energy.min ?? undefined,
    energy_max: query.energy.max ?? undefined,
    power_min: query.power.min ?? undefined,
    power_max: query.power.max ?? undefined,
  };
  const page = (cursor?: string) =>
    getRiftboundCollectionHoldings(
      { ...filter, sort: query.sort },
      cursor,
      signal
    );
  const everything = () =>
    getRiftboundCollectionHoldings({}, undefined, signal);
  if (codePoints(search) > MAX_SEARCH) {
    const all = await everything();
    return {
      rows: [],
      totals: { copies: ZERO, editions: 0 },
      collectionEmpty: all.totals?.holdings === 0,
      ownerRevision: all.owner_revision,
      next: null,
    };
  }
  const start = async (): Promise<HoldingCursor> => {
    const first = await page();
    if (!first.totals) throw new UnreadableAnswer();
    const filtered = Object.values(filter).some((value) => value !== undefined);
    return {
      unshown: { rows: first.holdings.map(row), shown: 0n },
      page: first.next_cursor,
      head: {
        totals: {
          copies: count(first.totals.copies),
          editions: first.totals.editions,
        },
        collectionEmpty:
          first.totals.holdings === 0 &&
          (!filtered || (await everything()).totals?.holdings === 0),
        // The cursor binds the revision, so every page is read at the first page's.
        ownerRevision: first.owner_revision,
      },
    };
  };
  let { unshown, page: cursor, head } = after ?? (await start());
  while (cursor && tilesLeft(unshown, query.layout) < STEP_TILES) {
    const more = await page(cursor);
    unshown = {
      ...unshown,
      rows: [...unshown.rows, ...more.holdings.map(row)],
    };
    cursor = more.next_cursor;
  }
  const { rows, rest } = takeTiles(unshown, query.layout);
  const next: HoldingCursor = { unshown: rest, page: cursor, head };
  return { ...head, rows, next: rest.rows.length || cursor ? next : null };
}

/** Reads a listing page by page from its first page. A listing whose cursor binds the owner's revision answers 409 when
 * the owner's copies changed between pages, so the read starts again from the first page, at most three times in all. */
export async function restarting<T>(
  read: () => Promise<T>,
  changed: (error: unknown) => boolean
): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await read();
    } catch (error) {
      if (attempt < 3 && changed(error)) continue;
      throw error;
    }
  }
}

/** Holdings come 500 to a page; INVENTORY_CHANGED or CATALOG_CHANGED means the Collection or the Catalog changed. */
export const restartable = (error: unknown): error is RiftboundInventoryError =>
  error instanceof RiftboundInventoryError &&
  error.status === 409 &&
  (error.code === "INVENTORY_CHANGED" || error.code === "CATALOG_CHANGED");

/** The Collection as the Riftbound API serves it to one signed-in collector. */
export function connectedCollectionReader(owner: string): CollectionReader {
  return {
    scope: "riftbound",
    owner,
    async locations(signal) {
      const tree = await getRiftboundLocationTree(signal);
      const nodes: LocationNode[] = tree.locations.map((node) => ({
        id: node.id,
        name: node.name,
        kind: node.kind,
        parent_id: node.parent_id,
        version: node.version,
        depth: node.depth,
        copyCount: count(node.copy_count),
      }));
      // The API lists by depth, then name; pickers and the sidebar read tree order.
      return {
        nodes: inTreeOrder(indexLocations(nodes)),
        ownerRevision: tree.owner_revision,
      };
    },
    list: async (query, signal, after) => {
      if (!after) return restarting(() => readStep(query, signal), restartable);
      try {
        return await readStep(query, signal, after as HoldingCursor);
      } catch (error) {
        if (!restartable(error)) throw error;
        throw new ListingChanged(
          error.code === "CATALOG_CHANGED" ? "catalog" : "collection"
        );
      }
    },
    async holdings(editionId, signal) {
      return (
        await getRiftboundEditionDistribution(editionId, signal)
      ).holdings.map(row);
    },
    async sets(signal) {
      const { sets } = await getRiftboundCollectionSets(undefined, signal);
      return sets.map((s) => ({ id: s.set_id, name: s.set_name }));
    },
    revision: () => getRiftboundCollectionRevision(),
  };
}

/** A refusal the Collection names becomes its CollectionError; anything else stays a failure to save. */
async function command<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (
      error instanceof RiftboundInventoryError &&
      isCollectionErrorCode(error.code)
    )
      throw new CollectionError(error.code, error.detail.edition_id ?? null);
    if (
      error instanceof RiftboundDeckError &&
      isCollectionErrorCode(error.code)
    )
      throw new CollectionError(error.code);
    throw error;
  }
}

const undoRecord = (entry: RiftboundUndoEntry): UndoRecord => ({
  id: entry.id,
  action: entry.action,
  sourceId: entry.source_id,
  sourceCount: entry.source_count,
  destinationId: entry.destination_id,
  expiresAt: entry.expires_at,
});

/** The write's Undo record while it is the newest, since Undo applies the newest record alone. The change is confirmed
 * either way, so a failed read offers no Undo rather than failing the change. */
export async function offered(
  undoId: string | null,
  signal: AbortSignal
): Promise<UndoRecord | undefined> {
  if (!undoId) return undefined;
  try {
    const [newest] = await listRiftboundUndo(signal);
    return newest?.id === undoId ? undoRecord(newest) : undefined;
  } catch {
    return undefined;
  }
}

const located = (result: LocationCommandResult): LocationResult => ({
  location: result.location,
  ownerRevision: result.owner_revision,
});

const manifestGone = (error: unknown) =>
  error instanceof RiftboundInventoryError &&
  (error.code === "MOVE_MANIFEST_NOT_FOUND" ||
    error.code === "MOVE_MANIFEST_EXPIRED");

/** Stages copies as one selection, then commits it under the attempt's key: a Move, a Removal or a Deck's Put Away. The
 * commit's replay record names the selection, so a retry of the same attempt commits the selection it staged: an answer
 * lost on the way back replays instead of applying twice. The selection is staged again only when the API no longer has
 * it, which also means no commit under this key applied (a replay is answered before the selection is looked up). Each
 * writer keeps one of these, which remembers the selection each key staged. */
export function stagedSelections() {
  const staged = new Map<string, string>();
  return async function selection(
    items: SelectionItem[],
    { signal, idempotencyKey }: WriteOptions,
    commit: (manifestId: string) => Promise<MoveResult>
  ): Promise<SelectionResult> {
    const settle = async (manifestId: string) => {
      const result = await commit(manifestId);
      staged.delete(idempotencyKey);
      return {
        ownerRevision: result.owner_revision,
        undo: await offered(result.undo_id, signal),
      };
    };
    const earlier = staged.get(idempotencyKey);
    if (earlier) {
      try {
        return await settle(earlier);
      } catch (error) {
        if (!manifestGone(error)) throw error;
        staged.delete(idempotencyKey);
      }
    }
    signal.throwIfAborted();
    const manifest = await startRiftboundMove();
    for (let start = 0; start < items.length; start += STAGE_ITEMS) {
      signal.throwIfAborted();
      await stageRiftboundMove(
        manifest.id,
        items.slice(start, start + STAGE_ITEMS).map((item) => ({
          edition_id: item.editionId,
          source_id: item.sourceId,
          quantity: item.quantity,
          expected_version: item.expectedVersion,
        }))
      );
    }
    staged.set(idempotencyKey, manifest.id);
    signal.throwIfAborted();
    return settle(manifest.id);
  };
}

/** Changes to the same collector's Collection and Locations, through the Riftbound API. */
export function connectedCollectionWriter(owner: string): CollectionWriter {
  const selection = stagedSelections();
  return {
    owner,
    add: (input, { signal, idempotencyKey }) =>
      command(async () => {
        const added = await batchAddRiftboundHoldings({
          location_id: input.locationId,
          idempotency_key: idempotencyKey,
          items: input.items.map((item) => ({
            edition_id: item.editionId,
            quantity: item.quantity,
          })),
        });
        return {
          ownerRevision: added.owner_revision,
          undo: await offered(added.undo_id, signal),
        };
      }),
    move: ({ items, destinationId }, options) =>
      command(() =>
        selection(items, options, (manifestId) =>
          commitRiftboundMove(manifestId, destinationId, options.idempotencyKey)
        )
      ),
    remove: ({ items }, options) =>
      command(() =>
        selection(items, options, (manifestId) =>
          removeRiftboundInventory(manifestId, options.idempotencyKey)
        )
      ),
    undoList: ({ signal }) =>
      command(async () => (await listRiftboundUndo(signal)).map(undoRecord)),
    undo: (id, { idempotencyKey }) =>
      command(async () => ({
        ownerRevision: (await applyRiftboundUndo(id, idempotencyKey))
          .owner_revision,
      })),
    dismissUndo: (id) => command(() => dismissRiftboundUndo(id)),
    createLocation: (input, { idempotencyKey }) =>
      command(async () =>
        located(
          await createRiftboundLocation({
            name: input.name,
            parent_id: input.parentId,
            parent_version: input.parentVersion,
            conversion: input.conversion,
            idempotency_key: idempotencyKey,
          })
        )
      ),
    createLocations: ({ locations }, { idempotencyKey }) =>
      command(async () => {
        try {
          const created = await createRiftboundLocations({
            locations: locations.map(({ key, name }) => ({ key, name })),
            idempotency_key: idempotencyKey,
          });
          return {
            ownerRevision: created.owner_revision,
            locations: created.locations,
          };
        } catch (error) {
          if (
            error instanceof RiftboundInventoryError &&
            error.status < 500 &&
            !isCollectionErrorCode(error.code)
          )
            throw new CollectionError("REFUSED");
          throw error;
        }
      }),
    editLocation: (input, { idempotencyKey }) =>
      command(async () =>
        located(
          await editRiftboundLocation(input.id, {
            name: input.name,
            parent_id: input.parentId,
            parent_version: input.parentVersion,
            conversion: input.conversion,
            version: input.version,
            idempotency_key: idempotencyKey,
          })
        )
      ),
    moveDeck: (input, { idempotencyKey }) =>
      command(async () =>
        located(
          await editRiftboundDeck(input.id, {
            parent_id: input.parentId,
            parent_version: input.parentVersion,
            conversion: input.conversion,
            version: input.version,
            idempotency_key: idempotencyKey,
          })
        )
      ),
    deleteLocation: (input, { idempotencyKey }) =>
      command(async () => {
        const deleted = await deleteRiftboundLocation(input.id, {
          name: input.confirmName,
          version: input.version,
          idempotency_key: idempotencyKey,
        });
        return {
          ownerRevision: deleted.owner_revision,
          deletedId: deleted.deleted_id,
        };
      }),
  };
}

/** The connected entry's Collection and Locations for one signed-in collector. */
export function connectedCollection(owner: string) {
  return {
    collection: connectedCollectionReader(owner),
    writer: connectedCollectionWriter(owner),
  };
}
