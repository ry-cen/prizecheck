// @vitest-environment jsdom
import { act, createElement as h } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import {
  useDeckCost,
  type DeckCost,
  type DeckCostSettled,
  type ReadDeckCost,
} from "./useDeckCost";

const getDeckCost = vi.fn<ReadDeckCost>();

let root: Root | null = null;
afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  getDeckCost.mockReset();
});

test("an answer is never returned for inputs it wasn't asked for, not even in the render before the new request starts", async () => {
  const answer = (revision: number) =>
    ({
      owner_revision: 1,
      deck_list_revision: revision,
      settings_revision: null,
    }) as DeckCost;
  getDeckCost.mockResolvedValueOnce(answer(1));
  getDeckCost.mockReturnValueOnce(new Promise(() => {}));
  // Every value each render returns, with the Deck List revision it drew.
  const drawn: { revision: number; settled: DeckCostSettled }[] = [];
  function Probe({ revision }: { revision: number }) {
    const settled = useDeckCost("deck", revision, 1, () => {}, getDeckCost);
    drawn.push({ revision, settled });
    return null;
  }
  root = createRoot(document.createElement("div"));
  await act(async () => root!.render(h(Probe, { revision: 1 })));
  expect(drawn.at(-1)!.settled).toEqual({ kind: "cost", cost: answer(1) });

  // The cards change: from the first render that draws them, the old answer is gone.
  await act(async () => root!.render(h(Probe, { revision: 2 })));
  const after = drawn.filter((each) => each.revision === 2);
  expect(after.length).toBeGreaterThan(0);
  expect(after.every((each) => each.settled === null)).toBe(true);
  expect(getDeckCost).toHaveBeenCalledTimes(2);
});

test("a newer revision ends the check as unavailable only when reading the Deck again brought no new one", async () => {
  const answer = (owner: number) =>
    ({ owner_revision: owner, deck_list_revision: 1 }) as DeckCost;
  let settled: DeckCostSettled = null;
  let reread!: { resolve: () => void; reject: (cause: unknown) => void };
  function Probe({ owner, waits = true }: { owner: number; waits?: boolean }) {
    settled = useDeckCost(
      "deck",
      1,
      owner,
      () => {
        if (waits)
          return new Promise<void>(
            (resolve, reject) => (reread = { resolve, reject })
          );
      },
      getDeckCost
    );
    return null;
  }
  const show = async (props: { owner: number; waits?: boolean }) => {
    await act(async () => root?.unmount());
    root = createRoot(document.createElement("div"));
    getDeckCost.mockResolvedValueOnce(answer(2));
    await act(async () => root!.render(h(Probe, props)));
    expect(settled).toBeNull();
  };

  // A page that waits for nothing keeps checking, as Pokémon's does.
  await show({ owner: 1, waits: false });

  await show({ owner: 1 });
  await act(async () => reread.reject(new Error("offline")));
  expect(settled).toEqual({ kind: "unavailable" });

  await show({ owner: 1 });
  await act(async () => reread.resolve());
  expect(settled).toEqual({ kind: "unavailable" });

  // The page draws the new revision before the promise settles: the cost read for it is the one shown.
  await show({ owner: 1 });
  getDeckCost.mockResolvedValueOnce(answer(2));
  await act(async () => root!.render(h(Probe, { owner: 2 })));
  await act(async () => reread.resolve());
  expect(settled).toEqual({ kind: "cost", cost: answer(2) });
});
