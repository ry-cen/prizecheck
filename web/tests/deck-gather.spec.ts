import { expect, type Locator, type Page } from "@playwright/test";
import { signInAsOwner } from "./support/sign-in";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { expectPageChecks } from "./support/page-check";
import { listCards } from "./support/deck-list";
import { startAsNewOwner } from "./support/owner";
import { test, artUpstream } from "./support/art-upstream";
import {
  completeDeckButton,
  completeDeckPanel,
  completeDeckWay,
  openCompleteDeck,
} from "./support/deck-builder";

// Gather (#179): Gather all, in the Complete deck panel's Gather from your collection (#877), opens the Pick List as a
// dialog arranged by card, with a source picker per row and a warning when a source is another Deck that would be left
// short. Confirm picked and Confirm all are each one
// multi-source Move with one Undo record, so one Undo puts back copies from more than five Locations.

const ORIGIN = process.env.TEST_ORIGIN || "http://localhost:5173";

/** Replaces the catalog with three cards through the real import. This also clears every Holding. */
function promoteCatalog() {
  execFileSync(
    ".venv/bin/python",
    [
      "-c",
      `from test_catalog_search import promote
promote({'card-1': 'Charmander', 'card-2': 'Ultra Ball', 'card-3': 'Pikachu'})`,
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

async function get(page: Page, path: string) {
  const response = await page.request.get(`${ORIGIN}${path}`);
  expect(response.ok(), await response.text()).toBe(true);
  return response.json();
}

async function editionOf(sourceId: string): Promise<string> {
  const rows = await query<{ id: string }>(
    `SELECT e.id FROM catalog_edition e JOIN catalog_printing p ON p.id=e.printing_id
     WHERE p.source_id=$1 AND e.descriptor->>'finish'='normal'`,
    [sourceId]
  );
  return rows[0].id;
}

type Built = {
  deckId: string;
  deckName: string;
  otherName: string;
  /** Box 1 … Box 6, in order. */
  boxes: { id: string; name: string }[];
  editions: { charmander: string; ultraBall: string; pikachu: string };
};

/**
 * A Deck whose 9-card Deck List is all owned elsewhere: Charmander 6 (one copy in each of six Boxes), Pikachu 2 (both
 * in Box 1) and Ultra Ball 1 (held by another Deck for its own Deck List line, so taking it leaves that Deck short).
 * Gather N reads 9, from 7 Locations.
 */
async function buildDeck(page: Page): Promise<Built> {
  const suffix = randomUUID().slice(0, 6);
  const deckName = `Gather ${suffix}`;
  const otherName = `Other ${suffix}`;
  const deck = async (name: string) =>
    (await post(page, "/api/decks", { name, idempotency_key: randomUUID() }))
      .location.id as string;
  const deckId = await deck(deckName);
  const otherId = await deck(otherName);
  const boxes: Built["boxes"] = [];
  for (let number = 1; number <= 6; number++) {
    const name = `Box ${number} ${suffix}`;
    const created = await post(page, "/api/location-tree", {
      name,
      parent_id: null,
      parent_version: null,
      idempotency_key: randomUUID(),
    });
    boxes.push({ id: created.location.id as string, name });
  }
  const editions = {
    charmander: await editionOf("card-1"),
    ultraBall: await editionOf("card-2"),
    pikachu: await editionOf("card-3"),
  };
  const hold = (location: string, edition: string, quantity: number) =>
    post(page, "/api/holdings", {
      location_id: location,
      edition_id: edition,
      quantity: String(quantity),
      idempotency_key: randomUUID(),
    });
  for (const box of boxes) await hold(box.id, editions.charmander, 1);
  await hold(boxes[0].id, editions.pikachu, 2);
  // A copy arriving in a Deck extends its Deck List (migration 031), so the other Deck lists its Ultra Ball.
  await hold(otherId, editions.ultraBall, 1);
  const [{ owner_id: owner }] = await query<{ owner_id: string }>(
    "SELECT owner_id FROM location WHERE id=$1",
    [deckId]
  );
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  try {
    await listCards(pool, owner, deckId, {
      [editions.charmander]: 6,
      [editions.pikachu]: 2,
      [editions.ultraBall]: 1,
    });
  } finally {
    await pool.end();
  }
  return { deckId, deckName, otherName, boxes, editions };
}

type UndoEntry = {
  id: string;
  source_id: string | null;
  destination_id: string | null;
  source_count: number;
};

const edition = (number: string) => `Fixture Set · ${number} · Normal`;

/** Opens the Pick List from Complete deck's Gather all, once Gather from your collection counts `count` copies. */
async function gatherAll(page: Page, count: number, tap = false) {
  await openCompleteDeck(page);
  await expect(completeDeckWay(page, "Gather from Your Collection")).toHaveText(
    `Gather from Your Collection · ${count}`
  );
  const button = completeDeckPanel(page).getByRole("button", {
    name: "Gather All",
  });
  await (tap ? button.tap() : button.click());
  await expect(completeDeckPanel(page)).toBeHidden();
}

/** Every copy owned elsewhere is in the Deck and none are left to buy: Complete deck is disabled, so it offers no Gather. */
async function expectNothingToGather(page: Page) {
  await expect(completeDeckButton(page)).toHaveText("Complete");
  await expect(completeDeckButton(page)).toBeDisabled();
}

test.describe("on a desktop", () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test("Gather all confirms the picked rows, then every row from more than five Locations, each with one Undo", async ({
    page,
  }) => {
    promoteCatalog();
    await signIn(page);
    const built = await buildDeck(page);
    await page.goto(`${ORIGIN}/decks/${built.deckId}`);

    await gatherAll(page, 9);
    const dialog = page.getByRole("dialog", { name: "Gather Cards You Own" });
    await expect(dialog).toContainText("9 copies from 7 Locations.");
    const rows = dialog.getByRole("list", { name: "Cards to gather" });
    await expect(rows.getByRole("listitem")).toHaveCount(3);

    // Charmander comes from six Boxes; the picker starts on the suggestion and offers each Box on its own.
    const charmander = rows
      .getByRole("listitem")
      .filter({ hasText: "Charmander" });
    const source = charmander.getByLabel("Source for Charmander");
    await expect(source.locator("option:checked")).toHaveText(
      "Suggested: 6 Locations"
    );
    await expect(source.locator("option")).toHaveCount(7);
    await expect(charmander).toContainText(
      `6 copies: 1 from ${built.boxes[0].name}`
    );
    // Ultra Ball's only copy is another Deck's own.
    await expect(
      rows.getByRole("listitem").filter({ hasText: "Ultra Ball" })
    ).toContainText(`Leaves ${built.otherName} (Deck) 1 short`);
    await expect(
      dialog.getByRole("button", { name: "Confirm Picked" })
    ).toBeDisabled();
    await expectPageChecks(page, "Gather dialog");

    // Confirm picked: only Pikachu moves, with one Undo.
    await dialog
      .getByRole("checkbox", { name: `Pick Pikachu, ${edition("3")}` })
      .check();
    await dialog.getByRole("button", { name: "Confirm 1 Picked" }).click();
    await expect(dialog).toBeHidden();
    const toast = page.getByRole("region", { name: "Notifications" });
    await expect(toast).toContainText(
      `Moved 2 copies from 1 Location into ${built.deckName}.`
    );
    await expect(toast.getByRole("button", { name: "Undo" })).toBeVisible();

    // Confirm all: seven Locations in one Move.
    await gatherAll(page, 7);
    await expect(dialog).toContainText("7 copies from 7 Locations.");
    await dialog.getByRole("button", { name: "Confirm All" }).click();
    await expect(dialog).toBeHidden();
    await expect(toast).toContainText(
      `Moved 7 copies from 7 Locations into ${built.deckName}.`
    );
    await expectPageChecks(page, "after Gather, with its Undo toast");
    // One Undo record per confirmation: Confirm all is the newest, naming all seven sources.
    const entries = (await get(page, "/api/moves/undo")) as UndoEntry[];
    expect(
      entries.map((entry) => [
        entry.source_id,
        entry.destination_id,
        entry.source_count,
      ])
    ).toEqual([
      [null, built.deckId, 7],
      [built.boxes[0].id, built.deckId, 1],
    ]);

    await expectNothingToGather(page);

    // One Undo puts every copy back in all seven Locations; the earlier Gather's record stays.
    await toast.getByRole("button", { name: "Undo" }).click();
    await expect(toast).toContainText("Undo put 7 copies back in 7 Locations.");
    await openCompleteDeck(page);
    await expect(
      completeDeckWay(page, "Gather from Your Collection")
    ).toHaveText("Gather from Your Collection · 7");
    await page.keyboard.press("Escape");
    for (const box of built.boxes)
      expect(
        (await get(page, `/api/holdings/${box.id}`)).holdings.map(
          (holding: { edition_id: string; quantity: string }) => [
            holding.edition_id,
            holding.quantity,
          ]
        )
      ).toEqual([[built.editions.charmander, "1"]]);
    expect(
      ((await get(page, "/api/moves/undo")) as UndoEntry[]).map(
        (entry) => entry.id
      )
    ).toEqual([entries[1].id]);
  });

  test("the copy sheet's Gather opens the Pick List on that card, and a chosen Location is the one used", async ({
    page,
  }) => {
    promoteCatalog();
    await signIn(page);
    const built = await buildDeck(page);
    await page.goto(`${ORIGIN}/decks/${built.deckId}?layout=spread`);

    const copy = page.getByRole("button", {
      name: `Pikachu, ${edition("3")}, copy 1 of 2: owned elsewhere, in ${built.boxes[0].name}`,
      exact: true,
    });
    const sheet = page.getByRole("dialog", { name: "Pikachu" });
    const dialog = page.getByRole("dialog", { name: "Gather Cards You Own" });

    // Closing the Pick List returns focus to the copy that opened it.
    await copy.click();
    await sheet.getByRole("button", { name: "Gather", exact: true }).click();
    await expect(dialog).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(copy).toBeFocused();

    await copy.click();
    await sheet.getByRole("button", { name: "Gather", exact: true }).click();
    await expect(sheet).toBeHidden();
    const pikachu = dialog.getByRole("checkbox", {
      name: `Pick Pikachu, ${edition("3")}`,
    });
    await expect(pikachu).toBeChecked();
    await expect(pikachu).toBeFocused();
    await expect(
      dialog.getByRole("button", { name: "Confirm 1 Picked" })
    ).toBeVisible();

    // Charmander from Box 3 only: one copy, from there.
    const charmander = dialog
      .getByRole("listitem")
      .filter({ hasText: "Charmander" });
    await charmander
      .getByLabel("Source for Charmander")
      .selectOption({ label: `${built.boxes[2].name}: 1 here` });
    await expect(charmander).toContainText(
      `1 copy: 1 from ${built.boxes[2].name}`
    );
    await dialog
      .getByRole("checkbox", { name: `Pick Charmander, ${edition("1")}` })
      .check();
    await dialog.getByRole("button", { name: "Confirm 2 Picked" }).click();
    await expect(dialog).toBeHidden();
    const toast = page.getByRole("region", { name: "Notifications" });
    await expect(toast).toContainText(
      `Moved 3 copies from 2 Locations into ${built.deckName}.`
    );
    await expect(toast.getByRole("button", { name: "Undo" })).toBeFocused();
    expect(
      (await get(page, `/api/holdings/${built.boxes[2].id}`)).holdings
    ).toEqual([]);
    expect(
      (await get(page, `/api/holdings/${built.boxes[1].id}`)).holdings
    ).toHaveLength(1);

    // Escape closes the Pick List and returns focus to Complete deck.
    await gatherAll(page, 6);
    await expect(dialog).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(completeDeckButton(page)).toBeFocused();
  });
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 375, height: 812 }, hasTouch: true });

  test("the Pick List fills the screen, and Confirm all and its Undo work by touch", async ({
    page,
  }) => {
    promoteCatalog();
    await signIn(page);
    const built = await buildDeck(page);
    await page.goto(`${ORIGIN}/decks/${built.deckId}`);

    await page.getByRole("tab", { name: "Deck 9/60" }).tap();
    await gatherAll(page, 9, true);
    const dialog = page.getByRole("dialog", { name: "Gather Cards You Own" });
    await expect(dialog.getByRole("listitem")).toHaveCount(3);
    await expectPageChecks(page, "phone Gather dialog");

    await dialog.getByRole("button", { name: "Confirm All" }).tap();
    await expect(dialog).toBeHidden();
    const toast = page.getByRole("region", { name: "Notifications" });
    await expect(toast).toContainText(
      `Moved 9 copies from 7 Locations into ${built.deckName}.`
    );
    await expectPageChecks(page, "phone, after Gather, with its Undo toast");
    await toast.getByRole("button", { name: "Undo" }).tap();
    await expect(toast).toContainText("Undo put 9 copies back in 7 Locations.");
    await openCompleteDeck(page);
    await expect(
      completeDeckWay(page, "Gather from Your Collection")
    ).toHaveText("Gather from Your Collection · 9");
  });
});

/** Enlarges text alone by `factor`: every element's computed font size, as public-header.spec.ts does (the type
 * tokens are px, so a root font-size change would leave them as they are). */
async function enlargeText(page: Page, factor: number) {
  await page.evaluate((factor) => {
    const all = Array.from(document.querySelectorAll<HTMLElement>("body *"));
    const sizes = all.map((el) => parseFloat(getComputedStyle(el).fontSize));
    all.forEach((el, i) =>
      el.style.setProperty("font-size", `${sizes[i] * factor}px`, "important")
    );
  }, factor);
}

const fontSize = (locator: Locator) =>
  locator.evaluate((el) => parseFloat(getComputedStyle(el).fontSize));

/** A Deck listing 3 Pikachu held in Shelf / Binder A / Page 1 (2) and Shelf / Binder B / Page 1 (1): Location names
 * are unique only among siblings. Returns the Deck and the two full paths. */
async function buildPathsDeck(page: Page) {
  const suffix = randomUUID().slice(0, 6);
  const deckId = (
    await post(page, "/api/decks", {
      name: `Paths ${suffix}`,
      idempotency_key: randomUUID(),
    })
  ).location.id as string;
  const create = async (name: string, parent: string | null) => {
    const version = parent
      ? (
          await query<{ version: number }>(
            "SELECT version FROM location WHERE id=$1",
            [parent]
          )
        )[0].version
      : null;
    return (
      await post(page, "/api/location-tree", {
        name,
        parent_id: parent,
        parent_version: version,
        idempotency_key: randomUUID(),
      })
    ).location.id as string;
  };
  const shelf = await create(`Shelf ${suffix}`, null);
  const binderA = await create("Binder A", shelf);
  const binderB = await create("Binder B", shelf);
  const pageA = await create("Page 1", binderA);
  const pageB = await create("Page 1", binderB);
  const pikachu = await editionOf("card-3");
  for (const [location, quantity] of [
    [pageA, 2],
    [pageB, 1],
  ] as const)
    await post(page, "/api/holdings", {
      location_id: location,
      edition_id: pikachu,
      quantity: String(quantity),
      idempotency_key: randomUUID(),
    });
  const [{ owner_id: owner }] = await query<{ owner_id: string }>(
    "SELECT owner_id FROM location WHERE id=$1",
    [deckId]
  );
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  try {
    await listCards(pool, owner, deckId, { [pikachu]: 3 });
  } finally {
    await pool.end();
  }
  return {
    deckId,
    pathA: `Shelf ${suffix} / Binder A / Page 1`,
    pathB: `Shelf ${suffix} / Binder B / Page 1`,
  };
}

for (const width of [320, 375])
  test.describe(`on a ${width} px phone with text at 200%`, () => {
    test.use({ viewport: { width, height: 640 }, hasTouch: true });

    test("each source names its full Location path, so two Page 1s read apart, and the paths wrap", async ({
      page,
    }) => {
      promoteCatalog();
      await signIn(page);
      const { deckId, pathA, pathB } = await buildPathsDeck(page);
      await page.goto(`${ORIGIN}/decks/${deckId}`);

      await page.getByRole("tab", { name: /^Deck / }).tap();
      await gatherAll(page, 3, true);
      const dialog = page.getByRole("dialog", {
        name: "Gather Cards You Own",
      });
      const row = dialog.getByRole("listitem").filter({ hasText: "Pikachu" });
      const source = row.getByLabel("Source for Pikachu");
      await expect(source.locator("option")).toHaveText([
        "Suggested: 2 Locations",
        `${pathA}: 2 here`,
        `${pathB}: 1 here`,
      ]);
      const takes = row.getByText(
        `3 copies: 2 from ${pathA} · 1 from ${pathB}`
      );
      await expect(takes).toBeVisible();

      const before = [await fontSize(takes), await fontSize(source)];
      await enlargeText(page, 2);
      expect([await fontSize(takes), await fontSize(source)]).toEqual(
        before.map((size) => size * 2)
      );
      // The full paths wrap inside the screen: the line ends inside the viewport and nothing scrolls sideways.
      const box = await takes.boundingBox();
      expect(box && box.x >= 0 && box.x + box.width <= width).toBe(true);
      expect(
        await page.evaluate(
          () =>
            document.documentElement.scrollWidth <=
            document.documentElement.clientWidth
        )
      ).toBe(true);
      await expectPageChecks(
        page,
        `${width} px Gather dialog with full paths, text at 200%`
      );
    });
  });
