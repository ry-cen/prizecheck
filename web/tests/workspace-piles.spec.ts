// Collection's Piles layout (#999): one pile for each Card Edition in each Location, with its count under it. Pressing
// a pile opens the card's sheet, where its copies are chosen; Space, Ctrl-click, a range or a marquee takes whole piles.
// The second device's choice is in workspace-preferences.spec.ts and "each" prices in workspace-prices.spec.ts.
import { expect, type Locator, type Page } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { test } from "./support/art-upstream";
import { test as collectorsTest } from "./support/collectors";
import { withView } from "./support/collection-controls";
import {
  ORIGIN,
  api,
  befriend,
  hold,
  lendHandedOver,
  nameCollector,
  seedCatalog,
  unsorted,
} from "./support/loans";
import { startAsNewOwner } from "./support/owner";
import { expectPageChecks } from "./support/page-check";
import { signInAsOwner } from "./support/sign-in";

const DESKTOP = { width: 1280, height: 860 };
const SIZES = [
  DESKTOP,
  { width: 390, height: 844 },
  { width: 320, height: 640 },
];

/** Runs SQL against the stack's own database. */
async function sql<T>(text: string, values: unknown[] = []): Promise<T[]> {
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  try {
    return (await pool.query(text, values)).rows;
  } finally {
    await pool.end();
  }
}

/** Replaces the catalog (and so every Holding) with one Printing per name. */
function promoteCatalog(names: Record<string, string>) {
  execFileSync(
    ".venv/bin/python",
    [
      "-c",
      "import json, sys\nfrom test_catalog_search import promote\npromote(json.loads(sys.argv[1]))",
      JSON.stringify(names),
    ],
    { env: { ...process.env, PYTHONPATH: "api:api/tests" } }
  );
}

async function signIn(page: Page) {
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  try {
    await pool.query("DELETE FROM auth_send_event");
    await startAsNewOwner(pool);
  } finally {
    await pool.end();
  }
  await signInAsOwner(page, "/collection");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("All Owned");
}

/** The normal-finish Edition of a fixture Printing. */
const editionOf = async (sourceId: string) =>
  (
    await sql<{ id: string }>(
      `SELECT e.id FROM catalog_edition e JOIN catalog_printing p ON p.id=e.printing_id
       WHERE p.source_id=$1 AND e.descriptor->>'finish'='normal'`,
      [sourceId]
    )
  )[0].id;

const createLeaf = async (page: Page, name: string) =>
  (
    await api(page, "POST", "/api/location-tree", {
      name,
      parent_id: null,
      parent_version: null,
      idempotency_key: randomUUID(),
    })
  ).location.id as string;

const cards = (page: Page) => page.getByRole("region", { name: "Cards" });
const tiles = (page: Page) => cards(page).getByRole("button");
const bar = (page: Page) => page.getByRole("region", { name: "Selection" });
const layout = (page: Page, name: "Spread" | "Piles") =>
  page
    .getByRole("radiogroup", { name: "Layout" })
    .getByRole("radio", { name, exact: true });
/** Runs `use` with the display choices open: the View panel, or on a phone the Filters & Display drawer. */
async function withDisplay(page: Page, use: () => Promise<unknown>) {
  if (page.viewportSize()!.width > 760) return withView(page, use);
  await page.getByRole("button", { name: /^Filters & Display/ }).click();
  await use();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
}
const choose = (page: Page, name: "Spread" | "Piles") =>
  withDisplay(page, () => layout(page, name).click());
const toast = (page: Page, text: string) =>
  page.getByRole("region", { name: "Notifications" }).getByText(text, {
    exact: true,
  });

/** Four Abra in Alpha and two in Dest, one Pikachu and three Zubat in Alpha: ten copies, four piles. Names starting
 * "0 " sort first, so their sidebar rows are in view beside the cards. */
async function setUp(page: Page) {
  promoteCatalog({
    "card-1": "Pile Abra",
    "card-2": "Pile Pikachu",
    "card-3": "Pile Zubat",
  });
  await signIn(page);
  const s = randomUUID().slice(0, 8);
  const alpha = `0 Alpha ${s}`;
  const dest = `0 Dest ${s}`;
  const [alphaId, destId] = [
    await createLeaf(page, alpha),
    await createLeaf(page, dest),
  ];
  const [abra, pikachu, zubat] = await Promise.all(
    ["card-1", "card-2", "card-3"].map(editionOf)
  );
  await hold(page, alphaId, abra, 4);
  await hold(page, destId, abra, 2);
  await hold(page, alphaId, pikachu, 1);
  await hold(page, alphaId, zubat, 3);
  await page.reload();
  await expect(tiles(page)).toHaveCount(10);
  /** A pile by its whole accessible name; while part of it is selected the name says so. */
  const pile = (card: string, copies: number, location = alpha, picked = "") =>
    tiles(page).and(
      page.getByRole("button", {
        name: new RegExp(
          `^Pile ${card}, Fixture Set \\S+, Normal, ${copies} cop(y|ies), ${location}${picked}$`
        ),
      })
    );
  /** What each Location holds, in the database. */
  const held = async () =>
    Object.fromEntries(
      (
        await sql<{ line: string; quantity: string }>(
          `SELECT l.name||' '||p.source_id AS line, h.quantity::text FROM holding h
           JOIN location l ON l.owner_id=h.owner_id AND l.id=h.location_id
           JOIN catalog_edition e ON e.id=h.edition_id JOIN catalog_printing p ON p.id=e.printing_id
           WHERE h.location_id = ANY($1)`,
          [[alphaId, destId]]
        )
      ).map((row) => [row.line.replace(` ${s}`, ""), row.quantity])
    );
  return { alpha, dest, destId, abra, pile, held };
}

const center = async (locator: Locator) => {
  const box = (await locator.boundingBox())!;
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
};
async function drag(
  page: Page,
  from: { x: number; y: number },
  to: { x: number; y: number }
) {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 12 });
}
/** Chooses the Location in the open Move dialog and confirms. */
async function moveTo(page: Page, copies: number, location: string) {
  const move = page.getByRole("dialog", {
    name: `Move ${copies} ${copies === 1 ? "Copy" : "Copies"}`,
  });
  await move
    .getByRole("searchbox", { name: "Search locations" })
    .fill(location);
  await move.getByRole("button", { name: location, exact: true }).click();
  await move.getByRole("button", { name: /^Move \d/ }).click();
  await expect(move).toHaveCount(0);
}

for (const viewport of SIZES) {
  const phone = viewport.width < 760;

  test(`Piles shows each Card Edition once in each Location with its count, and is remembered, at ${viewport.width} px`, async ({
    page,
  }) => {
    await page.setViewportSize(viewport);
    const { dest, pile } = await setUp(page);
    await withDisplay(page, async () => {
      await expect(layout(page, "Spread")).toBeChecked();
      await layout(page, "Piles").click();
      await expect(layout(page, "Piles")).toBeChecked();
      await expect(layout(page, "Piles")).toBeFocused();
      await expectPageChecks(page, "display choices with Layout");
    });

    // The same card in two Locations is two piles.
    await expect(tiles(page)).toHaveCount(4);
    for (const [found, count] of [
      [pile("Abra", 4), "×4"],
      [pile("Abra", 2, dest), "×2"],
      [pile("Pikachu", 1), "×1"],
      [pile("Zubat", 3), "×3"],
    ] as const) {
      await expect(found).toHaveAttribute("aria-pressed", "false");
      await expect(found.getByText(count, { exact: true })).toBeVisible();
    }
    await expect(page.getByRole("main")).toContainText(
      "10 copies · 3 editions"
    );
    await expectPageChecks(page, "Piles");

    await page.reload();
    await expect(tiles(page)).toHaveCount(4);
    await choose(page, "Spread");
    await expect(tiles(page)).toHaveCount(10);
  });

  test(`a pile opens its card's sheet, where copies are chosen and moved on their own, at ${viewport.width} px`, async ({
    page,
  }) => {
    await page.setViewportSize(viewport);
    const { alpha, dest, destId, abra, pile, held } = await setUp(page);
    await choose(page, "Piles");
    await pile("Abra", 4).focus();
    await page.keyboard.press("Enter");
    const sheet = page.getByRole("dialog", { name: "Pile Abra", exact: true });
    await expect(sheet).toContainText("0 of 4 selected");
    await expect(
      sheet.getByRole("button", { name: "Move…", exact: true })
    ).toBeDisabled();
    await expect(sheet.getByText("Choose copies first.")).toBeVisible();
    const copy = (n: number) =>
      sheet.getByRole("button", {
        name: new RegExp(`^Pile Abra, .*, copy ${n}, ${alpha}$`),
      });
    await copy(2).click();
    await copy(3).focus();
    await page.keyboard.press("Space");
    await expect(copy(2)).toHaveAttribute("aria-pressed", "true");
    await expect(copy(3)).toHaveAttribute("aria-pressed", "true");
    await expect(copy(1)).toHaveAttribute("aria-pressed", "false");
    await expect(sheet).toContainText("2 of 4 selected");
    await expectPageChecks(page, "a pile's sheet");

    // The choice stays after the sheet closes, and the pile says so.
    await page.keyboard.press("Escape");
    await expect(sheet).toHaveCount(0);
    const partly = pile("Abra", 4, alpha, ", 2 selected");
    await expect(partly).toBeFocused();
    await expect(partly).toHaveAttribute("aria-pressed", "mixed");
    await expect(partly).toContainText("×4 · 2");
    await expect(bar(page)).toContainText("2 copies selected");

    // The sheet's Move takes this pile's two copies, not the Zubat selected beside it.
    const select = page.getByRole("button", { name: "Select", exact: true });
    if (phone) await select.click();
    await pile("Zubat", 3).focus();
    await page.keyboard.press("Space");
    await expect(pile("Zubat", 3)).toHaveAttribute("aria-pressed", "true");
    await expect(bar(page)).toContainText("5 copies selected");
    if (phone) await select.click();
    await expectPageChecks(page, "piles selected");
    await partly.click();
    const move = sheet.getByRole("button", {
      name: "Move 2 Copies…",
      exact: true,
    });
    await move.click();
    await expect(
      page.getByRole("dialog", { name: "Move 2 Copies" })
    ).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(move).toBeFocused();
    await expect(bar(page)).toContainText("5 copies selected");
    await move.click();
    await moveTo(page, 2, dest);
    await expect(toast(page, `Moved 2 copies to ${dest}.`)).toBeVisible();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(pile("Abra", 2)).toBeVisible();
    await expect(pile("Abra", 4, dest)).toBeVisible();
    expect(await held()).toEqual({
      "0 Alpha card-1": "2",
      "0 Dest card-1": "4",
      "0 Alpha card-2": "1",
      "0 Alpha card-3": "3",
    });

    // Back closes the sheet, and a pile of one opens it too.
    await pile("Pikachu", 1).click();
    const one = page.getByRole("dialog", { name: "Pile Pikachu" });
    await expect(one).toContainText("0 of 1 selected");
    await page.goBack();
    await expect(one).toHaveCount(0);
    await expect(tiles(page)).toHaveCount(4);

    // An address naming a card opens its sheet.
    await page.goto(`${ORIGIN}/collection?card=${destId}:${abra}`);
    await expect(sheet).toContainText("0 of 4 selected");
  });

  test(`whole piles are selected and removed together, at ${viewport.width} px`, async ({
    page,
  }) => {
    await page.setViewportSize(viewport);
    const { pile, held } = await setUp(page);
    await choose(page, "Piles");
    if (phone) {
      // In Select mode a tap takes the whole pile and opens nothing.
      await page.getByRole("button", { name: "Select", exact: true }).click();
      await pile("Pikachu", 1).click();
      await pile("Zubat", 3).click();
      await expect(page.getByRole("dialog")).toHaveCount(0);
    } else {
      await pile("Pikachu", 1).click({ modifiers: ["ControlOrMeta"] });
      await pile("Zubat", 3).click({ modifiers: ["Shift"] });
    }
    await expect(bar(page)).toContainText("4 copies selected");
    // Pressing a whole selected pile again leaves it out.
    await pile("Pikachu", 1).focus();
    await page.keyboard.press("Space");
    await expect(pile("Pikachu", 1)).toHaveAttribute("aria-pressed", "false");
    await expect(bar(page)).toContainText("3 copies selected");

    // The selection outlives the layout, in both directions.
    await choose(page, "Spread");
    const pressed = cards(page).locator('button[aria-pressed="true"]');
    await expect(pressed).toHaveCount(3);
    await choose(page, "Piles");
    await expect(pile("Zubat", 3)).toHaveAttribute("aria-pressed", "true");

    await bar(page).getByRole("button", { name: "Actions" }).click();
    await bar(page).getByRole("button", { name: "Remove…" }).click();
    await page
      .getByRole("dialog", { name: "Remove 3 Copies from Your Collection" })
      .getByRole("button", { name: "Remove 3 Copies" })
      .click();
    await expect(pile("Zubat", 3)).toHaveCount(0);
    await expect(tiles(page)).toHaveCount(3);
    expect(await held()).toEqual({
      "0 Alpha card-1": "4",
      "0 Dest card-1": "2",
      "0 Alpha card-2": "1",
    });
  });
}

test("a marquee takes whole piles, and a dragged pile carries its copies or the selection it is part of", async ({
  page,
}) => {
  await page.setViewportSize(DESKTOP);
  const { alpha, dest, pile, held } = await setUp(page);
  await choose(page, "Piles");
  const last = (await pile("Zubat", 3).boundingBox())!;
  const pikachu = (await pile("Pikachu", 1).boundingBox())!;
  await drag(
    page,
    { x: last.x + last.width + 30, y: last.y + 20 },
    { x: pikachu.x + pikachu.width / 2, y: pikachu.y + 40 }
  );
  await page.mouse.up();
  await expect(bar(page)).toContainText("4 copies selected");
  await expect(pile("Zubat", 3)).toHaveAttribute("aria-pressed", "true");
  await expect(pile("Abra", 4)).toHaveAttribute("aria-pressed", "false");

  // An unselected pile carries all of its own copies, and nothing of the selection.
  const row = (name: string) =>
    page
      .getByRole("complementary", { name: "Sidebar" })
      .getByRole("link", { name, exact: true });
  await drag(page, await center(pile("Abra", 4)), await center(row(dest)));
  await expect(
    page.getByText("4 copies · 1 edition", { exact: true })
  ).toBeVisible();
  await page.mouse.up();
  await expect(toast(page, `Moved 4 copies to ${dest}.`)).toBeVisible();
  await expect(tiles(page)).toHaveCount(3);
  await expect(page.getByRole("dialog")).toHaveCount(0);

  // A partly selected pile carries the selection: one Zubat and the Pikachu.
  await pile("Zubat", 3).click();
  const sheet = page.getByRole("dialog", { name: "Pile Zubat" });
  await sheet.getByRole("button", { name: /, copy 2, / }).click();
  await page.keyboard.press("Escape");
  await expect(sheet).toHaveCount(0);
  await pile("Pikachu", 1).click({ modifiers: ["ControlOrMeta"] });
  await drag(
    page,
    await center(pile("Zubat", 3, alpha, ", 1 selected")),
    await center(row(dest))
  );
  await expect(
    page.getByText("2 copies · 2 editions", { exact: true })
  ).toBeVisible();
  await page.mouse.up();
  await expect(toast(page, `Moved 2 copies to ${dest}.`)).toBeVisible();
  await expect(pile("Zubat", 2)).toBeVisible();
  expect(await held()).toEqual({
    "0 Dest card-1": "6",
    "0 Dest card-2": "1",
    "0 Dest card-3": "1",
    "0 Alpha card-3": "2",
  });
});

test("a pile's sheet draws 24 copies at a time, and Select All takes the rest too", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  promoteCatalog({ "card-1": "Pile Abra" });
  await signIn(page);
  await hold(page, await unsorted(page), await editionOf("card-1"), 50);
  await page.reload();
  await choose(page, "Piles");
  await tiles(page).first().click();
  const sheet = page.getByRole("dialog", { name: "Pile Abra" });
  const copies = sheet.getByRole("button", { name: /, copy \d+, / });
  await expect(copies).toHaveCount(24);
  await sheet.getByRole("button", { name: "Select All" }).click();
  await expect(sheet).toContainText("50 of 50 selected");
  await sheet.getByRole("button", { name: "Show More Copies" }).click();
  await expect(copies).toHaveCount(48);
  // Focus goes on to the first copy that was added.
  await expect(copies.nth(24)).toBeFocused();
  await expect(copies.nth(24)).toHaveAttribute("aria-pressed", "true");
  await sheet.getByRole("button", { name: "Clear", exact: true }).click();
  await expect(sheet).toContainText("0 of 50 selected");
});

test("a Collection of thousands of copies keeps a bounded number of piles mounted and ends on its last one", async ({
  page,
}, info) => {
  test.setTimeout(180_000);
  await page.setViewportSize(DESKTOP);
  promoteCatalog({ "card-1": "Pile Abra", "card-2": "Pile Zubat" });
  await signIn(page);
  const leaf = await createLeaf(page, `0 Bulk ${randomUUID().slice(0, 8)}`);
  const [{ owner_id: owner }] = await sql<{ owner_id: string }>(
    "SELECT owner_id FROM location WHERE id=$1",
    [leaf]
  );
  // 1,500 Holdings of one to five copies: 4,500 in all.
  await sql(
    `INSERT INTO catalog_edition(printing_id,descriptor_key,descriptor)
     SELECT id,'bulk-'||n,'{}'::jsonb FROM catalog_printing, generate_series(1,1500) n WHERE source_id='card-1'`
  );
  await sql(
    `INSERT INTO holding(owner_id,location_id,edition_id,quantity,version)
     SELECT $1,$2,id,1+(substr(descriptor_key,6)::int % 5),1 FROM catalog_edition WHERE descriptor_key LIKE 'bulk-%'`,
    [owner, leaf]
  );
  await hold(page, leaf, await editionOf("card-2"), 7);
  await page.reload();
  await expect(page.getByRole("main")).toContainText(
    "4,507 copies · 1,501 editions"
  );
  let started = 0;
  let switched = 0;
  await withView(page, async () => {
    started = Date.now();
    await layout(page, "Piles").click();
    await expect(tiles(page).first()).toContainText(/×[1-5]/);
    switched = Date.now() - started;
  });
  // flake-exempt one-shot-read (invariant): at no moment may the gallery mount more than 400 tiles.
  expect(await tiles(page).count()).toBeLessThanOrEqual(400);

  started = Date.now();
  await page.evaluate(() =>
    window.scrollTo(0, document.documentElement.scrollHeight)
  );
  const last = tiles(page).filter({ hasText: "×7" });
  await expect(last).toBeInViewport({ timeout: 90_000 });
  const reached = Date.now() - started;
  // The last pile's bottom is the grid's: no room was kept for the copies Spread would draw.
  const grid = (await cards(page).boundingBox())!;
  const box = (await last.boundingBox())!;
  expect(Math.abs(grid.y + grid.height - (box.y + box.height))).toBeLessThan(1);
  // flake-exempt one-shot-read (invariant): at no moment may the gallery mount more than 400 tiles.
  const mounted = await tiles(page).count();
  expect(mounted).toBeLessThanOrEqual(400);
  info.annotations.push({
    type: "measured",
    description: `switched to Piles in ${switched} ms, last pile in ${reached} ms, ${mounted} tiles mounted at the end`,
  });
});

collectorsTest(
  "a borrowed pile stands apart from the collector's own, and can be moved but not removed",
  async ({ page, collectors }) => {
    await page.setViewportSize(DESKTOP);
    const ids = seedCatalog();
    const iono = ids["PAL 185"];
    const lender = (await collectors.signIn({ next: "/loans" })).page;
    await nameCollector(lender, "Misty W");
    await hold(lender, await unsorted(lender), iono, 3);
    await page.route(/^https:\/\/assets\.tcgdex\.net\//, (route) =>
      route.abort()
    );
    await signInAsOwner(page, "/collection");
    await nameCollector(page, "Ash K");
    await createLeaf(page, "0 Pile Box");
    await hold(page, await unsorted(page), iono, 2);
    await befriend(page, lender);
    await lendHandedOver(lender, page, [[iono, 3]]);
    await page.reload();
    await choose(page, "Piles");
    await expect(tiles(page)).toHaveCount(2);
    const borrowed = tiles(page).and(
      page.getByRole("button", { name: /, 3 copies, borrowed from Misty W, / })
    );
    await borrowed.click();
    const sheet = page.getByRole("dialog", { name: "Iono" });
    await sheet.getByRole("button", { name: "Select All" }).click();
    await expect(sheet).toContainText("3 of 3 selected");
    await expect(sheet.getByRole("button", { name: /^Remove/ })).toHaveCount(0);
    await sheet
      .getByRole("button", { name: "Move 3 Copies…", exact: true })
      .click();
    await moveTo(page, 3, "0 Pile Box");
    await expect(
      tiles(page).and(
        page.getByRole("button", {
          name: /, 3 copies, borrowed from Misty W, 0 Pile Box$/,
        })
      )
    ).toBeVisible();

    // Dragged, an unselected borrowed pile carries all three back.
    await drag(
      page,
      await center(borrowed),
      await center(
        page
          .getByRole("complementary", { name: "Sidebar" })
          .getByRole("link", { name: "Unsorted", exact: true })
      )
    );
    await page.mouse.up();
    await expect(toast(page, "Moved 3 copies to Unsorted.")).toBeVisible();
  }
);
