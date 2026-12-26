// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import { DeckListBody } from "./DeckListViews";
import { deckLine } from "./deckListModel";
import type { DeckListLine, LineOwnership } from "../decks_generated";

// Rows draw each line's price; the cached price read is outside these tests.
vi.mock("../../../prices/EditionPrice", async (original) => ({
  ...(await original<typeof import("../../../prices/EditionPrice")>()),
  useEditionPriceRow: () => null,
}));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const host = document.createElement("div");
document.body.append(host);
let root: ReturnType<typeof createRoot>;
afterEach(() => {
  act(() => root.unmount());
});
function render(editable = true) {
  root = createRoot(host);
  const onRemove = vi.fn();
  const lines = [3, 1].map((n, i) =>
    deckLine(
      {
        edition_id: String(i),
        name: String(i),
        quantity: String(n),
        in_deck: "0",
        descriptor: {},
        set_name: "Set",
        collector_number: "1",
      } as DeckListLine,
      undefined
    )
  );
  act(() =>
    root.render(
      createElement(DeckListBody, {
        view: "spread",
        groups: [{ key: "p", kind: "p", title: "Pokemon", copies: 4n, lines }],
        onOpen: vi.fn(),
        editing: editable
          ? { onRemove, onStep: vi.fn(), onDragStart: vi.fn() }
          : undefined,
      })
    )
  );
  return {
    buttons: [
      ...host.querySelectorAll<HTMLButtonElement>("li:first-child button"),
    ].slice(0, 3),
    onRemove,
  };
}
function key(button: HTMLButtonElement, key: string) {
  act(() => {
    button.dispatchEvent(
      new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })
    );
  });
}
test("a Spread line has one tabbable copy", () => {
  const { buttons } = render();
  expect(buttons.map((b) => b.tabIndex)).toEqual([0, -1, -1]);
});
test("arrow keys, Home and End move within a line", () => {
  const { buttons: b } = render(false);
  act(() => b[0].focus());
  for (const [k, i] of [
    ["ArrowRight", 1],
    ["ArrowDown", 2],
    ["ArrowRight", 2],
    ["ArrowLeft", 1],
    ["ArrowUp", 0],
    ["ArrowUp", 0],
    ["End", 2],
    ["Home", 0],
  ] as const) {
    key(document.activeElement as HTMLButtonElement, k);
    expect(document.activeElement).toBe(b[i]);
  }
  expect(b[0].getAttribute("aria-keyshortcuts")).toBe(
    "ArrowLeft ArrowRight ArrowUp ArrowDown Home End"
  );
});
test("focus on a copy makes it the line's tabbable copy", () => {
  const { buttons: b } = render();
  act(() => b[2].focus());
  expect(b.map((b) => b.tabIndex)).toEqual([-1, -1, 0]);
});
test("Delete still calls onRemove", () => {
  const { buttons, onRemove } = render();
  key(buttons[0], "Delete");
  expect(onRemove).toHaveBeenCalledOnce();
});
test("a section heading's accessible name reads as one phrase, with no stray space before the comma", () => {
  root = createRoot(host);
  const group = (key: string, title: string, copies: bigint) => ({
    key,
    kind: key,
    title,
    copies,
    lines: [],
  });
  act(() =>
    root.render(
      createElement(DeckListBody, {
        view: "rows",
        groups: [group("p", "Pokémon", 16n), group("s", "Supporters", 1n)],
        onOpen: vi.fn(),
      })
    )
  );
  const headings = [...host.querySelectorAll("h3")];
  expect(headings.map((heading) => heading.getAttribute("aria-label"))).toEqual(
    ["Pokémon, 16 cards", "Supporters, 1 card"]
  );
  // The visible text is unchanged: the title and the number.
  expect(headings[0]!.textContent).toContain("Pokémon");
  expect(headings[0]!.textContent).toContain("16");
});

function renderRows(lines: ReturnType<typeof deckLine>[]) {
  root = createRoot(host);
  const editing = { onRemove: vi.fn(), onStep: vi.fn(), onDragStart: vi.fn() };
  const onOpen = vi.fn();
  act(() =>
    root.render(
      createElement(DeckListBody, {
        view: "rows",
        groups: [{ key: "p", kind: "p", title: "Pokémon", copies: 0n, lines }],
        onOpen,
        editing,
      })
    )
  );
  return { editing, onOpen };
}
const line = (quantity: number, inDeck: number, elsewhere: number) =>
  deckLine(
    {
      edition_id: `e${quantity}`,
      name: "Charmander",
      quantity: String(quantity),
      in_deck: String(inDeck),
      descriptor: {},
      set_name: "Alpha Set",
      collector_number: "4",
      image_url: null,
    } as DeckListLine,
    {
      edition_id: `e${quantity}`,
      elsewhere: String(elsewhere),
      locations: [],
    } as unknown as LineOwnership
  );

test("a Rows line is one button that names its copies' states and marks each copy", () => {
  const { onOpen } = renderRows([line(4, 1, 2)]);
  const row = host.querySelector<HTMLButtonElement>(
    "li button[data-edition-id]"
  )!;
  expect(row.getAttribute("aria-label")).toBe(
    "Charmander, Alpha Set · 4 · Unspecified Variant: 4 copies, 1 in this Deck, 2 owned elsewhere, 1 not owned"
  );
  expect(row.textContent).toContain("×4");
  expect(
    [...row.querySelectorAll("[data-copy-state]")].map((mark) =>
      mark.getAttribute("data-copy-state")
    )
  ).toEqual(["here", "elsewhere", "elsewhere", "missing"]);
  // The price is read as the row's description.
  const described = row.getAttribute("aria-describedby")!;
  expect(document.getElementById(described)?.textContent).toContain(
    "Checking price"
  );
  act(() => row.click());
  expect(onOpen).toHaveBeenCalledWith(expect.anything(), null, row);
});

test("a Rows line takes a copy off with Delete or Backspace, and its −1 and +1 step it", () => {
  const { editing } = renderRows([line(2, 2, 0)]);
  const row = host.querySelector<HTMLButtonElement>(
    "li button[data-edition-id]"
  )!;
  key(row, "Delete");
  key(row, "Backspace");
  expect(editing.onRemove).toHaveBeenCalledTimes(2);
  const step = (name: string) =>
    host.querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`)!;
  act(() => step("Add one Charmander").click());
  act(() => step("Remove one Charmander").click());
  expect(editing.onStep.mock.calls.map((call) => call[1])).toEqual([1n, -1n]);
});

test("a Rows line longer than a row's marks gives its counts in figures", () => {
  renderRows([line(14, 10, 3)]);
  const row = host.querySelector<HTMLButtonElement>(
    "li button[data-edition-id]"
  )!;
  expect(row.querySelectorAll("[data-copy-state]")).toHaveLength(0);
  expect(row.textContent).toContain("10✓3↻1$");
});
