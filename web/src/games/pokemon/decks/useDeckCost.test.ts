// @vitest-environment jsdom
import { act, createElement as h } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import { getDeckCost, type DeckCost } from "../prices_generated";
import { useDeckCost, type DeckCostSettled } from "./useDeckCost";

vi.mock("../prices_generated", async (original) => ({
  ...(await original<typeof import("../prices_generated")>()),
  getDeckCost: vi.fn(),
}));

let root: Root | null = null;
afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  vi.mocked(getDeckCost).mockReset();
});

test("an answer is never returned for inputs it wasn't asked for, not even in the render before the new request starts", async () => {
  const answer = (revision: number) =>
    ({
      deck_id: "deck",
      owner_revision: 1,
      deck_list_revision: revision,
      settings_revision: null,
    }) as DeckCost;
  vi.mocked(getDeckCost).mockResolvedValueOnce(answer(1));
  vi.mocked(getDeckCost).mockReturnValueOnce(new Promise(() => {}));
  // Every value each render returns, with the Deck List revision it drew.
  const drawn: { revision: number; settled: DeckCostSettled }[] = [];
  function Probe({ revision }: { revision: number }) {
    const settled = useDeckCost("deck", revision, 1, () => {});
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
