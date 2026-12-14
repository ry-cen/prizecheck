// @vitest-environment jsdom
import { act, createElement as h } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { changeDeckList, DeckError } from "../decks_generated";
import type {
  WantList,
  WantListLine,
  WantListSection,
} from "../want_list_generated";
import { ToastProvider } from "../../../ui/Toast";
import { useWantListSwap } from "./useWantListSwap";

vi.mock("../decks_generated", async (original) => ({
  ...(await original<typeof import("../decks_generated")>()),
  changeDeckList: vi.fn(),
}));
const line: WantListLine = {
  edition_id: "A",
  name: "Iono",
  set_id: "PAL",
  set_name: "Paldea Evolved",
  collector_number: "185",
  descriptor: {},
  image_url: null,
  quantity: "1",
  held: "0",
  spare: "0",
  other_decks: "0",
  counted_from: [],
  lent: "0",
  borrowed: "0",
  owned: "0",
  need: "1",
  swap: {
    edition_id: "B",
    set_code: "PAL",
    collector_number: "254",
    descriptor: {},
    count: "1",
    listed: "0",
  },
};
const section: WantListSection = {
  deck_id: "deck",
  name: "Deck",
  deck_list_revision: 1,
  to_get: "1",
  lines: [line],
};
const initial: WantList = {
  deck_id: "deck",
  want_list_counting: "all_at_once",
  settings_revision: 1,
  owner_revision: 1,
  deck_lists_digest: "1",
  decks: [],
  sections: [section],
  combined: [],
  to_get: "1",
};
const refreshed: WantList = {
  ...initial,
  deck_lists_digest: "2",
  sections: [],
  to_get: "0",
};
let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
const reload = vi.fn();
function Harness({
  list,
  failed = false,
  scope = list.deck_id,
}: {
  list: WantList;
  failed?: boolean;
  scope?: string | null;
}) {
  const swap = useWantListSwap({
    list,
    failed,
    reload,
    notify: vi.fn(),
    scope,
  });
  return h(
    "button",
    { onClick: () => swap.swap(section, line), disabled: swap.busy },
    "Swap"
  );
}
async function render(list = initial, failed = false, scope = list.deck_id) {
  await act(async () =>
    root.render(h(ToastProvider, null, h(Harness, { list, failed, scope })))
  );
}
async function click(text: string) {
  const button = [...host.querySelectorAll("button")].find(
    (b) => b.textContent === text
  )!;
  expect(button).toBeDefined();
  await act(async () => button.click());
}
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.mocked(changeDeckList).mockReset();
  reload.mockReset();
  vi.mocked(changeDeckList).mockResolvedValue({
    deck_list: { revision: 2 },
  } as Awaited<ReturnType<typeof changeDeckList>>);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

it("control: Undo after the refresh sends the inverse at the Swap revision", async () => {
  await render();
  await click("Swap");
  // B, new to the Deck List, takes the place of A, which the Swap removes (#880).
  expect(vi.mocked(changeDeckList).mock.calls[0][1]).toMatchObject({
    revision: 1,
    moves: [{ edition_id: "B", side: "after", anchor_edition_id: "A" }],
  });
  await render(refreshed);
  await click("Undo");
  expect(changeDeckList).toHaveBeenCalledTimes(2);
  expect(vi.mocked(changeDeckList).mock.calls[1][1]).toMatchObject({
    revision: 2,
    changes: [
      { edition_id: "A", quantity: "1" },
      { edition_id: "B", quantity: "0" },
    ],
    // A comes back in B's place, which was its own.
    moves: [{ edition_id: "A", side: "after", anchor_edition_id: "B" }],
  });
});
it.each([false, true])(
  "honours Undo before the refresh completes (failed read: %s)",
  async (failed) => {
    await render();
    await click("Swap");
    await click("Undo");
    // A second press must not enqueue a second inverse.
    await click("Undo");
    expect(changeDeckList).toHaveBeenCalledTimes(1);
    await render(failed ? initial : refreshed, failed);
    expect(changeDeckList).toHaveBeenCalledTimes(2);
    expect(host.textContent).toContain("Undone:");
  }
);
it("leaving the page discards a waiting Undo", async () => {
  await render();
  await click("Swap");
  await click("Undo");
  await act(async () => root.render(h(ToastProvider, null)));
  await render(refreshed);
  expect(changeDeckList).toHaveBeenCalledTimes(1);
});

function deferredCommand() {
  let resolve!: (value: Awaited<ReturnType<typeof changeDeckList>>) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<Awaited<ReturnType<typeof changeDeckList>>>(
    (yes, no) => {
      resolve = yes;
      reject = no;
    }
  );
  vi.mocked(changeDeckList).mockImplementationOnce(() => promise);
  return { resolve, reject };
}

it("S6-R1: queues the old Undo through a deferred Swap success and reports revision refusal", async () => {
  await render();
  await click("Swap");
  await render(refreshed);
  const command = deferredCommand();
  await click("Swap");
  await click("Undo");
  const accepted = host.querySelector('[aria-disabled="true"]') !== null;
  await act(async () =>
    command.resolve({ deck_list: { revision: 3 } } as Awaited<
      ReturnType<typeof changeDeckList>
    >)
  );
  vi.mocked(changeDeckList).mockRejectedValueOnce(
    new DeckError(409, "STALE_DECK_LIST")
  );
  await render({ ...refreshed, deck_lists_digest: "3" });
  expect(changeDeckList).toHaveBeenCalledTimes(3);
  expect(vi.mocked(changeDeckList).mock.calls[2][1].revision).toBe(2);
  expect(host.textContent).toContain("Can't undo: this deck changed.");
  expect(accepted).toBe(true);
});

it("S6-R1: queues the old Undo through a deferred Swap failure and applies the inverse", async () => {
  await render();
  await click("Swap");
  await render(refreshed);
  const command = deferredCommand();
  await click("Swap");
  await click("Undo");
  const accepted = host.querySelector('[aria-disabled="true"]') !== null;
  await act(async () =>
    command.reject(new DeckError(400, "EDITION_UNAVAILABLE"))
  );
  await render({ ...refreshed });
  expect(changeDeckList).toHaveBeenCalledTimes(3);
  expect(vi.mocked(changeDeckList).mock.calls[2][1]).toMatchObject({
    revision: 2,
    changes: [
      { edition_id: "A", quantity: "1" },
      { edition_id: "B", quantity: "0" },
    ],
  });
  expect(host.textContent).toContain("Undone:");
  expect(accepted).toBe(true);
});

it("S6-R2: changing Deck scope cancels a queued Undo before the new Deck answers", async () => {
  await render();
  await click("Swap");
  await click("Undo");
  await render(initial, false, "other-deck");
  await render({ ...initial, deck_id: "other-deck" });
  expect(changeDeckList).toHaveBeenCalledTimes(1);
  expect(host.textContent).not.toContain("Undo");
});

it.each([
  {
    cause: new DeckError(500, "INTERNAL"),
    said: "Your swap may not have been saved. The Deck is up to date now: check it and try again.",
  },
  {
    cause: new DeckError(409, "STALE_DECK_LIST"),
    said: "Deck changed somewhere else, so nothing was swapped. The Deck is up to date now.",
  },
])(
  "from the Complete deck panel a refused Swap names the Deck: $said",
  async ({ cause, said }) => {
    const notify = vi.fn();
    function Panel() {
      const swap = useWantListSwap({
        list: initial,
        failed: false,
        reload,
        notify,
        scope: initial.deck_id,
        where: "deck",
      });
      return h("button", { onClick: () => swap.swap(section, line) }, "Swap");
    }
    vi.mocked(changeDeckList).mockRejectedValue(cause);
    await act(async () => root.render(h(ToastProvider, null, h(Panel))));
    await click("Swap");
    expect(notify).toHaveBeenLastCalledWith(said);
  }
);
