import { expect, type Page } from "@playwright/test";
import { signInAsOwner } from "./support/sign-in";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { expectPageChecks } from "./support/page-check";
import { startAsNewOwner } from "./support/owner";
import { test, artUpstream } from "./support/art-upstream";
import { completeDeckButton } from "./support/deck-builder";

// New Deck (#874): the deck builder opens on an unnamed Deck that is created when it gets a name or its first card.

const ORIGIN = process.env.TEST_ORIGIN || "http://localhost:5173";
const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";

/** One card to add: Pikachu, not owned, so the Library lists it under All. */
function promoteCatalog() {
  execFileSync(
    ".venv/bin/python",
    [
      "-c",
      `import test_catalog_search as search
class Attributed(search.SearchSource):
    def fetch(self, source_id):
        return {"id": source_id, "name": "Pikachu", "localId": "25", "set": {"id": "set-a", "name": "Alpha Set"},
                "category": "Pokemon", "types": ["Lightning"], "image": "https://assets.tcgdex.net/en/fixture/" + source_id,
                "variants": {"normal": True, "reverse": False}}
search.SearchSource = Attributed
search.promote({"new-1": "Pikachu"})`,
    ],
    { env: { ...process.env, PYTHONPATH: "api:api/tests" } }
  );
}

async function signIn(page: Page) {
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

async function createDeck(page: Page, name: string) {
  const created = await page.request.post(`${ORIGIN}/api/decks`, {
    headers: { origin: ORIGIN },
    data: { name, idempotency_key: randomUUID() },
  });
  expect(created.status()).toBe(201);
}

/** The collector's Decks as the API lists them: name to id. */
async function decks(page: Page): Promise<Record<string, string>> {
  const response = await page.request.get(`${ORIGIN}/api/decks`);
  expect(response.status()).toBe(200);
  const body = (await response.json()) as {
    decks: { id: string; name: string }[];
  };
  return Object.fromEntries(body.decks.map((deck) => [deck.name, deck.id]));
}

/** The bodies of the creates the page sends. */
function creates(page: Page) {
  const sent: { name: string; idempotency_key: string }[] = [];
  page.on("request", (request) => {
    if (
      request.method() === "POST" &&
      new URL(request.url()).pathname === "/api/decks"
    )
      sent.push(request.postDataJSON());
  });
  return sent;
}

const field = (page: Page) =>
  page
    .getByRole("heading", { level: 1 })
    .getByRole("textbox", { name: "Deck name" });
const saveLabel = (page: Page) => page.locator("[data-save-status]");
const library = (page: Page) =>
  page.getByRole("complementary", { name: "Library" });
const deckList = (page: Page) =>
  page.getByRole("region", { name: "Deck List" });
const openNewDeck = async (page: Page) => {
  await page.goto(`${ORIGIN}/decks`);
  await page.getByRole("button", { name: "New Deck", exact: true }).click();
  await expect(page).toHaveURL(`${ORIGIN}/decks/new`);
};
const suffix = () => randomUUID().slice(0, 6);

test.describe("on a desktop", () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test("New Deck opens an unnamed Deck with its name field focused and the Library ready, and leaving it creates nothing", async ({
    page,
  }) => {
    await signIn(page);
    const sent = creates(page);
    await openNewDeck(page);
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(field(page)).toBeFocused();
    await expect(field(page)).toHaveValue("");
    await expect(field(page)).toHaveAttribute("placeholder", "Name this deck");
    await expect(saveLabel(page)).toHaveText(
      "Saves when you name it or add a card"
    );
    await expect(deckList(page)).toContainText(
      "Add cards from the Library to start"
    );
    await expect(
      library(page).getByRole("searchbox", { name: "Search the library" })
    ).toBeVisible();
    // Nothing to act on yet: the Deck's actions come once it exists. Complete deck (#877) lists nothing to get, so it
    // reads Complete, disabled.
    await expect(page.getByRole("button", { name: "Import" })).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "More Deck actions" })
    ).toHaveCount(0);
    await expect(completeDeckButton(page)).toHaveText("Complete");
    await expect(completeDeckButton(page)).toBeDisabled();
    await expectPageChecks(page, "new Deck");

    // A name typed and cleared, then leaving: nothing is created and nothing asks.
    await field(page).fill("Half a name");
    await field(page).fill("");
    await page.getByRole("link", { name: "All Decks" }).click();
    await expect(page).toHaveURL(`${ORIGIN}/decks`);
    await expect(page.getByRole("dialog")).toHaveCount(0);
    expect(sent).toHaveLength(0);
    expect(await decks(page)).toEqual({});
  });

  test("a committed name creates the Deck under it and Back skips /decks/new, after a taken name says so", async ({
    page,
  }) => {
    await signIn(page);
    const taken = `Taken ${suffix()}`;
    const mine = `Mine ${suffix()}`;
    await createDeck(page, taken);
    const sent = creates(page);
    await openNewDeck(page);

    // Names are unique whatever their case.
    await field(page).fill(taken.toLowerCase());
    await field(page).press("Enter");
    await expect(page.getByRole("alert")).toHaveText(
      "Choose a different Deck name."
    );
    await expect(field(page)).toBeFocused();
    await expect(field(page)).toHaveValue(taken.toLowerCase());
    await expect(page).toHaveURL(`${ORIGIN}/decks/new`);

    await field(page).fill(mine);
    await field(page).press("Enter");
    await expect(page).toHaveURL(new RegExp(`/decks/${UUID}$`));
    await expect(saveLabel(page)).toHaveText("Saved");
    await expect(field(page)).toHaveValue(mine);
    await expect(page.getByRole("alert")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Import" })).toBeVisible();
    const id = (await decks(page))[mine];
    expect(page.url()).toBe(`${ORIGIN}/decks/${id}`);
    await expect
      .poll(() => sent.map((body) => body.name))
      .toEqual([taken.toLowerCase(), mine]);

    await page.goBack();
    await expect(page).toHaveURL(`${ORIGIN}/decks`);
  });

  test("a first card creates the Deck as New Deck 2 when New Deck is taken, and every card added meanwhile lands at revision 1", async ({
    page,
  }) => {
    promoteCatalog();
    await signIn(page);
    await createDeck(page, "New Deck");
    const sent = creates(page);
    const changes: { revision: number; changes: unknown[] }[] = [];
    page.on("request", (request) => {
      if (
        request.method() === "POST" &&
        request.url().endsWith("/deck-list/changes")
      )
        changes.push(request.postDataJSON());
    });
    // Every create waits until released, so the cards below are added while it is on its way.
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route(`${ORIGIN}/api/decks`, async (route) => {
      if (route.request().method() === "POST") await held;
      await route.continue();
    });
    await openNewDeck(page);
    await library(page)
      .getByRole("button", { name: "Remove filter: Owned", exact: true })
      .click();
    await library(page)
      .getByRole("button", { name: /^Pikachu, / })
      .click();
    const stepper = page
      .getByRole("dialog", { name: "Pikachu" })
      .getByRole("group", { name: "Deck List copies" });
    const add = stepper.getByRole("button", {
      name: "+1, Add one Pikachu",
      exact: true,
    });
    for (let tap = 0; tap < 3; tap++) await add.click();
    await expect(stepper).toContainText("3 on Deck List");
    await expect(saveLabel(page)).toHaveText("Saving…");
    expect(changes).toHaveLength(0);
    release();

    await expect(page).toHaveURL(new RegExp(`/decks/${UUID}$`));
    await expect(saveLabel(page)).toHaveText("Saved");
    await expect(field(page)).toHaveValue("New Deck 2");
    await expect
      .poll(() => sent.map((body) => body.name))
      .toEqual(["New Deck", "New Deck 2"]);
    expect(sent[0].idempotency_key).not.toBe(sent[1].idempotency_key);
    await expect.poll(() => changes.length).toBe(1);
    expect(changes[0]).toMatchObject({
      revision: 1,
      changes: [{ quantity: "3" }],
    });
    await expect(stepper).toContainText("3 on Deck List");
    await page.keyboard.press("Escape");
    await expect(deckList(page)).toContainText("3/60");

    // The generated name is only a start.
    const mine = `Mine ${suffix()}`;
    await field(page).fill(mine);
    await field(page).press("Enter");
    await expect(saveLabel(page)).toHaveText("Saved");
    await expect
      .poll(async () => Object.keys(await decks(page)).sort())
      .toEqual([mine, "New Deck"].sort());
  });
});
