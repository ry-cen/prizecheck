import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { connectedDecks, CountTooLarge } from "./decks";
import { UnreadableAnswer } from "./collection";
import { DeckError } from "../decks";
import {
  RiftboundDeckError,
  type DeckIndexRow,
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
    async (url: string, init: { method: string; body?: string }) => {
      const call: Call = {
        method: init.method,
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
  image_url: "/api/art/unserved",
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
const indexRow = (id: string, name: string, total: string): DeckIndexRow => ({
  ...location,
  id,
  name,
  version: 1,
  deck_list_total: total,
  in_deck: "0",
});

describe("connected Deck reads", () => {
  it("reads every page of the Decks index, with each Deck's card count", async () => {
    route = ({ path }) =>
      path.endsWith("?cursor=c1")
        ? {
            status: 200,
            body: {
              decks: [indexRow(KNIGHT, "Night deck", "9007199254740991")],
              owner_revision: 4,
              next_cursor: null,
            },
          }
        : {
            status: 200,
            body: {
              decks: [indexRow(DECK, "Morning deck", "12")],
              owner_revision: 4,
              next_cursor: "c1",
            },
          };
    const decks = await connectedDecks("owner-a").decks(signal());
    expect(calls.map((c) => c.path)).toEqual([
      "/api/riftbound/decks",
      "/api/riftbound/decks?cursor=c1",
    ]);
    expect(decks).toEqual([
      { id: DECK, name: "Morning deck", version: 1, cardCount: 12 },
      {
        id: KNIGHT,
        name: "Night deck",
        version: 1,
        cardCount: 9007199254740991,
      },
    ]);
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
    expect(decks).toEqual([
      { id: DECK, name: "Morning deck", version: 1, cardCount: 11 },
    ]);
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
      },
    });
    const deck = await connectedDecks("owner-a").deck(DECK, signal());
    expect(calls.map((c) => c.path)).toEqual([`/api/riftbound/decks/${DECK}`]);
    expect(deck?.location).toEqual(location);
    expect(deck?.listRevision).toBe(5);
    expect(
      deck?.lines.map((l) => [
        l.edition.name,
        l.quantity,
        l.inDeck,
        l.elsewhere,
        l.notOwned,
      ])
    ).toEqual([
      ["Knight", 4, 0, 1, 3],
      ["Dragon", 3, 1, 2, 0],
    ]);
    expect(deck?.lines[1].edition).toMatchObject({
      id: DRAGON,
      finish: "Foil",
      set: { code: "SYN" },
      number: "001/100",
      art: null,
    });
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

  it("refuses a count above 2^53 - 1 instead of rounding it", async () => {
    const decks = connectedDecks("owner-a");
    route = () => ({
      status: 200,
      body: {
        decks: [indexRow(DECK, "Morning deck", "9007199254740992")],
        owner_revision: 1,
        next_cursor: null,
      },
    });
    const total = await decks.decks(signal()).catch((e: unknown) => e);
    expect(total).toBeInstanceOf(CountTooLarge);
    expect((total as CountTooLarge).count).toBe("9007199254740992");

    route = () => ({
      status: 200,
      body: {
        deck: location,
        owner_revision: 1,
        deck_list: {
          revision: 1,
          lines: [line(DRAGON, "Dragon", "9007199254740993")],
        },
        ownership: [
          owned(DRAGON, "9007199254740993", "0", "0", "9007199254740993"),
        ],
      },
    });
    await expect(decks.deck(DECK, signal())).rejects.toBeInstanceOf(
      CountTooLarge
    );

    route = () => ({
      status: 200,
      body: {
        deck_id: DECK,
        deck_list: { revision: 2, lines: [line(DRAGON, "Dragon", "3")] },
        ownership: [owned(DRAGON, "3", "0", "0", "18446744073709551616")],
      },
    });
    await expect(
      decks.changeDeckList(
        {
          deckId: DECK,
          listRevision: 1,
          changes: [{ editionId: DRAGON, quantity: 3 }],
        },
        options()
      )
    ).rejects.toBeInstanceOf(CountTooLarge);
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
            { editionId: DRAGON, quantity: 3 },
            { editionId: KNIGHT, quantity: 0 },
          ],
        },
        options(keys[2])
      )
    ).toEqual({
      listRevision: 6,
      lines: [
        expect.objectContaining({
          quantity: 3,
          inDeck: 1,
          elsewhere: 1,
          notOwned: 1,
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
      changes: [{ editionId: DRAGON, quantity: 0 }],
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
            changes: [{ editionId: DRAGON, quantity: 1 }],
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
