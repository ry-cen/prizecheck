// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import {
  useDeckCover,
  type CoverChange,
  type CoverOutcome,
} from "./useDeckCover";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
let root: ReturnType<typeof createRoot> | undefined;
afterEach(() => act(() => root?.unmount()));

/** The hook on a page showing `coverId` as the pick, whose saves give `outcomes` in turn. */
function mount(coverId: string | null, ...outcomes: CoverOutcome[]) {
  const save = vi.fn(async (_change: CoverChange) => outcomes.shift()!);
  const page = {
    settle: vi.fn(),
    onCover: vi.fn(),
    reread: vi.fn(async (): Promise<unknown> => ({ deck: "loaded" })),
    onMissing: vi.fn(),
  };
  const hook = { current: null as unknown as ReturnType<typeof useDeckCover> };
  function Page() {
    hook.current = useDeckCover({
      coverId,
      save,
      beginCommand: () => page.settle,
      ...page,
    });
    return null;
  }
  root = createRoot(document.createElement("div"));
  act(() => root!.render(createElement(Page)));
  const toggle = (id: string) => act(() => hook.current.toggle(id));
  return { save, page, hook, toggle };
}

test("another card becomes the cover, checked against the pick the page shows", async () => {
  const { save, page, hook, toggle } = mount("old", {
    kind: "saved",
    coverId: "new",
  });
  await toggle("new");
  expect(save.mock.calls[0][0]).toMatchObject({
    editionId: "new",
    expectedEditionId: "old",
  });
  expect(page.onCover).toHaveBeenCalledWith("new");
  expect(page.settle).toHaveBeenCalledTimes(1);
  expect(hook.current.messageFor("new")).toBe(
    "This card is now the Deck's cover."
  );
  // The words belong to the card they are about, and go when the sheet opens again.
  expect(hook.current.messageFor("old")).toBe("");
  act(() => hook.current.reset());
  expect(hook.current.messageFor("new")).toBe("");
});

test("the cover's own card clears the pick", async () => {
  const { save, page, hook, toggle } = mount("old", {
    kind: "saved",
    coverId: null,
  });
  await toggle("old");
  expect(save.mock.calls[0][0]).toMatchObject({
    editionId: null,
    expectedEditionId: "old",
  });
  expect(page.onCover).toHaveBeenCalledWith(null);
  expect(hook.current.messageFor("old")).toBe(
    "This card is no longer the Deck's cover."
  );
});

test("a retry after an unknown outcome reuses its key, and another card or a later change gets its own", async () => {
  const unknown = { kind: "unknown" } as const;
  const { save, hook, toggle } = mount(
    null,
    unknown,
    { kind: "changed" },
    unknown,
    unknown
  );
  await toggle("a");
  expect(hook.current.messageFor("a")).toBe(
    "The cover couldn't be changed. Check your connection and try again."
  );
  await toggle("a");
  await toggle("a");
  await toggle("b");
  const keys = save.mock.calls.map(([change]) => change.idempotencyKey);
  expect(keys[1]).toBe(keys[0]);
  expect(new Set(keys.slice(1)).size).toBe(3);
});

test("a cover changed elsewhere reads the Deck again, and says it is up to date only when that worked", async () => {
  const { page, hook, toggle } = mount(
    null,
    { kind: "changed" },
    { kind: "changed" }
  );
  await toggle("a");
  expect(page.reread).toHaveBeenCalledTimes(1);
  expect(page.onCover).not.toHaveBeenCalled();
  const changed =
    "This Deck's cover changed somewhere else, so nothing changed.";
  expect(hook.current.messageFor("a")).toBe(
    `${changed} It's up to date now: try again.`
  );
  page.reread.mockResolvedValueOnce(null);
  await toggle("a");
  expect(hook.current.messageFor("a")).toBe(changed);
});

test("a card that left the Deck List, or a deleted Deck, is said or handed back to the page", async () => {
  const { page, hook, toggle } = mount(
    null,
    { kind: "unlisted" },
    { kind: "missing" }
  );
  await toggle("a");
  expect(page.reread).toHaveBeenCalledTimes(1);
  expect(hook.current.messageFor("a")).toBe(
    "This card is no longer on the Deck List, so it can't be the cover."
  );
  await toggle("a");
  expect(page.onMissing).toHaveBeenCalledTimes(1);
  expect(hook.current.messageFor("a")).toBe("");
});

test("a second press while the first is being saved does nothing", async () => {
  const { save, hook } = mount(null, { kind: "saved", coverId: "a" });
  let answer!: (outcome: CoverOutcome) => void;
  save.mockImplementationOnce(
    () => new Promise((resolve) => (answer = resolve))
  );
  let first!: Promise<void>;
  act(() => void (first = hook.current.toggle("a")));
  expect(hook.current.busy).toBe(true);
  await act(() => hook.current.toggle("a"));
  expect(save).toHaveBeenCalledTimes(1);
  await act(async () => {
    answer({ kind: "saved", coverId: "a" });
    await first;
  });
  expect(hook.current.busy).toBe(false);
});
