// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { deckGroups } from "./deckGroups";
import { copyStates, DeckListBody } from "./DeckListViews";
import type { DeckLine } from "./decks";
import type { Edition } from "./catalog";
import type { DeckLayout } from "./navigation";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const host = document.createElement("div");
document.body.append(host);
let root: ReturnType<typeof createRoot> | null = null;
const unmount = () => {
  act(() => root?.unmount());
  root = null;
};
afterEach(unmount);

const edition = {
  id: "e-1",
  name: "Alpha Sprite",
  set: { code: "OGN", name: "Origins" },
  number: "001",
  finish: "Normal",
  art: null as string | null,
  types: ["Unit"],
} as unknown as Edition;
const line: DeckLine = {
  edition,
  quantity: 5,
  inDeck: 1,
  elsewhere: 2,
  notOwned: 2,
};

function render(view: DeckLayout, quantity = 5, lines = [line]) {
  unmount();
  root = createRoot(host);
  const onOpen = vi.fn();
  const onStep = vi.fn();
  act(() =>
    root!.render(
      createElement(DeckListBody, {
        view,
        groups: deckGroups(lines),
        quantity: () => quantity,
        onOpen,
        onStep,
      })
    )
  );
  const edit = host.querySelector<HTMLButtonElement>(
    'button[aria-label="Edit Alpha Sprite Normal"]'
  )!;
  return { edit, onOpen, onStep };
}

it("fits the read's counts to the line's quantity: in this Deck first, then owned elsewhere, then not owned", () => {
  expect(copyStates(5, 1, 2)).toEqual([
    "here",
    "elsewhere",
    "elsewhere",
    "missing",
    "missing",
  ]);
  // An edit not yet read back: fewer copies than the read counted, or more.
  expect(copyStates(2, 1, 2)).toEqual(["here", "elsewhere"]);
  expect(copyStates(3, 3, 1)).toEqual(["here", "here", "here"]);
  expect(copyStates(0, 1, 1)).toEqual([]);
});

it("Rows draw one row per line with its quantity, its Edition and a mark per copy", () => {
  const { edit, onOpen } = render("rows");
  expect(edit.textContent).toContain("×5");
  expect(edit.textContent).toContain("OGN 001 · Normal");
  expect(
    [...edit.querySelectorAll("[data-copy-state]")].map((mark) =>
      mark.getAttribute("data-copy-state")
    )
  ).toEqual(["here", "elsewhere", "elsewhere", "missing", "missing"]);
  act(() => edit.click());
  expect(onOpen).toHaveBeenCalledWith(line, edit);
});

it("every view draws each card-type group under a heading that counts its copies, edits still saving included", () => {
  const spell = {
    ...line,
    edition: { ...edition, id: "e-2", name: "Bolt", types: ["Spell"] },
  };
  const other = { ...line, edition: { ...edition, id: "e-3", name: "Beta" } };
  for (const view of ["rows", "spread", "piles"] as const) {
    render(view, 7, [line, spell, other]);
    const groups = [...host.querySelectorAll("section")].map((section) => [
      section.querySelector("h3")!.getAttribute("aria-label"),
      [...section.querySelectorAll('button[aria-label^="Edit "]')].map((b) =>
        b.getAttribute("aria-label")
      ),
    ]);
    expect(groups).toEqual([
      ["Units, 14 cards", ["Edit Alpha Sprite Normal", "Edit Beta Normal"]],
      ["Spells, 7 cards", ["Edit Bolt Normal"]],
    ]);
  }
  render("rows", 1);
  expect(host.querySelector("h3")!.getAttribute("aria-label")).toBe(
    "Units, 1 card"
  );
});

it("a Rows line longer than a row's marks gives its counts in figures", () => {
  const { edit } = render("rows", 14);
  expect(edit.querySelectorAll("[data-copy-state]")).toHaveLength(0);
  expect(edit.textContent).toContain("1✓ 2↻ 11○");
});

it("Spread keeps the tile with the line's quantity and counts, and Piles sum the line up", () => {
  expect(render("spread").edit.textContent).toContain("5 on Deck List");
  expect(host.textContent).toContain("✓ 1 · ↻ 2 · ○ 2");
  expect(render("piles").edit.textContent).toContain("×52↻2○");
});

it("every view's −1 and +1 step the line", () => {
  for (const view of ["rows", "spread", "piles"] as const) {
    const { onStep } = render(view);
    host
      .querySelector<HTMLButtonElement>(
        'button[aria-label="Add one Alpha Sprite Normal"]'
      )!
      .click();
    expect(onStep).toHaveBeenCalledWith(line, 1, expect.anything());
  }
});

it("a row, a tile and a pile keep their names and describe the line's copies", () => {
  for (const view of ["rows", "spread", "piles"] as const) {
    const { edit } = render(view);
    const described = document.getElementById(
      edit.getAttribute("aria-describedby")!
    );
    expect(described?.textContent).toBe(
      "5 copies, 1 in this Deck, 2 owned elsewhere, 2 not owned"
    );
  }
  render("rows", 1);
  expect(
    document.getElementById(
      host.querySelector("button")!.getAttribute("aria-describedby")!
    )?.textContent
  ).toBe("1 copy, 1 in this Deck");
});

it("Delete or Backspace on a row, tile or pile takes one copy off", () => {
  for (const view of ["rows", "spread", "piles"] as const) {
    for (const key of ["Delete", "Backspace"]) {
      const { edit, onStep, onOpen } = render(view);
      act(() => {
        edit.dispatchEvent(
          new KeyboardEvent("keydown", { key, bubbles: true })
        );
      });
      expect(onStep).toHaveBeenCalledWith(line, -1, edit);
      expect(onOpen).not.toHaveBeenCalled();
    }
  }
});

it("a row's small image without artwork is the plain gradient, while a tile still says the artwork is unavailable", () => {
  expect(render("rows").edit.textContent).not.toContain("Artwork unavailable");
  expect(render("spread").edit.textContent).toContain("Artwork unavailable");
});

it("a picture that keeps failing gives way to the same stand-in as no picture", () => {
  vi.useFakeTimers();
  edition.art = "/api/riftbound/art/p-1/small";
  try {
    for (const [view, words] of [
      ["rows", false],
      ["spread", true],
      ["piles", true],
    ] as const) {
      const { edit } = render(view);
      const asked: (string | null)[] = [];
      for (let image; (image = edit.querySelector("img"));) {
        asked.push(image.getAttribute("src"));
        act(() => void image!.dispatchEvent(new Event("error")));
        act(() => void vi.advanceTimersByTime(5000));
      }
      expect(asked).toEqual([
        "/api/riftbound/art/p-1/small",
        "/api/riftbound/art/p-1/large",
        "/api/riftbound/art/p-1/small",
        "/api/riftbound/art/p-1/large",
      ]);
      expect(edit.textContent!.includes("Artwork unavailable")).toBe(words);
    }
  } finally {
    edition.art = null;
    vi.useRealTimers();
  }
});
