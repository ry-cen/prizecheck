import { expect, mergeTests, type Locator, type Page } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { signInAsOwner } from "./support/sign-in";
import { startAsNewOwner } from "./support/owner";
import { test as artTest, artUpstream } from "./support/art-upstream";
import { test as collectorsTest } from "./support/collectors";
import { listCards } from "./support/deck-list";

const test = mergeTests(artTest, collectorsTest);

// Sort Unsorted (#808): a collector sorts Unsorted with a ready-made Sorting Setup, moving every Pile in one sort with
// one Undo, unticks a Pile to keep its cards, and a card changed elsewhere reloads the Piles and moves nothing.

type TreeLocation = {
  id: string;
  name: string;
  kind: string;
  parent_id: string | null;
  version: number;
  copy_count: string;
};

/** Replaces the catalog with one Printing per name, all in set "Fixture Set", each with artwork. This also clears
 * every Holding. */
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

async function query<T>(sql: string, params: unknown[]): Promise<T[]> {
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  try {
    return (await pool.query(sql, params)).rows as T[];
  } finally {
    await pool.end();
  }
}

const editionOf = async (sourceId: string) =>
  (
    await query<{ id: string }>(
      `SELECT e.id FROM catalog_edition e JOIN catalog_printing p ON p.id=e.printing_id
       WHERE p.source_id=$1 AND e.descriptor->>'finish'='normal'`,
      [sourceId]
    )
  )[0].id;

const api = (page: Page, path: string) => new URL(path, page.url()).href;

async function tree(page: Page): Promise<TreeLocation[]> {
  const response = await page.request.get(api(page, "/api/location-tree"));
  expect(response.ok()).toBeTruthy();
  return ((await response.json()) as { locations: TreeLocation[] }).locations;
}

/** Every Location that holds cards, as "<path>: <copies>", A to Z. */
async function holdings(page: Page): Promise<string[]> {
  const nodes = await tree(page);
  const path = (node: TreeLocation): string => {
    const parent = nodes.find((other) => other.id === node.parent_id);
    return parent ? `${path(parent)} / ${node.name}` : node.name;
  };
  return nodes
    .filter((node) => node.copy_count !== "0")
    .map((node) => `${path(node)}: ${node.copy_count}`)
    .sort();
}

async function addCopies(
  page: Page,
  locationId: string,
  editionId: string,
  quantity: number
) {
  const response = await page.request.post(api(page, "/api/holdings"), {
    headers: { origin: new URL(page.url()).origin },
    data: {
      location_id: locationId,
      edition_id: editionId,
      quantity: String(quantity),
      idempotency_key: randomUUID(),
    },
  });
  expect(response.status(), await response.text()).toBe(200);
}

/** Signs in as a new owner whose Unsorted holds 6 Pikachu and 2 Eevee, with a Deck that lists one Pikachu it doesn't
 * hold, and opens Unsorted. */
async function start(page: Page) {
  promoteCatalog({ "card-1": "Sort Pikachu", "card-2": "Sort Eevee" });
  (await artUpstream()).reset();
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  try {
    await startAsNewOwner(pool);
  } finally {
    await pool.end();
  }
  await signInAsOwner(page, "/collection");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("All owned");
  const unsorted = (await tree(page)).find((node) => node.name === "Unsorted")!;
  const pikachu = await editionOf("card-1");
  const eevee = await editionOf("card-2");
  await addCopies(page, unsorted.id, pikachu, 6);
  await addCopies(page, unsorted.id, eevee, 2);
  const deck = await page.request.post(api(page, "/api/decks"), {
    headers: { origin: new URL(page.url()).origin },
    data: { name: "Sort Deck", idempotency_key: randomUUID() },
  });
  expect(deck.status()).toBe(201);
  const deckId = (await deck.json()).location.id as string;
  const [{ owner_id: owner }] = await query<{ owner_id: string }>(
    "SELECT owner_id FROM location WHERE id=$1",
    [deckId]
  );
  const lists = new Pool({ connectionString: process.env.DATABASE_URL });
  try {
    await listCards(lists, owner, deckId, { [pikachu]: 1 });
  } finally {
    await lists.end();
  }
  await page.goto(api(page, `/collection?location=${unsorted.id}`));
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Unsorted");
  return { unsorted, eevee };
}

const sortDialog = (page: Page) =>
  page.getByRole("dialog", { name: "Sort Unsorted", exact: true });
const piles = (dialog: Locator) =>
  dialog.getByRole("list", { name: "Piles" }).getByRole("listitem");

/** Opens Sort Unsorted with "Decks, spares, then sets" and waits for its Piles. */
async function openSort(page: Page) {
  await page
    .getByRole("button", { name: "Sort Unsorted", exact: true })
    .click();
  const dialog = sortDialog(page);
  await expect(dialog).toBeVisible();
  await dialog
    .getByRole("combobox", { name: "Sorting Setup" })
    .selectOption("Decks, spares, then sets");
  await expect(piles(dialog)).toHaveCount(3);
  return dialog;
}

const START = ["Unsorted: 8"];
// Pikachu: the Deck's 1 to Deck staging, copies 5 and 6 to Trade binder, the other 3 with Eevee to Binder's set.
const SORTED = [
  "Binder / Fixture Set: 5",
  "Deck staging: 1",
  "Trade binder: 2",
];

for (const phone of [false, true]) {
  test.describe(phone ? "phone" : "desktop", () => {
    test.use({
      viewport: phone
        ? { width: 375, height: 812 }
        : { width: 1280, height: 800 },
      isMobile: phone,
      hasTouch: phone,
    });

    test("sorts Unsorted into every Pile in one step, and one Undo puts every card back", async ({
      page,
    }) => {
      await start(page);
      const dialog = await openSort(page);
      await expect(piles(dialog).nth(0)).toContainText(
        /A · Needed by a Deck\s*1 card(?!s)/
      );
      await expect(piles(dialog).nth(1)).toContainText(
        /B · Copies beyond 4\s*2 cards/
      );
      await expect(piles(dialog).nth(2)).toContainText(
        /C · One Location per set\s*5 cards/
      );
      await expect(piles(dialog).nth(2)).toContainText(
        "One Location for each of 1 set, in a new Location."
      );
      const sort = dialog.getByRole("button", {
        name: "Sort 8 cards",
        exact: true,
      });
      await sort.click();
      await expect(dialog).toBeHidden();

      const toast = page.getByRole("region", { name: "Notifications" });
      await expect(toast).toContainText(
        "Sorted 8 cards from Unsorted. 1 card is for your Decks."
      );
      await expect(
        toast.getByRole("button", { name: "Open Decks", exact: true })
      ).toBeVisible();
      expect(await holdings(page)).toEqual(SORTED);

      await toast.getByRole("button", { name: "Undo", exact: true }).click();
      await expect(toast).toContainText("Undo restored 8 copies");
      expect(await holdings(page)).toEqual(START);
    });

    test("leaves an unticked Pile's cards in Unsorted, and remembers the setup next time", async ({
      page,
    }) => {
      await start(page);
      let dialog = await openSort(page);
      await piles(dialog)
        .nth(1)
        .getByRole("checkbox", { name: "Sort Pile B" })
        .uncheck();
      await expect(piles(dialog).nth(1)).toContainText(
        "Not sorted. Stays in Unsorted."
      );
      await dialog
        .getByRole("button", { name: "Sort 6 cards", exact: true })
        .click();
      await expect(dialog).toBeHidden();
      expect(await holdings(page)).toEqual([
        "Binder / Fixture Set: 5",
        "Deck staging: 1",
        "Unsorted: 2",
      ]);

      await page
        .getByRole("button", { name: "Sort Unsorted", exact: true })
        .click();
      dialog = sortDialog(page);
      await expect(
        dialog.getByRole("combobox", { name: "Sorting Setup" })
      ).toHaveValue("Decks, spares, then sets");
      await expect(
        piles(dialog).nth(1).getByRole("checkbox", { name: "Sort Pile B" })
      ).not.toBeChecked();
      await expect(
        piles(dialog).nth(0).getByRole("combobox", { name: "Location" })
      ).toHaveValue(
        (await tree(page)).find((node) => node.name === "Deck staging")!.id
      );
    });

    test("a card changed elsewhere reloads the Piles and moves nothing", async ({
      page,
    }) => {
      const { unsorted, eevee } = await start(page);
      const dialog = await openSort(page);
      await expect(piles(dialog).nth(2)).toContainText("5 cards");
      // Another tab adds an Eevee, so the Eevee Holding the Piles were drawn from is out of date.
      await addCopies(page, unsorted.id, eevee, 1);
      await dialog
        .getByRole("button", { name: "Sort 8 cards", exact: true })
        .click();
      await expect(dialog.getByRole("alert")).toContainText(
        "Some cards here changed since the Piles were drawn. Nothing moved."
      );
      await expect(piles(dialog).nth(2)).toContainText("6 cards");
      expect(await holdings(page)).toEqual(["Unsorted: 9"]);
      await dialog
        .getByRole("button", { name: "Sort 9 cards", exact: true })
        .click();
      await expect(dialog).toBeHidden();
      expect(await holdings(page)).toEqual([
        "Binder / Fixture Set: 6",
        "Deck staging: 1",
        "Trade binder: 2",
      ]);
    });
  });
}
