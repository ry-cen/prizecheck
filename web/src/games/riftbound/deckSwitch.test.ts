import { beforeEach, describe, expect, it, vi } from "vitest";
import { swapChanges } from "../../deckListSwap";
import { DeckEdits, type VersionSwitch } from "./deckEdits";
import { DeckError, type DeckDetail } from "./decks";
import { resetCollectionFixtures } from "./local/collectionFixtures";
import { deckFixture } from "./local/deckFixtures";
import { add, quantity, type Quantity } from "./quantity";

const signal = new AbortController().signal;
const options = () => ({ signal, idempotencyKey: crypto.randomUUID() });
const listed = (detail: DeckDetail) =>
  detail.lines.map((line): [string, Quantity] => [
    line.edition.id,
    line.quantity,
  ]);
const settled = (edits: DeckEdits) =>
  vi.waitFor(() => expect(edits.busy).toBe(false));

beforeEach(resetCollectionFixtures);

/** The fixture Deck, whose first line lists 2 copies, and a switch of `count` of them to Edition "4", not on its list. */
async function opened(count = 2) {
  const api = deckFixture("a");
  const read = async () => (await api.deck("deck-1", signal))!;
  const initial = await read();
  const [line] = initial.lines;
  const change = vi.fn(api.changeDeckList);
  const reload = vi.fn((s: AbortSignal) => api.deck("deck-1", s));
  const edits = new DeckEdits(initial, { changeDeckList: change }, () => {});
  edits.reload = reload;
  const offer = (listed = line.quantity, from = count): VersionSwitch => {
    const { changes, moves } = swapChanges(
      { edition_id: line.edition.id, quantity: listed },
      { edition_id: "4", count: String(from), listed: "0" }
    );
    return {
      listRevision: edits.detail.listRevision,
      changes: changes.map((each) => ({
        editionId: each.edition_id,
        quantity: quantity(BigInt(each.quantity)),
      })),
      moves,
      message: "Switched.",
    };
  };
  const elsewhere = async (editionId: string, copies: number) =>
    api.changeDeckList(
      {
        deckId: "deck-1",
        listRevision: (await read()).listRevision,
        changes: [{ editionId, quantity: quantity(copies) }],
      },
      options()
    );
  return { read, initial, line, change, reload, edits, offer, elsewhere };
}
/** Holds the next change until `land` is called. */
function holdNext({ change }: Awaited<ReturnType<typeof opened>>) {
  const send = change.getMockImplementation()!;
  let land!: () => void;
  const landed = new Promise<void>((resolve) => (land = resolve));
  change.mockImplementationOnce(async (input, opts) => {
    await landed;
    return send(input, opts);
  });
  return land;
}

describe("switching a line to an owned version", () => {
  it.each([
    ["every copy", 2, []],
    ["some copies", 1, [quantity(1)]],
  ])(
    "sends %s as one batch in the line's place, and Undo restores the totals and the order",
    async (_, count, kept) => {
      const { read, initial, line, change, edits, offer } = await opened(count);
      const before = listed(initial);
      edits.switchVersion(offer());
      await settled(edits);
      expect(change).toHaveBeenCalledTimes(1);
      expect(listed(await read())).toEqual([
        ...kept.map((copies) => [line.edition.id, copies]),
        ["4", quantity(count)],
        ...before.slice(1),
      ]);
      expect(listed(edits.detail)).toEqual(listed(await read()));
      expect(edits.feedback).toMatchObject({
        message: "Switched.",
        focus: true,
      });

      edits.undo();
      await settled(edits);
      expect(change).toHaveBeenCalledTimes(2);
      expect(listed(await read())).toEqual(before);
      expect(edits.feedback).toMatchObject({
        message: "Undone: Switched.",
        undo: null,
      });
      edits.dispose();
    }
  );

  it("puts a removed line back in its place when the version was already listed", async () => {
    const { read, initial, line, edits } = await opened();
    const [, other] = initial.lines;
    edits.switchVersion({
      listRevision: initial.listRevision,
      changes: [
        { editionId: line.edition.id, quantity: quantity(0) },
        {
          editionId: other.edition.id,
          quantity: add(other.quantity, quantity(2)),
        },
      ],
      message: "Switched.",
    });
    await settled(edits);
    expect(listed(await read())[0]).toEqual([
      other.edition.id,
      add(other.quantity, quantity(2)),
    ]);
    edits.undo();
    await settled(edits);
    expect(listed(await read())).toEqual(listed(initial));
    edits.dispose();
  });

  it("switches nothing on a Deck List that changed elsewhere, reads it again and says so", async () => {
    const { read, line, edits, offer, elsewhere } = await opened();
    const stale = offer();
    await elsewhere("2", 7);
    edits.switchVersion(stale);
    await settled(edits);
    expect(listed(await read())).toContainEqual([line.edition.id, quantity(2)]);
    expect(listed(edits.detail)).toEqual(listed(await read()));
    expect(edits.quantity("4")).toBe(0n);
    expect(edits.feedback).toMatchObject({
      message:
        "This Deck changed, so nothing was switched. The Deck is up to date now.",
      undo: null,
      sticky: true,
    });
    expect(edits.canSwitch).toBe(true);
    edits.dispose();
  });

  it("doesn't send an offer read at another Deck List than the one shown", async () => {
    const { read, change, edits, offer, elsewhere } = await opened();
    await elsewhere("2", 7);
    edits.switchVersion({ ...offer(), listRevision: 2 });
    await settled(edits);
    expect(change).not.toHaveBeenCalled();
    expect(edits.detail.listRevision).toBe((await read()).listRevision);
    expect(edits.feedback?.message).toContain("nothing was switched");
    edits.dispose();
  });

  it("switches nothing when the version can't be added any more, and never saves half of it", async () => {
    const { read, initial, change, edits, offer } = await opened();
    change.mockRejectedValueOnce(new DeckError("EDITION_UNAVAILABLE"));
    edits.switchVersion(offer());
    await settled(edits);
    expect(change).toHaveBeenCalledTimes(1);
    expect(listed(await read())).toEqual(listed(initial));
    expect(edits.feedback).toMatchObject({
      message:
        "That version can't be added any more, so nothing was switched. The Deck is up to date now.",
      undo: null,
    });
    expect(edits.error).toBe("");
    edits.dispose();
  });

  it("says an unanswered switch may not have been saved, and shows the Deck as it reads", async () => {
    const { read, change, reload, edits, offer } = await opened();
    const send = change.getMockImplementation()!;
    change.mockImplementationOnce(async (input, opts) => {
      await send(input, opts);
      throw new TypeError("Failed to fetch");
    });
    edits.switchVersion(offer());
    await settled(edits);
    expect(listed(edits.detail)).toEqual(listed(await read()));
    expect(edits.quantity("4")).toBe(2n);
    expect(edits.feedback).toMatchObject({
      message:
        "Your switch may not have been saved. The Deck is up to date now: check it and try again.",
      undo: null,
    });

    change.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    reload.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    edits.switchVersion({
      listRevision: edits.detail.listRevision,
      changes: [{ editionId: "4", quantity: quantity(1) }],
      message: "Switched.",
    });
    await settled(edits);
    expect(edits.feedback?.message).toBe(
      "Your switch may not have been saved. Reload the page to see the Deck as it is now."
    );
    edits.dispose();
  });

  it("ends the edits when the Deck was deleted, found by the switch or by reading it again", async () => {
    for (const reread of [false, true]) {
      const { change, reload, edits, offer } = await opened();
      change.mockRejectedValueOnce(
        new DeckError(reread ? "STALE_DECK_LIST" : "DECK_NOT_FOUND")
      );
      if (reread) reload.mockResolvedValueOnce(null);
      edits.switchVersion(offer());
      await settled(edits);
      expect(edits.gone).toBe(true);
      expect(edits.feedback).toBeNull();
      expect(edits.canSwitch).toBe(false);
      edits.dispose();
    }
  });

  it("puts steps made during a switch on the Deck List it leaves, saved or refused", async () => {
    const saved = await opened(1);
    const id = saved.line.edition.id;
    let land = holdNext(saved);
    saved.edits.switchVersion(saved.offer());
    expect(saved.edits.quantity(id)).toBe(1n);
    saved.edits.adjust(id, 1n);
    saved.edits.adjust("4", 1n);
    expect(saved.edits.quantity(id)).toBe(2n);
    land();
    await settled(saved.edits);
    expect(listed(await saved.read()).slice(0, 2)).toEqual([
      [id, quantity(2)],
      ["4", quantity(2)],
    ]);
    saved.edits.dispose();

    resetCollectionFixtures();
    const refused = await opened(1);
    land = holdNext(refused);
    refused.edits.switchVersion(refused.offer());
    refused.edits.adjust(id, 1n);
    await refused.elsewhere(id, 9);
    land();
    await settled(refused.edits);
    expect(listed(await refused.read())[0]).toEqual([id, quantity(10)]);
    expect(refused.edits.quantity("4")).toBe(0n);
    refused.edits.dispose();
  });

  it("is off while a change is on its way or waits for Retry, and for a Deck not created yet", async () => {
    const deck = await opened();
    const { initial, line, change, edits, offer } = deck;
    const land = holdNext(deck);
    edits.switchVersion(offer());
    edits.switchVersion(offer());
    expect(edits.canSwitch).toBe(false);
    land();
    await settled(edits);
    expect(change).toHaveBeenCalledTimes(1);

    change.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    edits.adjust(line.edition.id, 1n);
    await vi.waitFor(() => expect(edits.canRetry).toBe(true));
    edits.switchVersion(offer());
    expect(edits.canSwitch).toBe(false);
    expect(change).toHaveBeenCalledTimes(2);
    edits.dispose();

    const held = new DeckEdits(
      initial,
      { changeDeckList: change },
      () => {},
      true
    );
    held.switchVersion({ ...offer(), listRevision: initial.listRevision });
    expect(held.canSwitch).toBe(false);
    expect(change).toHaveBeenCalledTimes(2);
    held.dispose();
  });
});
