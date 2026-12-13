// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import { useNewDeck, type CreateOutcome } from "./useNewDeck";

type Deck = { id: string; name: string };
let root: ReturnType<typeof createRoot> | undefined;
let host: HTMLDivElement;
let creation!: ReturnType<typeof useNewDeck<Deck>>;
afterEach(async () => {
  await act(async () => root?.unmount());
  host?.remove();
});

async function mount(
  create: (name: string, key: string) => Promise<CreateOutcome<Deck>>
) {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  const onCreated = vi.fn();
  function Harness() {
    creation = useNewDeck({ create, onCreated });
    return null;
  }
  await act(async () => root!.render(createElement(Harness)));
  return onCreated;
}

const made = (name: string): CreateOutcome<Deck> => ({
  kind: "created",
  deck: { id: "deck", name },
});

test("a committed name creates the Deck with it, and a card added meanwhile makes no second Deck", async () => {
  let answer!: (outcome: CreateOutcome<Deck>) => void;
  const create = vi.fn(
    () =>
      new Promise<CreateOutcome<Deck>>((resolve) => {
        answer = resolve;
      })
  );
  const onCreated = await mount(create);
  let saved!: Promise<unknown>;
  await act(async () => {
    saved = creation.named({ name: "Lugia", version: 0, key: "k" });
  });
  expect(creation.pending).toBe(true);
  await act(async () => creation.unnamed());
  await act(async () => answer(made("Lugia")));
  expect(await saved).toEqual({ kind: "saved" });
  expect(create).toHaveBeenCalledTimes(1);
  expect(create).toHaveBeenCalledWith("Lugia", "k");
  expect(onCreated).toHaveBeenCalledWith({ id: "deck", name: "Lugia" });
  expect(creation.deck).toEqual({ id: "deck", name: "Lugia" });
  // Once it exists, another card creates nothing.
  await act(async () => creation.unnamed());
  expect(create).toHaveBeenCalledTimes(1);
});

test("a first card creates New Deck, then New Deck 2 and so on while the name is taken, each with its own key", async () => {
  const create = vi
    .fn<(name: string, key: string) => Promise<CreateOutcome<Deck>>>()
    .mockResolvedValueOnce({ kind: "conflict" })
    .mockResolvedValueOnce({ kind: "conflict" })
    .mockResolvedValueOnce(made("New Deck 3"));
  const onCreated = await mount(create);
  await act(async () => creation.unnamed());
  expect(create.mock.calls.map(([name]) => name)).toEqual([
    "New Deck",
    "New Deck 2",
    "New Deck 3",
  ]);
  expect(new Set(create.mock.calls.map(([, key]) => key)).size).toBe(3);
  expect(onCreated).toHaveBeenCalledTimes(1);
  expect(creation.deck?.name).toBe("New Deck 3");
});

test("a first card's create with no answer waits for Try again, which sends the same name and key", async () => {
  const create = vi
    .fn<(name: string, key: string) => Promise<CreateOutcome<Deck>>>()
    .mockResolvedValueOnce({ kind: "unknown" })
    .mockResolvedValueOnce(made("New Deck"));
  await mount(create);
  await act(async () => creation.unnamed());
  expect(creation.pending).toBe(true);
  expect(creation.save).toEqual({ kind: "failed", retry: null });
  expect(creation.notice).toBe(
    "The Deck couldn't be created. Check your connection and try again."
  );
  // Another card doesn't start another create.
  await act(async () => creation.unnamed());
  expect(create).toHaveBeenCalledTimes(1);
  await act(async () => creation.retry());
  expect(create.mock.calls[1]).toEqual(create.mock.calls[0]);
  expect(creation.deck?.name).toBe("New Deck");
  expect(creation.notice).toBe("");
});

test("a refused name says why, and a card added while it was on its way then makes the Deck under a generated name", async () => {
  let answer!: (outcome: CreateOutcome<Deck>) => void;
  const create = vi
    .fn<(name: string, key: string) => Promise<CreateOutcome<Deck>>>()
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          answer = resolve;
        })
    )
    .mockResolvedValueOnce(made("New Deck"));
  await mount(create);
  let refused!: Promise<unknown>;
  await act(async () => {
    refused = creation.named({ name: "Taken", version: 0, key: "k" });
  });
  await act(async () => creation.unnamed());
  await act(async () => answer({ kind: "conflict" }));
  expect(await refused).toEqual({
    kind: "refused",
    final: true,
    message: "Choose a different Deck name.",
  });
  expect(create.mock.calls.map(([name]) => name)).toEqual([
    "Taken",
    "New Deck",
  ]);
  expect(creation.deck?.name).toBe("New Deck");
});

test("an invalid name says so and leaves nothing pending", async () => {
  const create = vi.fn(async (): Promise<CreateOutcome<Deck>> => ({
    kind: "invalid",
  }));
  await mount(create);
  let outcome: unknown;
  await act(async () => {
    outcome = await creation.named({ name: "x", version: 0, key: "k" });
  });
  expect(outcome).toMatchObject({ message: "Enter a valid Deck name." });
  expect(creation.pending).toBe(false);
  expect(creation.deck).toBeNull();
});

test("a page left during a taken generated name makes no further Deck", async () => {
  let answer!: (outcome: CreateOutcome<Deck>) => void;
  const create = vi.fn(
    () =>
      new Promise<CreateOutcome<Deck>>((resolve) => {
        answer = resolve;
      })
  );
  const onCreated = await mount(create);
  await act(async () => creation.unnamed());
  await act(async () => root!.unmount());
  root = undefined;
  await act(async () => answer({ kind: "conflict" }));
  expect(create).toHaveBeenCalledTimes(1);
  expect(onCreated).not.toHaveBeenCalled();
});
