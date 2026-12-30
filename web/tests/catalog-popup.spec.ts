// Ticket #174: Catalog's CardPopup (spec "Catalog": CardPopup (Browse)). The popup's facts (art and its note, set and
// number, regulation mark, the Card Identity only when it differs from the name, the source, a legality Pill per
// Format), the Edition picker with copies owned and the Unavailable badge, where your copies are, "‹ N / M ›" with
// ‹ › and ← → stepping (into the next page, and through a quiet restart after the collector's own Add), the Add rows
// (Add N puts copies in a Location; there is no Deck List row), the report footer, and the
// shared page check at 1280×800 and 375×812 with the popup open, including the phone's bottom sheet. The gallery
// itself is in catalog-gallery.spec.ts.
import { expect, type Locator, type Page } from "@playwright/test";
import { retireOwnerSeat } from "./support/collectors";
import { signInAsOwner } from "./support/sign-in";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { startAsNewOwner } from "./support/owner";
import { expectPageChecks } from "./support/page-check";
import { expectTouchTarget } from "./support/touch-target";
import { test, artUpstream, PIXEL } from "./support/art-upstream";

const ORIGIN = process.env.TEST_ORIGIN || "http://localhost:5173";
function python(code: string) {
  execFileSync(".venv/bin/python", ["-c", code], {
    env: { ...process.env, PYTHONPATH: "api:api/tests" },
  });
}
/** Five tiles (api/tests/test_catalog_browse.py seed_popup): Bulbasaur Normal and Reverse Holo (its Holo is retired),
 * Rare Candy and Switch in Mega Evolution, then Professor's Research (Professor Juniper) in Shining Fates. */
const seedPopup = () =>
  python("from test_catalog_browse import seed_popup\nseed_popup()");
/** 70 Printings, newest set first (seed_gallery): enough for a second page. */
const seedGallery = () =>
  python("from test_catalog_browse import seed_gallery\nseed_gallery()");

async function sql(statement: string, values: unknown[] = []) {
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  try {
    return (await pool.query(statement, values)).rows;
  } finally {
    await pool.end();
  }
}

/** Signs in at /catalog as a new owner, who owns nothing yet, and lands on Catalog. */
async function signIn(page: Page) {
  // Card art comes through the art route; the API fetches it from the art stub (a 1×1 PNG).
  (await artUpstream()).reset();
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  try {
    await startAsNewOwner(pool);
    await pool.query("DELETE FROM auth_send_event");
  } finally {
    await pool.end();
  }
  await signInAsOwner(page, "/catalog");
  await expect(page).toHaveURL(/\/catalog$/);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Catalog");
}

/** The id of a card's Edition with this finish. */
async function edition(sourceId: string, finish = "normal") {
  const [{ id }] = await sql(
    `SELECT e.id FROM catalog_edition e JOIN catalog_printing p ON p.id=e.printing_id
     WHERE p.source_id=$1 AND e.descriptor->>'finish'=$2`,
    [sourceId, finish]
  );
  return id as string;
}

/** The signed-in owner's Unsorted Storage Leaf. */
async function unsorted(page: Page): Promise<string> {
  const response = await page.request.get(`${ORIGIN}/api/locations`);
  const { locations } = (await response.json()) as {
    locations: { id: string; name: string }[];
  };
  return locations.find((location) => location.name === "Unsorted")!.id;
}

/** Adds copies of one Edition to the owner's Unsorted through the API. */
async function own(page: Page, editionId: string, quantity: number) {
  const added = await page.request.post(`${ORIGIN}/api/holdings`, {
    headers: { origin: ORIGIN },
    data: {
      location_id: await unsorted(page),
      edition_id: editionId,
      quantity: String(quantity),
      idempotency_key: randomUUID(),
    },
  });
  expect(added.status(), await added.text()).toBe(200);
}

const results = (page: Page) =>
  page.getByRole("region", { name: "Catalog results" });
const tiles = (page: Page) => results(page).getByRole("listitem");
/** The tile's own button, which opens its card (the tile's + comes after it). */
const tileButton = (page: Page, index: number) =>
  tiles(page).nth(index).getByRole("button").first();
/** A tile by the start of its accessible name: "Name, Set Number, Set name, Variant, …". */
const tile = (page: Page, start: string): Locator =>
  results(page).getByRole("button", {
    name: new RegExp(`^${start.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`),
  });
const status = (page: Page) => page.getByRole("main").getByRole("status");
/** A browse request that starts a walk (no cursor), not the popup's read of one Printing. */
const isWalkStart = (url: string) => {
  const parsed = new URL(url);
  return (
    parsed.pathname === "/api/pokemon/catalog/editions" &&
    !parsed.searchParams.has("cursor") &&
    !parsed.searchParams.has("printing_id")
  );
};
const popup = (page: Page) => page.getByRole("dialog");
const position = (page: Page) =>
  popup(page).getByRole("group", { name: "Step through the results" });
const editions = (page: Page) =>
  popup(page).getByRole("group", { name: "Editions" }).getByRole("button");
const addRow = (page: Page) =>
  popup(page).getByRole("group", { name: "Add to Collection" });

test.describe("desktop", () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test("selected Eevee Edition switches between regular reference and audited PC art", async ({
    page,
  }) => {
    python("from test_edition_art import seed_pair\nseed_pair()");
    await page.route("https://tcgplayer-cdn.tcgplayer.com/product/*", (route) =>
      route.fulfill({ contentType: "image/png", body: PIXEL })
    );
    await signIn(page);
    await tile(page, "Eevee,").first().click();
    const card = page.getByRole("dialog", { name: "Eevee" });
    const stamp = editions(page).filter({ hasText: /pokemon center/i });
    const regular = editions(page).filter({ hasNotText: /pokemon center/i });
    await regular.click();
    await expect(
      card.getByRole("img", { name: "Eevee card art" })
    ).toHaveAttribute("src", /reference=1/);
    await stamp.click();
    await expect(
      card.getByRole("img", { name: "Eevee card art" })
    ).toHaveAttribute("src", /\/api\/public\/edition-art\/.*\/large\?v=/);
    await expect(
      card.getByRole("img", { name: "Eevee card art" })
    ).toBeVisible();
    await regular.click();
    await expect(
      card.getByRole("img", { name: "Eevee card art" })
    ).toHaveAttribute("src", /reference=1/);
  });

  test("the card popup answers everything about a card, steps through the results and opens the report flows", async ({
    page,
  }) => {
    seedPopup();
    await signIn(page);
    await own(page, await edition("me01-001", "reverse"), 2);
    await page.reload();
    await expect(tiles(page)).toHaveCount(5);
    const bulbasaur = tile(page, "Bulbasaur, MEG 001, Mega Evolution, Normal");
    await bulbasaur.click();
    const card = page.getByRole("dialog", { name: "Bulbasaur" });
    await expect(position(page)).toContainText("1 / 5");
    await expect(
      position(page).getByRole("button", { name: "Previous card" })
    ).toBeDisabled();

    // The facts.
    await expect(
      card.getByRole("img", { name: "Bulbasaur card art" })
    ).toBeVisible();
    await expect(card).not.toContainText("Artwork belongs to the Printing");
    await expect(card).toContainText("Mega Evolution (MEG) · #001");
    await expect(card).toContainText("Regulation Mark I");
    await expect(card).not.toContainText("Card Identity");
    // The third-party catalog source is not named.
    await expect(card).not.toContainText("TCGdex");
    await expect(card).not.toContainText("me01-001");
    await expect(
      card.getByRole("list", { name: "Legality" }).getByRole("listitem")
    ).toHaveText(["Standard: Legal", "Expanded: Legal", "GLC: Legal"]);

    // The Editions: each with its Variant, copies owned and price; the retired Holo comes last, Unavailable, with no
    // price (and no tile).
    await expect(editions(page)).toHaveText([
      /^Normal\s*Not owned/,
      /^Reverse Holo\s*2 owned/,
      /^Holo\s*Not owned.*Unavailable$/,
    ]);
    await expect(editions(page).first()).toHaveAttribute(
      "aria-pressed",
      "true"
    );
    await expect(card).toContainText("You don't own this Edition yet.");
    await editions(page).nth(1).click();
    await expect(editions(page).nth(1)).toHaveAttribute("aria-pressed", "true");
    await expect(card).toContainText("2 copies owned");
    await expect(
      card.getByRole("list", { name: "Copies by location" })
    ).toHaveText(["2 in Unsorted"]);
    await editions(page).nth(2).click();
    await expect(card).toContainText(
      "This Edition is unavailable, so it can't be added."
    );
    await expect(
      addRow(page).getByRole("button", { name: "Add 1" })
    ).toBeDisabled();
    await expectPageChecks(page, "Catalog, card popup open");

    // ← → step through the tiles while focus isn't in a control that uses the arrows; › and ‹ do the same.
    await page.keyboard.press("ArrowRight");
    await expect(position(page)).toContainText("2 / 5");
    await expect(editions(page).nth(1)).toHaveAttribute("aria-pressed", "true");
    await position(page).getByRole("button", { name: "Next card" }).click();
    await expect(position(page)).toContainText("3 / 5");
    await expect(
      page.getByRole("dialog", { name: "Rare Candy" })
    ).toBeVisible();
    await page.keyboard.press("ArrowLeft");
    await expect(position(page)).toContainText("2 / 5");
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("ArrowRight");
    await expect(position(page)).toContainText("5 / 5");
    const research = page.getByRole("dialog", {
      name: "Professor's Research (Professor Juniper)",
    });
    // The Card Identity shows when it differs from the name.
    await expect(research).toContainText("Card Identity: Professor's Research");
    await expect(
      position(page).getByRole("button", { name: "Next card" })
    ).toBeDisabled();
    // An arrow inside a select belongs to the select.
    await addRow(page).getByRole("combobox", { name: "Location" }).focus();
    await page.keyboard.press("ArrowLeft");
    await expect(position(page)).toContainText("5 / 5");

    // At rest the footer holds one menu button and no report links or form (#897).
    const trigger = research.getByRole("button", { name: "Report a Problem" });
    await expect(trigger).toHaveAttribute("aria-expanded", "false");
    await expect(research.getByRole("menuitem")).toHaveCount(0);
    await expect(
      research.getByRole("button", { name: "Close Report" })
    ).toHaveCount(0);
    // The keyboard opens the menu, chooses, and lands in the form.
    await trigger.focus();
    await page.keyboard.press("Enter");
    await expect(trigger).toHaveAttribute("aria-expanded", "true");
    await expect(research.getByRole("menuitem")).toHaveText([
      "This Edition",
      "Printing Details",
      "A Missing Edition",
    ]);
    await expect(
      research.getByRole("menuitem", { name: "This Edition" })
    ).toBeFocused();
    // Escape closes only the menu, not the card, and returns to the button.
    await page.keyboard.press("Escape");
    await expect(research.getByRole("menuitem")).toHaveCount(0);
    await expect(research).toBeVisible();
    await expect(trigger).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(
      research.getByRole("menuitem", { name: "This Edition" })
    ).toBeFocused();
    await page.keyboard.press("Enter");
    const report = research.getByRole("region", {
      name: "Report Card Details",
    });
    await expect(report).toBeVisible();
    await expect(
      report
        .locator("label", { hasText: "What Needs Fixing" })
        .locator("select")
    ).toBeFocused();
    await expectPageChecks(page, "Catalog, card popup with a report open");
    // Closing returns focus to the menu button.
    await research.getByRole("button", { name: "Close Report" }).press("Enter");
    await expect(report).toHaveCount(0);
    await expect(trigger).toBeFocused();

    await trigger.click();
    await research.getByRole("menuitem", { name: "A Missing Edition" }).click();
    await expect(
      research.getByRole("region", { name: "Missing-card reports" })
    ).toBeVisible();
    await expect(research.getByLabel("Report Type")).toBeFocused();
    await expectPageChecks(
      page,
      "Catalog, card popup with the missing-Edition report open"
    );
    await trigger.click();
    await research.getByRole("menuitem", { name: "Printing Details" }).click();
    await expect(report).toBeVisible();
    await expect(
      research.getByRole("region", { name: "Missing-card reports" })
    ).toHaveCount(0);
    // Choosing the open report again keeps what was typed.
    await report.getByLabel("Note").fill("Kept");
    await trigger.click();
    await research.getByRole("menuitem", { name: "Printing Details" }).click();
    await expect(report.getByLabel("Note")).toHaveValue("Kept");

    // Closing after stepping returns focus to the tile of the card shown.
    await page.keyboard.press("Escape");
    await expect(popup(page)).toHaveCount(0);
    await expect(
      tile(page, "Professor's Research (Professor Juniper),")
    ).toBeFocused();
  });

  test("Add N puts copies in a Location, and the popup offers no Deck List row even when a Deck exists", async ({
    page,
  }) => {
    seedPopup();
    await signIn(page);
    const created = await page.request.post(`${ORIGIN}/api/decks`, {
      headers: { origin: ORIGIN },
      data: { name: "Popup deck", idempotency_key: randomUUID() },
    });
    expect(created.status()).toBe(201);
    await page.reload();

    await tile(page, "Switch, MEG 130").click();
    const card = page.getByRole("dialog", { name: "Switch" });
    await expect(
      addRow(page).getByRole("combobox", { name: "Location" })
    ).toHaveValue(await unsorted(page));
    const more = addRow(page).getByRole("button", {
      name: "Increase Copies to add",
    });
    await more.click();
    await more.click();
    await addRow(page).getByRole("button", { name: "Add 3" }).click();
    await expect(card.getByText("Added 3 copies to Unsorted.")).toBeVisible();
    await expect(card).toContainText("3 copies owned");
    await expect(editions(page).first()).toContainText("3 owned");
    await expect(
      addRow(page).getByRole("button", { name: "Add 1" })
    ).toBeVisible();

    // Planning a Deck List copy happens in the deck builder, not here.
    await expect(
      popup(page).getByRole("group", { name: "Plan in a Deck List" })
    ).toHaveCount(0);
    await expect(card.getByRole("button", { name: "Plan 1" })).toHaveCount(0);

    // The tile behind shows the new count at once.
    await page.keyboard.press("Escape");
    await expect(tile(page, "Switch, MEG 130")).toHaveAccessibleName(
      "Switch, MEG 130, Mega Evolution, Normal, 3 owned"
    );
  });

  test("the popup offers the Undo toast's Undo beside its own line, since the modal popup covers the toast", async ({
    page,
  }) => {
    seedPopup();
    await signIn(page);
    await tile(page, "Switch, MEG 130").click();
    const card = page.getByRole("dialog", { name: "Switch" });
    await addRow(page)
      .getByRole("button", { name: "Increase Copies to add" })
      .click();
    await addRow(page).getByRole("button", { name: "Add 2" }).click();
    await expect(card.getByText("Added 2 copies to Unsorted.")).toBeVisible();
    await expect(card).toContainText("2 copies owned");
    const undo = card.getByRole("button", { name: "Undo", exact: true });
    // The popup's own control: the topmost thing where it is drawn, so a press reaches it.
    await expect
      .poll(() =>
        undo.evaluate((button) => {
          const box = button.getBoundingClientRect();
          return (
            document.elementFromPoint(
              box.x + box.width / 2,
              box.y + box.height / 2
            ) === button
          );
        })
      )
      .toBe(true);
    await undo.click();
    await expect(
      card.getByText("Undo removed 2 cards from Unsorted.")
    ).toBeVisible();
    await expect(undo).toHaveCount(0);
    await expect(
      addRow(page).getByRole("button", { name: /^Add \d/ })
    ).toBeFocused();
    await expect(card).not.toContainText("2 copies owned");
    await page.keyboard.press("Escape");
    await expect(tile(page, "Switch, MEG 130")).toHaveAccessibleName(
      "Switch, MEG 130, Mega Evolution, Normal, not owned"
    );
    await expect(
      page.getByRole("region", { name: "Notifications" })
    ).toContainText("Undo removed 2 cards from Unsorted.");
  });

  test("picking another Edition keeps the typed report and the Add count, and the report follows the pick (#174)", async ({
    page,
  }) => {
    seedPopup();
    await signIn(page);
    await tile(page, "Bulbasaur, MEG 001, Mega Evolution, Normal").click();
    const card = page.getByRole("dialog", { name: "Bulbasaur" });
    await expect(editions(page)).toHaveCount(3);
    await card.getByRole("button", { name: "Report a Problem" }).click();
    await card.getByRole("menuitem", { name: "This Edition" }).click();
    const report = card.getByRole("region", { name: "Report Card Details" });
    const note = report.getByLabel("Note");
    const reported = report.getByLabel("Card Edition");
    await expect(reported.locator("option:checked")).toHaveText("Normal");
    await note.fill("The price match looks wrong");
    await addRow(page)
      .getByRole("button", { name: "Increase Copies to add" })
      .click();
    await expect(
      addRow(page).getByRole("button", { name: "Add 2" })
    ).toBeVisible();

    await editions(page).nth(1).click();
    await expect(editions(page).nth(1)).toHaveAttribute("aria-pressed", "true");
    await expect(note).toHaveValue("The price match looks wrong");
    await expect(reported.locator("option:checked")).toHaveText("Reverse Holo");
    await expect(
      addRow(page).getByRole("button", { name: "Add 2" })
    ).toBeVisible();
  });

  test("stepping reaches the next page, and the collector's own Add restarts the walk quietly in place", async ({
    page,
  }) => {
    seedGallery();
    await signIn(page);
    await expect(tiles(page)).toHaveCount(60);
    // An Add from the popup moves the owner revision, so the walk's next page answers 409.
    await tileButton(page, 0).click();
    await addRow(page).getByRole("button", { name: "Add 1" }).click();
    await expect(
      popup(page).getByText(/^Added 1 copy to Unsorted\./)
    ).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(tileButton(page, 0)).toHaveAccessibleName(/1 owned$/);

    // Opening a tile near the end asks for the next page ahead of the steps. Its 409 starts the walk again from page
    // one, as deep as it was, with no "Your collection changed" notice, and the popup keeps its place.
    const restart = page.waitForRequest((request) =>
      isWalkStart(request.url())
    );
    await tileButton(page, 57).click();
    await expect(position(page)).toContainText("58 / 70");
    await restart;
    await expect(tiles(page)).toHaveCount(70);
    await expect(position(page)).toContainText("58 / 70");
    await expect(tileButton(page, 0)).toHaveAccessibleName(/1 owned$/);
    const next = position(page).getByRole("button", { name: "Next card" });
    await next.click();
    await next.click();
    await next.click();
    await expect(position(page)).toContainText("61 / 70");
    await page.keyboard.press("Escape");
    await expect(tileButton(page, 60)).toBeFocused();
    // The restart was the collector's own doing, so the status line says nothing about it.
    await expect(status(page)).not.toContainText("collection changed");
  });

  test("a card opened from a report link still shows its facts and report footer when the browse read fails", async ({
    page,
  }) => {
    seedPopup();
    await signIn(page);
    const normal = await edition("me01-001");
    const [{ printing_id: printing }] = await sql(
      "SELECT printing_id FROM catalog_edition WHERE id=$1",
      [normal]
    );
    // Only the popup's read of one Printing fails (a standings rebuild, a 503); the gallery behind it still loads.
    await page.route(
      (url) =>
        url.pathname === "/api/pokemon/catalog/editions" &&
        url.searchParams.has("printing_id"),
      (route) =>
        route.fulfill({
          status: 503,
          contentType: "application/json",
          body: JSON.stringify({ code: "CATALOG_UNAVAILABLE" }),
        })
    );
    await page.goto(`${ORIGIN}/catalog?printing=${printing}&edition=${normal}`);
    await expect(popup(page)).toBeVisible();
    await expect(popup(page)).toContainText("Mega Evolution (me01) · #001");
    await expect(popup(page)).not.toContainText("Regulation Mark");
    await expect(popup(page)).toContainText("Legality unavailable");
    await expect(popup(page)).not.toContainText("Card details are unavailable");
    await expect(editions(page).first()).toContainText("Copies owned unknown");
    await expect(
      popup(page).getByRole("button", { name: "Report a Problem" })
    ).toBeVisible();
    // The report link's form is open under the footer, preset to the linked Edition.
    await expect(
      popup(page)
        .getByRole("region", { name: "Report Card Details" })
        .getByLabel("Card Edition")
    ).toHaveValue(normal);
    await expect(
      popup(page)
        .locator("label", { hasText: "What Needs Fixing" })
        .locator("select")
    ).toBeFocused();
  });
});

test.describe("phone", () => {
  test.use({ viewport: { width: 375, height: 812 }, hasTouch: true });

  test("on a phone the card popup is a bottom sheet that passes the page check", async ({
    page,
  }) => {
    seedPopup();
    await signIn(page);
    await tile(page, "Bulbasaur, MEG 001, Mega Evolution, Normal").tap();
    const card = page.getByRole("dialog", { name: "Bulbasaur" });
    await expect(card).toContainText("Regulation Mark I");
    // A bottom sheet: the full width, resting on the bottom edge.
    await expect
      .poll(() =>
        card.evaluate((element) => {
          const box = element.getBoundingClientRect();
          return [
            Math.round(box.left),
            Math.round(box.width),
            Math.round(box.bottom),
          ];
        })
      )
      .toEqual([0, 375, 812]);
    await expectPageChecks(page, "Catalog on a phone, card popup open");
    await expectTouchTarget(
      position(page).getByRole("button", { name: "Next card" })
    );
    await expectTouchTarget(
      addRow(page).getByRole("button", { name: "Add 1" })
    );
    const trigger = card.getByRole("button", { name: "Report a Problem" });
    await expectTouchTarget(trigger, ["height"]);
    // The report forms open inside the sheet, and pass the page check there too.
    await trigger.tap();
    await expectTouchTarget(
      card.getByRole("menuitem", { name: "This Edition" })
    );
    await card.getByRole("menuitem", { name: "This Edition" }).tap();
    await expectTouchTarget(
      card.getByRole("button", { name: "Close Report" }),
      ["height"]
    );
    await expect(
      card.getByRole("region", { name: "Report Card Details" })
    ).toBeVisible();
    await expectPageChecks(
      page,
      "Catalog on a phone, card popup with a report open"
    );
    await trigger.tap();
    await card.getByRole("menuitem", { name: "A Missing Edition" }).tap();
    await expect(
      card.getByRole("region", { name: "Missing-card reports" })
    ).toBeVisible();
    await expectPageChecks(
      page,
      "Catalog on a phone, card popup with the missing-Edition report open"
    );
    await position(page).getByRole("button", { name: "Next card" }).tap();
    await expect(position(page)).toContainText("2 / 5");
    await card.getByRole("button", { name: "Close card details" }).tap();
    await expect(popup(page)).toHaveCount(0);
  });
});

for (const viewport of [
  { width: 1280, height: 800 },
  { width: 375, height: 812 },
]) {
  test.describe(`single Undo ${viewport.width}`, () => {
    test.use({ viewport });
    test("inline owns Undo until close and toast can then undo exactly once", async ({
      page,
    }) => {
      seedPopup();
      await signIn(page);
      const opener = tile(page, "Switch, MEG 130");
      await opener.click();
      const card = page.getByRole("dialog", { name: "Switch" });
      await expect(
        addRow(page).getByText("Location", { exact: true }).first()
      ).toBeVisible();
      await expect(
        addRow(page).getByRole("combobox", { name: "Location" })
      ).toBeVisible();
      await addRow(page)
        .getByRole("button", { name: "Add 1", exact: true })
        .click();
      await expect(card.getByText("Added 1 copy to Unsorted.")).toBeVisible();
      await expect(
        page.getByRole("button", { name: "Undo", exact: true })
      ).toHaveCount(1);
      // Include the inert toast behind the modal: it must not render a duplicate control.
      await expect(
        page.getByRole("button", {
          name: "Undo",
          exact: true,
          includeHidden: true,
        })
      ).toHaveCount(1);
      await expect(
        card.getByRole("button", { name: "Undo", exact: true })
      ).toBeVisible();
      await page.screenshot({
        path: test.info().outputPath(`single-undo-${viewport.width}.png`),
      });
      await page.keyboard.press("Escape");
      await expect(opener).toBeFocused();
      const toast = page.getByRole("region", { name: "Notifications" });
      await toast.getByRole("button", { name: "Undo", exact: true }).click();
      await expect(toast).toContainText("Undo removed 1 card from Unsorted.");
      await expect(
        page.getByRole("button", { name: "Undo", exact: true })
      ).toHaveCount(0);
      await expect(opener).toHaveAccessibleName(
        "Switch, MEG 130, Mega Evolution, Normal, not owned"
      );
    });
  });
}

// S13f journeys are also copied verbatim into the scratch-only Mac proof.
async function singleUndoOwnership(page: Page, scenario: string) {
  const initial =
    scenario === "edition" || scenario === "failure-edition"
      ? "Bulbasaur, MEG 001"
      : "Switch, MEG 130";
  const opener = tile(page, initial).first();
  await opener.click();
  const card = page.getByRole("dialog");
  const allUndo = page.getByRole("button", {
    name: "Undo",
    exact: true,
    includeHidden: true,
  });
  const toast = page.getByRole("region", {
    name: "Notifications",
    includeHidden: true,
  });
  const add = () =>
    addRow(page).getByRole("button", { name: "Add 1", exact: true }).click();
  await page.evaluate(() => {
    const messages: string[] = [];
    const last = new WeakMap<Element, string>();
    new MutationObserver((records) => {
      const targets = new Set<Element>();
      for (const record of records) {
        const target =
          record.target instanceof Element
            ? record.target
            : record.target.parentElement;
        const status = target?.closest(
          '[role="status"], [role="alert"], [aria-live], #app-toasts'
        );
        if (status) targets.add(status);
        for (const node of record.addedNodes) {
          if (!(node instanceof Element)) continue;
          if (
            node.matches(
              '[role="status"], [role="alert"], [aria-live], #app-toasts'
            )
          )
            targets.add(node);
          node
            .querySelectorAll(
              '[role="status"], [role="alert"], [aria-live], #app-toasts'
            )
            .forEach((element) => targets.add(element));
        }
      }
      for (const target of targets) {
        const text =
          (target.id === "app-toasts"
            ? target.querySelector("p")?.textContent
            : target.textContent) ?? "";
        if (last.get(target) === text) continue;
        last.set(target, text);
        if (target.closest('[aria-live="off"]')) continue;
        if (
          /^(Added 1 (copy|card)|Undo removed|Undo may not|This Edition is no longer available to add)/.test(
            text
          )
        )
          messages.push(text);
      }
      document.documentElement.dataset.s13fAnnouncements =
        JSON.stringify(messages);
    }).observe(document.body, {
      subtree: true,
      childList: true,
      characterData: true,
    });
  });
  let release!: () => void;
  let arrived!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const started = new Promise<void>((resolve) => {
    arrived = resolve;
  });
  if (scenario.startsWith("lookup-")) {
    const waiting: { release: (entries: unknown[]) => void }[] = [];
    let firstArrived!: () => void, secondArrived!: () => void;
    const firstStarted = new Promise<void>((resolve) => {
      firstArrived = resolve;
    });
    const secondStarted = new Promise<void>((resolve) => {
      secondArrived = resolve;
    });
    await page.route("**/api/moves/undo", async (route) => {
      const response = await route.fetch();
      let resolve!: (entries: unknown[]) => void;
      const done = new Promise<unknown[]>((finish) => {
        resolve = finish;
      });
      waiting.push({ release: resolve });
      if (waiting.length === 1) firstArrived();
      else secondArrived();
      await route.fulfill({ response, json: await done });
    });
    await add();
    await firstStarted;
    const firstEntries = await page.request
      .get(`${ORIGIN}/api/moves/undo`)
      .then((r) => r.json());
    await add();
    await secondStarted;
    const secondEntries = await page.request
      .get(`${ORIGIN}/api/moves/undo`)
      .then((r) => r.json());
    expect(secondEntries[0].id).not.toBe(firstEntries[0].id);
    if (scenario === "lookup-older-first") {
      const delivered = page.waitForResponse(
        (response) => new URL(response.url()).pathname === "/api/moves/undo"
      );
      waiting[0].release(firstEntries);
      await (await delivered).finished();
      await page.evaluate(
        () =>
          new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
      );
      // Resolve the older response before the newer one, without a timer.
      await expect
        .poll(() => page.locator("#app-toasts").textContent())
        .toBe("");
      waiting[1].release(secondEntries);
    } else {
      waiting[1].release(secondEntries);
      await expect(
        card.getByRole("button", { name: "Undo", exact: true })
      ).toBeVisible();
      const delivered = page.waitForResponse(
        (response) => new URL(response.url()).pathname === "/api/moves/undo"
      );
      waiting[0].release(firstEntries);
      await (await delivered).finished();
      await page.evaluate(
        () =>
          new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
      );
    }
    await expect(
      card.getByRole("button", { name: "Undo", exact: true })
    ).toBeVisible();
    await expect(allUndo).toHaveCount(1);
    await page.keyboard.press("Escape");
    await expect(opener).toBeFocused();
    const sent = page.waitForRequest(
      (request) =>
        request.method() === "POST" &&
        request.url().endsWith(`/api/moves/undo/${secondEntries[0].id}`)
    );
    await toast.getByRole("button", { name: "Undo", exact: true }).click();
    await sent;
    await expect(toast).toContainText("Undo removed 1 card from Unsorted.");
    await expect(allUndo).toHaveCount(0);
  } else if (
    [
      "failure",
      "close-failure",
      "failure-edition",
      "failure-card",
      "failure-reopen",
    ].includes(scenario)
  ) {
    await page.route("**/api/holdings/batch", async (route) => {
      arrived();
      await held;
      await route.fulfill({
        status: 422,
        json: { detail: { code: "EDITION_UNAVAILABLE" } },
      });
    });
    await add();
    await started;
    if (scenario === "failure-edition")
      await editions(page).filter({ hasText: "Reverse Holo" }).click();
    if (scenario === "failure-card") await page.keyboard.press("ArrowLeft");
    if (scenario === "failure-reopen") {
      await page.keyboard.press("Escape");
      await expect(opener).toBeFocused();
      await opener.click();
    }
    if (scenario === "close-failure") {
      await page.keyboard.press("Escape");
      await expect(opener).toBeFocused();
    }
    release();
    const failure = "This Edition is no longer available to add.";
    await expect(
      scenario === "close-failure"
        ? toast
        : card.getByRole("alert").filter({ hasText: failure })
    ).toContainText(failure);
    await expect(allUndo).toHaveCount(0);
    if (scenario !== "close-failure") {
      await expect(card.locator(":focus")).toHaveCount(1);
      await page.keyboard.press("Escape");
    } else {
      await expect(opener).toBeFocused();
      await opener.click();
      await expect(card.getByText(failure)).toHaveCount(0);
      await page.keyboard.press("Escape");
    }
  } else if (scenario === "close-add") {
    await page.route("**/api/holdings/batch", async (route) => {
      arrived();
      await held;
      await route.continue();
    });
    await add();
    await started;
    await page.keyboard.press("Escape");
    await expect(opener).toBeFocused();
    release();
    await expect(toast).toContainText("Added 1 card to Unsorted.");
    await expect(allUndo).toHaveCount(1);
    await opener.click();
    await expect(
      card.getByRole("button", { name: "Undo", exact: true })
    ).toHaveCount(0);
    await expect(allUndo).toHaveCount(1);
    await page.keyboard.press("Escape");
  } else {
    await add();
    await expect(card.getByText("Added 1 copy to Unsorted.")).toBeVisible();
    await expect(allUndo).toHaveCount(1);
    await expect(
      page.getByRole("button", { name: "Undo", exact: true })
    ).toHaveCount(1);
    await expect(card.locator(":focus")).toHaveCount(1);
    if (process.env.S13F_PROOF_DIR)
      await page.screenshot({
        path: `${process.env.S13F_PROOF_DIR}/${scenario}-${page.viewportSize()!.width}.png`,
      });
    const notice = await page.locator("#app-toasts p").elementHandle();
    if (
      scenario === "card" ||
      scenario === "edition" ||
      scenario === "reopen"
    ) {
      if (scenario === "card") await page.keyboard.press("ArrowLeft");
      if (scenario === "edition")
        await editions(page).filter({ hasText: "Reverse Holo" }).click();
      if (scenario === "reopen") {
        await page.keyboard.press("Escape");
        await expect(opener).toBeFocused();
        await opener.click();
      }
      await expect(
        card.getByRole("button", { name: "Undo", exact: true })
      ).toHaveCount(0);
      await expect(allUndo).toHaveCount(1);
      expect(
        await page
          .locator("#app-toasts p")
          .evaluate((node, original) => node === original, notice)
      ).toBe(true);
      await page.keyboard.press("Escape");
    } else if (scenario === "newer") {
      const earlier = (
        await page.request.get(`${ORIGIN}/api/moves/undo`).then((r) => r.json())
      )[0].id;
      await add();
      await expect(card.getByText("Added 1 copy to Unsorted.")).toBeVisible();
      await expect(allUndo).toHaveCount(1);
      const current = (
        await page.request.get(`${ORIGIN}/api/moves/undo`).then((r) => r.json())
      )[0].id;
      expect(current).not.toBe(earlier);
      const sent = page.waitForRequest(
        (request) =>
          request.method() === "POST" &&
          request.url().endsWith(`/api/moves/undo/${current}`)
      );
      await card.getByRole("button", { name: "Undo", exact: true }).click();
      await sent;
      await expect(
        card.getByText("Undo removed 1 card from Unsorted.")
      ).toBeVisible();
      await expect(allUndo).toHaveCount(0);
      await page.keyboard.press("Escape");
    } else if (scenario === "retry" || scenario === "close-undo") {
      let attempts = 0;
      const keys: string[] = [];
      await page.route("**/api/moves/undo/*", async (route) => {
        if (route.request().method() !== "POST") return route.continue();
        keys.push(route.request().postDataJSON().idempotency_key);
        attempts++;
        if (scenario === "retry" && attempts === 1)
          return route.fulfill({
            status: 503,
            json: { detail: { code: "TEMPORARY" } },
          });
        if (scenario === "close-undo") {
          arrived();
          await held;
        }
        await route.continue();
      });
      await card.getByRole("button", { name: "Undo", exact: true }).click();
      if (scenario === "retry") {
        await expect(
          card.getByText(
            "Undo may not have finished. Try again to check safely."
          )
        ).toBeVisible();
        await expect(card.locator(":focus")).toHaveCount(1);
        await expect(allUndo).toHaveCount(1);
        await card.getByRole("button", { name: "Undo", exact: true }).click();
        await expect(
          card.getByText("Undo removed 1 card from Unsorted.")
        ).toBeVisible();
        expect(keys).toHaveLength(2);
        expect(keys[0]).toBe(keys[1]);
        await expect(card.locator(":focus")).toHaveCount(1);
        await page.keyboard.press("Escape");
      } else {
        await started;
        await page.keyboard.press("Escape");
        await expect(opener).toBeFocused();
        release();
        await expect(toast).toContainText("Undo removed 1 card from Unsorted.");
        await expect(opener).toBeFocused();
      }
      await expect(allUndo).toHaveCount(0);
    } else if (scenario === "toast") {
      await page.keyboard.press("Escape");
      await expect(opener).toBeFocused();
      await toast.getByRole("button", { name: "Undo", exact: true }).click();
      await expect(toast).toContainText("Undo removed 1 card from Unsorted.");
      await expect(allUndo).toHaveCount(0);
    } else if (scenario === "dismissed") {
      await page.keyboard.press("Escape");
      await toast.getByRole("button", { name: "Dismiss", exact: true }).click();
      await opener.click();
      await expect(allUndo).toHaveCount(0);
      await page.keyboard.press("Escape");
      await expect(allUndo).toHaveCount(0);
    }
  }
  const messages = JSON.parse(
    (await page.locator("html").getAttribute("data-s13f-announcements")) ?? "[]"
  );
  const expected = [
    "failure",
    "close-failure",
    "failure-edition",
    "failure-card",
    "failure-reopen",
  ].includes(scenario)
    ? ["This Edition is no longer available to add."]
    : scenario === "retry"
      ? [
          "Added 1 copy to Unsorted.",
          "Undo may not have finished. Try again to check safely.",
          "Undo removed 1 card from Unsorted.",
        ]
      : scenario === "close-undo" || scenario === "toast"
        ? ["Added 1 copy to Unsorted.", "Undo removed 1 card from Unsorted."]
        : scenario === "newer" || scenario.startsWith("lookup-")
          ? [
              "Added 1 copy to Unsorted.",
              "Added 1 copy to Unsorted.",
              "Undo removed 1 card from Unsorted.",
            ]
          : [
              scenario === "close-add"
                ? "Added 1 card to Unsorted."
                : "Added 1 copy to Unsorted.",
            ];
  expect(messages).toEqual(expected);
}
// End S13f shared journeys.
for (const viewport of [
  { width: 1280, height: 800 },
  { width: 375, height: 812 },
]) {
  test.describe(`Undo ownership transitions ${viewport.width}`, () => {
    test.use({ viewport });
    for (const scenario of [
      "card",
      "edition",
      "reopen",
      "close-add",
      "newer",
      "retry",
      "close-undo",
      "dismissed",
      "toast",
      "failure",
      "close-failure",
      "failure-edition",
      "failure-card",
      "failure-reopen",
      "lookup-older-first",
      "lookup-newer-first",
    ]) {
      test(`${scenario}: one Undo and one announcement per outcome`, async ({
        page,
      }) => {
        seedPopup();
        await signIn(page);
        await singleUndoOwnership(page, scenario);
      });
    }
  });
}

for (const viewport of [
  { width: 1280, height: 800 },
  { width: 375, height: 812 },
]) {
  test.describe(`stale Undo on the same Edition ${viewport.width}`, () => {
    test.use({ viewport });
    for (const fails of [false, true]) {
      test(`a newer Add keeps its inline Undo after the older ${fails ? "failure" : "success"}`, async ({
        page,
      }) => {
        seedPopup();
        await signIn(page);
        const opener = tile(page, "Switch, MEG 130").first();
        await opener.click();
        const card = page.getByRole("dialog");
        const add = card.getByRole("button", { name: "Add 1", exact: true });
        const undo = card.getByRole("button", { name: "Undo", exact: true });
        const allUndo = page.getByRole("button", {
          name: "Undo",
          exact: true,
          includeHidden: true,
        });
        await add.click();
        await expect(undo).toBeEnabled();
        let release!: () => void, arrived!: () => void;
        const held = new Promise<void>((resolve) => {
          release = resolve;
        });
        const started = new Promise<void>((resolve) => {
          arrived = resolve;
        });
        await page.route(
          "**/api/moves/undo/*",
          async (route) => {
            if (route.request().method() !== "POST") return route.continue();
            const response = fails ? null : await route.fetch();
            arrived();
            await held;
            if (response) await route.fulfill({ response });
            else
              await route.fulfill({ status: 500, json: { detail: "failed" } });
          },
          { times: 1 }
        );
        await undo.click();
        await started;
        await add.click();
        await expect(undo).toBeEnabled();
        await expect(allUndo).toHaveCount(1);
        const current = (
          await page.request
            .get(`${ORIGIN}/api/moves/undo`)
            .then((r) => r.json())
        )[0].id;
        const focus = card.getByRole("combobox", { name: "Location" });
        await focus.focus();
        const delivered = page.waitForResponse(
          (response) =>
            response.request().method() === "POST" &&
            response.url().includes("/api/moves/undo/")
        );
        release();
        await (await delivered).finished();
        await page.evaluate(
          () =>
            new Promise<void>((resolve) =>
              requestAnimationFrame(() => resolve())
            )
        );
        await expect(focus).toBeFocused();
        await expect(card.getByText("Added 1 copy to Unsorted.")).toBeVisible();
        await expect(undo).toBeEnabled();
        await expect(allUndo).toHaveCount(1);
        const sent = page.waitForRequest(
          (request) =>
            request.method() === "POST" &&
            request.url().endsWith(`/api/moves/undo/${current}`)
        );
        await undo.click();
        await sent;
        await expect(
          card.getByText("Undo removed 1 card from Unsorted.")
        ).toBeVisible();
        await expect(allUndo).toHaveCount(0);
        await expect(add).toBeFocused();
        await page.keyboard.press("Escape");
        await expect(opener).toBeFocused();
      });
    }
  });
}

for (const width of [1280, 390]) {
  test.describe(`no Storage Leaves ${width}`, () => {
    test.use({ viewport: { width, height: 844 } });
    // The test deletes the owner's Unsorted, which the API never makes again for that account (#1140). Retiring the
    // account, here so that it happens after a failure or a timeout too, gives the next sign-in a new one.
    test.afterEach(async () => {
      const pool = new Pool({ connectionString: process.env.DATABASE_URL });
      try {
        await retireOwnerSeat(pool);
      } finally {
        await pool.end();
      }
    });
    test("the Add row says Locations are loading, offers Retry when they fail, and says when there are none", async ({
      page,
    }) => {
      seedPopup();
      await signIn(page);
      const tree = `${ORIGIN}/api/location-tree`;
      const { locations } = await (await page.request.get(tree)).json();
      expect(locations).toHaveLength(1);
      const deleted = await page.request.delete(`${tree}/${locations[0].id}`, {
        headers: { origin: ORIGIN },
        data: {
          name: locations[0].name,
          version: locations[0].version,
          idempotency_key: randomUUID(),
        },
      });
      expect(deleted.status(), await deleted.text()).toBe(200);

      let release = () => {};
      let held = new Promise<void>((resolve) => (release = resolve));
      let failing = true;
      await page.route("**/api/location-tree", async (route) => {
        await held;
        if (failing) await route.fulfill({ status: 503, json: {} });
        else await route.continue();
      });
      await tile(page, "Switch, MEG 130").click();
      const row = addRow(page);
      await expect(row).toContainText("Loading Locations…");
      release();
      await expect(row).toContainText("Locations unavailable");
      await expect(row).not.toContainText("Loading");

      failing = false;
      held = new Promise<void>((resolve) => (release = resolve));
      const retry = row.getByRole("button", { name: "Retry" });
      if (width === 390) await expectTouchTarget(retry);
      await retry.click();
      await expect(row).toContainText("Loading Locations…");
      release();
      await expect(row.getByRole("status")).toHaveText("No Storage Leaves yet");
      await expect(row).not.toContainText("Loading");
      await expect(row.getByRole("button")).toHaveCount(0);
      await expect(row.getByRole("combobox")).toHaveCount(0);
      await expectPageChecks(page, `Card popup, no Storage Leaves, ${width}`);
      await row.scrollIntoViewIfNeeded();
      await page.screenshot({
        path: test.info().outputPath(`no-storage-leaves-${width}.png`),
      });
    });
  });
}
