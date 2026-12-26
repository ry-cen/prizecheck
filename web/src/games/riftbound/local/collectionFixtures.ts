import { captureDeckArrivals, coverDeckArrivals } from "./deckListFixtures";
import type { TreeNode } from "../../../location_generated";
import { branchOf, indexLocations } from "../../../workspace/locationTree";
import type {
  CollectionReader,
  CollectionSort,
  HoldingRow,
} from "../collection";
import { takeTiles, type Unshown } from "../collection";
import { ListingChanged } from "../listing";
import { parseQuantity, quantity, sum, type Quantity } from "../quantity";
import { locationCommands } from "./locationCommands";
import { editions, longEditions, within } from "./fixtures";
import { laterStep } from "./laterSteps";
export type CollectionScenario =
  | "normal"
  | "long"
  | "empty"
  | "failure"
  | "slow"
  | "write-failure"
  | "write-slow"
  | "stale"
  | "location-failure"
  | "location-slow"
  | "location-stale"
  | "location-stale-refused"
  | "location-stale-failed";
/** The fixture core stores counts as safe integers, so tests can read and change them directly. */
export type FixtureHolding = Omit<HoldingRow, "quantity"> & {
  quantity: number;
};
export type FixtureStore = {
  locations: TreeNode[];
  rows: FixtureHolding[];
  revision: number;
};
const holdingRow = (row: FixtureHolding): HoldingRow => ({
  ...row,
  quantity: quantity(row.quantity),
});
export type LocationFixtureChange =
  | { kind: "stock" | "delete"; id: string }
  | { kind: "cycle"; id: string; parentId: string };
const pendingLocationChanges = new Map<string, LocationFixtureChange>();
/** Test-only concurrent-edit hook, consumed immediately before the next Location command. */
export function queueLocationFixtureChange(
  owner: "a" | "b",
  change: LocationFixtureChange,
  scenario: CollectionScenario = "normal"
) {
  pendingLocationChanges.set(storeKey(owner, scenario), change);
}
/** Where the next step starts, and the Holdings the steps before it were cut from. */
type FixtureCursor = { unshown: Unshown; listed: string };
const stores = new Map<string, FixtureStore>();
const storeKey = (owner: string, scenario: CollectionScenario) =>
  JSON.stringify([owner, scenario]);
export function collectionFixtureReader(
  owner: "a" | "b",
  scenario: CollectionScenario = "normal"
): CollectionReader {
  const node = (
    id: string,
    name: string,
    parent_id: string | null = null,
    kind = "storage_leaf"
  ) => ({
    id,
    name,
    parent_id,
    kind,
    version: 1,
    depth: parent_id ? 2 : 1,
    hidden: false,
    for_trade: false,
    lent_copies: "0",
    borrowed_copies: "0",
  });
  const locations: TreeNode[] = [
    node("1", "Unsorted"),
    ...(scenario === "empty"
      ? []
      : [
          node("2", "Binders", null, "organization"),
          node("3", "Blue binder", "2"),
          node("4", "Red binder", "2"),
          node("5", "Empty binder"),
        ]),
  ];
  const holding = (
    edition: HoldingRow["edition"],
    locationId: string,
    quantity: number
  ): FixtureHolding => ({ edition, locationId, quantity, version: 1 });
  const initialRows =
    scenario === "empty"
      ? []
      : owner === "b"
        ? [holding({ ...editions[0], name: "Beacon Keeper" }, "1", 2)]
        : [
            holding(editions[0], "1", 3),
            holding(editions[0], "3", 2),
            holding(editions[1], "4", 2),
            holding(editions[3], "3", 1),
            holding(
              {
                ...editions[2],
                id: "retained",
                printingId: "retained-printing",
                name: "Forgotten Sentinel",
                // Nobody recorded its Card Type.
                types: [],
              },
              "4",
              1
            ),
            ...(scenario === "long" ? longEditions : editions)
              .slice(5)
              .map((e) => holding(e, "3", 3)),
          ];
  const key = storeKey(owner, scenario);
  if (!stores.has(key))
    stores.set(key, { locations, rows: initialRows, revision: 1 });
  const store = stores.get(key)!;
  const failed = new Set<string>();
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
      scenario === "failure" &&
      !failed.has(operation) &&
      operation !== "holdings"
    ) {
      failed.add(operation);
      throw new Error("Synthetic failure");
    }
    return structuredClone(value);
  }
  return {
    scope: "riftbound",
    owner,
    locations: (signal) =>
      read(
        {
          nodes: store.locations.map((n) => ({
            ...n,
            copyCount: sum(
              store.rows
                .filter((r) => r.locationId === n.id)
                .map((r) => quantity(r.quantity))
            ),
          })),
          ownerRevision: store.revision,
        },
        signal,
        "locations"
      ),
    holdings: (id, signal) =>
      read(
        store.rows.filter((r) => r.edition.id === id).map(holdingRow),
        signal,
        "holdings"
      ),
    sets: (signal) =>
      read(
        [
          ...new Map(
            store.rows.map(({ edition: { set } }) => [set.id, set])
          ).values(),
        ],
        signal,
        "sets"
      ),
    list: async (q, signal, after) => {
      const search = q.search.trim().toLowerCase();
      const matches = store.rows
        .filter(
          (r) =>
            (q.location === "all" || q.location === r.locationId) &&
            (!search ||
              r.edition.name.toLowerCase().includes(search) ||
              r.edition.number.toLowerCase().includes(search)) &&
            (!q.set || r.edition.set.id === q.set) &&
            (!q.domain || r.edition.domains.includes(q.domain)) &&
            (!q.type || r.edition.types.includes(q.type)) &&
            within(r.edition.energy, q.energy) &&
            within(r.edition.power, q.power)
        )
        .map(holdingRow);
      matches.sort(listingOrder(q.sort, matches));
      const listed = JSON.stringify(
        matches.map((r) => [r.locationId, r.edition.id, r.quantity, r.version])
      );
      const from = (after as FixtureCursor | undefined) ?? {
        unshown: { rows: matches, shown: 0n },
        listed,
      };
      const { rows, rest } = takeTiles(from.unshown, q.layout);
      const next: FixtureCursor = { unshown: rest, listed };
      const step = await read(
        {
          rows,
          totals: {
            copies: sum(matches.map((r) => r.quantity)),
            editions: new Set(matches.map((r) => r.edition.id)).size,
          },
          collectionEmpty: store.rows.length === 0,
          ownerRevision: store.revision,
          next: rest.rows.length ? next : null,
        },
        signal,
        "list"
      );
      if (after) await laterStep();
      if (listed !== from.listed) throw new ListingChanged("collection");
      return step;
    },
  };
}

type Ordered = Pick<HoldingRow, "edition" | "quantity">;
const text = (a: string, b: string) => a.localeCompare(b);
/** A collector number's leading digits, or null when it has none ("P-7"), as the API reads it. */
const numberValue = (number: string) => /^[0-9]+/.exec(number)?.[0] ?? null;
const byNumber = (a: string, b: string) => {
  const [x, y] = [numberValue(a), numberValue(b)];
  if (x === null || y === null) return Number(x === null) - Number(y === null);
  return x === y ? 0 : BigInt(x) < BigInt(y) ? -1 : 1;
};
/** The listing order the API applies: the sort's Card Edition keys, each in the sort's direction, except that a quantity
 * sort's ties read A–Z both ways. A Card Edition's copies count across the listed Holdings and compare exactly. Copies
 * of one Card Edition keep the store's Location order, which every existing fixture page relies on. */
function listingOrder(sort: CollectionSort, rows: Ordered[]) {
  const totals = new Map<string, bigint>();
  for (const r of rows)
    totals.set(
      r.edition.id,
      (totals.get(r.edition.id) ?? 0n) + BigInt(r.quantity)
    );
  const [key, direction] = sort.split("-");
  const sign = direction === "desc" ? -1 : 1;
  const byName = (a: Ordered, b: Ordered) =>
    text(a.edition.name, b.edition.name) ||
    text(a.edition.set.code, b.edition.set.code) ||
    text(a.edition.number, b.edition.number) ||
    text(a.edition.id, b.edition.id);
  return (a: Ordered, b: Ordered) => {
    if (key === "quantity") {
      const [x, y] = [totals.get(a.edition.id)!, totals.get(b.edition.id)!];
      return (x === y ? 0 : x < y ? -sign : sign) || byName(a, b);
    }
    if (key === "set")
      return (
        sign *
        (text(a.edition.set.name, b.edition.set.name) ||
          text(a.edition.set.id, b.edition.set.id) ||
          byNumber(a.edition.number, b.edition.number) ||
          text(a.edition.number, b.edition.number) ||
          text(a.edition.id, b.edition.id))
      );
    return sign * byName(a, b);
  };
}

/** Local fixture inspection seam for tests; never installed on window or persisted. */
export function collectionFixtureStore(
  owner: "a" | "b",
  scenario: CollectionScenario = "normal"
) {
  if (!stores.has(storeKey(owner, scenario)))
    collectionFixtureReader(owner, scenario);
  return stores.get(storeKey(owner, scenario))!;
}
export function resetCollectionFixtures() {
  stores.clear();
  pendingLocationChanges.clear();
  writers.clear();
}

import {
  CollectionError,
  type CollectionWriter,
  type SelectionItem,
  type UndoRecord,
} from "../collection";
const writers = new Map<string, CollectionWriter>();
const CORE_MAX = 2n ** 63n - 1n;
type FixtureItem = Omit<SelectionItem, "quantity"> & { quantity: number };
/** A requested count as the fixture core stores it; NaN, which every command refuses, when it isn't a whole number it can hold.
 * Specs also send plain numbers, as a JSON body could. */
function stored(count: Quantity): number {
  const parsed = parseQuantity(String(count));
  return parsed && BigInt(parsed) <= BigInt(Number.MAX_SAFE_INTEGER)
    ? Number(parsed)
    : NaN;
}
const storedItems = (items: SelectionItem[]): FixtureItem[] =>
  items.map((i) => ({ ...i, quantity: stored(i.quantity) }));
/** The clock is explicit so expiry tests need no wall-clock waiting. */
export function collectionFixtureWriter(
  owner: "a" | "b",
  scenario: CollectionScenario = "normal",
  clock: () => number = Date.now
): CollectionWriter {
  const key = storeKey(owner, scenario);
  const existing = writers.get(key);
  if (existing) return existing;
  const store = collectionFixtureStore(owner, scenario);
  type Entry = {
    record: UndoRecord;
    items: FixtureItem[];
    destinationId: string | null;
    editions: HoldingRow["edition"][];
  };
  let records: Entry[] = [];
  const replay = new Map<string, { payload: string; result: unknown }>();
  let failed = false;
  let stale = false;
  let edits = 0;
  const onTree = (action: string) =>
    action.endsWith("Location") || action === "moveDeck";
  const row = (location: string, edition: string) =>
    store.rows.find(
      (r) => r.locationId === location && r.edition.id === edition
    );
  const leaf = (id: string) =>
    store.locations.some(
      (n) => n.id === id && (n.kind === "storage_leaf" || n.kind === "deck")
    ) && !store.locations.some((n) => n.parent_id === id);
  function change(
    locationId: string,
    edition: HoldingRow["edition"],
    delta: number
  ) {
    const current = row(locationId, edition.id);
    const quantity = (current?.quantity ?? 0) + delta;
    if (!quantity) store.rows = store.rows.filter((r) => r !== current);
    else if (current) {
      current.quantity = quantity;
      current.version = store.revision;
    } else
      store.rows.push({
        locationId,
        edition,
        quantity,
        version: store.revision,
      });
  }
  async function command<T>(
    action: string,
    input: unknown,
    options: { signal: AbortSignal; idempotencyKey?: string },
    apply: () => T
  ): Promise<T> {
    await new Promise<void>((resolve, reject) => {
      const abort = () => {
        clearTimeout(timer);
        reject(new DOMException("Aborted", "AbortError"));
      };
      const timer = setTimeout(
        () => {
          options.signal.removeEventListener("abort", abort);
          resolve();
        },
        scenario === "write-slow" ||
          (scenario === "location-slow" && onTree(action))
          ? 1600
          : 120
      );
      if (options.signal.aborted) abort();
      else options.signal.addEventListener("abort", abort, { once: true });
    });
    if (action === "undoList" || action === "dismissUndo")
      return structuredClone(apply());
    const payload = JSON.stringify([action, input], (_key, value) =>
      value && typeof value === "object" && !Array.isArray(value)
        ? Object.fromEntries(
            Object.entries(value).sort(([a], [b]) => a.localeCompare(b))
          )
        : value
    );
    const requestKey = options.idempotencyKey;
    if (!requestKey) throw new Error("Idempotency key required");
    const previous = replay.get(requestKey);
    if (previous) {
      if (previous.payload !== payload)
        throw new CollectionError("IDEMPOTENCY_KEY_REUSED");
      return structuredClone(previous.result) as T;
    }
    if (
      (scenario === "write-failure" ||
        (scenario === "location-failure" && onTree(action))) &&
      !failed
    ) {
      failed = true;
      throw new Error("Synthetic write failure");
    }
    if (
      scenario === "stale" &&
      !stale &&
      (action === "move" || action === "remove")
    ) {
      stale = true;
      throw new CollectionError("STALE_HOLDING");
    }
    const staleThen =
      scenario === "location-stale-refused" ||
      scenario === "location-stale-failed";
    const editing = action === "editLocation" || action === "moveDeck";
    if (staleThen && editing && ++edits === 2)
      throw scenario === "location-stale-refused"
        ? new CollectionError("LOCATION_NAME_CONFLICT")
        : new Error("Synthetic write failure");
    if ((scenario === "location-stale" || staleThen) && !stale && editing) {
      stale = true;
      const edit = input as { id: string; parentId?: string | null };
      const target = store.locations.find(
        (n) => n.id === (edit.parentId ?? edit.id)
      );
      if (target) target.version++;
      throw new CollectionError("STALE_LOCATION");
    }
    const concurrent = onTree(action)
      ? pendingLocationChanges.get(key)
      : undefined;
    if (concurrent) {
      pendingLocationChanges.delete(key);
      if (concurrent.kind === "stock")
        store.rows.push({
          edition: editions[0],
          locationId: concurrent.id,
          quantity: 1,
          version: store.revision,
        });
      else if (concurrent.kind === "cycle") {
        const node = store.locations.find((n) => n.id === concurrent.id)!;
        node.parent_id = concurrent.parentId;
        store.locations.find((n) => n.id === concurrent.parentId)!.kind =
          "organization";
        for (const descendant of store.locations) {
          let above = descendant.parent_id;
          descendant.depth = 1;
          while (above) {
            descendant.depth++;
            above = store.locations.find((n) => n.id === above)!.parent_id;
          }
        }
      } else {
        const removed = branchOf(
          indexLocations(store.locations),
          concurrent.id
        );
        store.locations = store.locations.filter((n) => !removed.has(n.id));
        store.rows = store.rows.filter((r) => !removed.has(r.locationId));
      }
    }
    const result = apply();
    replay.set(requestKey, {
      payload,
      result: structuredClone(result),
    });
    return result;
  }
  function select(items: FixtureItem[], destinationId: string | null) {
    if (
      !items.length ||
      new Set(items.map((i) => JSON.stringify([i.sourceId, i.editionId])))
        .size !== items.length
    )
      throw new Error("Invalid selection");
    if (items.some((i) => i.sourceId === destinationId))
      throw new CollectionError("SAME_LOCATION");
    if (destinationId && !leaf(destinationId))
      throw new Error("Choose a storage leaf");
    for (const i of items) {
      if (
        !Number.isSafeInteger(i.quantity) ||
        i.quantity < 1 ||
        !leaf(i.sourceId)
      )
        throw new Error("Invalid selection");
      const holding = row(i.sourceId, i.editionId);
      if (!holding || holding.version !== i.expectedVersion)
        throw new CollectionError("STALE_HOLDING");
      if (holding.quantity < i.quantity)
        throw new CollectionError("INSUFFICIENT_QUANTITY");
    }
    const arrivals = new Map<string, number>();
    for (const i of items)
      arrivals.set(i.editionId, (arrivals.get(i.editionId) ?? 0) + i.quantity);
    if (destinationId)
      for (const [id, quantity] of arrivals) {
        if (
          BigInt(row(destinationId, id)?.quantity ?? 0) + BigInt(quantity) >
          CORE_MAX
        )
          throw new Error("Quantity overflow");
      }
  }
  const writer: CollectionWriter = {
    ...locationCommands(store, command),
    owner,
    add: (input, options) =>
      command("add", input, options, () => {
        // All or none, as the batch add: every item is checked before any copy lands.
        const adds = input.items.map((item) => ({
          edition: editions.find((e) => e.id === item.editionId),
          added: stored(item.quantity),
        }));
        if (
          !adds.length ||
          new Set(input.items.map((i) => i.editionId)).size !== adds.length ||
          !leaf(input.locationId) ||
          adds.some(
            ({ edition, added }) =>
              !edition || !Number.isSafeInteger(added) || added < 1
          )
        )
          throw new Error("Invalid Add");
        for (const { edition, added } of adds)
          if (
            BigInt(row(input.locationId, edition!.id)?.quantity ?? 0) +
              BigInt(added) >
            CORE_MAX
          )
            throw new Error("Quantity overflow");
        const arrivals = captureDeckArrivals(
          store,
          adds.map(({ edition, added }) => ({
            locationId: input.locationId,
            edition: edition!,
            added,
          }))
        );
        store.revision++;
        for (const { edition, added } of adds)
          change(input.locationId, edition!, added);
        coverDeckArrivals(store, arrivals);
        return { ownerRevision: store.revision };
      }),
    move: (input, options) =>
      command("move", input, options, () =>
        applySelection(
          "move",
          storedItems(input.items),
          input.destinationId,
          options.idempotencyKey
        )
      ),
    remove: (input, options) =>
      command("remove", input, options, () =>
        applySelection(
          "remove",
          storedItems(input.items),
          null,
          options.idempotencyKey
        )
      ),
    undoList: (options) =>
      command("undoList", null, options, () =>
        records
          .filter((e) => Date.parse(e.record.expiresAt) > clock())
          .slice(0, 5)
          .map((e) => e.record)
      ),
    dismissUndo: (id, options) =>
      command("dismissUndo", id, options, () => {
        if (!records.some((e) => e.record.id === id))
          throw new CollectionError("UNDO_NOT_FOUND");
        // Core dismissal does not mutate Holdings or bump the inventory revision.
        records = records.filter((e) => e.record.id !== id);
      }),
    undo: (id, options) =>
      command("undo", id, options, () => {
        const entry = records.find((e) => e.record.id === id);
        if (!entry) throw new CollectionError("UNDO_NOT_FOUND");
        if (Date.parse(entry.record.expiresAt) <= clock())
          throw new CollectionError("UNDO_EXPIRED");
        if (
          records.find((e) => Date.parse(e.record.expiresAt) > clock()) !==
          entry
        )
          throw new CollectionError("UNDO_NOT_NEWEST");
        for (const i of entry.items) {
          if (
            !leaf(i.sourceId) ||
            (entry.destinationId && !leaf(entry.destinationId)) ||
            BigInt(row(i.sourceId, i.editionId)?.quantity ?? 0) +
              BigInt(i.quantity) >
              CORE_MAX
          )
            throw new CollectionError("UNDO_INCOMPATIBLE");
        }
        const departures = new Map<string, number>();
        for (const i of entry.items)
          departures.set(
            i.editionId,
            (departures.get(i.editionId) ?? 0) + i.quantity
          );
        if (entry.destinationId)
          for (const [editionId, quantity] of departures) {
            if ((row(entry.destinationId, editionId)?.quantity ?? 0) < quantity)
              throw new CollectionError("UNDO_INCOMPATIBLE");
          }
        const arrivals = captureDeckArrivals(
          store,
          entry.items.map((item, index) => ({
            locationId: item.sourceId,
            edition: entry.editions[index],
            added: item.quantity,
          }))
        );
        store.revision++;
        entry.items.forEach((i, n) => {
          if (entry.destinationId)
            change(entry.destinationId, entry.editions[n], -i.quantity);
          change(i.sourceId, entry.editions[n], i.quantity);
        });
        coverDeckArrivals(store, arrivals);
        records = records.filter(
          (e) => e !== entry && Date.parse(e.record.expiresAt) > clock()
        );
        return { ownerRevision: store.revision };
      }),
  };
  function applySelection(
    action: "move" | "remove",
    items: FixtureItem[],
    destinationId: string | null,
    id: string
  ) {
    if (
      destinationId &&
      items.length &&
      items.every((i) => i.sourceId === destinationId)
    )
      throw new CollectionError("SAME_LOCATION");
    items = items.filter((i) => i.sourceId !== destinationId);
    select(items, destinationId);
    const snapshots = items.map((i) => row(i.sourceId, i.editionId)!.edition);
    const arrivals = captureDeckArrivals(
      store,
      destinationId
        ? items.map((item, index) => ({
            locationId: destinationId,
            edition: snapshots[index],
            added: item.quantity,
          }))
        : []
    );
    store.revision++;
    items.forEach((i, n) => {
      change(i.sourceId, snapshots[n], -i.quantity);
      if (destinationId) change(destinationId, snapshots[n], i.quantity);
    });
    coverDeckArrivals(store, arrivals);
    const sources = [...new Set(items.map((i) => i.sourceId))];
    const undo = {
      id: JSON.stringify([owner, id]),
      action,
      sourceId: sources.length === 1 ? sources[0] : null,
      sourceCount: sources.length,
      destinationId,
      expiresAt: new Date(clock() + 600_000).toISOString(),
    };
    records = [
      {
        record: undo,
        items: structuredClone(items),
        destinationId,
        editions: snapshots,
      },
      ...records.filter((e) => Date.parse(e.record.expiresAt) > clock()),
    ].slice(0, 5);
    return { ownerRevision: store.revision, undo };
  }
  writers.set(key, writer);
  return writer;
}
