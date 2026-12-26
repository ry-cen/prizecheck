// @vitest-environment jsdom
// The Standard result in the deck builder (#959): the page as a collector sees it, over the fixture Decks and checks this
// file answers by hand.
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FormatIssue, Standing } from "../../ui/formatResult";
import { ToastProvider } from "../../ui/Toast";
import { freshLibrary } from "./catalog";
import type { DeckCheck, DeckChecks } from "./deckCheck";
import type { DeckLists } from "./decklist";
import { DecksView, NEW_DECK } from "./DecksView";
import { DeckError, type DeckReader, type DeckWriter } from "./decks";
import {
  collectionFixtureReader,
  resetCollectionFixtures,
} from "./local/collectionFixtures";
import { deckFixture } from "./local/deckFixtures";
import { changeFixtureDeckLine } from "./local/deckTestHooks";
import { fixtureReader } from "./local/fixtures";
import type { DeckLayout } from "./navigation";
import { quantity } from "./quantity";

type Asked = {
  asOf: string | undefined;
  answer: (check: DeckCheck) => Promise<void>;
  fail: () => Promise<void>;
};
let asked: Asked[];
let checks: DeckChecks;
let decks: DeckReader & DeckWriter;
let root: Root;
let host: HTMLDivElement;
let props: { id: string; tab: string; layout: DeckLayout };
let decklists: DeckLists | undefined;
const TODAY = "2026-12-22";

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
  // jsdom has no layout and no modal dialogs.
  vi.spyOn(Element.prototype, "getClientRects").mockReturnValue([
    {},
  ] as unknown as DOMRectList);
  Object.assign(HTMLDialogElement.prototype, {
    showModal(this: HTMLDialogElement) {
      this.open = true;
    },
    close(this: HTMLDialogElement) {
      this.open = false;
    },
  });
  resetCollectionFixtures();
  asked = [];
  checks = {
    owner: "a",
    check: (_deck, asOf) =>
      new Promise((resolve, reject) => {
        const settled = (settle: () => void) => act(async () => settle());
        asked.push({
          asOf,
          // Answers even a check nobody waits for any more, as a slow network can.
          answer: (check) => settled(() => resolve(check)),
          fail: () => settled(() => reject(new Error("offline"))),
        });
      }),
  };
  decks = { ...deckFixture("a") };
  decklists = undefined;
  props = { id: "deck-1", tab: "deck", layout: "rows" };
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const settle = () =>
  act(async () => {
    await vi.runAllTimersAsync();
  });
const catalog = fixtureReader();
const collection = collectionFixtureReader("a");
let inventoryRevision = 1;
async function show(next: Partial<typeof props> = {}, checked = true) {
  props = { ...props, ...next };
  await act(async () =>
    root.render(
      createElement(
        ToastProvider,
        null,
        createElement(DecksView, {
          reader: decks,
          writer: decks,
          catalog,
          library: freshLibrary,
          onLibrary: () => {},
          collection,
          inventoryRevision,
          ...props,
          checks: checked ? checks : undefined,
          decklists,
          onLayout: () => {},
          navigate: (id, tab = "deck") => void show({ id, tab }),
          confirmed: () => {},
          onWantList: () => {},
          deckHref: () => "#",
          gathered: () => {},
          onPutAway: () => {},
          onReload: () => {},
        })
      )
    )
  );
  await settle();
}

const issue = (
  reason: string,
  lines: string[],
  more?: FormatIssue["more"]
): FormatIssue => ({
  code: reason,
  reason,
  kind: lines.length ? "card" : "deck",
  effect: "not_legal",
  lines,
  ...(more ? { more } : {}),
});
const checked = (
  listRevision: number,
  status: Standing,
  issues: FormatIssue[] = [],
  evaluated_on = TODAY
): DeckCheck => ({
  listRevision,
  result: { status, issues, evaluated_on, notes: [] },
  disclaimer: "This is a guide, not a ruling.",
});
const legal = (revision: number) => checked(revision, "legal");
const last = () => asked[asked.length - 1];

const group = () =>
  host.querySelector<HTMLElement>(
    '[role="group"][aria-label="Standard result"]'
  );
const result = () => group()!.querySelector("button")!;
const line = () => group()!.querySelector('[role="status"]')!.textContent;
const button = (name: string, within: ParentNode = host) =>
  [...within.querySelectorAll("button")].find(
    (each) => (each.getAttribute("aria-label") ?? each.textContent) === name
  )!;
const press = (target: HTMLElement) => act(async () => target.click());
/** The open results dialog. */
const dialog = () =>
  [...host.querySelectorAll<HTMLDialogElement>("dialog[open]")].find((each) =>
    each.textContent!.includes("Standard Result")
  );
const pick = async (day: string) => {
  const field =
    dialog()!.querySelector<HTMLInputElement>('input[type="date"]')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value"
    )!.set!.call(field, day);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
};

describe("the result in the header", () => {
  it("says Legal, Not legal or Unknown, with the count of issues only in its accessible name", async () => {
    for (const [answer, words, name] of [
      [legal(1), "✓Legal", "Legal. Show the Standard result"],
      [
        checked(1, "not_legal", [issue("One", []), issue("Two", ["1"])]),
        "✕Not legal",
        "Not legal, 2 issues. Show the Standard result",
      ],
      [
        checked(1, "unknown", [issue("One", [])]),
        "?Unknown",
        "Unknown, 1 issue. Show the Standard result",
      ],
    ] as const) {
      await show();
      expect(result().textContent).toBe("Checking…");
      expect(result().getAttribute("aria-label")).toBe(
        "Checking the Standard result"
      );
      await last().answer(answer);
      expect(result().textContent).toBe(words);
      expect(result().getAttribute("aria-label")).toBe(name);
      // Coming back to the Deck tab checks again.
      await show({ tab: "library" });
      await show({ tab: "deck" });
    }
  });

  it("checks nothing while the Library shows", async () => {
    await show({ tab: "library" });
    expect(asked).toHaveLength(0);
    expect(group()).toBeNull();
  });

  it("shows nothing for a new Deck, until it exists", async () => {
    await show({ id: NEW_DECK });
    expect(group()).toBeNull();
    expect(asked).toHaveLength(0);
    await show({ tab: "library" });
    await press(button("Add Ember Scout Standard"));
    await settle();
    await show({ tab: "deck" });
    expect(result().textContent).toBe("Checking…");
    await last().answer(legal(2));
    expect(result().textContent).toBe("✓Legal");
  });

  it("shows nothing when the entry offers no checks", async () => {
    await show({}, false);
    expect(host.textContent).toContain("9 cards");
    expect(group()).toBeNull();
  });
});

describe("a Deck List that changes", () => {
  const add = () => press(button("Add one Quiet Resolve Standard"));

  it("is checked again after an edit and after its Undo, and shows no part of the old result meanwhile", async () => {
    await show();
    await last().answer(checked(1, "not_legal", [issue("Banned", ["3"])]));
    expect(host.textContent).toContain("!: format issue");
    await add();
    // Still saving.
    expect(asked).toHaveLength(1);
    expect(result().textContent).toBe("Checking…");
    await settle();
    expect(asked).toHaveLength(2);
    expect(result().textContent).toBe("Checking…");
    await last().answer(legal(2));
    expect(result().textContent).toBe("✓Legal");

    await press(button("Undo", document));
    expect(result().textContent).toBe("Checking…");
    await settle();
    expect(asked).toHaveLength(3);
    await last().answer(checked(3, "not_legal", [issue("Banned", ["3"])]));
    expect(result().textContent).toBe("✕Not legal");
  });

  it("is checked again after an Import", async () => {
    decklists = {
      owner: "a",
      review: async () => ({
        lines: [],
        ignored: [],
        deckList: [{ editionId: "1", quantity: quantity(1) }],
        cards: quantity(1),
        toResolve: 0,
        replace: {
          deckId: "deck-1",
          name: "First Light",
          listRevision: 1,
          current: [{ editionId: "1", quantity: quantity(2) }],
          changes: [{ editionId: "1", quantity: quantity(1) }],
        },
      }),
      importDeck: () => Promise.reject(new Error("not used")),
      exportText: () => Promise.reject(new Error("not used")),
    };
    await show();
    await last().answer(legal(1));
    await press(button("Import"));
    await act(async () => {
      const paste = host.querySelector("textarea")!;
      Object.getOwnPropertyDescriptor(
        HTMLTextAreaElement.prototype,
        "value"
      )!.set!.call(paste, "1 Ember Scout");
      paste.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await press(button("Check List"));
    await press(button("Replace Deck List"));
    await settle();
    expect(asked).toHaveLength(2);
    expect(result().textContent).toBe("Checking…");
    await last().answer(checked(2, "not_legal", [issue("Too few", [])]));
    expect(result().textContent).toBe("✕Not legal");
  });

  it("never shows a late answer about an old revision", async () => {
    await show();
    const [first] = asked;
    await add();
    await settle();
    await first.answer(legal(1));
    expect(result().textContent).toBe("Checking…");
    await last().answer(checked(2, "not_legal", [issue("Too many", [])]));
    expect(result().textContent).toBe("✕Not legal");
    await first.answer(legal(1));
    expect(result().textContent).toBe("✕Not legal");
  });

  it("changed elsewhere: an answer about a newer revision reads the Deck again, and that one is checked", async () => {
    await show();
    changeFixtureDeckLine("a", "deck-1", "1", 5);
    expect(host.textContent).toContain("9 cards");
    await last().answer(legal(2));
    expect(result().textContent).toBe("Checking…");
    await settle();
    expect(host.textContent).toContain("12 cards");
    expect(asked).toHaveLength(2);
    expect(result().textContent).toBe("Checking…");
    await last().answer(legal(2));
    expect(result().textContent).toBe("✓Legal");
  });

  it("stops at Couldn't check when that read fails or finds no newer Deck List", async () => {
    await show();
    // The answer names a revision the Deck doesn't have.
    await last().answer(legal(2));
    await settle();
    expect(result().textContent).toBe("Couldn't check. Retry");
    expect(asked).toHaveLength(1);

    await press(result());
    decks.deck = () => Promise.reject(new Error("offline"));
    await last().answer(legal(2));
    await settle();
    expect(result().textContent).toBe("Couldn't check. Retry");
    expect(asked).toHaveLength(2);
  });

  it("isn't checked while a change waits for Retry, and is once it saves", async () => {
    await show();
    await last().answer(legal(1));
    const { changeDeckList } = decks;
    decks.changeDeckList = () => Promise.reject(new Error("offline"));
    result().focus();
    await add();
    await settle();
    expect(result().textContent).toBe("Not checked yet");
    expect(result().getAttribute("aria-disabled")).toBe("true");
    expect(group()!.querySelector("[role=status]")!.textContent).toBe("");
    expect(document.activeElement).toBe(result());
    expect(asked).toHaveLength(1);
    decks.changeDeckList = changeDeckList;
    await press(button("Retry"));
    await settle();
    await last().answer(legal(2));
    expect(result().textContent).toBe("✓Legal");
  });

  it("deleted elsewhere: shows no result", async () => {
    await show();
    await last().answer(legal(1));
    decks.changeDeckList = () =>
      Promise.reject(new DeckError("DECK_NOT_FOUND"));
    await add();
    await settle();
    expect(host.textContent).toContain("This Deck isn't available any more");
    expect(group()).toBeNull();
  });
});

describe("a check that fails", () => {
  it("offers Retry, and leaves the Deck List there to edit", async () => {
    await show();
    await last().fail();
    expect(result().textContent).toBe("Couldn't check. Retry");
    expect(result().getAttribute("aria-label")).toBe(
      "Couldn't check. Retry the Standard result"
    );
    await press(button("Add one Quiet Resolve Standard"));
    await settle();
    expect(host.textContent).toContain("10 cards");
    await last().fail();
    await press(result());
    expect(result().textContent).toBe("Checking…");
    await last().answer(legal(2));
    expect(result().textContent).toBe("✓Legal");
  });
});

it("one button keeps focus from Checking to Couldn't check, Retry and the result, and ignores presses while it checks", async () => {
  await show();
  const control = result();
  control.focus();
  expect(control.disabled).toBe(false);
  expect(control.getAttribute("aria-disabled")).toBe("true");
  await press(control);
  expect(asked).toHaveLength(1);
  expect(dialog()).toBeUndefined();
  await last().fail();
  expect(control.getAttribute("aria-disabled")).toBeNull();
  await press(control);
  expect(asked).toHaveLength(2);
  await last().answer(legal(1));
  expect(control.textContent).toBe("✓Legal");
  expect(document.activeElement).toBe(control);
});

it("the status line says the standing when it changes and each failure, and stays as it is around other checks", async () => {
  await show();
  const heard: string[] = [];
  const observer = new MutationObserver((records) => {
    for (const record of records)
      for (const node of record.addedNodes) heard.push(node.textContent!);
  });
  observer.observe(group()!.querySelector('[role="status"]')!, {
    childList: true,
    characterData: true,
    subtree: true,
  });
  expect(line()).toBe("");
  const edit = async () => {
    await press(button("Add one Quiet Resolve Standard"));
    await settle();
  };
  const two = [issue("One", []), issue("Two", [])];
  await last().answer(checked(1, "not_legal", two));
  expect(heard).toEqual(["Standard: Not legal"]);
  // The standing stays: nothing is said, and the line isn't cleared while it checks.
  await edit();
  expect(line()).toBe("Standard: Not legal");
  await last().answer(checked(2, "not_legal", two.slice(1)));
  expect(heard).toHaveLength(1);
  await edit();
  await last().answer(legal(3));
  expect(heard).toEqual(["Standard: Not legal", "Standard: Legal"]);
  await edit();
  await last().fail();
  await press(result());
  await last().fail();
  expect(heard.slice(2)).toEqual([
    "Standard: Couldn't check",
    "Standard: Couldn't check",
  ]);
  observer.disconnect();
});

describe("the Standard Result dialog", () => {
  it("shows the date, the issues with their cards named, and the disclaimer, and gives focus back", async () => {
    await show();
    await last().answer(
      checked(1, "not_legal", [
        issue("A Standard deck has exactly 1 Legend; this one has none", []),
        issue("Banned in Standard since November 23, 2026", ["2"]),
      ])
    );
    result().focus();
    await press(result());
    const text = dialog()!.textContent!;
    expect(text).toContain("in Standard as of Dec 22, 2026");
    expect(text).toContain("Deck Issues");
    expect(text).toContain("exactly 1 Legend");
    expect(text).toContain("Card Issues");
    expect(text).toContain("Ember Scout (FL 001 · Foil)");
    expect(text).toContain("This is a guide, not a ruling.");
    expect(text).not.toContain("Rules version");
    await press(button("Close result"));
    expect(dialog()).toBeUndefined();
    expect(document.activeElement).toBe(result());
  });

  it("changed elsewhere under it: shows Checking…, then the new result", async () => {
    await show();
    await last().answer(checked(1, "not_legal", [issue("Too few", [])]));
    await press(result());
    changeFixtureDeckLine("a", "deck-1", "1", 5);
    inventoryRevision++;
    await show();
    expect(dialog()!.textContent).toContain("Checking…");
    expect(dialog()!.textContent).not.toContain("Too few");
    await last().answer(legal(2));
    expect(dialog()!.textContent).toContain("No issues found.");
  });

  it("another date: an answer about a newer revision reads the Deck again, then checks that date again", async () => {
    await show();
    await last().answer(legal(1));
    await press(result());
    await pick("2027-01-29");
    expect(last().asOf).toBe("2027-01-29");
    expect(dialog()!.textContent).toContain("Checking Jan 29, 2027…");
    changeFixtureDeckLine("a", "deck-1", "1", 5);
    await last().answer(checked(2, "legal", [], "2027-01-29"));
    await settle();
    // Today's result and the picked date's are both about revision 1 now, so both are read again.
    const [today, picked] = asked.slice(-2).sort((a) => (a.asOf ? 1 : -1));
    expect([today.asOf, picked.asOf]).toEqual([undefined, "2027-01-29"]);
    expect(dialog()!.textContent).toContain("Checking Jan 29, 2027…");
    await today.answer(legal(2));
    await picked.answer(
      checked(2, "not_legal", [issue("Not in a set", ["1"])], "2027-01-29")
    );
    expect(dialog()!.textContent).toContain("in Standard as of Jan 29, 2027");
    expect(dialog()!.textContent).toContain("Ember Scout (FL 001 · Standard)");
    // The header keeps today's result.
    expect(result().textContent).toBe("✓Legal");
  });

  it("another date that fails: Retry reads it again", async () => {
    await show();
    await last().answer(legal(1));
    await press(result());
    await pick("2027-01-29");
    await last().fail();
    expect(dialog()!.textContent).toContain(
      "The result for Jan 29, 2027 couldn't be checked."
    );
    await press(button("Retry", dialog()));
    expect(last().asOf).toBe("2027-01-29");
    expect(dialog()!.contains(document.activeElement)).toBe(true);
    await last().answer(checked(1, "legal", [], "2027-01-29"));
    expect(dialog()!.textContent).toContain("in Standard as of Jan 29, 2027");
  });
});

it("marks the lines a card issue names in every view, and explains the mark", async () => {
  await show();
  for (const layout of ["rows", "spread", "piles"] as const) {
    await show({ layout });
    if (layout === "rows")
      await last().answer(
        checked(1, "not_legal", [issue("Too few", []), issue("Banned", ["3"])])
      );
    expect(host.textContent).toContain("!: format issue");
    const described = (name: string) =>
      button(name)
        .getAttribute("aria-describedby")!
        .split(" ")
        .map((id) => document.getElementById(id)!.textContent)
        .join(" ");
    expect(described("Edit Quiet Resolve Standard")).toMatch(
      /not owned .*Has a format issue: see the Standard result\.$/
    );
    const marked = [...host.querySelectorAll("li")].filter((each) =>
      each.textContent!.includes("!")
    );
    expect(marked).toEqual([
      button("Edit Quiet Resolve Standard").closest("li"),
    ]);
    expect(described("Edit Ember Scout Foil")).not.toContain("format issue");
  }
});
