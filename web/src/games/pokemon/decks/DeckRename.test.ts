// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import { DeckError, editDeck, type TreeNode } from "../decks_generated";
import { HeadingField } from "../../../ui/HeadingField";
import { SaveStatus } from "../../../ui/SaveStatus";
import { useDeckRename } from "./DeckRename";

vi.mock("../decks_generated", async (original) => ({
  ...(await original<typeof import("../decks_generated")>()),
  editDeck: vi.fn(),
}));

let root: ReturnType<typeof createRoot> | undefined;
let host: HTMLDivElement;
afterEach(async () => {
  await act(async () => root?.unmount());
  host?.remove();
  vi.restoreAllMocks();
  vi.mocked(editDeck).mockReset();
});

const deck = { id: "deck", name: "Weekend", version: 4 } as unknown as TreeNode;

async function mount(reread: () => Promise<unknown> = async () => null) {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  function Harness() {
    const rename = useDeckRename({
      deckId: "deck",
      deck,
      create: async () => ({ kind: "saved" }),
      beginCommand: () => () => {},
      onRenamed: () => {},
      reread,
      onMissing: () => {},
    });
    return createElement(
      "div",
      null,
      createElement(
        HeadingField,
        { label: "Deck name", editLabel: "Rename Deck", ...rename.field },
        createElement(SaveStatus, { state: rename.save })
      ),
      rename.status
    );
  }
  await act(async () => root!.render(createElement(Harness)));
}

const field = () =>
  host.querySelector<HTMLInputElement>('input[aria-label="Deck name"]')!;
const label = () => host.querySelector("[data-save-status]")!;

async function type(text: string) {
  await act(async () => field().focus());
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value"
    )!.set!.call(field(), text);
    field().dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function key(name: string) {
  await act(async () => {
    field().dispatchEvent(
      new KeyboardEvent("keydown", { key: name, bubbles: true })
    );
  });
}

/** Types a new name and presses Enter, which saves it. */
async function save(name = "Weekend Two") {
  await type(name);
  await key("Enter");
}

const CHANGED = "This Deck changed somewhere else, so it wasn't renamed.";

test("Enter saves the typed name with the Deck's version and leaves focus on the heading", async () => {
  vi.mocked(editDeck).mockResolvedValueOnce({
    location: { ...deck, name: "Weekend Two", version: 5 },
  } as never);
  await mount();
  await save("  Weekend Two ");
  expect(editDeck).toHaveBeenCalledWith(
    "deck",
    expect.objectContaining({ name: "Weekend Two", version: 4 })
  );
  expect(document.activeElement?.tagName).toBe("H1");
  expect(label().textContent).toBe("Saved");
});

test("Esc, a blank name and an unchanged name put the saved name back without saving", async () => {
  await mount();
  await type("Something else");
  await key("Escape");
  expect(field().value).toBe("Weekend");
  await type("   ");
  await act(async () => field().blur());
  expect(field().value).toBe("Weekend");
  await type("Weekend");
  await act(async () => field().blur());
  expect(editDeck).not.toHaveBeenCalled();
});

test("a name another Deck has keeps the field focused with the typed text and says so under it", async () => {
  vi.mocked(editDeck).mockRejectedValueOnce(
    new DeckError(409, "LOCATION_NAME_CONFLICT")
  );
  await mount();
  await save("Taken");
  expect(document.activeElement).toBe(field());
  expect(field().value).toBe("Taken");
  expect(field().getAttribute("aria-invalid")).toBe("true");
  expect(host.querySelector('[role="alert"]')?.textContent).toBe(
    "Choose a different Deck name."
  );
  expect(label().textContent).toBe("Not saved");
  // Leaving it again unchanged puts the saved name back instead of asking the server again.
  await act(async () => field().blur());
  expect(editDeck).toHaveBeenCalledTimes(1);
  expect(field().value).toBe("Weekend");
  expect(host.querySelector('[role="alert"]')).toBeNull();
});

test("a rename with no answer offers Try again, which sends the same attempt", async () => {
  vi.mocked(editDeck)
    .mockRejectedValueOnce(new TypeError("offline"))
    .mockResolvedValueOnce({
      location: { ...deck, name: "Weekend Two", version: 5 },
    } as never);
  await mount();
  await save();
  expect(label().textContent).toBe("Not savedTry again");
  const again = [...host.querySelectorAll("button")].find(
    (button) => button.textContent === "Try again"
  )!;
  await act(async () => again.click());
  const [first, second] = vi.mocked(editDeck).mock.calls;
  expect(second).toEqual(first);
  expect(label().textContent).toBe("Saved");
});

test("a rename conflict says the Deck is up to date once its re-read loaded the Deck", async () => {
  vi.mocked(editDeck).mockRejectedValueOnce(new DeckError(409, "STALE"));
  const reread = vi.fn().mockResolvedValue({ deck: "loaded" });
  await mount(reread);
  await save();
  expect(reread).toHaveBeenCalledTimes(1);
  expect(host.querySelector('[role="alert"]')?.textContent).toBe(
    `${CHANGED} It's up to date now: try again.`
  );
});

test("a rename conflict never says up to date when its re-read failed or was dropped", async () => {
  vi.mocked(editDeck).mockRejectedValueOnce(new DeckError(409, "STALE"));
  const reread = vi.fn().mockResolvedValue(null);
  await mount(reread);
  await save();
  expect(reread).toHaveBeenCalledTimes(1);
  expect(host.querySelector('[role="alert"]')?.textContent).toBe(CHANGED);
  // With the Deck not read again, sending the same name would only conflict again: leaving puts the name back.
  await act(async () => field().blur());
  expect(editDeck).toHaveBeenCalledTimes(1);
  expect(field().value).toBe("Weekend");
  expect(document.activeElement).not.toBe(field());
});

test("a rename that worked reads the Deck once more and announces the new name", async () => {
  vi.mocked(editDeck).mockResolvedValueOnce({
    location: { ...deck, name: "Weekend Two" },
  } as never);
  const reread = vi.fn().mockResolvedValue(null);
  await mount(reread);
  await save();
  expect(reread).toHaveBeenCalledTimes(1);
  expect(host.querySelector('[role="status"]')?.textContent).toBe(
    "Renamed the Deck to Weekend Two."
  );
});
