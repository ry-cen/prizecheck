import { expect, type Locator, type Page } from "@playwright/test";
import { signInAsOwner } from "./support/sign-in";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";

import { listCards } from "./support/deck-list";
import { expectTouchTarget } from "./support/touch-target";
import { startAsNewOwner } from "./support/owner";
import { test, artUpstream } from "./support/art-upstream";

// Editing the Deck List (#177): the deck builder's library (the browse route with the Deck's id), adding by drag and
// by tap, the copy sheet's ±1 and Swap, Delete and Backspace, one batch per edit with an Undo toast, and fast taps
// merged behind the command on its way.

const ORIGIN = process.env.TEST_ORIGIN || "http://localhost:5173";

type Card = {
  name: string;
  set: [id: string, name: string];
  number: string;
  category: "Pokemon" | "Trainer" | "Energy";
  types?: string[];
  trainerType?: string;
  evolveFrom?: string;
};

/** Charmander in two sets (functionally identical, so either copy swaps for the other), Pikachu, a Supporter, an Item and
 * an Energy. None of the sets is in the format rules, so every card's standing is unknown and shows "?". */
const CARDS: Record<string, Card> = {
  "edit-1": {
    name: "Charmander",
    set: ["set-a", "Alpha Set"],
    number: "4",
    category: "Pokemon",
    types: ["Fire"],
  },
  "edit-2": {
    name: "Charmander",
    set: ["set-c", "Gamma Set"],
    number: "9",
    category: "Pokemon",
    types: ["Fire"],
  },
  "edit-3": {
    name: "Pikachu",
    set: ["set-a", "Alpha Set"],
    number: "25",
    category: "Pokemon",
    types: ["Lightning"],
  },
  "edit-4": {
    name: "Professor's Research",
    set: ["set-b", "Beta Set"],
    number: "1",
    category: "Trainer",
    trainerType: "Supporter",
  },
  "edit-5": {
    name: "Ultra Ball",
    set: ["set-b", "Beta Set"],
    number: "2",
    category: "Trainer",
    trainerType: "Item",
  },
  "edit-6": {
    name: "Basic Fire Energy",
    set: ["set-b", "Beta Set"],
    number: "10",
    category: "Energy",
    types: ["Fire"],
  },
};

/** Replaces the catalog with CARDS through the real import (card kind, Trainer Type and Card Identity derived as a
 * TCGdex pull derives them). This also clears every Holding. */
function promoteCatalog() {
  execFileSync(
    ".venv/bin/python",
    [
      "-c",
      `import json, sys
import test_catalog_search as search
cards = json.loads(sys.argv[1])
class Attributed(search.SearchSource):
    def fetch(self, source_id):
        card = cards[source_id]
        record = {"id": source_id, "name": card["name"], "localId": card["number"],
                  "set": {"id": card["set"][0], "name": card["set"][1]}, "category": card["category"],
                  "image": "https://assets.tcgdex.net/en/fixture/" + source_id,
                  "variants": {"normal": True, "reverse": False}}
        for field in ("types", "trainerType", "evolveFrom"):
            if card.get(field):
                record[field] = card[field]
        if card["name"] == "Charmander":
            record["hp"] = 70
            record["attacks"] = [{"name": "Ember", "cost": ["Fire"], "damage": "30", "effect": ""}]
        if card["category"] == "Energy":
            record["energyType"] = "Normal"
        return record
search.SearchSource = Attributed
search.promote({key: card["name"] for key, card in cards.items()})`,
      JSON.stringify(CARDS),
    ],
    { env: { ...process.env, PYTHONPATH: "api:api/tests" } }
  );
}

async function query<T>(sql: string, values: unknown[] = []): Promise<T[]> {
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  try {
    return (await pool.query(sql, values)).rows as T[];
  } finally {
    await pool.end();
  }
}

async function signIn(page: Page) {
  // Card art comes through the art route; the API fetches it from the art stub (a 1×1 PNG).
  (await artUpstream()).reset();
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  try {
    await pool.query("DELETE FROM auth_send_event");
    await startAsNewOwner(pool);
  } finally {
    await pool.end();
  }
  await signInAsOwner(page, "/collection");
  // Signed out, /collection shows the sign-in card at the same address, so wait for the shell.
  await expect(
    page.getByRole("navigation", { name: "Main views" })
  ).toBeVisible();
}

async function post(page: Page, path: string, data: object) {
  const response = await page.request.post(`${ORIGIN}${path}`, {
    headers: { origin: ORIGIN },
    data,
  });
  expect(response.ok(), await response.text()).toBe(true);
  return response.json();
}

async function put(page: Page, path: string, data: object) {
  const response = await page.request.put(`${ORIGIN}${path}`, {
    headers: { origin: ORIGIN },
    data,
  });
  expect(response.ok(), await response.text()).toBe(true);
  return response.json();
}

type Built = {
  deckId: string;
  owner: string;
  editions: Record<string, string>;
};

/**
 * A Deck holding 2 Alpha Set Charmander, with 1 more in a Binder (3 owned, 1 free) and 1 Professor's Research in the
 * Binder (1 owned, 1 free). `lines` puts cards on its Deck List; `target` sets its Target Format through the API.
 */
async function buildDeck(
  page: Page,
  lines: Record<string, number> = {},
  target?: "expanded"
): Promise<Built> {
  const deckId = (
    await post(page, "/api/decks", {
      name: `Edit ${randomUUID().slice(0, 6)}`,
      idempotency_key: randomUUID(),
    })
  ).location.id as string;
  const binderId = (
    await post(page, "/api/location-tree", {
      name: `Binder ${randomUUID().slice(0, 6)}`,
      parent_id: null,
      parent_version: null,
      idempotency_key: randomUUID(),
    })
  ).location.id as string;
  const editions: Record<string, string> = {};
  for (const row of await query<{ source_id: string; id: string }>(
    `SELECT p.source_id,e.id FROM catalog_edition e JOIN catalog_printing p ON p.id=e.printing_id
     WHERE p.source_id LIKE 'edit-%' AND e.descriptor->>'finish'='normal'`
  ))
    editions[row.source_id] = row.id;
  const hold = (location: string, key: string, quantity: number) =>
    post(page, "/api/holdings", {
      location_id: location,
      edition_id: editions[key],
      quantity: String(quantity),
      idempotency_key: randomUUID(),
    });
  await hold(deckId, "edit-1", 2);
  await hold(binderId, "edit-1", 1);
  await hold(binderId, "edit-4", 1);
  const [{ owner_id: owner }] = await query<{ owner_id: string }>(
    "SELECT owner_id FROM location WHERE id=$1",
    [deckId]
  );
  // Holding copies in a Deck lists them (migration 031): start from an empty Deck List, then the wanted lines.
  await query("DELETE FROM deck_list_line WHERE deck_id=$1", [deckId]);
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  try {
    await listCards(
      pool,
      owner,
      deckId,
      Object.fromEntries(
        Object.entries(lines).map(([key, quantity]) => [
          editions[key],
          quantity,
        ])
      )
    );
  } finally {
    await pool.end();
  }
  if (target) {
    const [{ revision }] = await query<{ revision: string }>(
      "SELECT revision FROM deck_list WHERE deck_id=$1",
      [deckId]
    );
    await put(page, `/api/decks/${deckId}/deck-list/target-format`, {
      target_format: target,
      revision: Number(revision),
      idempotency_key: randomUUID(),
    });
  }
  return { deckId, owner, editions };
}

/** The Deck List as `{source id: quantity}`, read from the database. */
async function listed(built: Built): Promise<Record<string, number>> {
  const rows = await query<{ source_id: string; quantity: string }>(
    `SELECT p.source_id,l.quantity FROM deck_list_line l JOIN catalog_edition e ON e.id=l.edition_id
     JOIN catalog_printing p ON p.id=e.printing_id WHERE l.deck_id=$1`,
    [built.deckId]
  );
  return Object.fromEntries(
    rows.map((row) => [row.source_id, Number(row.quantity)])
  );
}

const deckList = (page: Page) =>
  page.getByRole("region", { name: /^Deck(?: List| \d)/ });
const copies = (page: Page, name: string) =>
  deckList(page).getByRole("button", { name: new RegExp(`^${name},`) });
async function setup(page: Page) {
  promoteCatalog();
  await signIn(page);
  const built = await buildDeck(page, { "edit-1": 3, "edit-3": 2 });
  await page.goto(`${ORIGIN}/decks/${built.deckId}`);
  await page.getByRole("radio", { name: "Spread", exact: true }).click();
  const tab = page.getByRole("tab", { name: /^Deck / });
  if (await tab.isVisible()) await tab.click();
  return built;
}
async function order(page: Page, first: string) {
  await expect(
    deckList(page).locator("li").first().getByRole("button").first()
  ).toHaveAccessibleName(new RegExp(`^${first},`));
}
test.describe("desktop", () => {
  test.use({ viewport: { width: 1280, height: 800 } });
  test("Spread: one Tab stop per line, arrows move between its copies", async ({
    page,
  }) => {
    await setup(page);
    const a = copies(page, "Charmander");
    await a.first().focus();
    await page.keyboard.press("Tab");
    await expect(
      deckList(page).getByRole("button", { name: "Remove one Charmander" })
    ).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(
      deckList(page).getByRole("button", { name: "Add one Charmander" })
    ).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(copies(page, "Pikachu").first()).toBeFocused();
    await page.keyboard.press("Shift+Tab");
    await expect(
      deckList(page).getByRole("button", { name: "Add one Charmander" })
    ).toBeFocused();
    await a.first().focus();
    for (const [key, index] of [
      ["ArrowRight", 1],
      ["End", 2],
      ["Home", 0],
    ] as const) {
      await page.keyboard.press(key);
      await expect(a.nth(index)).toBeFocused();
    }
    await page.keyboard.press("Enter");
    await expect(
      page.getByRole("dialog", { name: "Charmander", exact: true })
    ).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(
      page.getByRole("dialog", { name: "Charmander", exact: true })
    ).toBeHidden();
  });
  // #880: the Deck List keeps each line where it was added, so the place survives opening the Deck again.
  test("Spread: a line keeps its place after +1, also when the Deck is opened again", async ({
    page,
  }) => {
    const built = await setup(page);
    for (let i = 0; i < 2; i++) {
      await copies(page, "Pikachu").first().hover();
      await deckList(page)
        .getByRole("button", { name: "Add one Pikachu" })
        .click();
      await expect
        .poll(() => listed(built))
        .toEqual({ "edit-1": 3, "edit-3": 3 + i });
    }
    await order(page, "Charmander");
    await page.reload();
    await order(page, "Charmander");
  });
  test("Library additions and removing then Undo keep the order, and so does opening the Deck again", async ({
    page,
  }) => {
    const built = await setup(page);
    const library = page.getByRole("complementary", { name: "Library" });
    await library
      .getByRole("button", { name: "Remove filter: Owned", exact: true })
      .click();
    await library.getByRole("button", { name: /^Pikachu, / }).click();
    const sheet = page.getByRole("dialog", { name: "Pikachu", exact: true });
    for (let i = 0; i < 2; i++) {
      await sheet
        .getByRole("button", { name: "+1, Add one Pikachu", exact: true })
        .click();
      await expect
        .poll(() => listed(built))
        .toEqual({ "edit-1": 3, "edit-3": 3 + i });
    }
    await page.keyboard.press("Escape");
    await order(page, "Charmander");
    for (let i = 0; i < 4; i++) {
      await copies(page, "Pikachu").first().focus();
      await page.keyboard.press("Delete");
      await expect
        .poll(() => listed(built))
        .toEqual(i === 3 ? { "edit-1": 3 } : { "edit-1": 3, "edit-3": 3 - i });
      await expect(copies(page, "Pikachu")).toHaveCount(3 - i);
    }
    await page
      .getByRole("region", { name: "Notifications" })
      .getByRole("button", { name: "Undo", exact: true })
      .click();
    await expect(copies(page, "Pikachu")).toHaveCount(1);
    await order(page, "Charmander");
    for (let i = 0; i < 3; i++) {
      await copies(page, "Pikachu").first().hover();
      await deckList(page)
        .getByRole("button", { name: "Add one Pikachu" })
        .click();
      await expect
        .poll(() => listed(built))
        .toEqual({ "edit-1": 3, "edit-3": 2 + i });
    }
    await order(page, "Charmander");
    await page.goto(`${ORIGIN}/decks`);
    await page.goto(`${ORIGIN}/decks/${built.deckId}`);
    await order(page, "Charmander");
  });
});
test.describe("new Library line", () => {
  test.use({ viewport: { width: 1280, height: 800 } });
  test("a new line follows displayed lines in its group", async ({ page }) => {
    const built = await setup(page);
    const library = page.getByRole("complementary", { name: "Library" });
    await library
      .getByRole("button", { name: "Remove filter: Owned", exact: true })
      .click();
    await library
      .getByRole("button", { name: /^Charmander, set-c 9, Gamma Set/ })
      .click();
    const sheet = page.getByRole("dialog", { name: "Charmander", exact: true });
    await sheet
      .getByRole("button", { name: "+1, Add one Charmander", exact: true })
      .click();
    await expect
      .poll(() => listed(built))
      .toEqual({ "edit-1": 3, "edit-3": 2, "edit-2": 1 });
    await page.keyboard.press("Escape");
    await expect(
      deckList(page).locator("li").last().getByRole("button").first()
    ).toHaveAccessibleName(/^Charmander, Gamma Set/);
  });
});

test.describe("phone", () => {
  test.use({
    viewport: { width: 375, height: 812 },
    isMobile: true,
    hasTouch: true,
  });
  test("phone Spread: one tabbable copy per line", async ({ page }) => {
    await setup(page);
    await expect(
      deckList(page).locator('[data-copy-ordinal][tabindex="0"]')
    ).toHaveCount(2);
  });
  test("phone: the copy sheet's +1 keeps the line's place", async ({
    page,
  }) => {
    const built = await setup(page);
    await copies(page, "Pikachu").first().click();
    const sheet = page.getByRole("dialog", { name: "Pikachu", exact: true });
    for (let i = 0; i < 2; i++) {
      await sheet
        .getByRole("button", { name: "+1, Add one Pikachu", exact: true })
        .click();
      await expect
        .poll(() => listed(built))
        .toEqual({ "edit-1": 3, "edit-3": 3 + i });
    }
    await page.keyboard.press("Escape");
    await order(page, "Charmander");
  });
});

// #880 part 2: reordering lines by hand within their card-type group, by drag (a row by its grip, or any row, card or
// pile) and by Alt+↑ and Alt+↓, with the Undo toast; a swap keeps the line's place.

/** The Deck List's lines as source ids, in their stored order. */
async function stored(built: Built): Promise<string[]> {
  const rows = await query<{ source_id: string }>(
    `SELECT p.source_id FROM deck_list_line l JOIN catalog_edition e ON e.id=l.edition_id
     JOIN catalog_printing p ON p.id=e.printing_id WHERE l.deck_id=$1 ORDER BY l.position`,
    [built.deckId]
  );
  return rows.map((row) => row.source_id);
}

/** A card-type group of the Deck List, by its heading ("Pokémon, 6 cards"). */
const group = (page: Page, title: string) =>
  deckList(page).getByRole("region", { name: new RegExp(`^${title}, `) });

/** A group's lines as they read, each by its first control's name up to the first colon or comma after the Edition:
 * "Charmander, Alpha Set · 4 · Normal". */
async function shown(page: Page, title: string): Promise<string[]> {
  return group(page, title)
    .locator("li")
    .evaluateAll((items) =>
      items.map((item) =>
        (item.querySelector("button")?.getAttribute("aria-label") ?? "")
          .split(/[:,]/)
          .slice(0, 2)
          .join(",")
      )
    );
}

const ALPHA = "Charmander, Alpha Set · 4 · Normal";
const GAMMA = "Charmander, Gamma Set · 9 · Normal";
const PIKACHU = "Pikachu, Alpha Set · 25 · Normal";

/** The line element (`li`) a control is in. */
const lineOf = (control: Locator) =>
  control.locator("xpath=ancestor::li[@data-reorder-line][1]");

/** The drop bar a line draws: which edge of the line it is on, or null when it draws none. */
async function bar(line: Locator): Promise<string | null> {
  return line.evaluate((element) => {
    const style = getComputedStyle(element, "::before");
    if (
      style.content === "none" ||
      style.backgroundColor === "rgba(0, 0, 0, 0)"
    )
      return null;
    // The bar sits just outside the edge it is drawn on, so that edge's offset is the negative one.
    return (
      (["top", "bottom", "left", "right"] as const).find(
        (edge) => parseFloat(style[edge]) < 0
      ) ?? null
    );
  });
}

/** Presses `from` with the mouse, moves past the drag threshold to the `edge` quarter of `to`, checks the bar `to` draws
 * there, and lets go. */
async function dragTo(
  page: Page,
  from: Locator,
  to: Locator,
  edge: "top" | "bottom" | "left" | "right",
  expected: string | null = edge
) {
  for (const each of [from, to])
    await each.evaluate((element) =>
      element.scrollIntoView({ block: "center" })
    );
  const start = (await from.boundingBox())!;
  const end = (await to.boundingBox())!;
  const x =
    end.x + end.width * (edge === "left" ? 0.2 : edge === "right" ? 0.8 : 0.5);
  const y =
    end.y +
    end.height * (edge === "top" ? 0.25 : edge === "bottom" ? 0.75 : 0.5);
  await page.mouse.move(start.x + start.width / 2, start.y + start.height / 2);
  await page.mouse.down();
  await page.mouse.move(
    start.x + start.width / 2 + 8,
    start.y + start.height / 2 + 8,
    { steps: 2 }
  );
  await page.mouse.move(x, y, { steps: 8 });
  await expect.poll(() => bar(lineOf(to))).toBe(expected);
  await page.mouse.up();
}

/** Counts the batch Deck List commands the page sends. */
function changesSent(page: Page) {
  const sent: string[] = [];
  page.on("request", (request) => {
    if (
      request.method() === "POST" &&
      request.url().endsWith("/deck-list/changes")
    )
      sent.push(request.postData() ?? "");
  });
  return sent;
}

async function openReorder(page: Page, layout = "rows") {
  promoteCatalog();
  await signIn(page);
  const built = await buildDeck(page, {
    "edit-1": 3,
    "edit-3": 2,
    "edit-2": 1,
    "edit-4": 1,
    "edit-5": 1,
  });
  await page.goto(`${ORIGIN}/decks/${built.deckId}?layout=${layout}`);
  const tab = page.getByRole("tab", { name: /^Deck / });
  if (await tab.isVisible()) await tab.click();
  await expect
    .poll(() => shown(page, "Pokémon"))
    .toEqual([ALPHA, PIKACHU, GAMMA]);
  return built;
}

const notifications = (page: Page) =>
  page.getByRole("region", { name: "Notifications" });
const saveLabel = (page: Page) => page.locator("[data-save-status]");

/** A finger on the page's touch screen, through the DevTools protocol (Playwright's own touch API only taps). */
async function finger(page: Page) {
  const cdp = await page.context().newCDPSession(page);
  let at = { x: 0, y: 0 };
  const send = (
    type: "touchStart" | "touchMove" | "touchEnd",
    points: { x: number; y: number }[]
  ) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: points });
  return {
    down: async (x: number, y: number) => {
      at = { x, y };
      await send("touchStart", [at]);
    },
    /** Slides to (x, y) in `steps` steps. */
    move: async (x: number, y: number, steps = 10) => {
      const from = at;
      for (let step = 1; step <= steps; step++)
        await send("touchMove", [
          {
            x: from.x + ((x - from.x) * step) / steps,
            y: from.y + ((y - from.y) * step) / steps,
          },
        ]);
      at = { x, y };
    },
    up: () => send("touchEnd", []),
  };
}

const centre = async (locator: Locator) => {
  const box = (await locator.boundingBox())!;
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
};

test.describe("reorder on a desktop", () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test("Rows: dragging a row or its grip moves its line within its group, shows where it lands, survives a reload, and Undo puts it back", async ({
    page,
  }) => {
    const built = await openReorder(page);
    const sent = changesSent(page);
    const row = (name: string) =>
      group(page, "Pokémon").getByRole("button", {
        name: new RegExp(`^${name}`),
      });

    // Gamma's row, dropped on Alpha's top half, goes before it.
    await dragTo(page, row(GAMMA), row(ALPHA), "top");
    await expect
      .poll(() => shown(page, "Pokémon"))
      .toEqual([GAMMA, ALPHA, PIKACHU]);
    await expect(notifications(page)).toContainText("Moved Charmander.");
    await expect(saveLabel(page)).toHaveText("Saved");
    await expect
      .poll(() => stored(built))
      .toEqual(["edit-2", "edit-1", "edit-3", "edit-4", "edit-5"]);
    expect(JSON.parse(sent[0])).toMatchObject({
      changes: [],
      moves: [{ side: "before", anchor_edition_id: built.editions["edit-1"] }],
    });
    // The click that ends a drag opens no copy sheet.
    await expect(page.getByRole("dialog")).toHaveCount(0);

    // Undo puts it back.
    await notifications(page)
      .getByRole("button", { name: "Undo", exact: true })
      .click();
    await expect(notifications(page)).toContainText(
      "Undone: Moved Charmander."
    );
    await expect
      .poll(() => shown(page, "Pokémon"))
      .toEqual([ALPHA, PIKACHU, GAMMA]);
    await expect
      .poll(() => stored(built))
      .toEqual(["edit-1", "edit-3", "edit-2", "edit-4", "edit-5"]);

    // By the grip, shown on hover: Alpha below Pikachu's bottom half.
    await row(ALPHA).hover();
    const grip = lineOf(row(ALPHA)).locator('[aria-hidden="true"]', {
      hasText: "⋮⋮",
    });
    await expect(grip).toHaveCSS("opacity", "1");
    await dragTo(page, grip, row(PIKACHU), "bottom");
    await expect
      .poll(() => shown(page, "Pokémon"))
      .toEqual([PIKACHU, ALPHA, GAMMA]);
    await expect
      .poll(() => stored(built))
      .toEqual(["edit-3", "edit-1", "edit-2", "edit-4", "edit-5"]);

    // A drop beside itself, or on another group, moves nothing and draws no bar.
    const before = sent.length;
    await dragTo(page, row(ALPHA), row(GAMMA), "top", null);
    await dragTo(
      page,
      group(page, "Items").getByRole("button", { name: /^Ultra Ball/ }),
      row(PIKACHU),
      "top",
      null
    );
    await expect(saveLabel(page)).toHaveText("Saved");
    expect(sent.length).toBe(before);

    await page.reload();
    await expect
      .poll(() => shown(page, "Pokémon"))
      .toEqual([PIKACHU, ALPHA, GAMMA]);
  });

  test("Spread and Piles: dragging any copy or the pile moves its line", async ({
    page,
  }) => {
    const built = await openReorder(page, "spread");
    // Pikachu's second copy, dropped on the left of Alpha's first copy, puts Pikachu first.
    const pikachu = group(page, "Pokémon").getByRole("button", {
      name: new RegExp(`^${PIKACHU}, copy 2 of 2`),
    });
    const alpha = group(page, "Pokémon").getByRole("button", {
      name: new RegExp(`^${ALPHA}, copy 1 of 3`),
    });
    await dragTo(page, pikachu, alpha, "left");
    await expect
      .poll(() => stored(built))
      .toEqual(["edit-3", "edit-1", "edit-2", "edit-4", "edit-5"]);
    await expect(notifications(page)).toContainText("Moved Pikachu.");

    await page.getByRole("radio", { name: "Piles", exact: true }).click();
    const pile = (name: string) =>
      group(page, "Pokémon").getByRole("button", {
        name: new RegExp(`^${name}`),
      });
    await dragTo(page, pile(PIKACHU), pile(GAMMA), "right");
    await expect
      .poll(() => shown(page, "Pokémon"))
      .toEqual([ALPHA, GAMMA, PIKACHU]);
    await expect
      .poll(() => stored(built))
      .toEqual(["edit-1", "edit-2", "edit-3", "edit-4", "edit-5"]);
  });

  test("Alt+↑ and Alt+↓ move the focused line one place, keep focus on it and say where it went", async ({
    page,
  }) => {
    const built = await openReorder(page);
    const said = deckList(page)
      .getByRole("status")
      .filter({ hasText: /Moved|already/ });
    const pikachu = group(page, "Pokémon").getByRole("button", {
      name: new RegExp(`^${PIKACHU}`),
    });
    await expect(pikachu).toHaveAttribute(
      "aria-keyshortcuts",
      /Alt\+ArrowUp Alt\+ArrowDown/
    );
    await pikachu.focus();
    await page.keyboard.press("Alt+ArrowUp");
    await expect(said).toHaveText(/^Moved Pikachu before Charmander\.\s?$/);
    await expect(pikachu).toBeFocused();
    await expect
      .poll(() => shown(page, "Pokémon"))
      .toEqual([PIKACHU, ALPHA, GAMMA]);
    await page.keyboard.press("Alt+ArrowUp");
    await expect(said).toHaveText(/^Pikachu is already first\.\s?$/);
    // Twice down, fast: both moves count, in order.
    await page.keyboard.press("Alt+ArrowDown");
    await page.keyboard.press("Alt+ArrowDown");
    await expect(said).toHaveText(/^Moved Pikachu after Charmander\.\s?$/);
    await expect(pikachu).toBeFocused();
    await expect
      .poll(() => shown(page, "Pokémon"))
      .toEqual([ALPHA, GAMMA, PIKACHU]);
    await expect(saveLabel(page)).toHaveText("Saved");
    await expect
      .poll(() => stored(built))
      .toEqual(["edit-1", "edit-2", "edit-3", "edit-4", "edit-5"]);
    // A line moves only within its group: the Supporter is alone in its group.
    const research = group(page, "Supporters").getByRole("button", {
      name: /^Professor's Research/,
    });
    await research.focus();
    await page.keyboard.press("Alt+ArrowUp");
    await expect(said).toHaveText(
      /^Professor's Research is already first\.\s?$/
    );
    await page.reload();
    await expect
      .poll(() => shown(page, "Pokémon"))
      .toEqual([ALPHA, GAMMA, PIKACHU]);
  });

  test("Escape during a drag puts the line back where it was and saves nothing", async ({
    page,
  }) => {
    const built = await openReorder(page);
    const sent = changesSent(page);
    const row = (name: string) =>
      group(page, "Pokémon").getByRole("button", {
        name: new RegExp(`^${name}`),
      });
    const start = await centre(row(ALPHA));
    const end = (await row(PIKACHU).boundingBox())!;
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    await page.mouse.move(start.x + 8, start.y + 8, { steps: 2 });
    await page.mouse.move(start.x, end.y + end.height * 0.75, { steps: 8 });
    await expect.poll(() => bar(lineOf(row(PIKACHU)))).toBe("bottom");
    await page.keyboard.press("Escape");
    await expect.poll(() => bar(lineOf(row(PIKACHU)))).toBe(null);
    await expect(lineOf(row(ALPHA))).not.toHaveCSS("opacity", "0.4");
    await page.mouse.up();
    // The drag's click is swallowed: no copy sheet opens, and nothing moved or was sent.
    await expect(page.getByRole("dialog")).toHaveCount(0);
    expect(sent).toHaveLength(0);
    await expect
      .poll(() => shown(page, "Pokémon"))
      .toEqual([ALPHA, PIKACHU, GAMMA]);
    expect(await stored(built)).toEqual([
      "edit-1",
      "edit-3",
      "edit-2",
      "edit-4",
      "edit-5",
    ]);
  });

  test("the copy sheet's Move earlier and Move later move the line one place, show their keys and say where it went", async ({
    page,
  }) => {
    const built = await openReorder(page);
    await group(page, "Pokémon")
      .getByRole("button", { name: new RegExp(`^${PIKACHU}`) })
      .click();
    const sheet = page.getByRole("dialog", { name: "Pikachu", exact: true });
    const earlier = sheet.getByRole("button", {
      name: "Move earlier",
      exact: true,
    });
    const later = sheet.getByRole("button", {
      name: "Move later",
      exact: true,
    });
    const said = sheet.getByRole("status").filter({ hasText: /Moved|already/ });
    // Each shows the key that does the same on a focused row, card or pile.
    await expect(earlier).toContainText("Alt ↑");
    await expect(earlier).toHaveAttribute("aria-keyshortcuts", "Alt+ArrowUp");
    await expect(later).toContainText("Alt ↓");
    await earlier.click();
    await expect(said).toHaveText(/^Moved Pikachu before Charmander\.\s?$/);
    await expect
      .poll(() => shown(page, "Pokémon"))
      .toEqual([PIKACHU, ALPHA, GAMMA]);
    // First in its group: Move earlier is off, and focus went to Move later.
    await expect(earlier).toBeDisabled();
    await expect(later).toBeFocused();
    await expect
      .poll(() => stored(built))
      .toEqual(["edit-3", "edit-1", "edit-2", "edit-4", "edit-5"]);
    // The sheet shows the saved move with its Undo, without saying it again.
    await expect(
      sheet.getByText("Moved Pikachu.", { exact: true })
    ).toBeVisible();
    await page.keyboard.press("Alt+ArrowDown");
    await expect(said).toHaveText(/^Moved Pikachu after Charmander\.\s?$/);
    await expect
      .poll(() => shown(page, "Pokémon"))
      .toEqual([ALPHA, PIKACHU, GAMMA]);
    await expect(earlier).toBeEnabled();
    await expect
      .poll(() => stored(built))
      .toEqual(["edit-1", "edit-3", "edit-2", "edit-4", "edit-5"]);
    await sheet.getByRole("button", { name: "Undo", exact: true }).click();
    await expect(sheet).toContainText("Undone: Moved Pikachu.");
    await expect
      .poll(() => stored(built))
      .toEqual(["edit-3", "edit-1", "edit-2", "edit-4", "edit-5"]);
    await page.keyboard.press("Escape");
    await expect(saveLabel(page)).toHaveText("Saved");
    await expect
      .poll(() => shown(page, "Pokémon"))
      .toEqual([PIKACHU, ALPHA, GAMMA]);
    // A line on its way off the Deck List can't be moved: the save would drop the move.
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    await page.route("**/deck-list/changes", async (route) => {
      await held;
      await route.continue();
    });
    await group(page, "Pokémon")
      .getByRole("button", { name: new RegExp(`^${GAMMA}`) })
      .click();
    const gamma = page.getByRole("dialog", {
      name: "Charmander",
      exact: true,
    });
    await expect(
      gamma.getByRole("button", { name: "Move earlier", exact: true })
    ).toBeEnabled();
    await gamma
      .getByRole("button", { name: "−1, Remove one Charmander", exact: true })
      .click();
    for (const name of ["Move earlier", "Move later"])
      await expect(
        gamma.getByRole("button", { name, exact: true })
      ).toBeDisabled();
    release();
    await expect(saveLabel(page)).toHaveText("Saved");
    await page.keyboard.press("Escape");

    // A line alone in its group has nothing to move past.
    await group(page, "Supporters")
      .getByRole("button", { name: /^Professor's Research/ })
      .click();
    await expect(
      page.getByRole("dialog").getByRole("button", { name: /^Move / })
    ).toHaveCount(0);
  });

  test("a swap from the copy sheet keeps the line's place", async ({
    page,
  }) => {
    promoteCatalog();
    await signIn(page);
    const built = await buildDeck(page, { "edit-1": 1, "edit-3": 1 });
    await page.goto(`${ORIGIN}/decks/${built.deckId}`);
    await expect.poll(() => shown(page, "Pokémon")).toEqual([ALPHA, PIKACHU]);
    await group(page, "Pokémon")
      .getByRole("button", { name: new RegExp(`^${ALPHA}`) })
      .click();
    const sheet = page.getByRole("dialog", { name: "Charmander" });
    await sheet
      .getByRole("region", { name: "Swap This Copy For" })
      .getByRole("button", {
        name: "Charmander, Gamma Set · 9 · Normal, Not owned",
        exact: true,
      })
      .click();
    await expect(sheet).toBeHidden();
    // Gamma takes Alpha's place instead of going to the end.
    await expect.poll(() => stored(built)).toEqual(["edit-2", "edit-3"]);
    await expect.poll(() => shown(page, "Pokémon")).toEqual([GAMMA, PIKACHU]);
    await notifications(page)
      .getByRole("button", { name: "Undo", exact: true })
      .click();
    await expect(notifications(page)).toContainText(
      "Undone: Swapped a copy of Charmander"
    );
    await expect.poll(() => stored(built)).toEqual(["edit-1", "edit-3"]);
  });
});

test.describe("reorder on a phone", () => {
  test.use({
    viewport: { width: 375, height: 812 },
    isMobile: true,
    hasTouch: true,
  });

  test("a finger drags a row by its grip, and a finger on the row itself scrolls instead", async ({
    page,
  }) => {
    const built = await openReorder(page);
    const sent = changesSent(page);
    const row = (name: string) =>
      group(page, "Pokémon").getByRole("button", {
        name: new RegExp(`^${name}`),
      });
    const grip = lineOf(row(GAMMA)).locator('[aria-hidden="true"]', {
      hasText: "⋮⋮",
    });
    // Always shown without hover, at touch size.
    await expect(grip).toHaveCSS("opacity", "1");
    await expectTouchTarget(grip);
    await row(ALPHA).evaluate((element) =>
      element.scrollIntoView({ block: "center" })
    );
    const cdp = await page.context().newCDPSession(page);
    const touch = async (from: Locator, to: Locator, ratio: number) => {
      const start = (await from.boundingBox())!;
      const end = (await to.boundingBox())!;
      const x0 = start.x + start.width / 2;
      const y0 = start.y + start.height / 2;
      const y1 = end.y + end.height * ratio;
      await cdp.send("Input.dispatchTouchEvent", {
        type: "touchStart",
        touchPoints: [{ x: x0, y: y0 }],
      });
      for (let step = 1; step <= 10; step++)
        await cdp.send("Input.dispatchTouchEvent", {
          type: "touchMove",
          touchPoints: [{ x: x0, y: y0 + ((y1 - y0) * step) / 10 }],
        });
      await cdp.send("Input.dispatchTouchEvent", {
        type: "touchEnd",
        touchPoints: [],
      });
    };
    await touch(grip, row(ALPHA), 0.25);
    await expect
      .poll(() => shown(page, "Pokémon"))
      .toEqual([GAMMA, ALPHA, PIKACHU]);
    await expect
      .poll(() => stored(built))
      .toEqual(["edit-2", "edit-1", "edit-3", "edit-4", "edit-5"]);
    await expect(notifications(page)).toContainText("Moved Charmander.");
    const moves = sent.length;
    // The row itself: the finger pans the page, nothing moves.
    await touch(row(PIKACHU), row(GAMMA), 0.25);
    await expect(saveLabel(page)).toHaveText("Saved");
    expect(sent.length).toBe(moves);
    await expect
      .poll(() => shown(page, "Pokémon"))
      .toEqual([GAMMA, ALPHA, PIKACHU]);
  });

  test("a tap on the copy sheet's Move later moves the line one place", async ({
    page,
  }) => {
    const built = await openReorder(page);
    await group(page, "Pokémon")
      .getByRole("button", { name: new RegExp(`^${ALPHA}`) })
      .tap();
    const sheet = page.getByRole("dialog", {
      name: "Charmander",
      exact: true,
    });
    const later = sheet.getByRole("button", {
      name: "Move later",
      exact: true,
    });
    await expectTouchTarget(later);
    // No key to show on a phone; the shortcut stays declared for a keyboard that is attached.
    await expect(later.locator("kbd")).toBeHidden();
    await expect(later).toHaveAttribute("aria-keyshortcuts", "Alt+ArrowDown");
    await later.tap();
    await expect(
      sheet.getByRole("status").filter({ hasText: /Moved/ })
    ).toHaveText(/^Moved Charmander after Pikachu\.\s?$/);
    await expect
      .poll(() => stored(built))
      .toEqual(["edit-3", "edit-1", "edit-2", "edit-4", "edit-5"]);
    await page.keyboard.press("Escape");
    await expect
      .poll(() => shown(page, "Pokémon"))
      .toEqual([PIKACHU, ALPHA, GAMMA]);
  });

  test("a drag held over the tab bar scrolls the page and still drops where it last showed", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 375, height: 480 });
    const built = await openReorder(page);
    const row = (name: string) =>
      group(page, "Pokémon").getByRole("button", {
        name: new RegExp(`^${name}`),
      });
    const grip = lineOf(row(ALPHA)).locator('[aria-hidden="true"]', {
      hasText: "⋮⋮",
    });
    await row(PIKACHU).evaluate((element) =>
      element.scrollIntoView({ block: "center" })
    );
    // The page goes on below the visible part, so there is room to scroll.
    expect(
      await page.evaluate(
        () =>
          document.documentElement.scrollHeight -
          window.innerHeight -
          window.scrollY
      )
    ).toBeGreaterThan(50);
    const tabBar = page.getByRole("navigation", { name: "Main views" });
    await expect(tabBar).toBeVisible();
    const touch = await finger(page);
    const start = await centre(grip);
    const target = (await row(PIKACHU).boundingBox())!;
    await touch.down(start.x, start.y);
    await touch.move(start.x, target.y + target.height * 0.75);
    await expect.poll(() => bar(lineOf(row(PIKACHU)))).toBe("bottom");
    // Straight onto the tab bar, in the bottom band of the visible page: the page scrolls and the drop place stays.
    const before = await page.evaluate(() => window.scrollY);
    const bottom = (await tabBar.boundingBox())!;
    await touch.move(start.x, bottom.y + bottom.height / 2, 1);
    await expect
      .poll(() => page.evaluate(() => window.scrollY))
      .toBeGreaterThan(before);
    expect(await bar(lineOf(row(PIKACHU)))).toBe("bottom");
    await touch.up();
    await expect
      .poll(() => stored(built))
      .toEqual(["edit-3", "edit-1", "edit-2", "edit-4", "edit-5"]);
    await expect
      .poll(() => shown(page, "Pokémon"))
      .toEqual([PIKACHU, ALPHA, GAMMA]);
  });
});
