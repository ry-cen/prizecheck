import type { BrowseEdition } from "../games/pokemon/catalog_browse_generated";
import { variantLabel } from "../ui/variantLabel";
import type { AddItem } from "./cardActions";
import { MAX_ADD, MAX_BATCH_EDITIONS } from "./catalogText";

/** One queued Card Edition: the game's Edition as it was when queued (for the bar's names), and its copies to add. A
 * count is 1–MAX_ADD, so it is an exact whole number in any game; a game whose API takes decimal strings converts it
 * when it sends the batch. */
export type Queued<E> = { edition: E; count: number };

/**
 * The Catalog's add queue (#175): Card Editions by Edition id, in the order they were first queued, each with 1–MAX_ADD
 * copies. It lives outside the gallery's rows, so a new search, a filter or a restart of the walk never empties it.
 */
export type AddQueue<E> = ReadonlyMap<string, Queued<E>>;

export const EMPTY_QUEUE: AddQueue<never> = new Map();

/** The queue after one more (`by` 1) or one fewer (`by` -1) copy of `edition`, whose Edition id is `editionId`. A count
 * that reaches 0 leaves the queue; a new Edition isn't taken once the queue holds MAX_BATCH_EDITIONS. */
export function bump<E>(
  queue: AddQueue<E>,
  editionId: string,
  edition: E,
  by: 1 | -1
): AddQueue<E> {
  const current = queue.get(editionId);
  if (!current && (by < 0 || queue.size >= MAX_BATCH_EDITIONS)) return queue;
  const count = Math.min(MAX_ADD, (current?.count ?? 0) + by);
  const next = new Map(queue);
  if (count <= 0) next.delete(editionId);
  else
    next.set(editionId, {
      edition: current?.edition ?? edition,
      count,
    });
  return next;
}

export function without<E>(queue: AddQueue<E>, editionId: string): AddQueue<E> {
  if (!queue.has(editionId)) return queue;
  const next = new Map(queue);
  next.delete(editionId);
  return next;
}

/** The queue less what a settled batch added: each Edition's count drops by its copies, and leaves at 0. */
export function minus<E>(
  queue: AddQueue<E>,
  items: readonly AddItem[]
): AddQueue<E> {
  const next = new Map(queue);
  for (const item of items) {
    const current = next.get(item.editionId);
    if (!current) continue;
    const count = current.count - item.quantity;
    if (count <= 0) next.delete(item.editionId);
    else next.set(item.editionId, { ...current, count });
  }
  return next;
}

export function totalCopies(queue: AddQueue<unknown>): number {
  let total = 0;
  for (const queued of queue.values()) total += queued.count;
  return total;
}

/** The batch add's items, in queue order. */
export function queueItems(queue: AddQueue<unknown>): AddItem[] {
  return Array.from(queue, ([editionId, queued]) => ({
    editionId,
    quantity: queued.count,
  }));
}

/** True when a new Edition can still be queued. */
export function hasRoom(queue: AddQueue<unknown>): boolean {
  return queue.size < MAX_BATCH_EDITIONS;
}

/** A Card Edition in a few words: "Bulbasaur MEG 001 Reverse Holo". */
export function editionWords(edition: BrowseEdition): string {
  return `${edition.name} ${edition.set_code} ${edition.collector_number} ${variantLabel(edition.descriptor)}`;
}
