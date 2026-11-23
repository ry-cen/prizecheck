import { execFileSync } from "node:child_process";
import { type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { test, expect } from "./support/collectors";
import { startAsNewOwner } from "./support/owner";
import { signInAsOwner } from "./support/sign-in";

// The desktop inspector's address across history (#687): the card the inspector writes belongs to the history
// entry it was written on, so Back, Forward and a reload find each entry as it was left, and a search or filter
// typed on the same entry still drops it.

const ORIGIN = process.env.TEST_ORIGIN || "http://localhost:5173";
const DESKTOP = { width: 1280, height: 800 };
/** The search box settles after this long (web/src/workspace search debounce is 250 ms). */
const PAST_DEBOUNCE_MS = 600;

/** Replaces the catalog with one Printing per name; this also clears every Holding. */
function promoteCatalog(names: Record<string, string>) {
  execFileSync(
    ".venv/bin/python",
    [
      "-c",
      `import json, sys
import test_catalog_search as search
class Imaged(search.SearchSource):
    def fetch(self, source_id):
        record = super().fetch(source_id)
        record["image"] = "https://assets.tcgdex.net/en/fixture/" + source_id
        return record
search.SearchSource = Imaged
search.promote(json.loads(sys.argv[1]))`,
      JSON.stringify(names),
    ],
    { env: { ...process.env, PYTHONPATH: "api:api/tests" } }
  );
}

async function createLocation(page: Page, name: string): Promise<string> {
  const response = await page.request.post(`${ORIGIN}/api/location-tree`, {
    headers: { origin: ORIGIN },
    data: {
      name,
      parent_id: null,
      parent_version: null,
      idempotency_key: randomUUID(),
    },
  });
  expect(response.status()).toBe(201);
  return (await response.json()).location.id as string;
}

async function addCopies(
  page: Page,
  locationId: string,
  editionId: string,
  quantity: number
) {
  const response = await page.request.post(`${ORIGIN}/api/holdings`, {
    headers: { origin: ORIGIN },
    data: {
      location_id: locationId,
      edition_id: editionId,
      quantity: String(quantity),
      idempotency_key: randomUUID(),
    },
  });
  expect(response.status(), await response.text()).toBe(200);
}

async function editionOf(sourceId: string): Promise<string> {
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  try {
    const { rows } = await pool.query(
      `SELECT e.id FROM catalog_edition e JOIN catalog_printing p ON p.id=e.printing_id
       WHERE p.source_id=$1 AND e.descriptor->>'finish'='normal'`,
      [sourceId]
    );
    return rows[0].id;
  } finally {
    await pool.end();
  }
}

const cards = (page: Page) => page.getByRole("region", { name: "Cards" });
const tiles = (page: Page) => cards(page).getByRole("button");
const inspector = (page: Page) =>
  page.getByRole("complementary", { name: "Card details" });
const searchOf = (url: string) => new URL(url).searchParams;
const here = (page: Page) => page.url();
const nav = (page: Page, name: string) =>
  page.getByRole("link", { name, exact: true });
const searchBox = (page: Page) =>
  page.getByRole("searchbox", { name: "Search cards" });

/** Inspects the nth tile and waits for the address to name it. Returns the address. */
async function inspect(page: Page, n: number): Promise<string> {
  await tiles(page).nth(n).click();
  await expect.poll(() => searchOf(here(page)).get("card")).not.toBeNull();
  return here(page);
}

async function seed(page: Page, collectors: { pool: Pool }) {
  promoteCatalog({ "card-1": "Address Abra", "card-2": "Address Zubat" });
  await startAsNewOwner(collectors.pool);
  await signInAsOwner(page, "/collection");
  const a = await createLocation(page, "Binder A");
  const b = await createLocation(page, "Binder B");
  const abra = await editionOf("card-1");
  const zubat = await editionOf("card-2");
  await addCopies(page, a, abra, 2);
  await addCopies(page, b, zubat, 1);
  await addCopies(page, b, abra, 1);
  await page.goto(`${ORIGIN}/collection`);
  await expect(tiles(page).first()).toBeVisible();
  return { a, b };
}

test.describe("the desktop inspector's address across history", () => {
  test.use({ viewport: DESKTOP });

  test("Back to a Location keeps the card inspected there, and Forward and reload find the other", async ({
    page,
    collectors,
  }) => {
    await seed(page, collectors);
    await nav(page, "Binder A").click();
    await expect(tiles(page)).toHaveCount(2);
    const inA = await inspect(page, 0);
    await nav(page, "Binder B").click();
    await expect(tiles(page)).toHaveCount(2);
    expect(searchOf(here(page)).has("card")).toBe(false);
    const inB = await inspect(page, 1);
    expect(inB).not.toBe(inA);

    await page.goBack();
    await expect(tiles(page)).toHaveCount(2);
    expect(here(page)).toBe(inA);
    await expect(inspector(page)).toContainText("Address Abra");
    // The delayed work after a restore must not rewrite the entry.
    await page.waitForTimeout(PAST_DEBOUNCE_MS);
    expect(here(page)).toBe(inA);

    await page.goForward();
    await expect.poll(() => here(page)).toBe(inB);
    await expect(inspector(page)).toBeVisible();
    await page.reload();
    expect(here(page)).toBe(inB);
    await expect(inspector(page)).toBeVisible();
  });

  test("the same card inspected in All owned and in its Location keeps each entry's own address on Back", async ({
    page,
    collectors,
  }) => {
    await seed(page, collectors);
    await nav(page, "All owned").click();
    const inAll = await inspect(page, 0);
    const name = await inspector(page).getByRole("heading").first().innerText();
    await nav(page, "Binder A").click();
    await expect(tiles(page)).toHaveCount(2);
    const inLocation = await inspect(page, 0);
    expect(searchOf(inLocation).get("card")).toBe(searchOf(inAll).get("card"));
    expect(inLocation).not.toBe(inAll);

    await page.goBack();
    expect(here(page)).toBe(inAll);
    await expect(inspector(page)).toContainText(name);
    await page.waitForTimeout(PAST_DEBOUNCE_MS);
    expect(here(page)).toBe(inAll);

    await page.goForward();
    await expect.poll(() => here(page)).toBe(inLocation);
    await expect(inspector(page)).toContainText(name);
  });

  test("a search after a round trip through the Catalog tab does not rewrite the entry Back twice returns to", async ({
    page,
    collectors,
  }) => {
    await seed(page, collectors);
    await nav(page, "All owned").click();
    const first = await inspect(page, 0);
    await nav(page, "Catalog").click();
    await expect(page).toHaveURL(/\/catalog/);
    await nav(page, "Collection").click();
    await expect(tiles(page).first()).toBeVisible();
    await searchBox(page).fill("Address Abra");
    await page.waitForTimeout(PAST_DEBOUNCE_MS);
    await expect(tiles(page)).toHaveCount(3);
    await inspect(page, 1);

    await page.goBack();
    await page.goBack();
    await expect.poll(() => here(page)).toBe(first);
    await expect(inspector(page)).toBeVisible();
    // The search typed on the later entry settles after Back; it must not clear this entry's card.
    await page.waitForTimeout(PAST_DEBOUNCE_MS);
    expect(here(page)).toBe(first);
    await expect(inspector(page)).toBeVisible();
  });

  test("typing a search or changing a filter on the same entry drops the card and copy", async ({
    page,
    collectors,
  }) => {
    await seed(page, collectors);
    await nav(page, "Binder A").click();
    await expect(tiles(page)).toHaveCount(2);

    await inspect(page, 1);
    expect(searchOf(here(page)).get("copy")).toBe("1");
    await searchBox(page).fill("Address");
    await expect.poll(() => searchOf(here(page)).has("card")).toBe(false);
    expect(searchOf(here(page)).has("copy")).toBe(false);
    expect(searchOf(here(page)).get("q")).toBe("Address");
    await searchBox(page).fill("");
    await expect.poll(() => searchOf(here(page)).has("q")).toBe(false);

    await inspect(page, 0);
    await page.getByRole("button", { name: "Filters", exact: true }).click();
    await page
      .getByLabel("Category", { exact: true })
      .selectOption({ label: "Pokémon" });
    await expect.poll(() => searchOf(here(page)).has("card")).toBe(false);
    expect(searchOf(here(page)).has("copy")).toBe(false);
  });
});
