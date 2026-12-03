import {
  changeRiftboundDeckList,
  createRiftboundDeck,
  deleteRiftboundDeck,
  editRiftboundDeck,
  getRiftboundDeck,
  listRiftboundDecks,
  RiftboundDeckError,
  type DeckIndexRow,
  type DeckListView,
  type LineOwnership,
} from "../decks_generated";
import type { LocationCommandResult } from "../inventory_generated";
import {
  DeckError,
  isDeckErrorCode,
  type DeckListState,
  type DeckReader,
  type DeckWriter,
} from "../decks";
import { parseQuantity, quantity, type Quantity } from "../quantity";
import { edition, restarting, UnreadableAnswer } from "./collection";

// The Decks screen counts Deck List copies as JavaScript numbers, and the API sends them as exact decimal strings of up
// to 2^63 - 1. A count above Number.MAX_SAFE_INTEGER would round, so it is refused with CountTooLarge: the read or
// change fails where the collector can see it instead of showing a wrong count.
const SAFE = BigInt(Number.MAX_SAFE_INTEGER);

/** A count above Number.MAX_SAFE_INTEGER, which the Decks screen can't show exactly. */
export class CountTooLarge extends Error {
  constructor(readonly count: Quantity) {
    super(`${count} copies can't be counted exactly`);
  }
}

/** An API failure the Decks screen has no name for: a code outside DeckErrorCode, or none (a server or gateway
 * failure). The screen can't tell whether the change applied, so it offers a retry under the same key. */
export class UnknownRefusal extends Error {
  constructor(
    readonly status: number,
    readonly code: string
  ) {
    super(code);
  }
}

function count(text: string): number {
  const exact = parseQuantity(text);
  if (exact === null) throw new UnreadableAnswer();
  if (BigInt(exact) > SAFE) throw new CountTooLarge(exact);
  return Number(exact);
}

/** The Deck List's lines, each joined on its Edition with the line's ownership. */
function deckList(
  list: DeckListView,
  ownership: LineOwnership[]
): DeckListState {
  const owned = new Map(ownership.map((line) => [line.edition_id, line]));
  return {
    listRevision: list.revision,
    lines: list.lines.map((line) => {
      const counts = owned.get(line.edition_id);
      if (!counts) throw new UnreadableAnswer();
      return {
        edition: edition(line),
        quantity: count(line.quantity),
        inDeck: count(counts.in_deck),
        elsewhere: count(counts.elsewhere),
        notOwned: count(counts.not_owned),
      };
    }),
  };
}

const located = (result: LocationCommandResult) => ({
  location: result.location,
  ownerRevision: result.owner_revision,
});

/** A refusal the Decks screen names becomes its DeckError; any other API failure becomes an UnknownRefusal. */
async function call<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (!(error instanceof RiftboundDeckError)) throw error;
    throw isDeckErrorCode(error.code)
      ? new DeckError(error.code)
      : new UnknownRefusal(error.status, error.code);
  }
}

/** The Decks index cursor binds the owner's revision, so a page read after copies moved answers INVENTORY_CHANGED. */
const indexChanged = (error: unknown) =>
  error instanceof RiftboundDeckError &&
  error.status === 409 &&
  error.code === "INVENTORY_CHANGED";

// Deck ids are UUIDs. Any other id in the address names no Deck, so it isn't sent.
const DECK_ID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The signed-in collector's Decks, through the Riftbound API. */
export function connectedDecks(owner: string): DeckReader & DeckWriter {
  return {
    owner,
    decks: (signal) =>
      call(() =>
        restarting(async () => {
          const rows: DeckIndexRow[] = [];
          let cursor: string | null = null;
          do {
            const page = await listRiftboundDecks(cursor ?? undefined, signal);
            rows.push(...page.decks);
            cursor = page.next_cursor;
          } while (cursor);
          return rows.map((row) => ({
            id: row.id,
            name: row.name,
            version: row.version,
            cardCount: count(row.deck_list_total),
          }));
        }, indexChanged)
      ),
    async deck(id, signal) {
      if (!DECK_ID.test(id)) return null;
      try {
        return await call(async () => {
          const view = await getRiftboundDeck(id, signal);
          return {
            location: view.deck,
            ...deckList(view.deck_list, view.ownership),
          };
        });
      } catch (error) {
        if (error instanceof DeckError && error.code === "DECK_NOT_FOUND")
          return null;
        throw error;
      }
    },
    createDeck: ({ name }, { signal, idempotencyKey }) =>
      call(async () =>
        located(
          await createRiftboundDeck(
            { name, idempotency_key: idempotencyKey },
            signal
          )
        )
      ),
    renameDeck: ({ id, name, version }, { signal, idempotencyKey }) =>
      call(async () =>
        located(
          await editRiftboundDeck(
            id,
            { name, version, idempotency_key: idempotencyKey },
            signal
          )
        )
      ),
    deleteDeck: ({ id, confirmName, version }, { signal, idempotencyKey }) =>
      call(async () => {
        const deleted = await deleteRiftboundDeck(
          id,
          { name: confirmName, version, idempotency_key: idempotencyKey },
          signal
        );
        return { ownerRevision: deleted.owner_revision };
      }),
    changeDeckList: ({ deckId, listRevision, changes }, options) =>
      call(async () => {
        const changed = await changeRiftboundDeckList(
          deckId,
          {
            revision: listRevision,
            idempotency_key: options.idempotencyKey,
            changes: changes.map((change) => ({
              edition_id: change.editionId,
              quantity: quantity(change.quantity),
            })),
          },
          options.signal
        );
        return deckList(changed.deck_list, changed.ownership);
      }),
  };
}
