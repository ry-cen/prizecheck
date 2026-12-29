import { test, expect, type Page } from "@playwright/test";
import type { DeckCostFigures } from "../src/games/pokemon/prices_generated";
import { deckCostAnswer, isDeckCost } from "./support/deck-cost";
import { signInAsOwner } from "./support/sign-in";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import {
  buyMissingButton,
  completeDeckButton,
  completeDeckPanel,
  exportDialog,
} from "./support/deck-builder";
import {
  buildLegalDeck,
  hold,
  promoteLegalCatalog,
  type LegalDeck,
} from "./support/legal-deck";
import { expectTouchTarget } from "./support/touch-target";
import { expectPageChecks } from "./support/page-check";
import { layerEntryGone, layerEntryHeld } from "./support/layers";
import { startAsNewOwner } from "./support/owner";

// The Decks index, the deck builder's Export, Publish and Delete, Buy missing, and Collection's Deck banner (#181).
// The cards come through the real catalog import (support/legal-deck.ts), so the real rules files judge the Deck List:
// legal in Standard, not legal in Gym Leader Challenge (four-ofs).

const ORIGIN = process.env.TEST_ORIGIN || "http://localhost:5173";

async function sql<T>(text: string, values: unknown[] = []): Promise<T[]> {
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  try {
    return (await pool.query(text, values)).rows as T[];
  } finally {
    await pool.end();
  }
}

async function signIn(page: Page) {
  // Card artwork never reaches the network.
  await page.route(/^https:\/\/assets\.tcgdex\.net\//, (route) =>
    route.abort()
  );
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

/** Fixed cost answers, so nothing waits on the price cache: every Deck costs $12.34 to complete, 57 of 57 priced. */
async function stubCost(page: Page) {
  const figure = (amount: string | null, copies: string): DeckCostFigures => ({
    status: amount === null ? "empty" : "priced",
    reason: null,
    total_copies: copies,
    priced_copies: copies,
    stale_copies: "0",
    unknown_age_copies: "0",
    fallback_copies: "0",
    amount,
    display_amount: amount === null ? "$0.00" : `$${amount}`,
    currency: "USD",
  });
  await page.route(isDeckCost, (route) => {
    const deckId = new URL(route.request().url()).pathname.split("/")[3];
    return route.fulfill({
      json: deckCostAnswer({
        deck_id: deckId,
        ...figure("15.00", "60"),
        owner_revision: null,
        deck_list_revision: null,
        deck_list_cost: figure("15.00", "60"),
        cost_to_complete: figure("12.34", "57"),
      }),
    });
  });
}

const LINK_ENDS =
  "This Deck is published. Its public link will stop working for good.";
/** The widths the Delete Deck dialog is checked at: narrow phone, phone, tablet, small and full desktop. */
const WIDTHS = [320, 375, 768, 1024, 1280];

async function publishByApi(page: Page, deckId: string, title: string) {
  const response = await page.request.post(
    `${ORIGIN}/api/decks/${deckId}/publication`,
    {
      headers: { origin: ORIGIN },
      data: { title, idempotency_key: randomUUID() },
    }
  );
  expect(response.status()).toBe(200);
  return (await response.json()).token as string;
}

const header = (page: Page) => ({
  exportButton: page.getByRole("button", { name: "Export", exact: true }),
  more: page.getByRole("button", { name: "More Deck actions" }),
});
/** Opens the header's ⋯ menu and gives its item named `name` (Publish…, Published · vN, Delete Deck…). */
async function menuItem(page: Page, name: string | RegExp) {
  await header(page).more.click();
  return page
    .getByRole("menu", { name: "More Deck actions" })
    .getByRole("menuitem", { name });
}
const PUBLISH = /^(Publish…|Published · v\d+)$/;
/** Chooses the Deck's Target Format ("Gym Leader Challenge") from the deck builder's Target Format menu. */
async function chooseTarget(page: Page, format: string) {
  await page
    .getByRole("group", { name: "Target Format and result" })
    .getByRole("button", { name: /^Target Format: / })
    .click();
  await page
    .getByRole("menu", { name: /^Target Format: / })
    .getByRole("menuitemradio", { name: format, exact: true })
    .click();
}
const deckIndex = (page: Page) =>
  page.getByRole("navigation", { name: "Deck index" });
const published = (page: Page) =>
  page.getByRole("list", { name: "Your Published Decks" });

/** The legal Deck holding three of its Basic Grass Energy, and four Switch in Unsorted (owned elsewhere). */
async function stockedDeck(page: Page): Promise<LegalDeck> {
  const built = await buildLegalDeck(page);
  await hold(built.owner, built.deckId, built.editions.energy, 3);
  const [unsorted] = await sql<{ id: string }>(
    "SELECT id FROM location WHERE owner_id=$1 AND name='Unsorted' AND parent_id IS NULL",
    [built.owner]
  );
  await hold(built.owner, unsorted.id, built.editions.switch, 4);
  return built;
}

test.describe("on a desktop", () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test("the Decks index lists each Deck with its in-Deck count, cost to complete and Target Format, and links to Discover", async ({
    page,
  }) => {
    promoteLegalCatalog();
    await signIn(page);
    await stubCost(page);
    const built = await stockedDeck(page);
    const emptyName = `Empty ${randomUUID().slice(0, 6)}`;
    const created = await page.request.post(`${ORIGIN}/api/decks`, {
      headers: { origin: ORIGIN },
      data: { name: emptyName, idempotency_key: randomUUID() },
    });
    expect(created.status()).toBe(201);

    await page.goto(`${ORIGIN}/decks`);
    await expect(
      page.getByRole("heading", { level: 1, name: "Decks" })
    ).toBeVisible();
    const row = deckIndex(page)
      .getByRole("listitem")
      .filter({ has: page.getByRole("link", { name: built.deckName }) });
    await expect(row).toContainText("3 of 60 cards in this Deck");
    await expect(row).toContainText("$12.34 to complete (57/57 priced)");
    await expect(row).toContainText("Standard · ✓ Legal");
    const empty = deckIndex(page)
      .getByRole("listitem")
      .filter({ has: page.getByRole("link", { name: emptyName }) });
    await expect(empty).toContainText("Empty: plan a list");
    await expect(empty).toContainText(/Standard · (✕ Not legal|\? Unknown)/);
    await expect(published(page)).toHaveCount(0);
    await expect(page.getByText("Nothing published yet.")).toBeVisible();
    await expectPageChecks(page, "Decks index");

    // A Deck's name opens its builder.
    await deckIndex(page)
      .getByRole("link", { name: built.deckName, exact: true })
      .click();
    await expect(page).toHaveURL(`${ORIGIN}/decks/${built.deckId}`);
    await expect(
      page.getByRole("heading", { level: 1, name: built.deckName })
    ).toBeVisible();
    await page.getByRole("link", { name: "All Decks" }).click();
    await page.getByRole("link", { name: "Discover Decks" }).click();
    await expect(page).toHaveURL(`${ORIGIN}/discover`);
  });

  test("Publish is disabled with its reason until the result is legal, then publishes, lists, republishes and revokes", async ({
    page,
  }) => {
    promoteLegalCatalog();
    await signIn(page);
    await stubCost(page);
    const built = await buildLegalDeck(page);
    await page.goto(`${ORIGIN}/decks/${built.deckId}`);

    // Gym Leader Challenge allows one copy of a card: not legal, so Publish… says why in the ⋯ menu and does nothing.
    await chooseTarget(page, "Gym Leader Challenge");
    let publish = await menuItem(page, PUBLISH);
    await expect(publish).toHaveAttribute("aria-disabled", "true");
    // The Publish dialog's own copy of the reason stays in its closed dialog, hidden.
    const reason = page
      .getByText(
        /^Publish needs a legal Gym Leader Challenge deck: \d+ issues?$/
      )
      .filter({ visible: true });
    await expect(reason).toBeVisible();
    await expect(publish).toHaveAccessibleDescription(
      (await reason.textContent())!
    );
    await expectPageChecks(page, "deck builder's ⋯ menu, Publish disabled");
    // Playwright won't click an aria-disabled control on its own; a collector still can, and nothing opens.
    await publish.click({ force: true });
    await expect(page.getByRole("dialog", { name: "Publish" })).toHaveCount(0);
    await expect(publish).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(header(page).more).toBeFocused();
    await chooseTarget(page, "Standard");
    publish = await menuItem(page, PUBLISH);
    await expect(publish).not.toHaveAttribute("aria-disabled");
    await expect(reason).toHaveCount(0);

    await publish.click();
    const dialog = page.getByRole("dialog", { name: "Publish" });
    await expect(dialog).toContainText("never shows what you own");
    await expectPageChecks(page, "Publish dialog");
    await dialog.getByLabel("Public Title").fill("Grass friends");
    await dialog
      .getByRole("button", { name: "Publish Unlisted Snapshot" })
      .click();
    const managing = page.getByRole("dialog", { name: "Published Deck" });
    await expect(managing).toContainText(
      "Grass friends · Unlisted · version 1"
    );
    await expect(managing.getByRole("status").last()).toHaveText(
      "Published. Anyone with the link can view the snapshot."
    );
    const link = managing.getByRole("link", { name: "View Public Snapshot" });
    const href = (await link.getAttribute("href"))!;
    expect(href).toMatch(/^\/published\/[A-Za-z0-9_-]{32}$/);
    const snapshot = await page.request.get(
      `${ORIGIN}/api/public/decks/${href.split("/").at(-1)}`
    );
    expect(snapshot.status()).toBe(200);
    expect((await snapshot.json()).target_format).toBe("standard");

    await managing.getByRole("button", { name: "List in Discover" }).click();
    await expect(managing).toContainText("Grass friends · Listed · version 1");
    await managing.getByRole("button", { name: "Republish Snapshot" }).click();
    await expect(managing).toContainText("Grass friends · Listed · version 2");
    await expectPageChecks(page, "Published Deck dialog");
    await page.keyboard.press("Escape");
    await expect(managing).toHaveCount(0);
    await expect(header(page).more).toBeFocused();

    // A published Deck that stops being legal can still be managed: only Republish waits for a legal result.
    await chooseTarget(page, "Gym Leader Challenge");
    const again = await menuItem(page, "Published · v2");
    await expect(again).not.toHaveAttribute("aria-disabled");
    await again.click();
    await expect(
      managing.getByRole("button", { name: "Republish Snapshot" })
    ).toBeDisabled();
    await expect(managing).toContainText(
      /Publish needs a legal Gym Leader Challenge deck: \d+ issues?/
    );
    await managing
      .getByRole("button", { name: "Revoke: Grass friends" })
      .click();
    const confirm = managing.getByRole("group", {
      name: "Revoke Grass friends",
    });
    await expect(
      confirm.getByRole("button", { name: "Revoke for Good" })
    ).toBeFocused();
    await confirm.getByRole("button", { name: "Keep It" }).click();
    await expect(
      managing.getByRole("button", { name: "Revoke: Grass friends" })
    ).toBeFocused();
    await managing
      .getByRole("button", { name: "Revoke: Grass friends" })
      .click();
    await confirm.getByRole("button", { name: "Revoke for Good" }).click();
    await expect(page.getByRole("dialog", { name: "Publish" })).toContainText(
      "Public link revoked permanently."
    );
    const gone = await page.request.get(
      `${ORIGIN}/api/public/decks/${href.split("/").at(-1)}`
    );
    expect(gone.status()).toBe(404);
  });

  test("Buy missing opens the Mass Entry export on the cards you don't own, with the whole Deck List as an option, and Export opens Live on the whole Deck List", async ({
    page,
  }) => {
    promoteLegalCatalog();
    await signIn(page);
    await stubCost(page);
    const built = await stockedDeck(page);
    await page.goto(`${ORIGIN}/decks/${built.deckId}`);

    // Not owned: 1 Bulbasaur, 4 Rare Candy and 48 Energy; the Switch are owned elsewhere (Gather, not buy). Buy missing
    // is in Complete deck's Buy the rest (#877).
    await (await buyMissingButton(page)).click();
    const dialog = exportDialog(page);
    await expect(
      dialog.getByRole("radio", { name: "TCGplayer Mass Entry" })
    ).toBeChecked();
    const notOwned = dialog.getByRole("radio", {
      name: "Cards You Don't Own (53)",
    });
    await expect(notOwned).toBeChecked();
    const mass = dialog.getByRole("region", {
      name: "TCGplayer export",
      exact: true,
    });
    await mass
      .getByRole("button", { name: "Prepare TCGplayer Export" })
      .click();
    const text = mass.getByLabel("TCGplayer Mass Entry text");
    await expect(text).toContainText("48 Basic Grass Energy");
    const lines = ((await text.textContent()) ?? "").split("\n").sort();
    expect(lines).toEqual([
      "1 Bulbasaur",
      "4 Rare Candy",
      "48 Basic Grass Energy",
    ]);
    await expect(mass).not.toContainText("not 60");
    await expectPageChecks(page, "Buy missing export");

    await dialog
      .getByRole("radio", { name: "The Whole Deck List (60)" })
      .check();
    await mass
      .getByRole("button", { name: "Prepare TCGplayer Export" })
      .click();
    await expect(text).toContainText("51 Basic Grass Energy");
    expect(((await text.textContent()) ?? "").split("\n").sort()).toEqual([
      "1 Bulbasaur",
      "4 Rare Candy",
      "4 Switch",
      "51 Basic Grass Energy",
    ]);
    // The export gives focus back to Complete deck, whose panel Buy missing closed.
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(completeDeckButton(page)).toBeFocused();

    // Escape then Enter with no wait reopens the panel: the close event queued by the Escape must not shut it again.
    const panel = completeDeckPanel(page);
    await page.keyboard.press("Enter");
    await expect(panel).toBeVisible();
    await page.keyboard.press("Escape");
    await page.keyboard.press("Enter");
    await expect(panel).toBeVisible();
    // flake-exempt wait-for-timeout (quiet): a stale close event, if the bug returns, lands after the reopen
    await page.waitForTimeout(300);
    await expect(panel).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(panel).toBeHidden();

    // Export opens on Pokémon TCG Live, which exports the whole Deck List (here every card lacks reviewed Live data).
    await header(page).exportButton.click();
    await expect(
      dialog.getByRole("radio", { name: "Pokémon TCG Live" })
    ).toBeChecked();
    const live = dialog.getByRole("region", {
      name: "Pokémon TCG Live export",
    });
    await live.getByRole("button", { name: "Export to Live" }).click();
    const blockers = live.getByRole("region", { name: "Live export blockers" });
    await expect(blockers.getByRole("listitem")).toHaveCount(4);
    await expect(blockers).toContainText("×51");
    await expectPageChecks(page, "Live Export");
    await dialog.getByRole("button", { name: "Close export" }).click();
    await expect(header(page).exportButton).toBeFocused();
  });

  test("Delete asks for the Deck's name, moves its cards to Unsorted and unpublishes it", async ({
    page,
  }) => {
    promoteLegalCatalog();
    await signIn(page);
    await stubCost(page);
    const built = await stockedDeck(page);
    const token = await publishByApi(page, built.deckId, "Going away");
    await page.goto(`${ORIGIN}/decks/${built.deckId}`);

    await (await menuItem(page, "Delete Deck…")).click();
    const dialog = page.getByRole("dialog", { name: "Delete Deck" });
    await expect(dialog).toContainText(
      `Deleting ${built.deckName} moves its 3 cards to Unsorted and discards its Deck List.`
    );
    await expect(dialog).toContainText(LINK_ENDS);
    const confirm = dialog.getByRole("button", {
      name: "Delete Deck",
      exact: true,
    });
    await expect(confirm).toBeDisabled();
    const field = dialog.getByLabel("Type the Deck name to confirm");
    await field.fill(built.deckName.toUpperCase());
    await expect(confirm).toBeDisabled();
    await field.fill(`  ${built.deckName} `);
    await expect(confirm).toBeEnabled();
    for (const width of WIDTHS) {
      await page.setViewportSize({ width, height: 812 });
      await expect(dialog.getByText(LINK_ENDS)).toBeVisible();
      await expectPageChecks(page, `Delete Deck dialog at ${width} px`);
    }
    // A delete with no clear answer says the link may be gone, and the same press finishes it.
    const address = `**/api/decks/${built.deckId}`;
    await page.route(address, (route) =>
      route.request().method() === "DELETE"
        ? route.fulfill({
            status: 503,
            json: { detail: { code: "INVENTORY_TEMPORARILY_UNAVAILABLE" } },
          })
        : route.fallback()
    );
    await confirm.click();
    await expect(dialog.getByRole("alert")).toHaveText(
      "The Deck may not have been deleted, but its public link may have stopped working. Press Delete Deck again to check safely."
    );
    await page.unroute(address);
    await confirm.click();

    await expect(page).toHaveURL(`${ORIGIN}/decks`);
    await expect(
      page.getByRole("region", { name: "Notifications" })
    ).toContainText(`Deleted ${built.deckName}. 3 cards moved to Unsorted.`);
    await expect(
      deckIndex(page).getByRole("link", { name: built.deckName })
    ).toHaveCount(0);
    await expect(page.getByText("Nothing published yet.")).toBeVisible();
    expect(
      (await page.request.get(`${ORIGIN}/api/public/decks/${token}`)).status()
    ).toBe(404);
    const [unsorted] = await sql<{ n: string }>(
      `SELECT coalesce(sum(h.quantity),0) AS n FROM holding h JOIN location l ON l.id=h.location_id
       WHERE l.owner_id=$1 AND l.name='Unsorted' AND l.parent_id IS NULL AND h.edition_id=$2`,
      [built.owner, built.editions.energy]
    );
    expect(Number(unsorted.n)).toBe(3);
    await page.goto(`${ORIGIN}/published/${token}`);
    await expect(
      page.getByRole("heading", { name: "This deck isn't published anymore" })
    ).toBeVisible();
  });

  test("Delete says nothing about a public link for a Deck that isn't published, and waits until that is known", async ({
    page,
  }) => {
    promoteLegalCatalog();
    await signIn(page);
    await stubCost(page);
    const built = await stockedDeck(page);
    const status = `**/api/decks/${built.deckId}/publication`;
    await page.route(status, (route) =>
      route.fulfill({ status: 503, json: { detail: { code: "UNAVAILABLE" } } })
    );
    await page.goto(`${ORIGIN}/decks/${built.deckId}`);
    await (await menuItem(page, "Delete Deck…")).click();
    const dialog = page.getByRole("dialog", { name: "Delete Deck" });
    const confirm = dialog.getByRole("button", {
      name: "Delete Deck",
      exact: true,
    });
    await dialog
      .getByLabel("Type the Deck name to confirm")
      .fill(built.deckName);
    await expect(dialog.getByRole("alert")).toContainText(
      "Couldn't check whether this Deck is published."
    );
    await expect(confirm).toBeDisabled();
    for (const width of WIDTHS) {
      await page.setViewportSize({ width, height: 812 });
      await expectPageChecks(page, `unchecked Delete Deck at ${width} px`);
    }
    await page.unroute(status);
    await dialog.getByRole("button", { name: "Retry" }).click();
    await expect(confirm).toBeEnabled();
    await expect(dialog).not.toContainText(/publi/i);

    // Published elsewhere since this page read it: opening the dialog again finds out.
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await publishByApi(page, built.deckId, "From another tab");
    await (await menuItem(page, "Delete Deck…")).click();
    await expect(dialog).toContainText(LINK_ENDS);
    await dialog
      .getByLabel("Type the Deck name to confirm")
      .fill(built.deckName);
    await confirm.click();
    await expect(page).toHaveURL(`${ORIGIN}/decks`);
  });

  test("a Published Deck whose Deck was deleted before that unpublished it is managed from the index", async ({
    page,
  }) => {
    promoteLegalCatalog();
    await signIn(page);
    await stubCost(page);
    const built = await stockedDeck(page);
    const token = await publishByApi(page, built.deckId, "Kept live");
    await sql("UPDATE deck_publication SET deck_id=NULL WHERE token=$1", [
      token,
    ]);
    await page.goto(`${ORIGIN}/decks`);
    const orphan = published(page)
      .getByRole("listitem")
      .filter({ hasText: "Kept live" });
    await expect(orphan).toContainText("Kept live · Unlisted · v1");
    await expect(orphan).toContainText(
      "Its Deck was deleted. It stays live until you revoke it."
    );

    // Make Listed, then Revoke in two steps.
    await orphan
      .getByRole("button", { name: "Make Listed: Kept live" })
      .click();
    await expect(orphan).toContainText("Kept live · Listed · v1");
    await expectPageChecks(page, "Decks index with a Published Deck");
    await orphan.getByRole("button", { name: "Revoke: Kept live" }).click();
    await orphan.getByRole("button", { name: "Revoke for Good" }).click();
    await expect(page.getByText("Nothing published yet.")).toBeVisible();
    // The revoked row is gone with the focus on it: it lands on the section heading, not <body>.
    await expect(
      page.getByRole("heading", { name: "Published Decks", level: 2 })
    ).toBeFocused();
    expect(
      (await page.request.get(`${ORIGIN}/api/public/decks/${token}`)).status()
    ).toBe(404);
  });

  /** Saves a change to a Published Deck without its public page, as when writing the public copy fails. */
  async function saveUnfinished(
    token: string,
    change: "revoke" | "unlist"
  ): Promise<void> {
    await sql(
      change === "revoke"
        ? "UPDATE deck_publication SET revoked=true WHERE token=$1"
        : "UPDATE deck_publication SET visibility='unlisted' WHERE token=$1",
      [token]
    );
    const projection =
      change === "revoke"
        ? "'null'::jsonb"
        : `jsonb_build_object('visibility','unlisted','snapshot',(SELECT c.projection->'snapshot'
             FROM publication_command c WHERE c.token=p.token ORDER BY c.sequence DESC LIMIT 1))`;
    await sql(
      `INSERT INTO publication_command(owner_id,request_key,request_digest,token,projection,result)
       SELECT owner_id,$2,'test',token,${projection},'{}' FROM deck_publication p WHERE token=$1`,
      [token, randomUUID()]
    );
  }

  test("a revoke that didn't finish says so after a reload, and can be finished from the Deck, the index and its own page", async ({
    page,
  }) => {
    promoteLegalCatalog();
    await signIn(page);
    await stubCost(page);
    const built = await stockedDeck(page);
    const link = async (token: string) =>
      (await page.request.get(`${ORIGIN}/api/public/decks/${token}`)).status();

    // From the Deck. Its Target Format result no longer allows a publish, which mustn't stop a revoke.
    let token = await publishByApi(page, built.deckId, "Going");
    await saveUnfinished(token, "revoke");
    expect(await link(token)).toBe(200);
    await page.goto(`${ORIGIN}/decks/${built.deckId}`);
    await chooseTarget(page, "Gym Leader Challenge");
    await (await menuItem(page, "Finish Revoking…")).click();
    const dialog = page.getByRole("dialog", { name: "Publish", exact: true });
    await expect(dialog).toContainText(
      "Revoking this Deck's public link hasn't finished. People may still be able to open it."
    );
    await expect(dialog.getByLabel("Public Title")).toHaveCount(0);
    await expectPageChecks(page, "Publish dialog with an unfinished revoke");
    await page.route("**/api/publications/**", (route) =>
      route.fulfill({
        status: 503,
        json: { detail: { code: "PUBLICATION_UNAVAILABLE" } },
      })
    );
    await dialog.getByRole("button", { name: "Finish Revoking" }).click();
    await expect(dialog).toContainText(
      "That didn't finish. Try again in a moment."
    );
    await page.unroute("**/api/publications/**");
    await dialog.getByRole("button", { name: "Finish Revoking" }).click();
    await expect(dialog).toContainText("Public link revoked permanently.");
    await expect(dialog.getByLabel("Public Title")).toBeFocused();
    expect(await link(token)).toBe(404);
    await page.keyboard.press("Escape");
    await chooseTarget(page, "Standard");
    await expect(await menuItem(page, "Publish…")).toBeEnabled();

    // From a tab that still shows it as published: Revoke finishes it, rather than being refused.
    token = await publishByApi(page, built.deckId, "Old tab");
    await page.goto(`${ORIGIN}/decks/${built.deckId}`);
    await (await menuItem(page, "Published · v1")).click();
    await saveUnfinished(token, "revoke");
    const old = page.getByRole("dialog", { name: "Published Deck" });
    await old.getByRole("button", { name: "Revoke: Old tab" }).click();
    await old.getByRole("button", { name: "Revoke for Good" }).click();
    await expect(dialog).toContainText("Public link revoked permanently.");
    await expect(dialog.getByLabel("Public Title")).toBeFocused();
    expect(await link(token)).toBe(404);

    // Another tab finishes the revoke and publishes again: the new link stays, and this one says so.
    token = await publishByApi(page, built.deckId, "Before");
    await saveUnfinished(token, "revoke");
    await page.reload();
    await (await menuItem(page, "Finish Revoking…")).click();
    const since = await publishByApi(page, built.deckId, "Since");
    await dialog.getByRole("button", { name: "Finish Revoking" }).click();
    await expect(old).toContainText(
      "The old link is revoked. This Deck has been published again since, under a new link."
    );
    expect([await link(token), await link(since)]).toEqual([404, 200]);
    await old.getByRole("button", { name: "Revoke: Since" }).click();
    await old.getByRole("button", { name: "Revoke for Good" }).click();
    await expect(dialog).toContainText("Public link revoked permanently.");

    // From the index.
    token = await publishByApi(page, built.deckId, "Again");
    await saveUnfinished(token, "revoke");
    await page.goto(`${ORIGIN}/decks`);
    const row = published(page).getByRole("listitem");
    await expect(row).toContainText(
      "The last change hasn't reached the public page yet."
    );
    await expectPageChecks(page, "Decks index with an unfinished change");
    await row.getByRole("button", { name: "Finish Change: Again" }).click();
    await expect(
      page.getByText("Again: public link revoked permanently.")
    ).toBeVisible();
    await expect(page.getByText("Nothing published yet.")).toBeVisible();
    expect(await link(token)).toBe(404);

    // From the index with Revoke itself: it is finished, not refused.
    token = await publishByApi(page, built.deckId, "Third");
    await saveUnfinished(token, "revoke");
    await page.reload();
    await row.getByRole("button", { name: "Revoke: Third" }).click();
    await row.getByRole("button", { name: "Revoke for Good" }).click();
    await expect(
      page.getByText("Third: public link revoked permanently.")
    ).toBeVisible();
    expect(await link(token)).toBe(404);

    // From the public page, which is gone once it's finished.
    token = await publishByApi(page, built.deckId, "Fourth");
    await saveUnfinished(token, "revoke");
    await page.goto(`${ORIGIN}/published/${token}`);
    const finish = page.getByRole("button", { name: "Finish Change" });
    await expect(finish).toBeVisible();
    await expectPageChecks(page, "Owner bar with an unfinished change");
    await finish.click();
    await expect(finish).toHaveCount(0);
    await expect(page.getByRole("heading", { name: "Fourth" })).toHaveCount(0);
    expect(await link(token)).toBe(404);
  });

  test("an unlisting that didn't finish can be finished and leaves the Deck Unlisted", async ({
    page,
  }) => {
    promoteLegalCatalog();
    await signIn(page);
    await stubCost(page);
    const built = await stockedDeck(page);
    const token = await publishByApi(page, built.deckId, "Quiet");
    const robots = async () =>
      (await page.request.get(`${ORIGIN}/api/public/decks/${token}`)).headers()[
        "x-robots-tag"
      ];
    await page.request.patch(`${ORIGIN}/api/publications/${token}/visibility`, {
      headers: { origin: ORIGIN },
      data: { visibility: "listed", idempotency_key: randomUUID() },
    });
    await saveUnfinished(token, "unlist");
    expect(await robots()).toBe("index, follow");
    await page.goto(`${ORIGIN}/decks/${built.deckId}`);
    await (await menuItem(page, "Published · v1")).click();
    const dialog = page.getByRole("dialog", { name: "Published Deck" });
    await dialog.getByRole("button", { name: "Finish Change" }).click();
    await expect(dialog).toContainText("The public page is up to date.");
    await expect(
      dialog.getByRole("button", { name: "Finish Change" })
    ).toHaveCount(0);
    await expect(dialog).toContainText("Quiet · Unlisted · version 1");
    expect(await robots()).toBe("noindex, nofollow");
  });

  test("in Collection an open Deck's Holdings sit under a banner with its cost and a link to the deck builder", async ({
    page,
  }) => {
    promoteLegalCatalog();
    await signIn(page);
    await stubCost(page);
    const built = await stockedDeck(page);
    await page.goto(`${ORIGIN}/collection?location=${built.deckId}`);
    await expect(
      page.getByRole("heading", { level: 1, name: built.deckName })
    ).toBeVisible();
    const banner = page.getByRole("region", { name: "Deck banner" });
    await expect(
      banner.getByRole("region", { name: "Estimated Deck Cost" })
    ).toContainText("$15.00 · 60/60 cards priced");
    await expect(banner).toContainText(
      "$15.00 deck (60/60 priced) · $12.34 to complete (57/57 priced)"
    );
    // Exports live on Decks now.
    await expect(
      page.getByRole("button", { name: "Export", exact: true })
    ).toHaveCount(0);
    await expect(page.getByText("3 copies · 1 edition")).toBeVisible();
    await expectPageChecks(page, "Collection Deck banner");
    await banner
      .getByRole("link", { name: "Open in the Deck Builder" })
      .click();
    await expect(page).toHaveURL(`${ORIGIN}/decks/${built.deckId}`);
    await expect(
      page.getByRole("heading", { level: 1, name: built.deckName })
    ).toBeVisible();
  });
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 375, height: 812 }, hasTouch: true });

  test("the Decks index, the builder's header actions and every dialog pass the page check", async ({
    page,
  }) => {
    promoteLegalCatalog();
    await signIn(page);
    await stubCost(page);
    const built = await stockedDeck(page);
    // An unpublished, legal Deck: Publish opens its dialog.
    await page.goto(`${ORIGIN}/decks/${built.deckId}`);
    await (await menuItem(page, PUBLISH)).tap();
    await expect(page.getByRole("dialog", { name: "Publish" })).toBeVisible();
    await expectPageChecks(page, "phone Publish dialog");
    await page.getByRole("button", { name: "Close Publish" }).tap();
    await expect(page.getByRole("dialog", { name: "Publish" })).toHaveCount(0);

    const token = await publishByApi(page, built.deckId, "Phone deck");
    await page.goto(`${ORIGIN}/decks`);
    await expect(
      published(page).getByRole("listitem").filter({ hasText: "Phone deck" })
    ).toContainText(`From ${built.deckName}`);
    await expectPageChecks(page, "phone Decks index");

    await deckIndex(page)
      .getByRole("link", { name: built.deckName, exact: true })
      .tap();
    await expect(await menuItem(page, PUBLISH)).toHaveText("Published · v1");
    await expectPageChecks(page, "phone deck builder's ⋯ menu");
    await page.keyboard.press("Escape");
    await expectPageChecks(page, "phone deck builder header");
    // Narrower than the reference phone: wrapping must not depend on the host's font metrics.
    await page.setViewportSize({ width: 320, height: 812 });
    await expectPageChecks(page, "320 px published deck builder header");
    // Import and Export are in the ⋯ menu on a phone: the header keeps Complete deck and ⋯.
    await expect(header(page).exportButton).toBeHidden();
    const actions = [completeDeckButton(page), header(page).more];
    for (const fontSize of [18, 26]) {
      for (const action of actions) {
        await action.evaluate((button, size) => {
          button.style.fontSize = `${size}px`;
        }, fontSize);
      }
      for (const action of actions) {
        await expectTouchTarget(action);
        const dimensions = await action.evaluate((button) => {
          const box = button.getBoundingClientRect();
          const text = document.createRange();
          text.selectNodeContents(button);
          const label = text.getBoundingClientRect();
          return {
            labelInside:
              label.left >= box.left &&
              label.right <= box.right &&
              label.top >= box.top &&
              label.bottom <= box.bottom,
          };
        });
        expect(dimensions.labelInside).toBe(true);
      }
      const viewport = await page.evaluate(() => ({
        content: document.documentElement.scrollWidth,
        width: document.documentElement.clientWidth,
      }));
      expect(viewport.content).toBeLessThanOrEqual(viewport.width);
    }
    for (const action of actions)
      await action.evaluate((button) => {
        button.style.removeProperty("font-size");
      });
    await page.setViewportSize({ width: 375, height: 812 });

    await (await menuItem(page, "Export")).tap();
    await expect(exportDialog(page)).toBeVisible();
    await expectPageChecks(page, "phone export dialog");
    await exportDialog(page)
      .getByRole("button", { name: "Close export" })
      .tap();

    await (await menuItem(page, PUBLISH)).tap();
    const managing = page.getByRole("dialog", { name: "Published Deck" });
    await expect(managing).toContainText("Phone deck · Unlisted · version 1");
    await expectPageChecks(page, "phone Published Deck dialog");
    await managing.getByRole("button", { name: "Revoke: Phone deck" }).tap();
    await expect(
      managing.getByRole("button", { name: "Revoke for Good" })
    ).toBeVisible();
    await expectPageChecks(page, "phone Revoke confirmation");
    await managing.getByRole("button", { name: "Keep It" }).tap();
    await managing.getByRole("button", { name: "Close Publish" }).tap();

    await page.getByRole("tab", { name: /^Deck / }).tap();
    await (await buyMissingButton(page)).tap();
    await expect(
      exportDialog(page).getByRole("radio", { name: /^Cards You Don't Own/ })
    ).toBeChecked();
    await expectPageChecks(page, "phone Buy missing export");
    // Buy missing closed Complete deck as it opened Export, and Export still takes the page's entry: Back closes it
    // and stays on the deck builder.
    await expect(completeDeckPanel(page)).toBeHidden();
    await layerEntryHeld(page);
    const builder = page.url();
    await page.goBack();
    await expect(exportDialog(page)).toBeHidden();
    await layerEntryGone(page);
    expect(page.url()).toBe(builder);
    await expect(completeDeckButton(page)).toBeVisible();

    await (await menuItem(page, "Delete Deck…")).tap();
    await expect(
      page.getByRole("dialog", { name: "Delete Deck" })
    ).toBeVisible();
    await expectPageChecks(page, "phone Delete Deck dialog");
    expect(token).toMatch(/^[A-Za-z0-9_-]{32}$/);
  });
});
