// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  CatalogReadError,
  type CardDetail,
  type CardEdition,
  type CatalogReader,
} from "./catalog";
import {
  CardDetailsPopup,
  firstEditions,
  useShownCard,
  versionLabel,
  type ShownCard,
} from "./CardDetailsPopup";
import { quantity } from "./quantity";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const version = (id: string, name = "Card", owned = 0): CardEdition => ({
  id,
  printingId: id,
  name,
  set: { id: "s", name: "Set", code: "SET" },
  number: "001",
  domains: [],
  types: [],
  energy: null,
  power: null,
  finish: "Foil",
  art: null,
  orientation: null,
  rarity: null,
  owned: quantity(owned),
  standing: { standard: { status: "legal", reasons: [] } },
});

it.each([
  ["Card", "Foil", "Foil"],
  ["Card", "Metal", "Metal"],
  ["Card (Signature)", "Foil", "Signature · Foil"],
  ["Card (Metal) (Best Of)", "Metal", "Metal, Best Of"],
  // A card can have an Edition with another finish beside its Metal one.
  ["Card (Metal) (Best Of)", "Foil", "Metal, Best Of · Foil"],
  ["Card (One) of Two", "Foil", "Foil"],
])("names the version of %s in %s", (name, finish, label) => {
  expect(versionLabel({ ...version("1", name), finish })).toBe(label);
});

it("lists the first Editions, the owned ones and the open one of a card with many", () => {
  const many = Array.from({ length: 12 }, (_, n) =>
    version(String(n), "Card", n === 8 ? 1 : 0)
  );
  expect(firstEditions(many, ["10"]).map((e) => e.id)).toEqual([
    "0",
    "1",
    "2",
    "3",
    "4",
    "8",
    "10",
  ]);
  expect(firstEditions(many.slice(0, 6), [])).toHaveLength(6);
});

let root: Root;
let shown: ShownCard;
const answers = new Map<string, () => Promise<CardDetail | null>>();
const reader = {
  scope: "riftbound",
  detail: (id: string) => answers.get(id)!(),
} as unknown as CatalogReader;
const card = (id: string, ...ids: string[]): CardDetail => {
  const editions = ids.map((each) => version(each));
  const own = editions.find((e) => e.id === id)!;
  return { ...own, might: 1, rulesText: [id], editions };
};
function Probe({ id }: { id: string }) {
  shown = useShownCard(reader, id, true, 1);
  return null;
}
const show = (id: string) =>
  act(async () => root.render(createElement(Probe, { id })));
beforeEach(() => {
  root = createRoot(document.createElement("div"));
  answers.clear();
});
afterEach(() => act(() => root.unmount()));

it("keeps the card while another of its Editions is read, and when that read fails", async () => {
  answers.set("1", async () => card("1", "1", "2", "3"));
  let answer!: (value: CardDetail) => void;
  answers.set("2", () => new Promise((resolve) => (answer = resolve)));
  answers.set("3", async () => {
    throw new CatalogReadError("unavailable");
  });
  await show("1");
  await show("2");
  expect([shown.edition?.id, shown.card?.rulesText]).toEqual(["2", ["1"]]);
  await act(async () => answer(card("2", "1", "2", "3")));
  expect(shown.card?.rulesText).toEqual(["2"]);
  await show("3");
  expect([shown.edition?.id, shown.failure]).toEqual(["3", null]);
});

it("puts the card away when nobody is signed in any more", async () => {
  answers.set("1", async () => card("1", "1", "2"));
  answers.set("2", async () => {
    throw new CatalogReadError("denied");
  });
  await show("1");
  await show("2");
  expect([shown.failure, shown.edition]).toEqual(["denied", null]);
});

it("never shows one card's details for another card", async () => {
  answers.set("1", async () => card("1", "1"));
  answers.set("9", () => new Promise(() => {}));
  const refused = vi.fn(async () => {
    throw new CatalogReadError("denied");
  });
  answers.set("8", refused);
  await show("1");
  await show("9");
  expect([shown.card, shown.edition]).toEqual([undefined, null]);
  await show("8");
  expect([shown.failure, shown.edition]).toEqual(["denied", null]);
});

it("steps on from the last loaded card once more arrive, unless ‹ or a pick moved on meanwhile", async () => {
  HTMLDialogElement.prototype.showModal ??= function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close ??= function () {
    this.open = false;
  };
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
  const host = document.body.appendChild(document.createElement("div"));
  const popup = createRoot(host);
  let id = "";
  let count = 8;
  // Drawn again in the same turn as a step or a pick, as the pages do.
  const go = (next: string) => {
    id = next;
    popup.render(element());
  };
  const element = () =>
    createElement(CardDetailsPopup, {
      open: true,
      id,
      edition: version(id),
      card: {
        ...card("8", "8", "8b"),
        editions: [version("8"), version("8b", "Card (Metal)")],
      },
      failure: null,
      retry() {},
      rows: Array.from({ length: count }, (_, n) => version(String(n + 1))),
      total: 20,
      listing: {
        canLoad: false,
        unfinished: true,
        failedMore: false,
        loadMore() {},
      },
      onStep: go,
      onPick: go,
      onClose() {},
      returnFocus: { current: null },
      revision: 1,
    } as unknown as Parameters<typeof CardDetailsPopup>[0]);
  const draw = () => act(async () => popup.render(element()));
  const press = async (name: RegExp) => {
    const button = [...document.querySelectorAll("button")].find((b) =>
      name.test(b.getAttribute("aria-label") ?? b.textContent ?? "")
    )!;
    await act(async () => button.click());
  };
  const arrive = async () => {
    count = 16;
    await draw();
  };
  try {
    id = "8";
    await draw();
    await press(/next/i);
    expect(id).toBe("8");
    await press(/previous/i);
    expect(id).toBe("7");
    await arrive();
    expect(id).toBe("7");

    count = 8;
    id = "8";
    await draw();
    await press(/next/i);
    await press(/Metal/);
    expect(id).toBe("8b");
    await arrive();
    expect(id).toBe("8b");

    count = 8;
    id = "7";
    await draw();
    id = "8";
    await draw();
    await press(/next/i);
    await arrive();
    expect(id).toBe("9");
  } finally {
    await act(async () => popup.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});
