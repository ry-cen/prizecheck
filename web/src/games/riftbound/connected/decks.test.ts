import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { connectedDecklists, connectedDecks, connectedWants } from "./decks";
import { DecklistRefused, reviewErrorText } from "../decklist";
import { UnreadableAnswer } from "./collection";
import { DeckError, GatherRefused } from "../decks";
import { MoveError } from "../../../moves_generated";
import { copiesText, putAwayItems } from "../../../workspace/surplus";
import { quantity, type Quantity } from "../quantity";
import {
  RiftboundDeckError,
  type DeckIndexEntry,
  type DeckListLineView,
  type LineOwnership,
} from "../decks_generated";

type Call = { method: string; path: string; body?: unknown };
type Reply = { status: number; body?: unknown } | "network";
let calls: Call[];
let route: (call: Call) => Reply;
beforeEach(() => {
  calls = [];
  vi.stubGlobal(
    "fetch",
    async (url: string, init: { method?: string; body?: string }) => {
      const call: Call = {
        method: init.method ?? "GET",
        path: url,
        ...(init.body ? { body: JSON.parse(init.body) } : {}),
      };
      calls.push(call);
      const reply = route(call);
      if (reply === "network") throw new TypeError("Failed to fetch");
      return new Response(JSON.stringify(reply.body ?? {}), {
        status: reply.status,
      });
    }
  );
});
afterEach(() => vi.unstubAllGlobals());
const signal = () => new AbortController().signal;
const options = (idempotencyKey = crypto.randomUUID()) => ({
  signal: signal(),
  idempotencyKey,
});
const refused = (status: number, code?: string): Reply => ({
  status,
  body: code ? { detail: { code } } : { detail: "Internal Server Error" },
});

const DECK = "00000000-0000-4000-8000-00000000000d";
const DRAGON = "00000000-0000-4000-8000-0000000000a1";
const KNIGHT = "00000000-0000-4000-8000-0000000000b2";
const location = {
  id: DECK,
  name: "Morning deck",
  kind: "deck",
  parent_id: null,
  version: 3,
  depth: 1,
};
const line = (
  editionId: string,
  name: string,
  quantity: string
): DeckListLineView => ({
  edition_id: editionId,
  quantity,
  in_deck: "0",
  printing_id: `printing-${name}`,
  printing_name: name,
  set_id: "syn01",
  set_name: "Synthetic Set 900",
  set_code: "SYN",
  collector_number: "001/100",
  descriptor: { finish: "foil" },
  image_url: `/api/riftbound/art/printing-${name}/small`,
  card_types: ["Unit"],
});
const owned = (
  editionId: string,
  quantity: string,
  inDeck: string,
  elsewhere: string,
  notOwned: string
): LineOwnership => ({
  edition_id: editionId,
  quantity,
  in_deck: inDeck,
  elsewhere,
  not_owned: notOwned,
  locations: [],
});
const indexRow = (
  id: string,
  name: string,
  total: string,
  cover: DeckIndexEntry["cover"] = null
): DeckIndexEntry => ({
  ...location,
  id,
  name,
  version: 1,
  deck_list_total: total,
  in_deck: "0",
  cover,
});

describe("connected Deck reads", () => {
  it("reads every page of the Decks index, with each Deck's card count", async () => {
    route = ({ path }) =>
      path.endsWith("?cursor=c1")
        ? {
            status: 200,
            body: {
              decks: [indexRow(KNIGHT, "Night deck", "9007199254740993")],
              owner_revision: 4,
              next_cursor: null,
            },
          }
        : {
            status: 200,
            body: {
              decks: [
                indexRow(DECK, "Morning deck", "12", {
                  edition_id: DRAGON,
                  name: "Dragon",
                  image_url: "/api/riftbound/art/printing-Dragon/small",
                }),
              ],
              owner_revision: 4,
              next_cursor: "c1",
            },
          };
    const decks = await connectedDecks("owner-a").decks(signal());
    expect(calls.map((c) => c.path)).toEqual([
      "/api/riftbound/decks",
      "/api/riftbound/decks?cursor=c1",
    ]);
    expect(decks).toEqual({
      decks: [
        {
          id: DECK,
          name: "Morning deck",
          version: 1,
          cardCount: quantity(12),
          cover: {
            name: "Dragon",
            art: "/api/riftbound/art/printing-Dragon/small",
          },
        },
        {
          id: KNIGHT,
          name: "Night deck",
          version: 1,
          cardCount: "9007199254740993",
          cover: null,
        },
      ],
      ownerRevision: 4,
    });
  });

  it("reads the Decks index again from its first page when copies move between pages", async () => {
    let moved = false;
    route = ({ path }) => {
      if (path.endsWith("?cursor=c1")) {
        moved = true;
        return refused(409, "INVENTORY_CHANGED");
      }
      return {
        status: 200,
        body: moved
          ? {
              decks: [indexRow(DECK, "Morning deck", "11")],
              owner_revision: 5,
              next_cursor: null,
            }
          : {
              decks: [indexRow(DECK, "Morning deck", "12")],
              owner_revision: 4,
              next_cursor: "c1",
            },
      };
    };
    const decks = await connectedDecks("owner-a").decks(signal());
    expect(calls.map((c) => c.path)).toEqual([
      "/api/riftbound/decks",
      "/api/riftbound/decks?cursor=c1",
      "/api/riftbound/decks",
    ]);
    // The index says the revision of the read that finished, so a stale banner compares against it.
    expect(decks).toEqual({
      decks: [
        {
          id: DECK,
          name: "Morning deck",
          version: 1,
          cardCount: quantity(11),
          cover: null,
        },
      ],
      ownerRevision: 5,
    });
  });

  it("stops reading the Decks index after three reads that each meet a change", async () => {
    route = ({ path }) =>
      path.endsWith("?cursor=c1")
        ? refused(409, "INVENTORY_CHANGED")
        : {
            status: 200,
            body: {
              decks: [indexRow(DECK, "Morning deck", "12")],
              owner_revision: 4,
              next_cursor: "c1",
            },
          };
    const error = await connectedDecks("owner-a")
      .decks(signal())
      .catch((e: unknown) => e);
    expect(error).not.toBeInstanceOf(DeckError);
    expect(error).toMatchObject({ status: 409, code: "INVENTORY_CHANGED" });
    expect(calls).toHaveLength(6);
  });

  it("joins each Deck List line with its own Edition's ownership, whatever order each list comes in", async () => {
    route = () => ({
      status: 200,
      body: {
        deck: location,
        owner_revision: 7,
        deck_list: {
          revision: 5,
          lines: [line(KNIGHT, "Knight", "4"), line(DRAGON, "Dragon", "3")],
        },
        ownership: [
          owned(DRAGON, "3", "1", "2", "0"),
          owned(KNIGHT, "4", "0", "1", "3"),
        ],
        cover_edition_id: KNIGHT,
      },
    });
    const deck = await connectedDecks("owner-a").deck(DECK, signal());
    expect(calls.map((c) => c.path)).toEqual([`/api/riftbound/decks/${DECK}`]);
    expect(deck?.location).toEqual(location);
    expect(deck?.listRevision).toBe(5);
    expect(deck?.ownerRevision).toBe(7);
    expect(deck?.coverId).toBe(KNIGHT);
    expect(
      deck?.lines.map((l) => [
        l.edition.name,
        l.quantity,
        l.inDeck,
        l.elsewhere,
        l.notOwned,
      ])
    ).toEqual([
      ["Knight", "4", "0", "1", "3"],
      ["Dragon", "3", "1", "2", "0"],
    ]);
    expect(deck?.lines[1].edition).toMatchObject({
      id: DRAGON,
      finish: "Foil",
      set: { code: "SYN" },
      number: "001/100",
      art: "/api/riftbound/art/printing-Dragon/small",
      types: ["Unit"],
    });
  });

  it("reads a cover's picture from another route as no picture", async () => {
    route = () => ({
      status: 200,
      body: {
        decks: [
          indexRow(DECK, "Morning deck", "12", {
            edition_id: DRAGON,
            name: "Dragon",
            image_url: "/api/art/printing-Dragon/small?v=1",
          }),
        ],
        owner_revision: 4,
        next_cursor: null,
      },
    });
    const { decks } = await connectedDecks("owner-a").decks(signal());
    expect(decks[0].cover).toEqual({ name: "Dragon", art: null });
  });

  it("refuses a Deck List line with no ownership instead of inventing its counts", async () => {
    route = () => ({
      status: 200,
      body: {
        deck: location,
        owner_revision: 7,
        deck_list: { revision: 5, lines: [line(KNIGHT, "Knight", "4")] },
        ownership: [owned(DRAGON, "4", "0", "1", "3")],
      },
    });
    await expect(
      connectedDecks("owner-a").deck(DECK, signal())
    ).rejects.toBeInstanceOf(UnreadableAnswer);
  });

  it("reads a deleted Deck, or an address that names no Deck id, as no Deck", async () => {
    route = () => refused(404, "DECK_NOT_FOUND");
    const decks = connectedDecks("owner-a");
    expect(await decks.deck(DECK, signal())).toBeNull();
    expect(await decks.deck("deleted", signal())).toBeNull();
    expect(calls).toHaveLength(1);
  });

  it("reads a Deck's counts exactly up to 2^63 - 1, and sends and reads a change's exactly", async () => {
    const decks = connectedDecks("owner-a");
    const MOST = "9223372036854775807" as Quantity;
    route = () => ({
      status: 200,
      body: {
        deck: location,
        owner_revision: 1,
        deck_list: { revision: 1, lines: [line(DRAGON, "Dragon", MOST)] },
        ownership: [
          owned(DRAGON, MOST, "1", "9007199254740993", "9214364837600034813"),
        ],
        cover_edition_id: null,
      },
    });
    expect((await decks.deck(DECK, signal()))?.lines).toMatchObject([
      {
        quantity: MOST,
        inDeck: "1",
        elsewhere: "9007199254740993",
        notOwned: "9214364837600034813",
      },
    ]);

    route = () => ({
      status: 200,
      body: {
        deck_id: DECK,
        deck_list: {
          revision: 2,
          lines: [line(DRAGON, "Dragon", "9007199254740993")],
        },
        ownership: [
          owned(DRAGON, "9007199254740993", "0", "0", "9007199254740993"),
        ],
      },
    });
    const changed = await decks.changeDeckList(
      {
        deckId: DECK,
        listRevision: 1,
        changes: [
          { editionId: DRAGON, quantity: "9007199254740993" as Quantity },
        ],
      },
      options()
    );
    expect(calls.at(-1)?.body).toMatchObject({
      changes: [{ edition_id: DRAGON, quantity: "9007199254740993" }],
    });
    expect(changed.lines).toMatchObject([
      { quantity: "9007199254740993", notOwned: "9007199254740993" },
    ]);
  });

  it("refuses a count that isn't a whole number", async () => {
    route = () => ({
      status: 200,
      body: {
        decks: [indexRow(DECK, "Morning deck", "9.007e15")],
        owner_revision: 1,
        next_cursor: null,
      },
    });
    await expect(
      connectedDecks("owner-a").decks(signal())
    ).rejects.toBeInstanceOf(UnreadableAnswer);
  });
});

describe("connected Deck commands", () => {
  it("sends each command with the collector's key and returns what the screen shows", async () => {
    const decks = connectedDecks("owner-a");
    route = ({ method, path }) => {
      if (path.endsWith("/deck-list/changes"))
        return {
          status: 200,
          body: {
            deck_id: DECK,
            deck_list: { revision: 6, lines: [line(DRAGON, "Dragon", "3")] },
            ownership: [owned(DRAGON, "3", "1", "1", "1")],
          },
        };
      if (method === "DELETE")
        return {
          status: 200,
          body: {
            deleted_id: DECK,
            unsorted_id: KNIGHT,
            edition_count: 1,
            copy_count: "1",
            owner_revision: 12,
          },
        };
      return {
        status: method === "POST" ? 201 : 200,
        body: { location, owner_revision: 11 },
      };
    };
    const keys = [1, 2, 3, 4].map(() => crypto.randomUUID());
    expect(
      await decks.createDeck({ name: "Morning deck" }, options(keys[0]))
    ).toEqual({ location, ownerRevision: 11 });
    expect(
      await decks.renameDeck(
        { id: DECK, name: "Evening deck", version: 2 },
        options(keys[1])
      )
    ).toEqual({ location, ownerRevision: 11 });
    expect(
      await decks.changeDeckList(
        {
          deckId: DECK,
          listRevision: 5,
          changes: [
            { editionId: DRAGON, quantity: quantity(3) },
            { editionId: KNIGHT, quantity: quantity(0) },
          ],
        },
        options(keys[2])
      )
    ).toEqual({
      listRevision: 6,
      lines: [
        expect.objectContaining({
          quantity: quantity(3),
          inDeck: quantity(1),
          elsewhere: quantity(1),
          notOwned: quantity(1),
        }),
      ],
    });
    expect(
      await decks.deleteDeck(
        { id: DECK, confirmName: "Evening deck", version: 3 },
        options(keys[3])
      )
    ).toEqual({ ownerRevision: 12 });
    expect(calls).toEqual([
      {
        method: "POST",
        path: "/api/riftbound/decks",
        body: { name: "Morning deck", idempotency_key: keys[0] },
      },
      {
        method: "PATCH",
        path: `/api/riftbound/decks/${DECK}`,
        body: { name: "Evening deck", version: 2, idempotency_key: keys[1] },
      },
      {
        method: "POST",
        path: `/api/riftbound/decks/${DECK}/deck-list/changes`,
        body: {
          revision: 5,
          idempotency_key: keys[2],
          changes: [
            { edition_id: DRAGON, quantity: "3" },
            { edition_id: KNIGHT, quantity: "0" },
          ],
        },
      },
      {
        method: "DELETE",
        path: `/api/riftbound/decks/${DECK}`,
        body: { name: "Evening deck", version: 3, idempotency_key: keys[3] },
      },
    ]);
  });

  it("sets and clears the cover at the pick the collector saw, and names each refusal", async () => {
    const decks = connectedDecks("owner-a");
    const picks = [DRAGON, null];
    route = () => ({
      status: 200,
      body: { deck_id: DECK, cover_edition_id: picks[calls.length - 1] },
    });
    const keys = [crypto.randomUUID(), crypto.randomUUID()];
    const input = { deckId: DECK, editionId: DRAGON, expectedEditionId: null };
    expect(await decks.setDeckCover(input, options(keys[0]))).toEqual({
      coverId: DRAGON,
    });
    expect(
      await decks.setDeckCover(
        { deckId: DECK, editionId: null, expectedEditionId: DRAGON },
        options(keys[1])
      )
    ).toEqual({ coverId: null });
    expect(calls).toEqual([
      {
        method: "PUT",
        path: `/api/riftbound/decks/${DECK}/cover`,
        body: {
          edition_id: DRAGON,
          expected_edition_id: null,
          idempotency_key: keys[0],
        },
      },
      {
        method: "PUT",
        path: `/api/riftbound/decks/${DECK}/cover`,
        body: {
          edition_id: null,
          expected_edition_id: DRAGON,
          idempotency_key: keys[1],
        },
      },
    ]);
    for (const [status, code] of [
      [409, "STALE_DECK_COVER"],
      [409, "COVER_NOT_ON_DECK_LIST"],
      [404, "DECK_NOT_FOUND"],
    ] as const) {
      route = () => refused(status, code);
      const error = await decks
        .setDeckCover(input, options())
        .catch((e: unknown) => e);
      expect(error).toBeInstanceOf(DeckError);
      expect(error).toMatchObject({ code });
    }
  });

  it("reads a change stored before lines had Card Types as cards of unknown type", async () => {
    const { card_types: _types, ...before } = line(DRAGON, "Dragon", "3");
    route = () => ({
      status: 200,
      body: {
        deck_id: DECK,
        deck_list: { revision: 6, lines: [before] },
        ownership: [owned(DRAGON, "3", "1", "1", "1")],
      },
    });
    const changed = await connectedDecks("owner-a").changeDeckList(
      {
        deckId: DECK,
        listRevision: 5,
        changes: [{ editionId: DRAGON, quantity: quantity(3) }],
      },
      options()
    );
    expect(changed.lines[0].edition.types).toEqual([]);
  });

  it("sends a Deck List change's moves as they are, after its changes (#880)", async () => {
    const decks = connectedDecks("owner-a");
    route = () => ({
      status: 200,
      body: {
        deck_id: DECK,
        deck_list: {
          revision: 6,
          lines: [line(KNIGHT, "Knight", "1"), line(DRAGON, "Dragon", "3")],
        },
        ownership: [
          owned(KNIGHT, "1", "1", "0", "0"),
          owned(DRAGON, "3", "3", "0", "0"),
        ],
      },
    });
    const key = crypto.randomUUID();
    const moves = [
      {
        edition_id: KNIGHT,
        side: "before" as const,
        anchor_edition_id: DRAGON,
      },
    ];
    const answer = await decks.changeDeckList(
      { deckId: DECK, listRevision: 5, changes: [], moves },
      options(key)
    );
    expect(answer.lines.map((l) => l.edition.id)).toEqual([KNIGHT, DRAGON]);
    expect(calls.at(-1)).toEqual({
      method: "POST",
      path: `/api/riftbound/decks/${DECK}/deck-list/changes`,
      body: { revision: 5, idempotency_key: key, changes: [], moves },
    });
  });

  it("sends a retry under the attempt's key exactly as the first try, so the API replays it", async () => {
    const decks = connectedDecks("owner-a");
    let lost = true;
    route = () => {
      if (lost) {
        lost = false;
        return "network";
      }
      return {
        status: 200,
        body: {
          deck_id: DECK,
          deck_list: { revision: 6, lines: [] },
          ownership: [],
        },
      };
    };
    const change = {
      deckId: DECK,
      listRevision: 5,
      changes: [{ editionId: DRAGON, quantity: quantity(0) }],
    };
    const attempt = options();
    await expect(decks.changeDeckList(change, attempt)).rejects.toBeInstanceOf(
      TypeError
    );
    expect(await decks.changeDeckList(change, attempt)).toEqual({
      listRevision: 6,
      lines: [],
    });
    expect(calls).toHaveLength(2);
    expect(calls[1]).toEqual(calls[0]);
    expect(calls[0].body).toMatchObject({
      idempotency_key: attempt.idempotencyKey,
    });

    calls = [];
    lost = true;
    route = () => {
      if (lost) {
        lost = false;
        return "network";
      }
      return { status: 200, body: { location, owner_revision: 3 } };
    };
    const rename = { id: DECK, name: "Evening deck", version: 2 };
    const renaming = options();
    await expect(decks.renameDeck(rename, renaming)).rejects.toBeInstanceOf(
      TypeError
    );
    await decks.renameDeck(rename, renaming);
    expect(calls[1]).toEqual(calls[0]);
    expect(calls[0].body).toMatchObject({
      idempotency_key: renaming.idempotencyKey,
    });
  });

  it("names each refusal the Decks screen knows, and refuses to pass any other as one", async () => {
    const decks = connectedDecks("owner-a");
    const change = () =>
      decks
        .changeDeckList(
          {
            deckId: DECK,
            listRevision: 5,
            changes: [{ editionId: DRAGON, quantity: quantity(1) }],
          },
          options()
        )
        .catch((e: unknown) => e);
    for (const [status, code] of [
      [409, "STALE_DECK_LIST"],
      [422, "EDITION_UNAVAILABLE"],
      [404, "DECK_NOT_FOUND"],
      [409, "IDEMPOTENCY_KEY_REUSED"],
    ] as const) {
      route = () => refused(status, code);
      const error = await change();
      expect(error).toBeInstanceOf(DeckError);
      expect((error as DeckError).code).toBe(code);
    }
    for (const [status, code] of [
      [409, "IDEMPOTENCY_KEY_VOID"],
      [503, "INVENTORY_TEMPORARILY_UNAVAILABLE"],
      [500, undefined],
    ] as const) {
      route = () => refused(status, code);
      const error = await change();
      expect(error).toBeInstanceOf(RiftboundDeckError);
      expect(error).not.toBeInstanceOf(DeckError);
      expect(error).toMatchObject({
        status,
        code: code ?? "RIFTBOUND_DECK_REQUEST_FAILED",
      });
    }
    route = () => refused(409, "STALE_LOCATION");
    await expect(
      decks.deleteDeck(
        { id: DECK, confirmName: "Morning deck", version: 1 },
        options()
      )
    ).rejects.toMatchObject({ code: "STALE_LOCATION" });
  });
});

describe("connected Want List, Pick List and Gather", () => {
  const SHELF = "00000000-0000-4000-8000-0000000000c3";
  const wantLine = {
    edition_id: DRAGON,
    name: "Synthetic Dragon",
    set_id: "syn01",
    set_name: "Synthetic Set 900",
    collector_number: "001/100",
    descriptor: { finish: "foil" },
    image_url: "/api/riftbound/art/printing-Dragon/small",
    quantity: "9007199254740993",
    held: "1",
    spare: "0",
    other_decks: "0",
    counted_from: [{ deck_id: KNIGHT, quantity: "2" }],
    owned: "3",
    need: "9007199254740990",
    versions: [
      {
        edition_id: KNIGHT,
        name: "Synthetic Dragon (Overnumbered)",
        set_name: "Synthetic Set 901",
        collector_number: "199/100",
        descriptor: { finish: "normal" },
        image_url: null,
        count: "9007199254740989",
        listed: "1",
      },
    ],
  };

  it("reads the Want List with exact counts, and a Deck that isn't there as no Want List", async () => {
    route = ({ path }) =>
      path.endsWith(`?deck=${KNIGHT}`)
        ? refused(404, "DECK_NOT_FOUND")
        : {
            status: 200,
            body: {
              want_list_counting: "all_at_once",
              settings_revision: 0,
              owner_revision: 4,
              deck_lists_digest: "d",
              deck_id: DECK,
              decks: [{ id: DECK, name: "Morning deck" }],
              sections: [
                {
                  deck_id: DECK,
                  name: "Morning deck",
                  deck_list_revision: 2,
                  to_get: "9007199254740990",
                  lines: [wantLine],
                },
              ],
              combined: [],
              to_get: "9007199254740990",
            },
          };
    const wants = connectedWants("owner-a");
    const list = await wants.wantList(DECK, signal());
    expect(calls.map((c) => c.path)).toEqual([
      `/api/riftbound/want-list?deck=${DECK}`,
    ]);
    expect(list).toMatchObject({
      ownerRevision: 4,
      settingsRevision: 0,
      listsDigest: "d",
    });
    expect(list?.sections[0].lines[0]).toEqual({
      editionId: DRAGON,
      name: "Synthetic Dragon",
      place: "Synthetic Set 900 · 001/100 · Foil",
      art: "/api/riftbound/art/printing-Dragon/small",
      quantity: "9007199254740993",
      need: "9007199254740990",
      held: "1",
      spare: "0",
      owned: "3",
      countedFrom: [{ deckId: KNIGHT, quantity: "2" }],
      versions: [
        {
          editionId: KNIGHT,
          name: "Synthetic Dragon (Overnumbered)",
          place: "Synthetic Set 901 · 199/100 · Normal",
          art: null,
          count: "9007199254740989",
          listed: "1",
        },
      ],
    });
    expect(list?.sections[0].listRevision).toBe(2);
    expect(await wants.wantList(KNIGHT, signal())).toBeNull();
    expect(await wants.wantList("not-a-deck", signal())).toBeNull();
    expect(calls).toHaveLength(2);
  });

  it("reads what the Want List costs, for every Deck or one, as the API answers it", async () => {
    const figure = {
      status: "priced",
      total_copies: "9007199254740993",
      priced_copies: "9007199254740992",
      display_amount: "$2,251,799,813,685,248.00",
    };
    const answer = {
      want_list_counting: "one_at_a_time",
      settings_revision: 3,
      owner_revision: 4,
      deck_lists_digest: "d1",
      total: figure,
      sections: [],
      combined: [{ edition_id: DRAGON, need: "2", cost: figure }],
    };
    route = ({ path }) => ({
      status: 200,
      body: { ...answer, deck_id: path.includes("?deck=") ? DECK : null },
    });
    const wants = connectedWants("owner-a");
    expect(await wants.wantListCost(null, signal())).toEqual({
      ...answer,
      deck_id: null,
    });
    expect((await wants.wantListCost(DECK, signal())).deck_id).toBe(DECK);
    expect(calls.map(({ method, path }) => [method, path])).toEqual([
      ["GET", "/api/riftbound/want-list/cost"],
      ["GET", `/api/riftbound/want-list/cost?deck=${DECK}`],
    ]);

    route = () => ({ status: 503, body: { detail: { code: "UNAVAILABLE" } } });
    await expect(wants.wantListCost(null, signal())).rejects.toThrow();
  });

  it("reads both lists to buy with exact totals, each with a download pinned to its answer", async () => {
    const buyList = (total: string) => ({
      status: "text",
      url: null,
      fallback_reason: "quantity_unsupported",
      text: `${total} Synthetic Dragon`,
      inline: true,
      byte_length: 33,
      lines: [],
      line_count: 1,
      less_specific_count: 0,
      total_copies: total,
    });
    const state = {
      want_list_counting: "all_at_once",
      settings_revision: 3,
      owner_revision: 4,
    };
    route = ({ path }) => ({
      status: 200,
      body: path.includes("/want-list/")
        ? {
            ...buyList("9007199254740993"),
            ...state,
            deck_id: path.includes("?deck=") ? DECK : null,
            deck_lists_digest: "d1",
            foil: buyList("1000"),
          }
        : {
            ...buyList("9007199254740993"),
            ...state,
            scope: path.endsWith("deck_list") ? "deck_list" : "not_owned",
            deck_list_revision: 5,
            catalog_revision: 6,
            foil: path.endsWith("deck_list") ? null : buyList("1000"),
          },
    });
    const wants = connectedWants("owner-a");
    const missing = await wants.buyDeck(DECK, "not_owned", signal());
    const pins = "owner_revision=4&scope=not_owned&deck_list_revision=5";
    expect(missing).toMatchObject({
      ownerRevision: 4,
      listRevision: 5,
      settingsRevision: 3,
      main: {
        view: { total_copies: "9007199254740993" },
        downloadHref: `/api/riftbound/decks/${DECK}/exports/tcgplayer.txt?${pins}&settings_revision=3&list=main`,
      },
      foil: {
        view: { total_copies: "1000" },
        downloadHref: `/api/riftbound/decks/${DECK}/exports/tcgplayer.txt?${pins}&settings_revision=3&list=foil`,
      },
    });
    expect((await wants.buyDeck(DECK, "deck_list", signal())).foil).toBeNull();

    const file = "/api/riftbound/want-list/exports/tcgplayer.txt";
    expect(await wants.buyWantList(DECK, signal())).toMatchObject({
      deckId: DECK,
      ownerRevision: 4,
      settingsRevision: 3,
      listsDigest: "d1",
      main: {
        downloadHref: `${file}?deck=${DECK}&owner_revision=4&settings_revision=3&deck_lists=d1&list=main`,
      },
    });
    expect((await wants.buyWantList(null, signal())).foil?.downloadHref).toBe(
      `${file}?owner_revision=4&settings_revision=3&deck_lists=d1&list=foil`
    );
    expect(calls.map((call) => call.path)).toEqual([
      `/api/riftbound/decks/${DECK}/exports/tcgplayer?scope=not_owned`,
      `/api/riftbound/decks/${DECK}/exports/tcgplayer?scope=deck_list`,
      `/api/riftbound/want-list/exports/tcgplayer?deck=${DECK}`,
      "/api/riftbound/want-list/exports/tcgplayer",
    ]);
  });

  it("reads a Pick List's sources and gathers the chosen copies, with the Undo record while it is the newest", async () => {
    route = ({ method, path }) =>
      method === "GET" && path.endsWith("/pick-list")
        ? {
            status: 200,
            body: {
              deck_id: DECK,
              deck_list_revision: 5,
              owner_revision: 9,
              rows: [
                {
                  edition_id: DRAGON,
                  quantity: "4",
                  in_deck: "0",
                  elsewhere: "4",
                  not_owned: "0",
                  sources: [
                    {
                      location_id: KNIGHT,
                      name: "Evening deck",
                      path: "Evening deck",
                      kind: "deck",
                      available: "3",
                      committed: "2",
                      version: 6,
                      suggested: "3",
                      warning: {
                        deck_id: KNIGHT,
                        name: "Evening deck",
                        short_by: "2",
                      },
                    },
                  ],
                },
              ],
              put_away: [],
              competition: [],
            },
          }
        : path.endsWith("/pick-list/confirm")
          ? {
              status: 200,
              body: {
                edition_count: 1,
                copy_count: "3",
                owner_revision: 10,
                source_count: 1,
                undo_id: "undo-1",
              },
            }
          : {
              status: 200,
              body: [
                {
                  id: "undo-1",
                  action: "move",
                  expires_at: "2026-12-03T00:10:00Z",
                },
              ],
            };
    const wants = connectedWants("owner-a");
    expect(await wants.pickList(DECK, signal())).toEqual({
      listRevision: 5,
      rows: [
        {
          editionId: DRAGON,
          elsewhere: "4",
          sources: [
            {
              locationId: KNIGHT,
              path: "Evening deck",
              deck: true,
              available: "3",
              committed: "2",
              version: 6,
              suggested: "3",
              shortBy: "2",
            },
          ],
        },
      ],
    });
    const result = await wants.gather(
      {
        deckId: DECK,
        listRevision: 5,
        items: [
          {
            sourceId: KNIGHT,
            editionId: DRAGON,
            quantity: "3" as Quantity,
            expectedVersion: 6,
          },
        ],
      },
      options("00000000-0000-4000-8000-00000000001e")
    );
    expect(calls[1]).toEqual({
      method: "POST",
      path: `/api/riftbound/decks/${DECK}/pick-list/confirm`,
      body: {
        deck_list_revision: 5,
        idempotency_key: "00000000-0000-4000-8000-00000000001e",
        items: [
          {
            source_id: KNIGHT,
            edition_id: DRAGON,
            quantity: "3",
            expected_version: 6,
          },
        ],
      },
    });
    expect(result).toEqual({
      ownerRevision: 10,
      copies: "3",
      sources: 1,
      undo: {
        id: "undo-1",
        action: "move",
        expiresAt: "2026-12-03T00:10:00Z",
      },
    });
  });

  it("tells a refused Gather, which moved nothing, from one whose outcome is unknown", async () => {
    const gather = () =>
      connectedWants("owner-a").gather(
        { deckId: DECK, listRevision: 1, items: [] },
        options()
      );
    route = () => refused(409, "STALE_HOLDING");
    await expect(gather()).rejects.toEqual(new GatherRefused("STALE_HOLDING"));
    route = () => refused(503, "INVENTORY_TEMPORARILY_UNAVAILABLE");
    await expect(gather()).rejects.not.toBeInstanceOf(GatherRefused);
    route = () => "network";
    await expect(gather()).rejects.toBeInstanceOf(TypeError);
  });
});

describe("connected surplus and Put Away", () => {
  const BOX = "00000000-0000-4000-8000-0000000000c4";
  type Held = { quantity: number; version: number; name: string; set: string };
  /** The Deck as the API holds it: each Edition's copies, what the Deck List needs of them, and the staged selection. */
  let held: Map<string, Held>;
  let listed: Map<string, number>;
  let applied: Map<string, object>;
  let manifest: { id: string; items: Record<string, unknown>[] } | null;
  let started: number;
  let deckGone: boolean;
  /** Answers one request instead of the API: before it applies, or after, as a lost answer. */
  let intercept: (call: Call, answer: () => Reply) => Reply;

  const holding = (id: string, card: Held) => ({
    edition_id: id,
    quantity: String(card.quantity),
    version: card.version,
    printing_id: `printing-${id}`,
    printing_name: card.name,
    set_id: card.set,
    set_name: card.set,
    set_code: card.set.slice(0, 3).toUpperCase(),
    collector_number: "001",
    descriptor: { finish: "foil" },
    image_url: "/api/riftbound/art/printing-1/small",
    location_id: DECK,
    location_name: "Deck",
    location_path: "Deck",
  });
  const refusal = (status: number, code: string, detail = {}): Reply => ({
    status,
    body: { detail: { code, ...detail } },
  });
  function commit(id: string, body: Record<string, unknown>): Reply {
    const key = body.idempotency_key as string;
    const before = applied.get(key);
    if (before) return { status: 200, body: before };
    if (manifest?.id !== id) return refusal(404, "MOVE_MANIFEST_NOT_FOUND");
    const { items } = manifest;
    const stale = items.find(
      (item) =>
        held.get(item.edition_id as string)?.version !== item.expected_version
    );
    if (stale)
      return refusal(409, "STALE_HOLDING", {
        source_id: DECK,
        edition_id: stale.edition_id,
      });
    let copies = 0;
    for (const item of items) {
      const card = held.get(item.edition_id as string)!;
      copies += Number(item.quantity);
      card.quantity -= Number(item.quantity);
      card.version = 20;
      if (!card.quantity) held.delete(item.edition_id as string);
    }
    manifest = null;
    const result = {
      edition_count: items.length,
      copy_count: String(copies),
      owner_revision: 20,
      source_count: 1,
      already_at_destination_count: "0",
      undo_id: "undo-1",
    };
    applied.set(key, result);
    return { status: 200, body: result };
  }
  function answer({ method, path, body }: Call): Reply {
    const sent = body as Record<string, unknown>;
    if (path.endsWith("/pick-list")) {
      if (deckGone) return refusal(404, "DECK_NOT_FOUND");
      return {
        status: 200,
        body: {
          rows: [],
          put_away: [...held].flatMap(([edition_id, card]) => {
            const quantity = card.quantity - (listed.get(edition_id) ?? 0);
            return quantity > 0
              ? [
                  {
                    edition_id,
                    quantity: String(quantity),
                    version: card.version,
                  },
                ]
              : [];
          }),
        },
      };
    }
    if (path.includes("/collection/holdings")) {
      // One Holding to a page.
      const rows = [...held].map(([id, card]) => holding(id, card));
      const at = Number(new URL(path, "http://x").searchParams.get("cursor"));
      return {
        status: 200,
        body: {
          holdings: rows.slice(at, at + 1),
          next_cursor: at + 1 < rows.length ? String(at + 1) : null,
        },
      };
    }
    if (method === "POST" && path.endsWith("/moves/manifests")) {
      manifest = { id: `manifest-${++started}`, items: [] };
      return { status: 201, body: { id: manifest.id } };
    }
    if (method === "PUT") {
      manifest!.items.push(...(sent.items as Record<string, unknown>[]));
      return { status: 200, body: {} };
    }
    if (path.endsWith("/commit")) return commit(path.split("/").at(-2)!, sent);
    if (path.endsWith("/moves/undo"))
      return {
        status: 200,
        body: [
          {
            id: "undo-1",
            action: "move",
            source_id: DECK,
            source_count: 1,
            destination_id: BOX,
            expires_at: "2026-12-24T00:10:00Z",
          },
        ],
      };
    throw new Error(`${method} ${path}`);
  }
  beforeEach(() => {
    held = new Map([
      [KNIGHT, { quantity: 2, version: 6, name: "Knight", set: "Beta" }],
      [DRAGON, { quantity: 5, version: 7, name: "Dragon", set: "Alpha" }],
    ]);
    listed = new Map([[DRAGON, 2]]);
    applied = new Map();
    manifest = null;
    started = 0;
    deckGone = false;
    intercept = (_call, api) => api();
    route = (call) => intercept(call, () => answer(call));
  });
  const commits = () =>
    calls
      .filter((call) => call.path.endsWith("/commit"))
      .map((call) => [call.path.split("/").at(-2), call.body]);
  const reads = (part: string) =>
    calls.filter((call) => call.path.includes(part)).length;
  /** A put away of the surplus as it is now, which can be sent again. */
  async function surplusPutAway() {
    const wants = connectedWants("owner-a");
    const items = putAwayItems(DECK, await wants.surplus(DECK, signal()));
    const key = crypto.randomUUID();
    calls = [];
    return {
      key,
      send: () =>
        wants.putAway(
          { deckId: DECK, items, destinationId: BOX },
          options(key)
        ),
      settle: () =>
        wants.earlierPutAway(
          { deckId: DECK, items, destinationId: BOX },
          options(key)
        ),
    };
  }
  const code = (error: unknown) =>
    error instanceof MoveError ? error.code : "unknown outcome";
  const outcome = (sent: Promise<unknown>) => sent.then(() => "moved", code);

  it("names each surplus card from the Deck's Holdings, in listed order", async () => {
    const cards = await connectedWants("owner-a").surplus(DECK, signal());
    expect(
      cards.map((card) => [
        card.name,
        card.edition,
        copiesText(card.quantity),
        card.version,
        card.imageUrl,
      ])
    ).toEqual([
      [
        "Dragon",
        "ALP 001 · Foil",
        "3 copies",
        7,
        "/api/riftbound/art/printing-1/small",
      ],
      [
        "Knight",
        "BET 001 · Foil",
        "2 copies",
        6,
        "/api/riftbound/art/printing-1/small",
      ],
    ]);
  });

  it("reads no Holdings for a Deck with no surplus", async () => {
    listed = new Map([
      [DRAGON, 5],
      [KNIGHT, 2],
    ]);
    expect(await connectedWants("owner-a").surplus(DECK, signal())).toEqual([]);
    expect(reads("/collection/holdings")).toBe(0);
  });

  it("reads again when the copies change between its two reads, and gives up after three", async () => {
    let changes = 1;
    intercept = (call, api) => {
      if (call.path.includes("/collection/holdings") && changes-- > 0)
        held.get(DRAGON)!.version++;
      return api();
    };
    const [dragon] = await connectedWants("owner-a").surplus(DECK, signal());
    expect(dragon.version).toBe(8);
    changes = Infinity;
    calls = [];
    await expect(
      connectedWants("owner-a").surplus(DECK, signal())
    ).rejects.toThrow();
    expect(reads("/pick-list")).toBe(3);
  });

  it("puts the copies away as one Put Away, with its Undo", async () => {
    const { key, send } = await surplusPutAway();
    expect(await send()).toEqual({
      ownerRevision: 20,
      copies: "5",
      undo: expect.objectContaining({ id: "undo-1", destinationId: BOX }),
    });
    expect(commits()).toEqual([
      [
        "manifest-1",
        { destination_id: BOX, idempotency_key: key, put_away: true },
      ],
    ]);
    expect([...held].map(([id, card]) => [id, card.quantity])).toEqual([
      [DRAGON, 2],
    ]);
  });

  it.each([
    ["one copy more of a card it kept", DRAGON, 3],
    ["a card it had cut", KNIGHT, 1],
  ])(
    "moves nothing once the Deck List needs %s",
    async (_what, edition, quantity) => {
      const { send } = await surplusPutAway();
      listed.set(edition, quantity);
      await expect(send()).rejects.toMatchObject({
        status: 409,
        code: "STALE_HOLDING",
        detail: { source_id: DECK, edition_id: edition },
      });
      expect(commits()).toEqual([]);
    }
  );

  it("moves what it was asked to when the Deck List needs fewer copies by now", async () => {
    const { send } = await surplusPutAway();
    listed.clear();
    expect(await send()).toMatchObject({ copies: "5" });
    expect(held.get(DRAGON)?.quantity).toBe(2);
  });

  it("answers a retry after a lost answer with the first Move, though the copies are gone", async () => {
    const { key, send } = await surplusPutAway();
    let lost = false;
    intercept = (call, api) => {
      const reply = api();
      if (!call.path.endsWith("/commit") || lost) return reply;
      lost = true;
      return "network";
    };
    expect(await outcome(send())).toBe("unknown outcome");
    expect(await send()).toMatchObject({ copies: "5" });
    expect(commits().map(([id]) => id)).toEqual(["manifest-1", "manifest-1"]);
    expect([...applied.keys()]).toEqual([key]);
  });

  it("refuses a retry of a request that never arrived once the Deck List needs its copies", async () => {
    const { send } = await surplusPutAway();
    intercept = (call, api) =>
      call.path.endsWith("/commit") ? "network" : api();
    expect(await outcome(send())).toBe("unknown outcome");
    intercept = (_call, api) => api();
    listed.set(DRAGON, 5);
    expect(await outcome(send())).toBe("STALE_HOLDING");
    expect(applied.size).toBe(0);
  });

  it("leaves copies that moved elsewhere to the API, which refuses them", async () => {
    const { send } = await surplusPutAway();
    held.delete(KNIGHT);
    held.get(DRAGON)!.version = 9;
    expect(await outcome(send())).toBe("STALE_HOLDING");
    expect(commits()).toHaveLength(1);
    expect(held.get(DRAGON)?.quantity).toBe(5);
  });

  it("asks the API about a Deck that is gone, so an earlier Put Away still answers", async () => {
    const { send } = await surplusPutAway();
    intercept = (call, api) => {
      const reply = api();
      return call.path.endsWith("/commit") ? "network" : reply;
    };
    expect(await outcome(send())).toBe("unknown outcome");
    intercept = (_call, api) => api();
    deckGone = true;
    expect(await send()).toMatchObject({ copies: "5" });
  });

  it.each([
    ["/pick-list", 401],
    ["/pick-list", 503],
    ["/collection/holdings", 404],
  ])(
    "claims nothing about the outcome when %s answers %i",
    async (path, status) => {
      const { send } = await surplusPutAway();
      listed.set(DRAGON, 5);
      intercept = (call, api) =>
        call.path.includes(path)
          ? refusal(status, "LOCATION_NOT_FOUND")
          : api();
      expect(await outcome(send())).toBe("unknown outcome");
      expect(commits()).toEqual([]);
    }
  );

  it.each([true, false])(
    "tells what became of a Put Away with no answer (it applied: %s) and moves nothing",
    async (applies) => {
      const { send, settle } = await surplusPutAway();
      intercept = (call, api) => {
        if (!call.path.endsWith("/commit")) return api();
        if (applies) api();
        return "network";
      };
      expect(await outcome(send())).toBe("unknown outcome");
      intercept = (_call, api) => api();
      const before = [...held].map(([id, { quantity }]) => [id, quantity]);
      const settled = await settle();
      if (applies)
        expect(settled).toMatchObject({ copies: "5", undo: { id: "undo-1" } });
      else expect(settled).toBeNull();
      expect([...held].map(([id, { quantity }]) => [id, quantity])).toEqual(
        before
      );
    }
  );

  it("settles as not applied when the copies changed some other way", async () => {
    const { send, settle } = await surplusPutAway();
    intercept = (call, api) =>
      call.path.endsWith("/commit") ? "network" : api();
    expect(await outcome(send())).toBe("unknown outcome");
    intercept = (_call, api) => api();
    held.delete(KNIGHT);
    held.get(DRAGON)!.version = 9;
    expect(await settle()).toBeNull();
    expect(held.get(DRAGON)?.quantity).toBe(5);
  });

  it.each([401, 403, 429, 503])(
    "claims nothing about an earlier send when the commit answers %i",
    async (status) => {
      const { send, settle } = await surplusPutAway();
      let first = true;
      intercept = (call, api) => {
        if (!call.path.endsWith("/commit")) return api();
        if (!first) return refusal(status, "REFUSED");
        first = false;
        api();
        return "network";
      };
      expect(await outcome(send())).toBe("unknown outcome");
      expect(await outcome(send())).toBe("unknown outcome");
      await expect(settle()).rejects.not.toBeInstanceOf(MoveError);
    }
  );

  it("names the destination a refused Put Away names", async () => {
    const { send } = await surplusPutAway();
    intercept = (call, api) =>
      call.path.endsWith("/commit")
        ? refusal(404, "LOCATION_NOT_FOUND", { destination_id: BOX })
        : api();
    await expect(send()).rejects.toMatchObject({
      status: 404,
      code: "LOCATION_NOT_FOUND",
      detail: { destination_id: BOX },
    });
  });
});

describe("connected Decklist Import and export", () => {
  const card = {
    printing_id: "printing-blade",
    name: "Fiery Blade",
    set_code: "OGN",
    set_name: "Origins",
    collector_number: "027/298",
  };
  const review = {
    lines: [
      {
        line: 2,
        text: "3 Fiery Blade OGN 027",
        section: "main",
        quantity: "3",
        name: "Fiery Blade",
        set_code: "OGN",
        number: "027",
        status: "matched",
        card,
        candidates: [],
        editions: [
          { edition_id: KNIGHT, descriptor: { finish: "foil" } },
          { edition_id: DRAGON, descriptor: { finish: "normal" } },
        ],
        edition_id: DRAGON,
      },
    ],
    ignored: [{ line: 3, text: "Total cards: 3" }],
    deck_list: [{ edition_id: DRAGON, quantity: "3" }],
    totals: { card_lines: 1, cards: "3", ignored: 1, to_resolve: 0 },
    catalog_revision: 4,
    replace: {
      deck_id: DECK,
      name: "Morning deck",
      deck_list_revision: 7,
      current: [{ edition_id: KNIGHT, quantity: "2" }],
      changes: [
        { edition_id: DRAGON, quantity: "3" },
        { edition_id: KNIGHT, quantity: "0" },
      ],
    },
  };

  it("posts the text and fixes, and reads the review in the screen's words", async () => {
    route = () => ({ status: 200, body: review });
    const read = await connectedDecklists("me").review(
      {
        text: "3 Fiery Blade OGN 027",
        fixes: [
          { line: 2, editionId: DRAGON },
          { line: 4, drop: true },
          { line: 5, printingId: "printing-blade" },
        ],
        deckId: DECK,
      },
      signal()
    );
    expect(calls).toEqual([
      {
        method: "POST",
        path: "/api/riftbound/decks/import/review",
        body: {
          text: "3 Fiery Blade OGN 027",
          fixes: [
            { line: 2, edition_id: DRAGON },
            { line: 4, drop: true },
            { line: 5, printing_id: "printing-blade" },
          ],
          deck_id: DECK,
        },
      },
    ]);
    expect(read.lines[0]).toMatchObject({
      quantity: quantity(3),
      setCode: "OGN",
      card: { printingId: "printing-blade", number: "027/298" },
      editions: [
        { editionId: KNIGHT, finish: "Foil" },
        { editionId: DRAGON, finish: "Normal" },
      ],
      editionId: DRAGON,
    });
    expect(read).toMatchObject({
      cards: quantity(3),
      toResolve: 0,
      deckList: [{ editionId: DRAGON, quantity: quantity(3) }],
      replace: {
        listRevision: 7,
        current: [{ editionId: KNIGHT, quantity: quantity(2) }],
        changes: [
          { editionId: DRAGON, quantity: quantity(3) },
          { editionId: KNIGHT, quantity: quantity(0) },
        ],
      },
    });
  });

  it("reads a review's counts exactly above 2^53", async () => {
    const huge = "9007199254740993";
    route = () => ({
      status: 200,
      body: {
        ...review,
        lines: [{ ...review.lines[0], quantity: huge }],
        deck_list: [{ edition_id: DRAGON, quantity: huge }],
        totals: { ...review.totals, cards: "9007199254740995" },
        replace: {
          ...review.replace,
          current: [{ edition_id: KNIGHT, quantity: "9007199254740997" }],
          changes: [{ edition_id: DRAGON, quantity: huge }],
        },
      },
    });
    expect(
      await connectedDecklists("me").review({ text: "x", fixes: [] }, signal())
    ).toMatchObject({
      lines: [{ quantity: huge }],
      deckList: [{ editionId: DRAGON, quantity: huge }],
      cards: "9007199254740995",
      replace: {
        current: [{ editionId: KNIGHT, quantity: "9007199254740997" }],
        changes: [{ editionId: DRAGON, quantity: huge }],
      },
    });
  });

  it("names a refused review by its code", async () => {
    route = () => refused(422, "IMPORT_TOO_MANY_LINES");
    await expect(
      connectedDecklists("me").review({ text: "x", fixes: [] }, signal())
    ).rejects.toEqual(new DecklistRefused("IMPORT_TOO_MANY_LINES"));
    route = () => ({ status: 413, body: { error: "Payload too large" } });
    const tooLarge = await connectedDecklists("me")
      .review({ text: "x", fixes: [] }, signal())
      .catch((e: unknown) => e);
    expect(tooLarge).toBeInstanceOf(DecklistRefused);
    // The gateway's limit isn't 20,000 characters, so its refusal names no number.
    expect(reviewErrorText((tooLarge as DecklistRefused).code)).toBe(
      "This paste is too long to check. Paste one decklist at a time."
    );
    route = () => refused(500);
    await expect(
      connectedDecklists("me").review({ text: "x", fixes: [] }, signal())
    ).rejects.toBeInstanceOf(RiftboundDeckError);
  });

  it("creates a Deck with the reviewed Editions under the caller's key and exports exact text", async () => {
    route = (call) =>
      call.method === "POST"
        ? {
            status: 201,
            body: {
              location,
              owner_revision: 5,
              deck_list: { revision: 2, lines: [] },
              ownership: [],
            },
          }
        : {
            status: 200,
            body: {
              text: "9007199254740993 Fiery Blade OGN 027/298",
              total_copies: "9007199254740993",
              deck_list_revision: 2,
            },
          };
    const key = crypto.randomUUID();
    const lists = connectedDecklists("me");
    expect(
      await lists.importDeck(
        {
          name: "Burn",
          lines: [{ editionId: DRAGON, quantity: quantity(9007199254740993n) }],
        },
        options(key)
      )
    ).toEqual({ location, ownerRevision: 5 });
    expect(calls[0].body).toEqual({
      name: "Burn",
      idempotency_key: key,
      lines: [{ edition_id: DRAGON, quantity: "9007199254740993" }],
    });
    expect(await lists.exportText(DECK, signal())).toEqual({
      text: "9007199254740993 Fiery Blade OGN 027/298",
      copies: "9007199254740993",
    });
    expect(calls[1]).toEqual({
      method: "GET",
      path: `/api/riftbound/decks/${DECK}/text-export`,
    });
    route = () => refused(409, "LOCATION_NAME_CONFLICT");
    await expect(
      lists.importDeck({ name: "Burn", lines: [] }, options())
    ).rejects.toEqual(new DeckError("LOCATION_NAME_CONFLICT"));
  });
});
