import {
  changeRiftboundDeckList,
  createRiftboundDeck,
  deleteRiftboundDeck,
  editRiftboundDeck,
  exportRiftboundDecklist,
  gatherRiftboundPicks,
  getRiftboundDeck,
  getRiftboundDeckMassEntry,
  getRiftboundPickList,
  getRiftboundWantList,
  getRiftboundWantListMassEntry,
  importRiftboundDecklist,
  listRiftboundDecks,
  reviewRiftboundDecklist,
  riftboundDeckMassEntryHref,
  riftboundWantListMassEntryHref,
  RiftboundDeckError,
  setRiftboundDeckCover,
  type DeckIndexEntry,
  type DecklistCard as DecklistCardView,
  type DecklistEntry as DecklistEntryView,
  type DeckListView,
  type LineOwnership,
  type MassEntryBuyList,
  type MassEntryListView,
  type WantListLine,
} from "../decks_generated";
import {
  getRiftboundCollectionHoldings,
  putAwayRiftboundCopies,
  RiftboundInventoryError,
  type HoldingView,
  type LocationCommandResult,
} from "../inventory_generated";
import { getRiftboundWantListCost } from "../prices_generated";
import { MoveError } from "../../../moves_generated";
import { surplusOrder, type PutAwayItem } from "../../../workspace/surplus";
import type { WriteOptions } from "../collection";
import {
  DeckError,
  GatherRefused,
  isDeckErrorCode,
  type DeckListState,
  type DeckReader,
  type DeckWants,
  type DeckWriter,
  type WantCard,
  type PutAwayInput,
  type PutAwayResult,
} from "../decks";
import {
  BODY_TOO_LARGE,
  DecklistRefused,
  type DecklistCard,
  type DecklistEntry,
  type DeckLists,
} from "../decklist";
import { parseQuantity, ZERO, type Quantity } from "../quantity";
import {
  edition,
  offered,
  restartable,
  restarting,
  stagedSelections,
  UnreadableAnswer,
} from "./collection";
import { place } from "../catalog";
import { finishLabel, picture } from "./reader";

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
        // A change's answer replayed from before lines had Card Types has none.
        edition: { ...edition(line), types: line.card_types ?? [] },
        quantity: exact(line.quantity),
        inDeck: exact(counts.in_deck),
        elsewhere: exact(counts.elsewhere),
        notOwned: exact(counts.not_owned),
      };
    }),
  };
}

const located = (result: LocationCommandResult) => ({
  location: result.location,
  ownerRevision: result.owner_revision,
});

/** A refusal the Decks screen names becomes its DeckError; anything else stays a failure whose outcome is unknown. */
async function call<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof RiftboundDeckError && isDeckErrorCode(error.code))
      throw new DeckError(error.code);
    throw error;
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
          const rows: DeckIndexEntry[] = [];
          let cursor: string | null = null;
          let ownerRevision = 0;
          do {
            const page = await listRiftboundDecks(cursor ?? undefined, signal);
            rows.push(...page.decks);
            // The cursor binds the revision, so every page answers at the first page's.
            ownerRevision = page.owner_revision;
            cursor = page.next_cursor;
          } while (cursor);
          return {
            decks: rows.map((row) => ({
              id: row.id,
              name: row.name,
              version: row.version,
              cardCount: exact(row.deck_list_total),
              cover: row.cover && {
                name: row.cover.name,
                art: picture(row.cover.image_url),
              },
            })),
            ownerRevision,
          };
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
            coverId: view.cover_edition_id,
            ownerRevision: view.owner_revision,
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
    changeDeckList: ({ deckId, listRevision, changes, moves }, options) =>
      call(async () => {
        const changed = await changeRiftboundDeckList(
          deckId,
          {
            revision: listRevision,
            idempotency_key: options.idempotencyKey,
            changes: changes.map((change) => ({
              edition_id: change.editionId,
              quantity: change.quantity,
            })),
            ...(moves?.length ? { moves } : {}),
          },
          options.signal
        );
        return deckList(changed.deck_list, changed.ownership);
      }),
    setDeckCover: (
      { deckId, editionId, expectedEditionId },
      { signal, idempotencyKey }
    ) =>
      call(async () => {
        const saved = await setRiftboundDeckCover(
          deckId,
          {
            edition_id: editionId,
            expected_edition_id: expectedEditionId,
            idempotency_key: idempotencyKey,
          },
          signal
        );
        return { coverId: saved.cover_edition_id };
      }),
  };
}

/** An exact count of copies. The API sends each as a decimal string that can pass 2^53, so none becomes a JavaScript
 * number. */
function exact(text: string): Quantity {
  const parsed = parseQuantity(text);
  if (parsed === null) throw new UnreadableAnswer();
  return parsed;
}

function card(
  row: Pick<
    WantListLine,
    | "edition_id"
    | "name"
    | "set_name"
    | "collector_number"
    | "descriptor"
    | "image_url"
  >
): WantCard {
  const finish = row.descriptor.finish;
  return {
    editionId: row.edition_id,
    name: row.name,
    place: `${row.set_name} · ${row.collector_number} · ${finishLabel(
      typeof finish === "string" && finish ? finish : "unspecified"
    )}`,
    art: picture(row.image_url),
  };
}

/** The Holdings in one Deck, by Edition. */
const deckHoldings = (
  deckId: string,
  signal: AbortSignal
): Promise<Map<string, HoldingView>> =>
  restarting(async () => {
    const held = new Map<string, HoldingView>();
    let cursor: string | undefined;
    do {
      const page = await getRiftboundCollectionHoldings(
        { location_id: deckId },
        cursor,
        signal
      );
      for (const row of page.holdings) held.set(row.edition_id, row);
      cursor = page.next_cursor ?? undefined;
    } while (cursor);
    return held;
  }, restartable);

/** The Deck's copies changed between its Pick List and its Holdings. */
class SurplusChanged extends Error {}

/** Refuses a Put Away of copies the Deck List needs now. The API moves whatever is staged, and a Deck List change leaves
 * a Holding's version alone, so only the Pick List says it. An item whose version changed is still sent: either an
 * earlier attempt whose answer was lost moved it, which the API replays, or the API refuses it as stale. So is one whose
 * Deck is gone. A read that fails here leaves the outcome unknown, since an earlier attempt may have moved the copies. */
async function refuseNeeded(
  deckId: string,
  items: readonly PutAwayItem[],
  signal: AbortSignal
) {
  const list = await getRiftboundPickList(deckId, signal).catch(
    (error: unknown) => {
      if (
        error instanceof RiftboundDeckError &&
        error.code === "DECK_NOT_FOUND"
      )
        return null;
      throw error;
    }
  );
  if (!list) return;
  const surplus = new Map(list.put_away.map((row) => [row.edition_id, row]));
  const changed = items.filter((item) => {
    const row = surplus.get(item.edition_id);
    return (
      row?.version !== item.expected_version ||
      BigInt(row.quantity) < BigInt(item.quantity)
    );
  });
  if (!changed.length) return;
  const held = await deckHoldings(deckId, signal).catch((cause: unknown) => {
    throw new Error("The Deck's copies couldn't be read", { cause });
  });
  const needed = changed.find(
    (item) => held.get(item.edition_id)?.version === item.expected_version
  );
  if (needed)
    throw new MoveError(409, "STALE_HOLDING", {
      source_id: deckId,
      edition_id: needed.edition_id,
    });
}

/** Both lists of an answer, each with its own text file. */
function buyLists(
  view: MassEntryListView & { foil: MassEntryListView | null },
  href: (list: MassEntryBuyList) => string
) {
  return {
    main: { view, downloadHref: href("main") },
    foil: view.foil && { view: view.foil, downloadHref: href("foil") },
  };
}

/** The signed-in collector's Want List, Pick Lists, Gather and Put Away, through the Riftbound API. Riftbound has no Loans, so
 * nothing is lent or borrowed, and no setting route, so the Want List counts with the default setting. */
export function connectedWants(owner: string): DeckWants {
  const selection = stagedSelections();
  async function sendPutAway(
    { deckId, items, destinationId }: PutAwayInput,
    options: WriteOptions,
    check?: () => Promise<void>
  ): Promise<PutAwayResult> {
    let copies = ZERO;
    try {
      const confirmed = await selection(
        items.map((item) => ({
          editionId: item.edition_id,
          sourceId: item.source_id,
          quantity: exact(item.quantity),
          expectedVersion: item.expected_version,
        })),
        options,
        async (manifestId) => {
          await check?.();
          const result = await putAwayRiftboundCopies(
            manifestId,
            destinationId,
            options.idempotencyKey
          );
          copies = exact(result.copy_count);
          return result;
        }
      );
      return { ...confirmed, copies };
    } catch (error) {
      // Signed out or asked to slow down, the API never looked at the Move, so it can't say what an earlier send did.
      if (
        error instanceof RiftboundInventoryError &&
        error.status < 500 &&
        ![401, 403, 429].includes(error.status)
      )
        throw new MoveError(error.status, error.code, error.detail);
      throw error;
    }
  }
  return {
    owner,
    async wantList(deckId, signal) {
      if (deckId !== null && !DECK_ID.test(deckId)) return null;
      try {
        const list = await getRiftboundWantList(deckId ?? undefined, signal);
        return {
          counting: list.want_list_counting,
          deckId: list.deck_id,
          decks: list.decks,
          toGet: exact(list.to_get),
          ownerRevision: list.owner_revision,
          settingsRevision: list.settings_revision,
          listsDigest: list.deck_lists_digest,
          sections: list.sections.map((section) => ({
            deckId: section.deck_id,
            name: section.name,
            listRevision: section.deck_list_revision,
            toGet: exact(section.to_get),
            lines: section.lines.map((line) => ({
              ...card(line),
              quantity: exact(line.quantity),
              need: exact(line.need),
              held: exact(line.held),
              spare: exact(line.spare),
              owned: exact(line.owned),
              countedFrom: line.counted_from.map((from) => ({
                deckId: from.deck_id,
                quantity: exact(from.quantity),
              })),
              versions: line.versions.map((version) => ({
                ...card(version),
                count: exact(version.count),
                listed: exact(version.listed),
              })),
            })),
          })),
          combined: list.combined.map((row) => ({
            ...card(row),
            need: exact(row.need),
            decks: row.decks.map((deck) => ({
              deckId: deck.deck_id,
              need: exact(deck.need),
            })),
          })),
        };
      } catch (error) {
        if (
          deckId !== null &&
          error instanceof RiftboundDeckError &&
          (error.code === "DECK_NOT_FOUND" || error.status === 422)
        )
          return null;
        throw error;
      }
    },
    wantListCost: getRiftboundWantListCost,
    async buyDeck(deckId, scope, signal) {
      const view = await getRiftboundDeckMassEntry(deckId, scope, signal);
      return {
        ...buyLists(view, (list) =>
          riftboundDeckMassEntryHref(deckId, view, list)
        ),
        ownerRevision: view.owner_revision,
        settingsRevision: view.settings_revision,
        listRevision: view.deck_list_revision,
      };
    },
    async buyWantList(deckId, signal) {
      const view = await getRiftboundWantListMassEntry(deckId, signal);
      return {
        ...buyLists(view, (list) => riftboundWantListMassEntryHref(view, list)),
        deckId: view.deck_id,
        ownerRevision: view.owner_revision,
        settingsRevision: view.settings_revision,
        listsDigest: view.deck_lists_digest,
      };
    },
    async pickList(deckId, signal) {
      const list = await getRiftboundPickList(deckId, signal);
      return {
        listRevision: list.deck_list_revision,
        rows: list.rows.map((row) => ({
          editionId: row.edition_id,
          elsewhere: exact(row.elsewhere),
          sources: row.sources.map((source) => ({
            locationId: source.location_id,
            path: source.path,
            deck: source.kind === "deck",
            available: exact(source.available),
            committed: exact(source.committed),
            version: source.version,
            suggested: exact(source.suggested),
            shortBy: exact(source.warning?.short_by ?? "0"),
          })),
        })),
      };
    },
    async gather({ deckId, listRevision, items }, { signal, idempotencyKey }) {
      try {
        const result = await gatherRiftboundPicks(
          deckId,
          {
            deck_list_revision: listRevision,
            idempotency_key: idempotencyKey,
            items: items.map((item) => ({
              source_id: item.sourceId,
              edition_id: item.editionId,
              quantity: item.quantity,
              expected_version: item.expectedVersion,
            })),
          },
          signal
        );
        return {
          ownerRevision: result.owner_revision,
          copies: exact(result.copy_count),
          sources: result.source_count,
          undo: await offered(result.undo_id, signal),
        };
      } catch (error) {
        // A refusal moved nothing; any other failure leaves the outcome unknown, and the same key retries it safely.
        if (error instanceof RiftboundDeckError && error.status < 500)
          throw new GatherRefused(error.code);
        throw error;
      }
    },
    surplus: (deckId, signal) =>
      restarting(
        async () => {
          const { put_away: rows } = await getRiftboundPickList(deckId, signal);
          if (!rows.length) return [];
          const held = await deckHoldings(deckId, signal);
          const surplus = rows.map((row) => {
            const holding = held.get(row.edition_id);
            if (holding?.version !== row.version) throw new SurplusChanged();
            return { card: edition(holding), row };
          });
          return surplusOrder(surplus, ({ card }) => ({
            name: card.name,
            set: card.set.name,
            number: card.number,
            editionId: card.id,
          })).map(({ card, row }) => ({
            editionId: card.id,
            name: card.name,
            edition: `${place(card)} · ${card.finish}`,
            imageUrl: card.art,
            quantity: BigInt(exact(row.quantity)),
            version: row.version,
          }));
        },
        (error) => error instanceof SurplusChanged
      ),
    putAway: (input, options) =>
      sendPutAway(input, options, () =>
        refuseNeeded(input.deckId, input.items, options.signal)
      ),
    async earlierPutAway(input, options) {
      // Every Put Away that applied changed all its Holdings' versions, so one left as it was says none has applied yet. Past
      // that, sending it again can't move anything: the API replays what it did, or refuses the versions as stale.
      const held = await deckHoldings(input.deckId, options.signal).catch(
        (error: unknown) => {
          if (error instanceof RiftboundInventoryError && error.status === 404)
            return new Map<string, HoldingView>();
          throw error;
        }
      );
      if (
        input.items.some(
          (item) => held.get(item.edition_id)?.version === item.expected_version
        )
      )
        return null;
      try {
        return await sendPutAway(input, options);
      } catch (error) {
        if (
          error instanceof MoveError &&
          error.code !== "REPLAY_OUTCOME_UNAVAILABLE"
        )
          return null;
        throw error;
      }
    },
  };
}

function decklistCard(card: DecklistCardView): DecklistCard {
  return {
    printingId: card.printing_id,
    name: card.name,
    setCode: card.set_code,
    setName: card.set_name,
    number: card.collector_number,
  };
}

const entry = (row: DecklistEntryView): DecklistEntry => ({
  editionId: row.edition_id,
  quantity: exact(row.quantity),
});

const finishOf = (descriptor: Record<string, unknown>) =>
  finishLabel(
    typeof descriptor.finish === "string" && descriptor.finish
      ? descriptor.finish
      : "unspecified"
  );

/** The signed-in collector's Decklist Import and text export, through the Riftbound API. */
export function connectedDecklists(owner: string): DeckLists {
  return {
    owner,
    async review({ text, fixes, deckId }, signal) {
      try {
        const review = await reviewRiftboundDecklist(
          {
            text,
            fixes: fixes.map((fix) =>
              "drop" in fix
                ? { line: fix.line, drop: true }
                : "printingId" in fix
                  ? { line: fix.line, printing_id: fix.printingId }
                  : { line: fix.line, edition_id: fix.editionId }
            ),
            ...(deckId ? { deck_id: deckId } : {}),
          },
          signal
        );
        return {
          lines: review.lines.map((line) => ({
            line: line.line,
            text: line.text,
            section: line.section,
            quantity: exact(line.quantity),
            name: line.name,
            setCode: line.set_code,
            number: line.number,
            status: line.status,
            card: line.card && decklistCard(line.card),
            candidates: line.candidates.map(decklistCard),
            editions: line.editions.map((edition) => ({
              editionId: edition.edition_id,
              finish: finishOf(edition.descriptor),
            })),
            editionId: line.edition_id,
          })),
          ignored: review.ignored,
          deckList: review.deck_list.map(entry),
          cards: exact(review.totals.cards),
          toResolve: review.totals.to_resolve,
          replace: review.replace && {
            deckId: review.replace.deck_id,
            name: review.replace.name,
            listRevision: review.replace.deck_list_revision,
            current: review.replace.current.map(entry),
            changes: review.replace.changes.map(entry),
          },
        };
      } catch (error) {
        // The gateway refuses a body over its own limit (413) before the API reads it.
        if (error instanceof RiftboundDeckError && error.status === 413)
          throw new DecklistRefused(BODY_TOO_LARGE);
        if (error instanceof RiftboundDeckError && error.status < 500)
          throw new DecklistRefused(error.code);
        throw error;
      }
    },
    importDeck: ({ name, lines }, { signal, idempotencyKey }) =>
      call(async () =>
        located(
          await importRiftboundDecklist(
            {
              name,
              idempotency_key: idempotencyKey,
              lines: lines.map((line) => ({
                edition_id: line.editionId,
                quantity: line.quantity,
              })),
            },
            signal
          )
        )
      ),
    async exportText(deckId, signal) {
      const exported = await call(() =>
        exportRiftboundDecklist(deckId, signal)
      );
      return { text: exported.text, copies: exact(exported.total_copies) };
    },
  };
}
