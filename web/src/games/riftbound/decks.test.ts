import { beforeEach, describe, expect, it, vi } from "vitest";
import { deckFixture, queueDeckFixtureReadEdit } from "./local/deckFixtures";
import {
  collectionFixtureStore,
  collectionFixtureWriter,
  resetCollectionFixtures,
} from "./local/collectionFixtures";
import { deckListHeaders } from "./local/deckListFixtures";
import { DeckEdits } from "./deckEdits";
import { add, ONE, quantity, ZERO, type Quantity } from "./quantity";
import { parseView, supportedView, viewHash } from "./navigation";
import {
  DeckError,
  ownership,
  type DeckDetail,
  type DeckListState,
  type DeckWriter,
} from "./decks";
const signal = new AbortController().signal;
const options = (idempotencyKey = crypto.randomUUID()) => ({
  signal,
  idempotencyKey,
});
beforeEach(() => {
  resetCollectionFixtures();
});
describe("fixture Deck commands", () => {
  it("sets exact Edition totals, removes zero lines, advances only list revision, and replays normalized batches", async () => {
    const api = deckFixture("a");
    const store = collectionFixtureStore("a");
    const before = structuredClone(store);
    const initial = (await api.deck("deck-1", signal))!;
    const input = {
      deckId: "deck-1",
      listRevision: initial.listRevision,
      changes: [
        { editionId: "1", quantity: quantity(3) },
        { editionId: "4", quantity: quantity(2) },
      ],
    };
    const opt = options();
    await expect(
      api.changeDeckList({ ...input, listRevision: 99, changes: [] }, options())
    ).rejects.toMatchObject({ code: "NO_CHANGES" });
    await expect(
      api.changeDeckList(
        {
          ...input,
          listRevision: 99,
          changes: [{ editionId: "1", quantity: "-1" as Quantity }],
        },
        options()
      )
    ).rejects.toMatchObject({ code: "INVALID_QUANTITY" });
    const result = await api.changeDeckList(input, opt);
    expect(result.listRevision).toBe(2);
    expect(result.lines.find((l) => l.edition.id === "4")?.quantity).toBe(
      quantity(2)
    );
    expect(
      await api.changeDeckList(
        {
          changes: [...input.changes].reverse(),
          listRevision: input.listRevision,
          deckId: input.deckId,
        },
        opt
      )
    ).toEqual(result);
    await expect(
      api.changeDeckList(
        { ...input, changes: [{ editionId: "1", quantity: quantity(8) }] },
        opt
      )
    ).rejects.toMatchObject({ code: "IDEMPOTENCY_KEY_REUSED" });
    await expect(api.changeDeckList(input, options())).rejects.toMatchObject({
      code: "STALE_DECK_LIST",
    });
    const removed = await api.changeDeckList(
      {
        deckId: "deck-1",
        listRevision: 2,
        changes: [{ editionId: "4", quantity: quantity(0) }],
      },
      options()
    );
    expect(removed.lines.some((l) => l.edition.id === "4")).toBe(false);
    expect(store).toEqual(before);
  });
  it("permits increasing and decreasing a retained line but refuses creating it again", async () => {
    const api = deckFixture("a");
    let revision = 1;
    for (const total of ["3", "1", "0"] as Quantity[]) {
      const result = await api.changeDeckList(
        {
          deckId: "deck-1",
          listRevision: revision,
          changes: [{ editionId: "retained", quantity: total }],
        },
        options()
      );
      expect(
        result.lines.find((l) => l.edition.id === "retained")?.quantity ?? ZERO
      ).toBe(total);
      revision = result.listRevision;
    }
    await expect(
      api.changeDeckList(
        {
          deckId: "deck-1",
          listRevision: revision,
          changes: [{ editionId: "retained", quantity: quantity(1) }],
        },
        options()
      )
    ).rejects.toMatchObject({ code: "EDITION_UNAVAILABLE" });
  });
  it("counts ownership per exact Edition, with no Loans", async () => {
    expect(ownership(4n, 2n, 1n)).toEqual({
      inDeck: quantity(2),
      elsewhere: quantity(1),
      notOwned: quantity(1),
    });
    expect(ownership(2n, 5n, 6n)).toEqual({
      inDeck: quantity(2),
      elsewhere: quantity(0),
      notOwned: quantity(0),
    });
    const deck = (await deckFixture("a").deck("deck-1", signal))!;
    expect(deck.lines.find((l) => l.edition.id === "1")).toMatchObject({
      inDeck: quantity(2),
      elsewhere: quantity(0),
      notOwned: quantity(0),
    });
    expect(deck.lines.find((l) => l.edition.id === "2")).toMatchObject({
      inDeck: quantity(0),
      elsewhere: quantity(2),
      notOwned: quantity(2),
    });
    expect(deck.lines.find((l) => l.edition.id === "3")).toMatchObject({
      inDeck: quantity(0),
      elsewhere: quantity(0),
      notOwned: quantity(2),
    });
  });
  it("requires version/name confirmation and merges deleted holdings into Unsorted once", async () => {
    const api = deckFixture("a");
    const input = { id: "deck-1", confirmName: "First Light", version: 1 };
    const opt = options();
    await expect(
      api.deleteDeck({ ...input, version: 9 }, options())
    ).rejects.toMatchObject({ code: "STALE_LOCATION" });
    await expect(
      api.deleteDeck({ ...input, confirmName: "Wrong" }, options())
    ).rejects.toMatchObject({ code: "LOCATION_NAME_CONFIRMATION_MISMATCH" });
    const result = await api.deleteDeck(input, opt);
    expect(await api.deleteDeck(input, opt)).toEqual(result);
    expect(await api.deck(input.id, signal)).toBeNull();
    const store = collectionFixtureStore("a");
    expect(
      store.rows.find((r) => r.locationId === "1" && r.edition.id === "1")
        ?.quantity
    ).toBe(5);
    expect(store.rows.some((r) => r.locationId === input.id)).toBe(false);
  });
  it("accepts WP2 Move into a Deck and recomputes its in-Deck ownership", async () => {
    const api = deckFixture("a");
    const writer = collectionFixtureWriter("a");
    await api.changeDeckList(
      {
        deckId: "deck-1",
        listRevision: 1,
        changes: [{ editionId: "1", quantity: quantity(4) }],
      },
      options()
    );
    await writer.move(
      {
        items: [
          { editionId: "1", sourceId: "1", quantity: ONE, expectedVersion: 1 },
        ],
        destinationId: "deck-1",
      },
      options()
    );
    expect(
      (await api.deck("deck-1", signal))?.lines.find(
        (l) => l.edition.id === "1"
      )
    ).toMatchObject({
      quantity: quantity(4),
      inDeck: quantity(3),
      elsewhere: quantity(1),
      notOwned: quantity(0),
    });
  });
  it("isolates owners with colliding ids and rejects duplicate names", async () => {
    const a = deckFixture("a"),
      b = deckFixture("b");
    const bBefore = await b.deck("deck-1", signal);
    await a.renameDeck(
      { id: "deck-1", name: "Renamed", version: 1 },
      options()
    );
    expect(await b.deck("deck-1", signal)).toEqual(bBefore);
    await expect(
      a.createDeck({ name: " renamed " }, options())
    ).rejects.toMatchObject({ code: "LOCATION_NAME_CONFLICT" });
    const created = await a.createDeck({ name: "Fresh" }, options());
    expect((await a.deck(created.location.id, signal))?.listRevision).toBe(1);
  });
});
describe("serialized Deck edits", () => {
  const detail: DeckDetail = {
    location: {
      id: "deck",
      name: "Deck",
      kind: "deck",
      parent_id: null,
      depth: 1,
      version: 1,
    },
    listRevision: 1,
    lines: [],
    coverId: null,
    ownerRevision: 1,
  };
  it("holds a new Deck's steps until it is created, then sends them as one change at revision 1, first card first (#874)", async () => {
    const change = vi.fn<DeckWriter["changeDeckList"]>(async () => ({
      ...detail,
      listRevision: 2,
      lines: [],
    }));
    const draft: DeckDetail = {
      ...detail,
      location: { ...detail.location, id: "", name: "", version: 0 },
    };
    const edits = new DeckEdits(
      draft,
      { changeDeckList: change },
      () => {},
      true
    );
    edits.adjust("1", 1n);
    edits.adjust("2", 1n);
    edits.adjust("1", 1n);
    expect(change).not.toHaveBeenCalled();
    expect(edits.quantity("1")).toBe(2n);
    expect(edits.busy).toBe(true);
    edits.adopt(detail.location);
    await vi.waitFor(() => expect(change).toHaveBeenCalledTimes(1));
    expect(change.mock.calls[0][0]).toEqual({
      deckId: "deck",
      listRevision: 1,
      // In the order they were added: the server places the first card first (#880).
      changes: [
        { editionId: "1", quantity: quantity(2) },
        { editionId: "2", quantity: quantity(1) },
      ],
    });
  });
  it("coalesces a burst into one next write and uses the returned revision", async () => {
    const resolves: ((d: DeckDetail) => void)[] = [];
    const change = vi.fn(
      (
        _input: Parameters<DeckWriter["changeDeckList"]>[0],
        _options: Parameters<DeckWriter["changeDeckList"]>[1]
      ) => new Promise<DeckDetail>((resolve) => resolves.push(resolve))
    );
    const writer = {
      changeDeckList: change,
    };
    const edits = new DeckEdits(detail, writer, () => {});
    edits.adjust("1", 1n);
    edits.adjust("1", 1n);
    edits.adjust("1", 1n);
    expect(change).toHaveBeenCalledTimes(1);
    edits.acceptRead({ ...detail, listRevision: 9 });
    expect(edits.detail.listRevision).toBe(1);
    resolves[0]({ ...detail, listRevision: 2 });
    await vi.waitFor(() => expect(change).toHaveBeenCalledTimes(2));
    expect(change.mock.calls[1]).toBeDefined();
    expect(change).toHaveBeenLastCalledWith(
      {
        deckId: "deck",
        listRevision: 2,
        changes: [{ editionId: "1", quantity: quantity(3) }],
      },
      expect.anything()
    );
    resolves[1]({ ...detail, listRevision: 3 });
    await vi.waitFor(() => expect(edits.busy).toBe(false));
    edits.acceptRead({ ...detail, listRevision: 4 });
    expect(edits.detail.listRevision).toBe(4);
    edits.dispose();
  });
  it("keeps the same payload/key after failure and ignores a late completion after unmount", async () => {
    let resolve!: (d: DeckDetail) => void;
    const change = vi
      .fn()
      .mockRejectedValueOnce(new Error("offline"))
      .mockImplementation(
        () =>
          new Promise<DeckDetail>((r) => {
            resolve = r;
          })
      );
    const changed = vi.fn();
    const edits = new DeckEdits(detail, { changeDeckList: change }, changed);
    edits.adjust("1", 1n);
    await vi.waitFor(() =>
      expect(edits.error).toBe(
        "Your last Deck List change may not have been saved. Try again to check safely."
      )
    );
    edits.retry();
    expect(change.mock.calls[1]).toEqual(change.mock.calls[0]);
    edits.dispose();
    changed.mockClear();
    resolve({ ...detail, listRevision: 2 });
    await Promise.resolve();
    expect(changed).not.toHaveBeenCalled();
    expect(edits.detail.listRevision).toBe(1);
  });
});

it("retains unambiguous stale intent at the new revision and drops intent when quantities changed", async () => {
  const initial = (await deckFixture("a").deck("deck-1", signal))!;
  for (const concurrent of [false, true]) {
    const fresh = structuredClone(initial);
    fresh.listRevision = 2;
    if (concurrent) fresh.lines[0].quantity = quantity(3);
    const change = vi
      .fn<DeckWriter["changeDeckList"]>()
      .mockRejectedValueOnce(new DeckError("STALE_DECK_LIST"))
      .mockResolvedValue({ ...fresh, listRevision: 3 });
    const edits = new DeckEdits(initial, { changeDeckList: change }, () => {});
    edits.reload = async () => fresh;
    edits.adjust(initial.lines[0].edition.id, 1n);
    await vi.waitFor(() =>
      expect(edits.error).toContain("This Deck changed, so")
    );
    expect(edits.detail.listRevision).toBe(2);
    expect(edits.busy).toBe(!concurrent);
    expect(edits.canRetry).toBe(!concurrent);
    expect(edits.error).toBe(
      concurrent
        ? "This Deck changed, so your last change wasn't saved. Review the refreshed Deck List."
        : "This Deck changed, so your last change wasn't saved. It's up to date now: try again."
    );
    if (!concurrent) {
      edits.retry();
      await vi.waitFor(() => expect(change).toHaveBeenCalledTimes(2));
      expect(change.mock.calls[1][0].listRevision).toBe(2);
    }
    edits.dispose();
  }
});

it("does not say a Deck changed somewhere else when the collector's own Holding arrival moved its Deck List", async () => {
  const api = deckFixture("a"),
    writer = collectionFixtureWriter("a");
  const initial = (await api.deck("deck-2", signal))!;
  const edits = new DeckEdits(initial, api, () => {});
  edits.reload = async () => (await api.deck("deck-2", signal))!;
  // The collector adds a card to the Deck: the arrival extends the Deck List and advances its revision.
  await writer.add(
    { locationId: "deck-2", items: [{ editionId: "1", quantity: ONE }] },
    options()
  );
  expect((await api.deck("deck-2", signal))?.listRevision).toBe(2);
  edits.adjust("1", 1n);
  await vi.waitFor(() => expect(edits.error).toContain("This Deck changed"));
  expect(edits.error).toBe(
    "This Deck changed, so your last change wasn't saved. Review the refreshed Deck List."
  );
  expect(edits.error).not.toContain("else");
  edits.dispose();
});
describe("Holdings arriving in Decks cover their Deck Lists", () => {
  const item = (
    store: ReturnType<typeof collectionFixtureStore>,
    sourceId: string,
    editionId: string
  ) => ({
    sourceId,
    editionId,
    quantity: ONE,
    expectedVersion: store.rows.find(
      (row) => row.locationId === sourceId && row.edition.id === editionId
    )!.version,
  });
  it("covers new and extended lines, including mixed upsert phases, without replaying arrivals", async () => {
    const api = deckFixture("a"),
      other = deckFixture("b");
    const writer = collectionFixtureWriter("a"),
      store = collectionFixtureStore("a");
    const otherBefore = await other.deck("deck-2", signal);
    await writer.add(
      { locationId: "deck-2", items: [{ editionId: "1", quantity: ONE }] },
      options()
    );
    expect((await api.deck("deck-2", signal))?.listRevision).toBe(2);
    const input = {
      items: [item(store, "1", "1"), item(store, "4", "2")],
      destinationId: "deck-2",
    };
    const key = options();
    const result = await writer.move(input, key);
    const deck = (await api.deck("deck-2", signal))!;
    expect(deck.listRevision).toBe(4); // One growing update phase, one growing insert phase.
    expect(
      deck.lines.map((line) => [line.edition.id, line.quantity, line.inDeck])
    ).toEqual([
      ["1", "2", "2"],
      ["2", "1", "1"],
    ]);
    expect(await writer.move(input, key)).toEqual(result);
    expect(await api.deck("deck-2", signal)).toEqual(deck);
    expect(await other.deck("deck-2", signal)).toEqual(otherBefore);
  });
  it("fills a covered line without changing its revision and preserves surplus cuts", async () => {
    const api = deckFixture("a"),
      writer = collectionFixtureWriter("a"),
      store = collectionFixtureStore("a");
    await api.changeDeckList(
      {
        deckId: "deck-1",
        listRevision: 1,
        changes: [{ editionId: "1", quantity: quantity(4) }],
      },
      options()
    );
    await writer.move(
      { items: [item(store, "1", "1")], destinationId: "deck-1" },
      options()
    );
    let deck = (await api.deck("deck-1", signal))!;
    expect(deck.listRevision).toBe(2);
    expect(deck.lines.find((line) => line.edition.id === "1")).toMatchObject({
      quantity: quantity(4),
      inDeck: quantity(3),
    });
    await api.changeDeckList(
      {
        deckId: "deck-1",
        listRevision: 2,
        changes: [{ editionId: "1", quantity: quantity(1) }],
      },
      options()
    );
    await writer.move(
      { items: [item(store, "1", "1")], destinationId: "deck-1" },
      options()
    );
    deck = (await api.deck("deck-1", signal))!;
    expect(deck.listRevision).toBe(4);
    expect(deck.lines.find((line) => line.edition.id === "1")).toMatchObject({
      quantity: quantity(2),
      inDeck: quantity(2),
    });
    expect(
      store.rows.find(
        (row) => row.locationId === "deck-1" && row.edition.id === "1"
      )?.quantity
    ).toBe(4);
  });
  it("allows an owned retained Edition to arrive even though explicit new-line creation is unavailable", async () => {
    const api = deckFixture("a"),
      writer = collectionFixtureWriter("a"),
      store = collectionFixtureStore("a");
    await expect(
      api.changeDeckList(
        {
          deckId: "deck-2",
          listRevision: 1,
          changes: [{ editionId: "retained", quantity: quantity(1) }],
        },
        options()
      )
    ).rejects.toMatchObject({ code: "EDITION_UNAVAILABLE" });
    await writer.move(
      { items: [item(store, "4", "retained")], destinationId: "deck-2" },
      options()
    );
    const deck = (await api.deck("deck-2", signal))!;
    expect(deck.listRevision).toBe(2);
    expect(deck.lines[0]).toMatchObject({
      edition: { id: "retained" },
      quantity: quantity(1),
      inDeck: quantity(1),
      notOwned: quantity(0),
    });
  });
  it("does not shrink on removal and covers ordinary Inventory Undo returns", async () => {
    const api = deckFixture("a"),
      writer = collectionFixtureWriter("a"),
      store = collectionFixtureStore("a");
    await writer.add(
      { locationId: "deck-2", items: [{ editionId: "1", quantity: ONE }] },
      options()
    );
    const removed = await writer.remove(
      { items: [item(store, "deck-2", "1")] },
      options()
    );
    expect((await api.deck("deck-2", signal))?.listRevision).toBe(2);
    await api.changeDeckList(
      {
        deckId: "deck-2",
        listRevision: 2,
        changes: [{ editionId: "1", quantity: quantity(0) }],
      },
      options()
    );
    await writer.undo(removed.undo!.id, options());
    const deck = (await api.deck("deck-2", signal))!;
    expect(deck.listRevision).toBe(4);
    expect(deck.lines[0]).toMatchObject({
      quantity: quantity(1),
      inDeck: quantity(1),
    });
  });
});

it("releases a definitive retained re-add refusal, accepts ownership reads and starts new edits with new keys", async () => {
  const api = deckFixture("a");
  const initial = (await api.deck("deck-1", signal))!;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const change = vi.fn<DeckWriter["changeDeckList"]>();
  change
    .mockImplementationOnce(async (input, opts) => {
      await gate;
      return api.changeDeckList(input, opts);
    })
    .mockImplementation(api.changeDeckList);
  const edits = new DeckEdits(initial, { changeDeckList: change }, () => {});
  edits.reload = (s) => api.deck("deck-1", s);
  edits.adjust("retained", -1n);
  edits.adjust("retained", 1n);
  release();
  await vi.waitFor(() => expect(edits.error).toContain("can't be added"));
  await vi.waitFor(() => expect(edits.busy).toBe(false));
  expect(edits.canRetry).toBe(false);
  expect(edits.detail.lines.some((l) => l.edition.id === "retained")).toBe(
    false
  );
  edits.retry();
  expect(change).toHaveBeenCalledTimes(2);
  await collectionFixtureWriter("a").add(
    { locationId: "deck-1", items: [{ editionId: "1", quantity: ONE }] },
    options()
  );
  edits.acceptRead((await api.deck("deck-1", signal))!);
  expect(edits.detail.lines.find((l) => l.edition.id === "1")?.inDeck).toBe(
    quantity(3)
  );
  edits.adjust("1", 1n);
  await vi.waitFor(() => expect(change).toHaveBeenCalledTimes(3));
  await vi.waitFor(() => expect(edits.busy).toBe(false));
  expect(edits.error).toBe("");
  expect(edits.quantity("1")).toBe(4n);
  expect(
    new Set(change.mock.calls.map((call) => call[1].idempotencyKey)).size
  ).toBe(3);
  edits.dispose();
});

for (const mixed of [false, true]) {
  it(`preserves unrelated ${mixed ? "batched" : "later queued"} edits across a retained re-add refusal`, async () => {
    const api = deckFixture("a");
    const initial = (await api.deck("deck-1", signal))!;
    const releases: (() => void)[] = [];
    const change = vi.fn<DeckWriter["changeDeckList"]>(async (input, opts) => {
      await new Promise<void>((resolve) => releases.push(resolve));
      return api.changeDeckList(input, opts);
    });
    const edits = new DeckEdits(initial, { changeDeckList: change }, () => {});
    edits.reload = (s) => api.deck("deck-1", s);
    edits.adjust("retained", -1n);
    edits.adjust("retained", 1n);
    if (mixed) edits.adjust("1", 1n);
    releases[0]();
    await vi.waitFor(() => expect(change).toHaveBeenCalledTimes(2));
    if (!mixed) edits.adjust("1", 1n);
    releases[1]();
    await vi.waitFor(() => expect(change).toHaveBeenCalledTimes(3));
    expect(edits.error).toBe(
      "That card can't be added any more. Your other changes are still being saved."
    );
    expect(edits.canRetry).toBe(false);
    expect(change.mock.calls[2][0]).toEqual({
      deckId: "deck-1",
      listRevision: 2,
      changes: [{ editionId: "1", quantity: quantity(3) }],
    });
    expect(change.mock.calls[1][0].changes).toHaveLength(mixed ? 2 : 1);
    releases[2]();
    await vi.waitFor(() => expect(edits.busy).toBe(false));
    const final = (await api.deck("deck-1", signal))!;
    expect(final.listRevision).toBe(3);
    expect(final.lines.find((l) => l.edition.id === "1")?.quantity).toBe(
      quantity(3)
    );
    expect(final.lines.some((l) => l.edition.id === "retained")).toBe(false);
    expect(
      new Set(change.mock.calls.map((call) => call[1].idempotencyKey)).size
    ).toBe(3);
    expect(edits.error).toContain("Your other changes were saved");
    edits.dispose();
  });
}
it("keeps a new-line total changed after dispatch and retries kept edits only after a failed reload recovers", async () => {
  const api = deckFixture("a");
  const initial = (await api.deck("deck-2", signal))!;
  let release!: () => void;
  const change = vi
    .fn<DeckWriter["changeDeckList"]>()
    .mockImplementationOnce(async () => {
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      throw new DeckError("EDITION_UNAVAILABLE");
    })
    .mockImplementation(api.changeDeckList);
  const edits = new DeckEdits(initial, { changeDeckList: change }, () => {});
  edits.reload = vi
    .fn()
    .mockRejectedValueOnce(new Error("Read failed"))
    .mockImplementation((s) => api.deck("deck-2", s));
  edits.adjust("retained", 1n);
  edits.adjust("retained", -1n); // A zero queued after dispatch must survive.
  edits.adjust("1", 1n);
  release();
  await vi.waitFor(() => expect(edits.canRetry).toBe(true));
  expect(change).toHaveBeenCalledTimes(1);
  expect(edits.quantity("retained")).toBe(0n);
  edits.retry();
  await vi.waitFor(() => expect(edits.busy).toBe(false));
  // The sole refused-candidate line is certainly unavailable: its pending
  // total, even a zero queued after dispatch, is dropped with it.
  expect(change.mock.calls[1][0].changes).toEqual([
    { editionId: "1", quantity: quantity(1) },
  ]);
  expect(change.mock.calls[1][1].idempotencyKey).not.toBe(
    change.mock.calls[0][1].idempotencyKey
  );
  expect(edits.reload).toHaveBeenCalledTimes(2);
  expect((await api.deck("deck-2", signal))?.lines[0]).toMatchObject({
    edition: { id: "1" },
    quantity: quantity(1),
  });
  edits.dispose();
});
it("applies rename Locations immediately while busy and rejects older Location and list reads", async () => {
  const initial = (await deckFixture("a").deck("deck-1", signal))!;
  let resolve!: (d: DeckDetail) => void;
  const edits = new DeckEdits(
    initial,
    {
      changeDeckList: () =>
        new Promise<DeckDetail>((r) => {
          resolve = r;
        }),
    },
    () => {}
  );
  edits.adjust("1", 1n);
  edits.acceptLocation({
    ...initial.location,
    name: "First rename",
    version: 2,
  });
  edits.acceptRead({
    ...initial,
    location: { ...initial.location, name: "Second rename", version: 3 },
  });
  expect(edits.detail.location).toMatchObject({
    name: "Second rename",
    version: 3,
  });
  expect(edits.quantity("1")).toBe(3n);
  edits.acceptLocation({ ...initial.location, name: "Old rename", version: 2 });
  const saved = {
    ...initial,
    listRevision: 2,
    lines: initial.lines.map((l) =>
      l.edition.id === "1" ? { ...l, quantity: quantity(3) } : l
    ),
  };
  resolve(saved);
  await vi.waitFor(() => expect(edits.busy).toBe(false));
  edits.acceptRead(initial);
  expect(edits.detail.location).toMatchObject({
    name: "Second rename",
    version: 3,
  });
  expect(edits.quantity("1")).toBe(3n);
  expect(edits.detail.listRevision).toBe(2);
  edits.dispose();
});

it("isolates ambiguous additions so an available new Edition survives repeated batch refusals", async () => {
  const api = deckFixture("a");
  const initial = (await api.deck("deck-1", signal))!;
  let release!: () => void;
  const change = vi
    .fn<DeckWriter["changeDeckList"]>()
    .mockImplementationOnce(async (input, opts) => {
      await new Promise<void>((r) => {
        release = r;
      });
      return api.changeDeckList(input, opts);
    })
    .mockImplementation(api.changeDeckList);
  const edits = new DeckEdits(initial, { changeDeckList: change }, () => {});
  edits.reload = (s) => api.deck("deck-1", s);
  edits.adjust("retained", -1n);
  edits.adjust("retained", 1n);
  edits.adjust("4", 1n);
  edits.adjust("1", 1n);
  release();
  await vi.waitFor(() => expect(edits.busy).toBe(false));
  const final = (await api.deck("deck-1", signal))!;
  expect(final.lines.find((l) => l.edition.id === "4")?.quantity).toBe(
    quantity(1)
  );
  expect(final.lines.find((l) => l.edition.id === "1")?.quantity).toBe(
    quantity(3)
  );
  expect(final.lines.some((l) => l.edition.id === "retained")).toBe(false);
  expect(
    change.mock.calls.slice(2).map((c) => c[0].changes.map((x) => x.editionId))
  ).toEqual([["1"], ["retained"], ["4"]]);
  expect(new Set(change.mock.calls.map((c) => c[1].idempotencyKey)).size).toBe(
    change.mock.calls.length
  );
  edits.dispose();
});
for (const failed of [false, true])
  it(`reviews per-Edition conflicts during ${failed ? "Retry" : "automatic refusal reload"}`, async () => {
    const { changeFixtureDeckLine } = await import("./local/deckTestHooks");
    const api = deckFixture("a");
    const initial = (await api.deck("deck-1", signal))!;
    let release!: () => void;
    const change = vi
      .fn<DeckWriter["changeDeckList"]>()
      .mockImplementationOnce(async () => {
        await new Promise<void>((r) => {
          release = r;
        });
        throw new DeckError("EDITION_UNAVAILABLE");
      })
      .mockImplementation(api.changeDeckList);
    const edits = new DeckEdits(initial, { changeDeckList: change }, () => {});
    let reads = 0;
    edits.reload = async (s) => {
      reads++;
      if (failed && reads === 1) throw Error("offline");
      queueDeckFixtureReadEdit("a", () =>
        changeFixtureDeckLine("a", "deck-1", "1", 7)
      );
      return api.deck("deck-1", s);
    };
    edits.adjust("missing", 1n);
    edits.adjust("1", 1n);
    edits.adjust("2", 1n);
    release();
    if (failed) {
      await vi.waitFor(() => expect(edits.canRetry).toBe(true));
      edits.retry();
    }
    await vi.waitFor(() =>
      expect(edits.error).toContain("Review the Deck List")
    );
    expect(edits.error).toBe(
      "That card can't be added any more, and this Deck changed, so some changes weren’t saved. Review the Deck List."
    );
    expect(change).toHaveBeenCalledTimes(1);
    expect(edits.canRetry).toBe(true);
    edits.retry();
    await vi.waitFor(() => expect(edits.busy).toBe(false));
    const final = (await api.deck("deck-1", signal))!;
    expect(final.lines.find((l) => l.edition.id === "1")?.quantity).toBe(
      quantity(7)
    );
    expect(final.lines.find((l) => l.edition.id === "2")?.quantity).toBe(
      quantity(5)
    );
    expect(change.mock.calls[1][0].changes).toEqual([
      { editionId: "2", quantity: quantity(5) },
    ]);
    edits.dispose();
  });

function gatedWriter(api: ReturnType<typeof deckFixture>, gated: number) {
  const releases: (() => void)[] = [];
  let n = 0;
  const change = vi.fn<DeckWriter["changeDeckList"]>(async (input, opts) => {
    if (n++ < gated)
      await new Promise<void>((resolve) => releases.push(resolve));
    return api.changeDeckList(input, opts);
  });
  return { change, releases };
}
const editionsOf = (change: ReturnType<typeof gatedWriter>["change"]) =>
  change.mock.calls.map((c) => c[0].changes.map((x) => x.editionId));
for (const reclick of ["again", "to zero"])
  it(`keeps an available Edition when the refused line is changed ${reclick} while their batch is in flight`, async () => {
    const api = deckFixture("a");
    const initial = (await api.deck("deck-1", signal))!;
    const { change, releases } = gatedWriter(api, 2);
    const edits = new DeckEdits(initial, { changeDeckList: change }, () => {});
    edits.reload = (s) => api.deck("deck-1", s);
    edits.adjust("retained", -1n);
    edits.adjust("retained", 1n);
    edits.adjust("4", 1n);
    releases[0]();
    await vi.waitFor(() => expect(change).toHaveBeenCalledTimes(2));
    expect(change.mock.calls[1][0].changes).toEqual([
      { editionId: "retained", quantity: quantity(1) },
      { editionId: "4", quantity: quantity(1) },
    ]);
    edits.adjust("retained", reclick === "again" ? 1n : -1n);
    releases[1]();
    await vi.waitFor(() => expect(edits.busy).toBe(false));
    const final = (await api.deck("deck-1", signal))!;
    expect(final.lines.find((l) => l.edition.id === "4")?.quantity).toBe(
      quantity(1)
    );
    expect(final.lines.some((l) => l.edition.id === "retained")).toBe(false);
    expect(edits.quantity("retained")).toBe(0n);
    expect(editionsOf(change).slice(2)).toEqual(
      reclick === "again" ? [["retained"], ["4"]] : [["4"]]
    );
    expect(
      new Set(change.mock.calls.map((c) => c[1].idempotencyKey)).size
    ).toBe(change.mock.calls.length);
    edits.dispose();
  });
it("flushes ordinary totals first, then isolates and drops each of two refused additions", async () => {
  const api = deckFixture("a");
  const initial = (await api.deck("deck-1", signal))!;
  const { change, releases } = gatedWriter(api, 2);
  const edits = new DeckEdits(initial, { changeDeckList: change }, () => {});
  edits.reload = (s) => api.deck("deck-1", s);
  edits.adjust("1", 1n);
  edits.adjust("missing", 1n);
  edits.adjust("gone", 1n);
  edits.adjust("4", 1n);
  edits.adjust("2", 1n);
  releases[0]();
  await vi.waitFor(() => expect(change).toHaveBeenCalledTimes(2));
  releases[1]();
  await vi.waitFor(() => expect(edits.busy).toBe(false), { timeout: 8000 });
  expect(editionsOf(change)).toEqual([
    ["1"],
    ["missing", "gone", "4", "2"],
    ["2"],
    ["missing"],
    ["gone"],
    ["4"],
  ]);
  const final = (await api.deck("deck-1", signal))!;
  expect(final.lines.find((l) => l.edition.id === "4")?.quantity).toBe(
    quantity(1)
  );
  expect(final.lines.find((l) => l.edition.id === "2")?.quantity).toBe(
    quantity(5)
  );
  expect(
    final.lines.some((l) => ["missing", "gone"].includes(l.edition.id))
  ).toBe(false);
  expect(edits.quantity("missing")).toBe(0n);
  expect(edits.quantity("gone")).toBe(0n);
  edits.dispose();
});
it("forgets isolated additions when a stale Deck List clears the pending edits", async () => {
  const { changeFixtureDeckLine } = await import("./local/deckTestHooks");
  const api = deckFixture("a");
  const initial = (await api.deck("deck-1", signal))!;
  const releases: (() => void)[] = [];
  let n = 0;
  const change = vi.fn<DeckWriter["changeDeckList"]>(async (input, opts) => {
    const call = n++;
    if (call === 0 || call === 3)
      await new Promise<void>((resolve) => releases.push(resolve));
    if (call === 1) throw new DeckError("EDITION_UNAVAILABLE");
    if (call === 2) {
      changeFixtureDeckLine("a", "deck-1", "2", 9);
      throw new DeckError("STALE_DECK_LIST");
    }
    return api.changeDeckList(input, opts);
  });
  const edits = new DeckEdits(initial, { changeDeckList: change }, () => {});
  edits.reload = (s) => api.deck("deck-1", s);
  edits.adjust("1", 1n);
  edits.adjust("missing", 1n);
  edits.adjust("gone", 1n);
  edits.adjust("2", 1n);
  releases[0]();
  await vi.waitFor(() => expect(edits.busy).toBe(false), { timeout: 8000 });
  expect(editionsOf(change)).toEqual([["1"], ["missing", "gone", "2"], ["2"]]);
  expect(edits.error).toContain("Review the refreshed Deck List");
  edits.adjust("2", 1n);
  await vi.waitFor(() => expect(change).toHaveBeenCalledTimes(4));
  edits.adjust("missing", 1n);
  edits.adjust("1", 1n);
  releases[1]();
  await vi.waitFor(() => expect(edits.busy).toBe(false));
  // A leftover isolation mark would have sent "1" without "missing".
  expect(change.mock.calls[4][0].changes.map((c) => c.editionId)).toEqual([
    "missing",
    "1",
  ]);
  edits.dispose();
});
it("keeps the Deck's Location when a Deck List change answers without one, as the Riftbound API does", async () => {
  const initial = (await deckFixture("a").deck("deck-1", signal))!;
  const {
    location: _location,
    ownerRevision: _revision,
    coverId: _cover,
    ...list
  } = initial;
  const id = initial.lines[0].edition.id;
  let resolve!: (answer: typeof list) => void;
  const change = vi.fn(
    () =>
      new Promise<typeof list>((r) => {
        resolve = r;
      })
  );
  const edits = new DeckEdits(initial, { changeDeckList: change }, () => {});
  edits.adjust(id, 1n);
  const renamed = {
    ...initial.location,
    name: "Renamed meanwhile",
    version: initial.location.version + 1,
  };
  edits.acceptLocation(renamed);
  resolve({
    listRevision: initial.listRevision + 1,
    lines: initial.lines.map((line) =>
      line.edition.id === id
        ? { ...line, quantity: add(line.quantity, ONE) }
        : line
    ),
  });
  await vi.waitFor(() => expect(edits.busy).toBe(false));
  expect(edits.detail.location).toEqual(renamed);
  expect(edits.detail.listRevision).toBe(initial.listRevision + 1);
  expect(edits.quantity(id)).toBe(BigInt(initial.lines[0].quantity) + 1n);
  edits.adjust(id, 1n);
  expect(change).toHaveBeenLastCalledWith(
    expect.objectContaining({
      deckId: initial.location.id,
      listRevision: initial.listRevision + 1,
    }),
    expect.anything()
  );
  edits.dispose();
});
describe("a Deck's cover", () => {
  /** First Light, whose lines are Editions 1, 2, 3 and "retained", with `coverId` picked. Its writer answers each
   * change when told to, with the Deck List and no cover, as the Riftbound API does. */
  async function open(coverId: string | null) {
    const initial = {
      ...(await deckFixture("a").deck("deck-1", signal))!,
      coverId,
    };
    const answers: {
      answer: (state: DeckListState) => void;
      refuse: (error: Error) => void;
    }[] = [];
    const change = vi.fn<DeckWriter["changeDeckList"]>(
      () =>
        new Promise((answer, refuse) => {
          answers.push({ answer, refuse });
        })
    );
    const edits = new DeckEdits(initial, { changeDeckList: change }, () => {});
    /** The Deck List at `listRevision`, without the lines `gone`. */
    const list = (listRevision: number, ...gone: string[]) => ({
      listRevision,
      lines: initial.lines.filter((l) => !gone.includes(l.edition.id)),
    });
    return { initial, edits, change, answers, list };
  }
  const settled = (edits: DeckEdits) =>
    vi.waitFor(() => expect(edits.busy).toBe(false));

  it("stays while its line is listed, and clears for good when the line leaves", async () => {
    const { edits, answers, list } = await open("3");
    edits.adjust("1", 1n);
    answers[0].answer(list(2));
    await settled(edits);
    expect(edits.detail.coverId).toBe("3");
    edits.adjust("3", -2n);
    answers[1].answer(list(3, "3"));
    await settled(edits);
    expect(edits.detail.coverId).toBeNull();
    // Undo lists the card again; the server doesn't bring its pick back.
    edits.undo();
    answers[2].answer(list(4));
    await settled(edits);
    expect(edits.detail.lines.some((l) => l.edition.id === "3")).toBe(true);
    expect(edits.detail.coverId).toBeNull();
  });

  it("a Replace keeps the pick when its card is on the new list, and clears it otherwise", async () => {
    for (const [picked, kept] of [
      ["1", "1"],
      ["3", null],
    ] as const) {
      const { initial, edits, list } = await open(picked);
      edits.replaced(
        {
          deckId: "deck-1",
          listRevision: 1,
          changes: [{ editionId: "3", quantity: quantity(0) }],
        },
        initial.lines.map((l) => ({
          editionId: l.edition.id,
          quantity: l.quantity,
        })),
        list(2, "3"),
        "First Light"
      );
      expect(edits.detail.coverId).toBe(kept);
    }
  });

  it("is accepted while edits are on their way, and leaves them, the queued ones and the revision alone", async () => {
    const { edits, change, answers, list } = await open(null);
    edits.adjust("1", 1n);
    edits.adjust("2", 1n);
    edits.move("3", "before", "1");
    edits.acceptCover("2");
    expect(edits.detail).toMatchObject({ coverId: "2", listRevision: 1 });
    expect([edits.quantity("1"), edits.quantity("2")]).toEqual([3n, 5n]);
    expect(edits.lines[0].edition.id).toBe("3");
    answers[0].answer(list(2));
    await vi.waitFor(() => expect(change).toHaveBeenCalledTimes(2));
    expect(change.mock.calls[1][0]).toMatchObject({
      listRevision: 2,
      changes: [{ editionId: "2", quantity: quantity(5) }],
      moves: [{ edition_id: "3", side: "before", anchor_edition_id: "1" }],
    });
    expect(edits.detail.coverId).toBe("2");
    edits.dispose();
  });

  it("leaves a pending Undo as it was", async () => {
    const { edits, change, answers, list } = await open(null);
    edits.adjust("1", 1n);
    answers[0].answer(list(2));
    await settled(edits);
    const feedback = edits.feedback;
    edits.acceptCover("2");
    expect(edits.feedback).toBe(feedback);
    edits.undo();
    expect(change.mock.calls[1][0]).toMatchObject({
      listRevision: 2,
      changes: [{ editionId: "1", quantity: quantity(2) }],
    });
    edits.dispose();
  });

  it("saved for a line that has left since is no pick, as the server cleared it with the line", async () => {
    const { edits, answers, list } = await open("1");
    edits.adjust("3", -2n);
    answers[0].answer(list(2, "3"));
    await settled(edits);
    edits.acceptCover("3");
    expect(edits.detail.coverId).toBeNull();
  });

  it("changed elsewhere is taken from a read, even while an edit is on its way", async () => {
    const { initial, edits, answers, list } = await open("1");
    edits.acceptRead({ ...initial, coverId: "2" });
    expect(edits.detail.coverId).toBe("2");
    edits.adjust("1", 1n);
    edits.acceptRead({ ...initial, coverId: "3", listRevision: 9, lines: [] });
    expect(edits.detail).toMatchObject({ coverId: "3", listRevision: 1 });
    expect(edits.quantity("1")).toBe(3n);
    answers[0].answer(list(2));
    await settled(edits);
    expect(edits.detail.coverId).toBe("3");
    // A read from before that change is late in every way.
    edits.acceptRead(initial);
    expect(edits.detail.coverId).toBe("3");
  });

  it("saved while the Deck is read again for a stale change outlives that read", async () => {
    const { initial, edits, answers } = await open("1");
    let read!: (deck: DeckDetail) => void;
    edits.reload = () => new Promise((resolve) => (read = resolve));
    edits.adjust("1", 1n);
    answers[0].refuse(new DeckError("STALE_DECK_LIST"));
    await vi.waitFor(() => expect(read).toBeDefined());
    edits.acceptCover("2");
    read({ ...initial, listRevision: 5 });
    await vi.waitFor(() => expect(edits.detail.listRevision).toBe(5));
    expect(edits.detail.coverId).toBe("2");
    edits.dispose();
  });

  it("saved while the page's own Deck read is on its way outlives that read", async () => {
    const { initial, edits } = await open("1");
    let read!: (deck: DeckDetail) => void;
    const reading = edits.withCover(new Promise((resolve) => (read = resolve)));
    edits.acceptCover("2");
    read({ ...initial, listRevision: 5 });
    edits.acceptRead((await reading)!);
    expect(edits.detail).toMatchObject({ coverId: "2", listRevision: 5 });
  });

  it("command that finds the Deck deleted ends its edits", async () => {
    const { edits, change } = await open(null);
    edits.missing();
    expect(edits.gone).toBe(true);
    expect(edits.error).toContain("This Deck isn't available any more");
    edits.adjust("1", 1n);
    expect(change).not.toHaveBeenCalled();
  });
});
describe("a fixture Deck's cover", () => {
  it("is the pick, checked as the API checks it, else the Legend, else the line with the most copies", async () => {
    const api = deckFixture("a");
    const cover = async () =>
      (await api.decks(signal)).decks.map((deck) => deck.cover?.name ?? null);
    // Edition 2 has the most copies; New ideas is empty.
    expect(await cover()).toEqual(["Ember Scout", null]);
    const pick = (editionId: string | null, expectedEditionId: string | null) =>
      api.setDeckCover(
        { deckId: "deck-1", editionId, expectedEditionId },
        options()
      );
    expect(await pick("3", null)).toEqual({ coverId: "3" });
    expect(await cover()).toEqual(["Quiet Resolve", null]);
    expect((await api.deck("deck-1", signal))?.coverId).toBe("3");
    await expect(pick("1", null)).rejects.toMatchObject({
      code: "STALE_DECK_COVER",
    });
    await expect(pick("4", "3")).rejects.toMatchObject({
      code: "COVER_NOT_ON_DECK_LIST",
    });
    await api.changeDeckList(
      {
        deckId: "deck-1",
        listRevision: 1,
        changes: [{ editionId: "3", quantity: quantity(0) }],
      },
      options()
    );
    expect((await api.deck("deck-1", signal))?.coverId).toBeNull();
    expect(await cover()).toEqual(["Ember Scout", null]);

    const { lines } = deckListHeaders(collectionFixtureStore("a")).get(
      "deck-1"
    )!;
    const legend = (name: string, id: string) => ({
      edition: { ...lines[0].edition, id, name, types: ["Legend"] },
      quantity: ONE,
    });
    lines.push(legend("Zed", "z"));
    expect(await cover()).toEqual(["Zed", null]);
    lines.push(legend("Yara", "y"));
    expect(await cover()).toEqual(["Yara", null]);
    expect(await pick("2", null)).toEqual({ coverId: "2" });
    expect(await cover()).toEqual(["Ember Scout", null]);
  });
});
describe("a Deck deleted elsewhere", () => {
  const gone =
    "This Deck isn't available any more, so your last changes weren't saved.";
  it("stops a Deck List change for good instead of offering a Retry that is refused again", async () => {
    const initial = (await deckFixture("a").deck("deck-1", signal))!;
    const change = vi
      .fn<DeckWriter["changeDeckList"]>()
      .mockRejectedValue(new DeckError("DECK_NOT_FOUND"));
    const edits = new DeckEdits(initial, { changeDeckList: change }, () => {});
    edits.adjust(initial.lines[0].edition.id, 1n);
    await vi.waitFor(() => expect(edits.error).toBe(gone));
    expect(edits.canRetry).toBe(false);
    expect(edits.busy).toBe(false);
    expect(edits.quantity(initial.lines[0].edition.id)).toBe(
      BigInt(initial.lines[0].quantity)
    );
    expect(change).toHaveBeenCalledTimes(1);
    edits.dispose();
  });
  it("ignores edits once the Deck is gone, so no Retry comes back", async () => {
    const initial = (await deckFixture("a").deck("deck-1", signal))!;
    const id = initial.lines[0].edition.id;
    const change = vi
      .fn<DeckWriter["changeDeckList"]>()
      .mockRejectedValue(new DeckError("DECK_NOT_FOUND"));
    const reload = vi.fn(async () => initial);
    const edits = new DeckEdits(initial, { changeDeckList: change }, () => {});
    edits.reload = reload;
    edits.adjust(id, 1n);
    await vi.waitFor(() => expect(edits.error).toBe(gone));
    edits.adjust(id, 1n);
    expect(edits.quantity(id)).toBe(BigInt(initial.lines[0].quantity));
    expect(edits.canRetry).toBe(false);
    edits.retry();
    await Promise.resolve();
    expect(edits.busy).toBe(false);
    expect(edits.error).toBe(gone);
    expect(change).toHaveBeenCalledTimes(1);
    expect(reload).not.toHaveBeenCalled();
    edits.dispose();
  });
  it("says so when the reread after a refused card finds no Deck, and ignores later edits", async () => {
    const initial = (await deckFixture("a").deck("deck-1", signal))!;
    const added = "not-on-the-list";
    expect(initial.lines.some((l) => l.edition.id === added)).toBe(false);
    const change = vi
      .fn<DeckWriter["changeDeckList"]>()
      .mockRejectedValue(new DeckError("EDITION_UNAVAILABLE"));
    const edits = new DeckEdits(initial, { changeDeckList: change }, () => {});
    edits.reload = async () => null;
    edits.adjust(added, 1n);
    await vi.waitFor(() => expect(edits.error).toBe(gone));
    await vi.waitFor(() => expect(edits.busy).toBe(false));
    expect(edits.quantity(added)).toBe(0n);
    edits.adjust(initial.lines[0].edition.id, 1n);
    expect(edits.quantity(initial.lines[0].edition.id)).toBe(
      BigInt(initial.lines[0].quantity)
    );
    expect(edits.canRetry).toBe(false);
    edits.retry();
    await Promise.resolve();
    expect(change).toHaveBeenCalledTimes(1);
    edits.dispose();
  });
  it("says so when the reread after a stale Deck List finds no Deck", async () => {
    const initial = (await deckFixture("a").deck("deck-1", signal))!;
    const change = vi
      .fn<DeckWriter["changeDeckList"]>()
      .mockRejectedValue(new DeckError("STALE_DECK_LIST"));
    const edits = new DeckEdits(initial, { changeDeckList: change }, () => {});
    edits.reload = async () => null;
    edits.adjust(initial.lines[0].edition.id, 1n);
    await vi.waitFor(() => expect(edits.error).toBe(gone));
    expect(edits.canRetry).toBe(false);
    expect(edits.busy).toBe(false);
    expect(change).toHaveBeenCalledTimes(1);
    edits.dispose();
  });
});
describe("Deck List Undo", () => {
  const idle = (edits: DeckEdits) =>
    vi.waitFor(() => expect(edits.busy).toBe(false));
  async function opened() {
    const api = deckFixture("a");
    const initial = (await api.deck("deck-1", signal))!;
    const line = initial.lines[0];
    const change = vi.fn(api.changeDeckList);
    const edits = new DeckEdits(initial, { changeDeckList: change }, () => {});
    edits.reload = (s) => api.deck("deck-1", s);
    return { api, initial, line, id: line.edition.id, change, edits };
  }
  it("undoes the last saved change at the revision it answered, then offers nothing", async () => {
    const { api, line, id, change, edits } = await opened();
    edits.adjust(id, 1n);
    await idle(edits);
    expect(edits.feedback?.message).toBe(`Added 1 ${line.edition.name}.`);
    const answered = edits.detail.listRevision;
    edits.undo();
    await idle(edits);
    expect(change).toHaveBeenLastCalledWith(
      {
        deckId: "deck-1",
        listRevision: answered,
        changes: [{ editionId: id, quantity: line.quantity }],
      },
      expect.anything()
    );
    expect(edits.quantity(id)).toBe(BigInt(line.quantity));
    expect(
      (await api.deck("deck-1", signal))!.lines.find((l) => l.edition.id === id)
        ?.quantity
    ).toBe(line.quantity);
    expect(edits.feedback).toMatchObject({
      message: `Undone: Added 1 ${line.edition.name}.`,
      undo: null,
    });
    edits.undo();
    await idle(edits);
    expect(change).toHaveBeenCalledTimes(2);
    edits.dispose();
  });
  it("offers one Undo per saved batch, so a burst coalesced behind a save undoes only its own batch", async () => {
    const { line, id, change, edits } = await opened();
    edits.adjust(id, 1n);
    edits.adjust(id, 1n);
    edits.adjust(id, 1n);
    await idle(edits);
    expect(change).toHaveBeenCalledTimes(2);
    expect(edits.quantity(id)).toBe(BigInt(line.quantity) + 3n);
    expect(edits.feedback?.message).toBe(`Added 2 ${line.edition.name}.`);
    edits.undo();
    await idle(edits);
    expect(edits.quantity(id)).toBe(BigInt(line.quantity) + 1n);
    expect(edits.feedback?.undo).toBeNull();
    edits.dispose();
  });
  it("words a batch across several lines and restores every one of them", async () => {
    const { initial, change, edits } = await opened();
    const [a, b] = initial.lines;
    edits.adjust(a.edition.id, 1n);
    edits.adjust(b.edition.id, -1n);
    edits.adjust(a.edition.id, 1n);
    await idle(edits);
    expect(change).toHaveBeenCalledTimes(2);
    expect(edits.feedback?.message).toBe(
      "Deck List changed: added 1 copy, removed 1 copy."
    );
    edits.undo();
    await idle(edits);
    expect(edits.quantity(a.edition.id)).toBe(BigInt(a.quantity) + 1n);
    expect(edits.quantity(b.edition.id)).toBe(BigInt(b.quantity));
    edits.dispose();
  });
  it("refuses an Undo once the Deck List changed elsewhere, and shows the Deck List as it is now", async () => {
    const { api, line, id, edits } = await opened();
    edits.adjust(id, 1n);
    await idle(edits);
    await api.changeDeckList(
      {
        deckId: "deck-1",
        listRevision: edits.detail.listRevision,
        changes: [{ editionId: id, quantity: quantity(9) }],
      },
      options()
    );
    edits.undo();
    await idle(edits);
    expect(edits.feedback).toMatchObject({
      message: "Can't undo: this deck changed.",
      undo: null,
    });
    expect(edits.quantity(id)).toBe(9n);
    expect(line.quantity).not.toBe(quantity(9));
    edits.dispose();
  });
  it("keeps the Undo and its key after a lost answer, so pressing it again applies it once, with exact totals", async () => {
    const big = 9007199254740993n;
    const detail: DeckDetail = {
      ...(await deckFixture("a").deck("deck-1", signal))!,
      listRevision: 5,
    };
    const id = detail.lines[0].edition.id;
    detail.lines = [{ ...detail.lines[0], quantity: quantity(big - 1n) }];
    const change = vi
      .fn<DeckWriter["changeDeckList"]>()
      .mockImplementationOnce(async (input) => ({
        ...detail,
        listRevision: 6,
        lines: [{ ...detail.lines[0], quantity: input.changes[0].quantity }],
      }))
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValue({ ...detail, listRevision: 7 });
    const edits = new DeckEdits(detail, { changeDeckList: change }, () => {});
    edits.adjust(id, 1n);
    await idle(edits);
    expect(change.mock.calls[0][0].changes).toEqual([
      { editionId: id, quantity: quantity(big) },
    ]);
    edits.undo();
    await idle(edits);
    expect(edits.feedback?.message).toBe(
      "Undo may not have finished. Try again to check safely."
    );
    expect(edits.feedback?.undo).not.toBeNull();
    edits.undo();
    await idle(edits);
    expect(change.mock.calls[2]).toEqual(change.mock.calls[1]);
    expect(change.mock.calls[1][0]).toEqual({
      deckId: detail.location.id,
      listRevision: 6,
      changes: [{ editionId: id, quantity: quantity(big - 1n) }],
    });
    expect(edits.quantity(id)).toBe(big - 1n);
    expect(edits.feedback?.undo).toBeNull();
    edits.dispose();
  });
  it("saves steps on a count above 2^53 exactly, says how many, and undoes them exactly", async () => {
    const { api, line, id, change, edits } = await opened();
    const HUGE = 9007199254740993n;
    const saved = async () =>
      (await api.deck("deck-1", signal))!.lines[0].quantity;
    edits.adjust(id, HUGE - BigInt(line.quantity));
    edits.adjust(id, 1n);
    edits.adjust(id, 1n);
    expect(edits.quantity(id)).toBe(HUGE + 2n);
    await idle(edits);
    expect(
      change.mock.calls.map(([input]) => input.changes[0].quantity)
    ).toEqual(["9007199254740993", "9007199254740995"]);
    expect(await saved()).toBe("9007199254740995");
    expect(edits.feedback?.message).toBe(`Added 2 ${line.edition.name}.`);
    edits.undo();
    await idle(edits);
    expect(await saved()).toBe("9007199254740993");
    expect(edits.quantity(id)).toBe(HUGE);
    edits.adjust(id, -HUGE);
    await idle(edits);
    expect(edits.feedback?.message).toBe(
      `Removed 9007199254740993 ${line.edition.name}.`
    );
    edits.dispose();
  });
  it("offers only the latest change's Undo: a new edit or a failed save leaves no earlier one", async () => {
    const { line, id, change, edits } = await opened();
    edits.adjust(id, 1n);
    await idle(edits);
    expect(edits.feedback?.undo).not.toBeNull();
    change.mockRejectedValueOnce(new Error("offline"));
    edits.adjust(id, 1n);
    expect(edits.feedback).toBeNull();
    await vi.waitFor(() => expect(edits.canRetry).toBe(true));
    expect(edits.feedback).toBeNull();
    edits.undo();
    await Promise.resolve();
    expect(change).toHaveBeenCalledTimes(2);
    edits.retry();
    await idle(edits);
    expect(edits.feedback?.undo?.input.changes).toEqual([
      { editionId: id, quantity: add(line.quantity, ONE) },
    ]);
    edits.dispose();
  });
  it("builds a step pressed during an Undo on the totals the Undo restores, as Pokémon does", async () => {
    const { api, line, id, change, edits } = await opened();
    edits.adjust(id, 1n);
    await idle(edits);
    let land!: () => void;
    const landed = new Promise<void>((resolve) => (land = resolve));
    change.mockImplementationOnce(async (input, opts) => {
      await landed;
      return api.changeDeckList(input, opts);
    });
    edits.undo();
    expect(edits.undoBusy).toBe(true);
    edits.adjust(id, 1n);
    expect(edits.quantity(id)).toBe(BigInt(line.quantity) + 1n);
    land();
    await idle(edits);
    expect(edits.quantity(id)).toBe(BigInt(line.quantity) + 1n);
    expect(
      (await api.deck("deck-1", signal))!.lines.find((l) => l.edition.id === id)
        ?.quantity
    ).toBe(add(line.quantity, ONE));
    expect(edits.feedback?.message).toBe(`Added 1 ${line.edition.name}.`);
    edits.dispose();
  });
  it("puts a step pressed during a refused Undo on the Deck List as it now reads", async () => {
    const { api, id, change, edits } = await opened();
    edits.adjust(id, 1n);
    await idle(edits);
    await api.changeDeckList(
      {
        deckId: "deck-1",
        listRevision: edits.detail.listRevision,
        changes: [{ editionId: id, quantity: quantity(9) }],
      },
      options()
    );
    let land!: () => void;
    const landed = new Promise<void>((resolve) => (land = resolve));
    change.mockImplementationOnce(async (input, opts) => {
      await landed;
      return api.changeDeckList(input, opts);
    });
    edits.undo();
    edits.adjust(id, 1n);
    land();
    await idle(edits);
    expect(edits.quantity(id)).toBe(10n);
    expect(
      (await api.deck("deck-1", signal))!.lines.find((l) => l.edition.id === id)
        ?.quantity
    ).toBe(quantity(10));
    expect(edits.error).toBe("");
    edits.dispose();
  });
  it("offers no Undo once the Deck was deleted elsewhere", async () => {
    const { id, change, edits } = await opened();
    edits.adjust(id, 1n);
    await idle(edits);
    change.mockRejectedValueOnce(new DeckError("DECK_NOT_FOUND"));
    edits.undo();
    await idle(edits);
    expect(edits.gone).toBe(true);
    expect(edits.feedback).toBeNull();
    expect(edits.error).toBe(
      "This Deck isn't available any more, so your last changes weren't saved."
    );
    edits.dispose();
  });
});

describe("Deck List order (#880)", () => {
  const idle = (edits: DeckEdits) =>
    vi.waitFor(() => expect(edits.busy).toBe(false));
  const order = (detail: Pick<DeckDetail, "lines">) =>
    detail.lines.map((l) => l.edition.id).filter((id) => id !== "retained");
  async function opened() {
    const api = deckFixture("a");
    const initial = (await api.deck("deck-1", signal))!;
    const change = vi.fn(api.changeDeckList);
    const edits = new DeckEdits(initial, { changeDeckList: change }, () => {});
    edits.reload = (s) => api.deck("deck-1", s);
    return { api, initial, change, edits };
  }
  it("fixture: new lines go to the end in the order sent, then the moves apply in turn; a refused move changes nothing", async () => {
    const api = deckFixture("a");
    const initial = (await api.deck("deck-1", signal))!;
    expect(order(initial)).toEqual(["1", "2", "3"]);
    const added = await api.changeDeckList(
      {
        deckId: "deck-1",
        listRevision: initial.listRevision,
        changes: [
          { editionId: "5", quantity: quantity(1) },
          { editionId: "4", quantity: quantity(1) },
          { editionId: "1", quantity: quantity(3) },
        ],
      },
      options()
    );
    expect(order(added)).toEqual(["1", "2", "3", "5", "4"]);
    await expect(
      api.changeDeckList(
        {
          deckId: "deck-1",
          listRevision: added.listRevision,
          changes: [{ editionId: "2", quantity: quantity(0) }],
          moves: [{ edition_id: "2", side: "before", anchor_edition_id: "3" }],
        },
        options()
      )
    ).rejects.toMatchObject({ code: "LINE_NOT_ON_DECK_LIST" });
    await expect(
      api.changeDeckList(
        {
          deckId: "deck-1",
          listRevision: added.listRevision,
          changes: [],
          moves: [{ edition_id: "3", side: "after", anchor_edition_id: "3" }],
        },
        options()
      )
    ).rejects.toMatchObject({ code: "MOVE_ONTO_ITSELF" });
    const unchanged = (await api.deck("deck-1", signal))!;
    expect(unchanged.listRevision).toBe(added.listRevision);
    expect(order(unchanged)).toEqual(["1", "2", "3", "5", "4"]);
    const moved = await api.changeDeckList(
      {
        deckId: "deck-1",
        listRevision: added.listRevision,
        changes: [],
        moves: [
          { edition_id: "4", side: "before", anchor_edition_id: "1" },
          { edition_id: "1", side: "after", anchor_edition_id: "5" },
        ],
      },
      options()
    );
    expect(order(moved)).toEqual(["4", "2", "3", "5", "1"]);
  });
  it("a move saves on its own, says so, and its Undo puts the line back", async () => {
    const { initial, change, edits } = await opened();
    const third = initial.lines[2].edition;
    edits.move(third.id, "before", "1");
    expect(edits.busy).toBe(true);
    // Shown in its new place at once, before the answer.
    expect(order({ lines: edits.lines })).toEqual(["3", "1", "2"]);
    expect(order(edits.detail)).toEqual(["1", "2", "3"]);
    await idle(edits);
    expect(change.mock.calls[0][0]).toEqual({
      deckId: "deck-1",
      listRevision: initial.listRevision,
      changes: [],
      moves: [{ edition_id: "3", side: "before", anchor_edition_id: "1" }],
    });
    expect(order(edits.detail)).toEqual(["3", "1", "2"]);
    expect(edits.feedback?.message).toBe(`Moved ${third.name}.`);
    // The Deck List said the move as it was made, so the toast doesn't say it again.
    expect(edits.feedback?.quiet).toBe(true);
    edits.undo();
    await idle(edits);
    expect(change.mock.calls[1][0]).toMatchObject({
      changes: [],
      moves: [{ edition_id: "3", side: "after", anchor_edition_id: "2" }],
    });
    expect(order(edits.detail)).toEqual(["1", "2", "3"]);
    expect(edits.feedback?.message).toBe(`Undone: Moved ${third.name}.`);
    edits.dispose();
  });
  it("drops a move whose line left before it was sent, and sends nothing for moves alone that can't apply", async () => {
    const { change, edits } = await opened();
    edits.adjust("2", -4n);
    // Queued behind the removal on its way: the first move's anchor is gone by the next batch.
    edits.move("3", "after", "2");
    edits.move("1", "after", "3");
    await idle(edits);
    expect(change.mock.calls.map(([input]) => input)).toMatchObject([
      { changes: [{ editionId: "2", quantity: quantity(0) }] },
      {
        changes: [],
        moves: [{ edition_id: "1", side: "after", anchor_edition_id: "3" }],
      },
    ]);
    expect(order(edits.detail)).toEqual(["3", "1"]);
    const calls = change.mock.calls.length;
    edits.move("2", "before", "3");
    await idle(edits);
    expect(change).toHaveBeenCalledTimes(calls);
    edits.dispose();
  });
  it("undoing a removal puts the line back in its place", async () => {
    const { change, edits } = await opened();
    edits.adjust("2", -4n);
    await idle(edits);
    expect(order(edits.detail)).toEqual(["1", "3"]);
    edits.undo();
    await idle(edits);
    expect(change.mock.calls.at(-1)![0]).toMatchObject({
      changes: [{ editionId: "2", quantity: quantity(4) }],
      moves: [{ edition_id: "2", side: "after", anchor_edition_id: "1" }],
    });
    expect(order(edits.detail)).toEqual(["1", "2", "3"]);
    edits.dispose();
  });
});
describe("a change the server refuses for good", () => {
  const MOST = 2n ** 63n - 1n;
  const REFUSED = "The Deck List couldn't be changed. Please try again.";
  const idle = (edits: DeckEdits) =>
    vi.waitFor(() => expect(edits.busy).toBe(false));
  /** The fixture Deck with its first line at 2^63 - 1, the most a line takes. */
  async function full() {
    const api = deckFixture("a");
    const lines = async () =>
      (await api.deck("deck-1", signal))!.lines.map((l) => [
        l.edition.id,
        l.quantity,
      ]);
    await api.changeDeckList(
      {
        deckId: "deck-1",
        listRevision: 1,
        changes: [{ editionId: "1", quantity: quantity(MOST) }],
      },
      options()
    );
    const change = vi.fn(api.changeDeckList);
    const edits = new DeckEdits(
      (await api.deck("deck-1", signal))!,
      { changeDeckList: change },
      () => {}
    );
    return { lines, change, edits };
  }
  it("keeps the saved count, says so with nothing to retry, and saves the next change", async () => {
    const { lines, change, edits } = await full();
    const before = await lines();
    edits.adjust("1", 1n);
    await idle(edits);
    expect(edits.error).toBe(REFUSED);
    expect(edits.canRetry).toBe(false);
    expect(edits.quantity("1")).toBe(MOST);
    expect(await lines()).toEqual(before);
    edits.adjust("1", -1n);
    expect(edits.error).toBe("");
    await idle(edits);
    expect(change).toHaveBeenCalledTimes(2);
    expect((await lines())[0]).toEqual(["1", "9223372036854775806"]);
    expect(edits.feedback?.undo).not.toBeNull();
    edits.dispose();
  });
  it("drops the refused batch's steps and moves, and saves what was queued behind it on the saved Deck List", async () => {
    const { lines, change, edits } = await full();
    edits.adjust("1", 1n);
    edits.adjust("1", -1n);
    edits.adjust("2", 1n);
    edits.move("3", "before", "2");
    await idle(edits);
    expect(change).toHaveBeenCalledTimes(2);
    expect(await lines()).toEqual([
      ["1", "9223372036854775806"],
      ["3", "2"],
      ["2", "5"],
      ["retained", "1"],
    ]);
    // The first step's refusal stays up: the later changes were saved, and it wasn't.
    expect(edits.error).toBe(REFUSED);
    edits.dispose();
  });
  it("sends a queued step that goes past the limit again once, then stops", async () => {
    const { lines, change, edits } = await full();
    const before = await lines();
    edits.adjust("1", 1n);
    edits.adjust("1", 1n);
    await idle(edits);
    expect(change).toHaveBeenCalledTimes(2);
    expect(edits.quantity("1")).toBe(MOST);
    expect(edits.error).toBe(REFUSED);
    expect(await lines()).toEqual(before);
    edits.dispose();
  });
  it("lets the next change through after a retry of an unanswered batch is refused, its moves dropped with it", async () => {
    const { lines, change, edits } = await full();
    const before = await lines();
    change.mockRejectedValueOnce(new Error("offline"));
    edits.adjust("2", 1n);
    await vi.waitFor(() => expect(edits.canRetry).toBe(true));
    edits.adjust("2", 1n);
    change.mockRejectedValueOnce(new DeckError("INVALID_QUANTITY"));
    edits.retry();
    await idle(edits);
    expect(change.mock.calls[1]).toEqual(change.mock.calls[0]);
    // The second step goes on from the saved 4.
    expect(change.mock.calls[2][0].changes).toEqual([
      { editionId: "2", quantity: "5" },
    ]);

    change.mockRejectedValueOnce(new DeckError("LINE_NOT_ON_DECK_LIST"));
    edits.move("3", "before", "1");
    await idle(edits);
    expect(edits.error).toBe(REFUSED);
    expect(edits.lines.map((l) => l.edition.id)).toEqual(
      before.map(([id]) => id)
    );
    expect(change).toHaveBeenCalledTimes(4);
    edits.dispose();
  });
});
describe("Want List addresses", () => {
  it("round trips All Decks and one Deck, and drops the Want List where the entry offers none", () => {
    for (const want of ["", "deck-1"]) {
      const view = parseView(`#riftbound:section=decks&deck=&want=${want}`);
      expect(view).toMatchObject({ section: "decks", deck: "", want });
      expect(parseView(viewHash(view))).toEqual(view);
      expect(supportedView(view, { wants: true })).toEqual(view);
      expect(supportedView(view, { wants: false })).not.toHaveProperty("want");
    }
    const deck = parseView("#riftbound:section=decks&deck=deck-1");
    expect(deck).not.toHaveProperty("want");
    expect(viewHash(deck)).not.toContain("want");
  });
});
