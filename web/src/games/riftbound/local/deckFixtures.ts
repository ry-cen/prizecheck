import { deckListHeaders } from "./deckListFixtures";
import { applyMoves, movable, orderBeforeMoves } from "../../../deckListOrder";
import { CollectionError, type WriteOptions } from "../collection";
import {
  DeckError,
  ownership,
  type DeckDetail,
  type DeckReader,
  type DeckSummary,
  type DeckWriter,
} from "../decks";
import { compare, quantity, sum, ZERO } from "../quantity";
import {
  collectionFixtureStore,
  type CollectionScenario,
  type FixtureStore,
} from "./collectionFixtures";
import { editions } from "./fixtures";
import { cleanLocationName } from "./locationCommands";
import { casefold } from "../../../workspace/locationNames";
export type DeckScenario =
  "normal" | "decks-empty" | "decks-failure" | "decks-slow" | "deck-stale";
/** The most copies one line or Holding takes, as the API's. */
const MAX_QUANTITY = 2n ** 63n - 1n;
const readEdits = new WeakMap<FixtureStore, (() => void)[]>();
/** Test-only one-shot edit immediately before the next detail read. */
export function queueDeckFixtureReadEdit(owner: "a" | "b", edit: () => void) {
  const store = collectionFixtureStore(owner);
  const queue = readEdits.get(store) ?? [];
  queue.push(edit);
  readEdits.set(store, queue);
}
const fixtures = new WeakMap<
  FixtureStore,
  Map<string, DeckReader & DeckWriter>
>();
export function deckFixture(
  owner: "a" | "b",
  scenario: DeckScenario = "normal",
  collectionScenario: CollectionScenario = "normal"
): DeckReader & DeckWriter {
  const store = collectionFixtureStore(owner, collectionScenario);
  let variants = fixtures.get(store);
  if (!variants) {
    variants = new Map();
    fixtures.set(store, variants);
  }
  const existing = variants.get(scenario);
  if (existing) return existing;
  const headers = deckListHeaders(store);
  if (scenario !== "decks-empty") {
    const deck = {
      id: "deck-1",
      name: owner === "a" ? "First Light" : "Beacon Brigade",
      kind: "deck",
      version: 1,
      parent_id: null,
      depth: 1,
    };
    store.locations.push(deck, { ...deck, id: "deck-2", name: "New ideas" });
    const retained = store.rows.find(
      (r) => r.edition.id === "retained"
    )?.edition;
    headers.set(deck.id, {
      revision: 1,
      lines:
        owner === "b"
          ? [
              {
                edition: { ...editions[0], name: "Beacon Keeper" },
                quantity: quantity(1),
              },
            ]
          : [
              { edition: editions[0], quantity: quantity(2) },
              { edition: editions[1], quantity: quantity(4) },
              { edition: editions[2], quantity: quantity(2) },
              ...(retained
                ? [{ edition: retained, quantity: quantity(1) }]
                : []),
            ],
    });
    headers.set("deck-2", { revision: 1, lines: [] });
    if (collectionScenario !== "empty")
      store.rows.push({
        edition:
          owner === "b"
            ? { ...editions[0], name: "Beacon Keeper" }
            : editions[0],
        locationId: deck.id,
        quantity: 2,
        version: 1,
      });
  }
  let failedRead = false,
    failedWrite = false,
    stale = false;
  const replay = new Map<string, { digest: string; result: unknown }>();
  async function delay(signal: AbortSignal) {
    await new Promise<void>((resolve, reject) => {
      const abort = () => {
        clearTimeout(timer);
        reject(new DOMException("Aborted", "AbortError"));
      };
      const timer = setTimeout(
        () => {
          signal.removeEventListener("abort", abort);
          resolve();
        },
        scenario === "decks-slow" ? 1600 : 120
      );
      if (signal.aborted) abort();
      else signal.addEventListener("abort", abort, { once: true });
    });
  }
  const fail = (code: ConstructorParameters<typeof DeckError>[0]): never => {
    throw new DeckError(code);
  };
  function get(id: string) {
    return (
      store.locations.find((n) => n.id === id && n.kind === "deck") ??
      fail("DECK_NOT_FOUND")
    );
  }
  function detail(id: string): DeckDetail | null {
    const location = store.locations.find(
      (n) => n.id === id && n.kind === "deck"
    );
    if (!location) return null;
    const header = headers.get(id)!;
    return structuredClone({
      location,
      listRevision: header.revision,
      lines: header.lines.map((line) => ({
        ...line,
        ...ownership(
          BigInt(line.quantity),
          store.rows
            .filter(
              (r) => r.locationId === id && r.edition.id === line.edition.id
            )
            .reduce((n, r) => n + BigInt(r.quantity), 0n),
          store.rows
            .filter(
              (r) => r.locationId !== id && r.edition.id === line.edition.id
            )
            .reduce((n, r) => n + BigInt(r.quantity), 0n)
        ),
      })),
      coverId: header.coverId ?? null,
      ownerRevision: store.revision,
    });
  }
  /** The core's `deck_covers`: the pick, else of the Legends, or with none of every line, the one with the most copies,
   * the first name, the lowest id. */
  function cover(id: string): DeckSummary["cover"] {
    const { lines, coverId } = headers.get(id)!;
    const legends = lines.filter((l) => l.edition.types.includes("Legend"));
    const leading = coverId || !legends.length ? lines : legends;
    const [lead] = leading
      .filter((l) => !coverId || l.edition.id === coverId)
      .sort(
        (a, b) =>
          compare(b.quantity, a.quantity) ||
          a.edition.name.localeCompare(b.edition.name) ||
          a.edition.id.localeCompare(b.edition.id)
      );
    return lead ? { name: lead.edition.name, art: lead.edition.art } : null;
  }
  function name(raw: string, parentId: string | null = null, except?: string) {
    let value: string;
    try {
      value = cleanLocationName(raw);
    } catch (e) {
      if (e instanceof CollectionError) fail("INVALID_LOCATION_NAME");
      throw e;
    }
    if (
      store.locations.some(
        (n) =>
          n.id !== except &&
          n.parent_id === parentId &&
          casefold(n.name) === casefold(value)
      )
    )
      fail("LOCATION_NAME_CONFLICT");
    return value;
  }
  async function command<T>(
    action: string,
    input: unknown,
    options: WriteOptions,
    apply: () => T
  ): Promise<T> {
    await delay(options.signal);
    const digest = JSON.stringify([action, input], (_key, value) =>
      value && typeof value === "object" && !Array.isArray(value)
        ? Object.fromEntries(
            Object.entries(value).sort(([a], [b]) => a.localeCompare(b))
          )
        : value
    );
    const previous = replay.get(options.idempotencyKey);
    if (previous) {
      if (digest !== previous.digest) fail("IDEMPOTENCY_KEY_REUSED");
      return structuredClone(previous.result) as T;
    }
    if (scenario === "decks-failure" && !failedWrite) {
      failedWrite = true;
      throw new Error("Synthetic save failure");
    }
    const result = apply();
    replay.set(options.idempotencyKey, {
      digest,
      result: structuredClone(result),
    });
    return result;
  }
  const api: DeckReader & DeckWriter = {
    owner,
    async decks(signal) {
      await delay(signal);
      if (scenario === "decks-failure" && !failedRead) {
        failedRead = true;
        throw new Error("Synthetic read failure");
      }
      return {
        decks: store.locations
          .filter((n) => n.kind === "deck")
          .map((n) => ({
            id: n.id,
            name: n.name,
            version: n.version,
            cardCount: sum(headers.get(n.id)!.lines.map((l) => l.quantity)),
            cover: cover(n.id),
          })),
        ownerRevision: store.revision,
      };
    },
    async deck(id, signal) {
      await delay(signal);
      readEdits.get(store)?.shift()?.();
      return detail(id);
    },
    async createDeck(input, options) {
      // Core cleans before replay, then checks sibling uniqueness after replay.
      try {
        cleanLocationName(input.name);
      } catch {
        fail("INVALID_LOCATION_NAME");
      }
      return command("create", input, options, () => {
        const location = {
          id: crypto.randomUUID(),
          name: name(input.name),
          kind: "deck",
          parent_id: null,
          version: 1,
          depth: 1,
        };
        store.locations.push(location);
        headers.set(location.id, { revision: 1, lines: [] });
        return {
          location: structuredClone(location),
          ownerRevision: ++store.revision,
        };
      });
    },
    async renameDeck(input, options) {
      try {
        cleanLocationName(input.name);
      } catch {
        fail("INVALID_LOCATION_NAME");
      }
      return command("rename", input, options, () => {
        const location = get(input.id);
        if (location.version !== input.version) fail("STALE_LOCATION");
        location.name = name(input.name, location.parent_id, input.id);
        location.version++;
        return {
          location: structuredClone(location),
          ownerRevision: ++store.revision,
        };
      });
    },
    async deleteDeck(input, options) {
      let confirmation: string;
      try {
        confirmation = cleanLocationName(input.confirmName);
      } catch {
        return fail("INVALID_LOCATION_NAME");
      }
      return command("delete", input, options, () => {
        const deck = get(input.id);
        if (deck.version !== input.version) fail("STALE_LOCATION");
        if (confirmation !== deck.name)
          fail("LOCATION_NAME_CONFIRMATION_MISMATCH");
        const held = store.rows.filter((r) => r.locationId === deck.id);
        let unsorted = store.locations.find(
          (n) =>
            n.id !== deck.id &&
            n.parent_id === null &&
            casefold(n.name.trim()) === "unsorted"
        );
        if (held.length && unsorted && unsorted.kind !== "storage_leaf")
          fail("UNSORTED_UNAVAILABLE");
        for (const row of held) {
          const target = store.rows.find(
            (r) =>
              r.locationId === unsorted?.id && r.edition.id === row.edition.id
          );
          if (
            BigInt(target?.quantity ?? 0) + BigInt(row.quantity) >
            MAX_QUANTITY
          )
            fail("QUANTITY_OVERFLOW");
        }
        if (held.length && !unsorted) {
          unsorted = {
            id: crypto.randomUUID(),
            name: "Unsorted",
            kind: "storage_leaf",
            parent_id: null,
            version: 1,
            depth: 1,
          };
          store.locations.push(unsorted);
        }
        store.revision++;
        for (const row of held) {
          const target = store.rows.find(
            (r) =>
              r.locationId === unsorted!.id && r.edition.id === row.edition.id
          );
          if (target) {
            target.quantity += row.quantity;
            target.version = store.revision;
          } else
            store.rows.push({
              ...row,
              locationId: unsorted!.id,
              version: store.revision,
            });
        }
        store.rows = store.rows.filter((r) => r.locationId !== deck.id);
        store.locations = store.locations.filter((n) => n.id !== deck.id);
        const parent = store.locations.find((n) => n.id === deck.parent_id);
        if (parent) {
          if (!store.locations.some((n) => n.parent_id === parent.id))
            parent.kind = "storage_leaf";
          parent.version++;
        }
        headers.delete(deck.id);
        return { ownerRevision: store.revision };
      });
    },
    async changeDeckList(input, options) {
      if (!input.changes.length && !input.moves?.length) fail("NO_CHANGES");
      const seen = new Set<string>();
      for (const change of input.changes) {
        if (seen.has(change.editionId)) fail("DUPLICATE_EDITION");
        seen.add(change.editionId);
        const total = BigInt(change.quantity);
        if (total < 0n || total > MAX_QUANTITY) fail("INVALID_QUANTITY");
      }
      const changes = [...input.changes].sort((a, b) =>
        a.editionId.localeCompare(b.editionId)
      );
      return command("change", { ...input, changes }, options, () => {
        get(input.deckId);
        const header = headers.get(input.deckId)!;
        if (scenario === "deck-stale" && !stale) {
          stale = true;
          header.revision++;
        }
        if (header.revision !== input.listRevision) fail("STALE_DECK_LIST");
        for (const c of changes)
          if (
            c.quantity !== ZERO &&
            !header.lines.some((l) => l.edition.id === c.editionId) &&
            !editions.some((e) => e.id === c.editionId)
          )
            fail("EDITION_UNAVAILABLE");
        // New lines go to the end in the order sent (the replay key above sorts them, as the API's does), then each
        // move in turn, which may anchor on a line the batch removes; a refused move refuses the whole batch before
        // anything changes.
        const start = orderBeforeMoves(
          header.lines.map((l) => l.edition.id),
          input.changes.map((c) => [c.editionId, c.quantity !== ZERO])
        );
        let { order } = start;
        for (const move of input.moves ?? []) {
          if (move.edition_id === move.anchor_edition_id)
            fail("MOVE_ONTO_ITSELF");
          if (!movable(order, move, start.gone)) fail("LINE_NOT_ON_DECK_LIST");
          order = applyMoves(order, [move]);
        }
        order = order.filter((id) => !start.gone.has(id));
        for (const c of input.changes) {
          const line = header.lines.find((l) => l.edition.id === c.editionId);
          if (c.quantity === ZERO)
            header.lines = header.lines.filter((l) => l !== line);
          else if (line) line.quantity = c.quantity;
          else
            header.lines.push({
              edition: editions.find((e) => e.id === c.editionId)!,
              quantity: c.quantity,
            });
        }
        header.lines = order.map((id) =>
          header.lines.find((l) => l.edition.id === id)!
        );
        if (!order.includes(header.coverId ?? "")) header.coverId = null;
        header.revision++;
        return detail(input.deckId)!;
      });
    },
    async setDeckCover(input, options) {
      return command("cover", input, options, () => {
        get(input.deckId);
        const header = headers.get(input.deckId)!;
        if ((header.coverId ?? null) !== input.expectedEditionId)
          fail("STALE_DECK_COVER");
        if (
          input.editionId &&
          !header.lines.some((l) => l.edition.id === input.editionId)
        )
          fail("COVER_NOT_ON_DECK_LIST");
        header.coverId = input.editionId;
        return { coverId: input.editionId };
      });
    },
  };
  variants.set(scenario, api);
  return api;
}
