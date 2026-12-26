// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { deckGroups } from "./deckGroups";
import { DeckListBody } from "./DeckListViews";
import type { DeckLine } from "./decks";
import { createEditionPrices } from "../../prices/EditionPrice";
import { RiftboundPrices } from "./EditionPrice";
import type { Edition } from "./catalog";
import type { DeckLayout } from "./navigation";
import { ONE, quantity } from "./quantity";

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
  quantity: quantity(5),
  inDeck: quantity(1),
  elsewhere: quantity(2),
  notOwned: quantity(2),
};

/** Every price is still on its way, unless a test answers them. */
const pending = createEditionPrices({
  limit: 64,
  read: () => new Promise(() => {}),
});
let prices = pending;
afterEach(() => (prices = pending));

function render(view: DeckLayout, copies = 5n, lines = [line]) {
  unmount();
  root = createRoot(host);
  const onOpen = vi.fn();
  const onStep = vi.fn();
  act(() =>
    root!.render(
      createElement(
        RiftboundPrices,
        { value: prices },
        createElement(DeckListBody, {
          view,
          groups: deckGroups(lines),
          quantity: () => copies,
          onOpen,
          onStep,
        })
      )
    )
  );
  const edit = host.querySelector<HTMLButtonElement>(
    'button[aria-label="Edit Alpha Sprite Normal"]'
  )!;
  return { edit, onOpen, onStep };
}

/** Each mark a row draws, as the copy's state. */
const states = (edit: HTMLElement) =>
  [...edit.querySelectorAll("[data-copy-state]")].map((mark) =>
    mark.getAttribute("data-copy-state")
  );

it("fits the read's counts to the line's quantity: in this Deck first, then owned elsewhere, then not owned", () => {
  const marks = (copies: bigint, inDeck: number, elsewhere: number) =>
    states(
      render("rows", copies, [
        { ...line, inDeck: quantity(inDeck), elsewhere: quantity(elsewhere) },
      ]).edit
    );
  expect(marks(5n, 1, 2)).toEqual([
    "here",
    "elsewhere",
    "elsewhere",
    "missing",
    "missing",
  ]);
  // An edit not yet read back: fewer copies than the read counted, or more.
  expect(marks(2n, 1, 2)).toEqual(["here", "elsewhere"]);
  expect(marks(3n, 3, 1)).toEqual(["here", "here", "here"]);
  expect(marks(0n, 1, 1)).toEqual([]);
});

it("Rows draw one row per line with its quantity, its Edition and a mark per copy", () => {
  const { edit, onOpen } = render("rows");
  expect(edit.textContent).toContain("×5");
  expect(edit.textContent).toContain("OGN 001 · Normal");
  expect(states(edit)).toEqual([
    "here",
    "elsewhere",
    "elsewhere",
    "missing",
    "missing",
  ]);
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
    render(view, 7n, [line, spell, other]);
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
  render("rows", 1n);
  expect(host.querySelector("h3")!.getAttribute("aria-label")).toBe(
    "Units, 1 card"
  );
});

it("a Rows line longer than a row's marks gives its counts in figures", () => {
  const { edit } = render("rows", 14n);
  expect(edit.querySelectorAll("[data-copy-state]")).toHaveLength(0);
  expect(edit.textContent).toContain("1✓ 2↻ 11○");
});

it("a line far too long to draw as marks gives every count exactly, in every view", () => {
  const huge: DeckLine = {
    edition,
    quantity: quantity(9007199254740995n),
    inDeck: ONE,
    elsewhere: quantity(9007199254740991n),
    notOwned: quantity(3),
  };
  for (const [view, text] of [
    ["rows", "1✓ 9007199254740991↻ 3○"],
    ["spread", "9007199254740995 on Deck List"],
    ["piles", "×90071992547409959007199254740991↻3○"],
  ] as const) {
    const { edit } = render(view, 9007199254740995n, [huge]);
    expect(states(edit)).toEqual([]);
    expect(edit.textContent).toContain(text);
    expect(edit.textContent).toContain(
      "9007199254740995 copies, 1 in this Deck, 9007199254740991 owned elsewhere, 3 not owned"
    );
    expect(host.querySelector("h3")!.getAttribute("aria-label")).toBe(
      "Units, 9007199254740995 cards"
    );
  }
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
    expect(onStep).toHaveBeenCalledWith(line, 1n, expect.anything());
  }
});

/** What describes the control, an element each. */
const described = (edit: HTMLElement) =>
  edit
    .getAttribute("aria-describedby")!
    .split(" ")
    .map((id) => document.getElementById(id)!.textContent);

it("a row, a tile and a pile keep their names and describe the line's copies", () => {
  for (const view of ["rows", "spread", "piles"] as const)
    expect(described(render(view).edit)[0]).toBe(
      "5 copies, 1 in this Deck, 2 owned elsewhere, 2 not owned"
    );
  expect(described(render("rows", 1n).edit)[0]).toBe("1 copy, 1 in this Deck");
});

it("a row shows and describes the price of the copies on screen, exactly past 2^53, or a dash read as No price", async () => {
  const unpriced = {
    ...line,
    edition: { ...edition, id: "e-2", name: "Beta" },
  };
  const row = async (copies: bigint) => {
    // A store of its own, as a new visit has.
    prices = createEditionPrices({
      limit: 64,
      read: async (ids) => ({
        prices: ids.map((id) => ({
          edition_id: id,
          status: id === "e-1" ? "quote" : "unavailable",
          reason: id === "e-1" ? null : "no_price",
          amount: id === "e-1" ? "0.333333" : null,
          display_amount: id === "e-1" ? "$0.33" : null,
        })),
      }),
    });
    const { edit } = render("rows", copies, [line, unpriced]);
    expect(described(edit)[1]).toBe("…Checking price");
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
    return edit;
  };
  // The total is worked out from the exact price, not from the rounded one.
  const edit = await row(3n);
  expect(edit.textContent).toContain("$1.00");
  expect(described(edit)[1]).toBe("$1.00");
  const none = host.querySelector<HTMLElement>(
    'button[aria-label="Edit Beta Normal"]'
  )!;
  expect(described(none)[1]).toBe("—No price");
  expect(described(await row(9_007_199_254_740_993n))[1]).toBe(
    "$3,002,396,749,180,579.42"
  );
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
      expect(onStep).toHaveBeenCalledWith(line, -1n, edit);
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
