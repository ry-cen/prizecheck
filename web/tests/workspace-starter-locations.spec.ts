import { test, expect, type Locator, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { signInAsOwner } from "./support/sign-in";
import { startAsNewOwner } from "./support/owner";
import { expectTouchTarget } from "./support/touch-target";

// Starter Locations (#807): a new collector creates a ready-made set of Locations from the empty Collection or
// below the Location tree, after reviewing it.

type TreeLocation = {
  id: string;
  name: string;
  kind: string;
  parent_id: string | null;
  for_trade: boolean;
};

async function signIn(page: Page) {
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  try {
    await startAsNewOwner(pool);
  } finally {
    await pool.end();
  }
  await page.goto(
    `${process.env.TEST_ORIGIN || "http://localhost:5173"}/collection`
  );
  await signInAsOwner(page, "/collection");
  await expect(page).toHaveURL(/\/collection$/);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("All owned");
}

/** The top level of the collector's tree through the real API: name and For trade, A to Z. */
async function topLevel(page: Page) {
  const response = await page.request.get(
    new URL("/api/location-tree", page.url()).href
  );
  expect(response.ok()).toBeTruthy();
  const { locations } = (await response.json()) as {
    locations: TreeLocation[];
  };
  return locations
    .filter((location) => location.parent_id === null)
    .map(
      (location) =>
        `${location.name}${location.for_trade ? " (For trade)" : ""}`
    )
    .sort();
}

async function createLocation(page: Page, name: string) {
  const response = await page.request.post(
    new URL("/api/location-tree", page.url()).href,
    {
      headers: { origin: new URL(page.url()).origin },
      data: { name, idempotency_key: randomUUID() },
    }
  );
  expect(response.status()).toBe(201);
}

const BINDER_AND_BULK = [
  "Binder",
  "Bulk box",
  "Deck staging",
  "Trade binder (For trade)",
  "Unsorted",
  "Valuable",
];

const starterDialog = (page: Page) =>
  page.getByRole("dialog", { name: "Starter Locations" });
const names = (dialog: Locator) =>
  dialog.getByRole("textbox", { name: "Location name" });
const notes = (dialog: Locator) => dialog.getByRole("listitem");

/** The Location rows the tree shows, top level, with the For trade mark where there is one. */
async function shownTree(nav: Locator) {
  const rows = nav.locator("[data-location-name]");
  await expect(rows.first()).toBeVisible();
  return rows.evaluateAll((names) =>
    names.map(
      (name) =>
        `${name.textContent}${name.closest("li")?.querySelector('[data-testid="for-trade-mark"]') ? " (For trade)" : ""}`
    )
  );
}

/** The names in the review's rows, in order. */
async function expectNames(dialog: Locator, expected: string[]) {
  await expect
    .poll(() =>
      names(dialog).evaluateAll((inputs) =>
        inputs.map((input) => (input as HTMLInputElement).value)
      )
    )
    .toEqual(expected);
}

test.describe("desktop", () => {
  test.use({ viewport: { width: 1600, height: 900 } });

  test("the empty Collection sets up Binder and bulk, and adding it again creates nothing", async ({
    page,
  }) => {
    await signIn(page);
    const sidebar = page.getByRole("complementary", { name: "Sidebar" });
    const nav = sidebar.getByRole("navigation", { name: "Locations" });

    await page
      .getByRole("button", { name: "Set up Locations", exact: true })
      .click();
    const dialog = starterDialog(page);
    await expect(dialog).toBeVisible();
    await expect(
      dialog.getByRole("radio", { name: "Binder and bulk" })
    ).toBeChecked();
    await expectNames(dialog, [
      "Binder",
      "Bulk box",
      "Trade binder",
      "Deck staging",
      "Valuable",
    ]);
    await expect(notes(dialog).nth(2)).toContainText("New. For trade.");

    await dialog
      .getByRole("button", { name: "Create Locations", exact: true })
      .click();
    await expect(dialog).toBeHidden();
    await expect(page.getByText("Created 5 Locations.")).toBeVisible();
    expect(await shownTree(nav)).toEqual(BINDER_AND_BULK);
    expect(await topLevel(page)).toEqual(BINDER_AND_BULK);
    // Its own change never reads as a change from elsewhere.
    await expect(
      page.getByRole("button", { name: "Set up Locations" })
    ).toBeVisible();
    await expect(page.getByText("Your collection has changed")).toHaveCount(0);

    // The same set again, from below the tree: every row already exists and nothing changes.
    await sidebar
      .getByRole("button", { name: "Add starter Locations", exact: true })
      .click();
    await expect(dialog).toBeVisible();
    for (let row = 0; row < 5; row++)
      await expect(notes(dialog).nth(row)).toContainText("Already exists.");
    await dialog
      .getByRole("button", { name: "Create Locations", exact: true })
      .click();
    await expect(dialog).toBeHidden();
    await expect(
      page.getByText("These Locations already exist.")
    ).toBeVisible();
    await expect(page.getByRole("alert")).toHaveCount(0);
    expect(await topLevel(page)).toEqual(BINDER_AND_BULK);
  });

  test("a renamed or unticked Location is created as the review shows, and a reused Trade binder says it isn't For trade", async ({
    page,
  }) => {
    await signIn(page);
    await createLocation(page, "Trade binder");
    await page.reload();
    const sidebar = page.getByRole("complementary", { name: "Sidebar" });
    await expect(
      sidebar.getByRole("link", { name: "Trade binder", exact: true })
    ).toBeVisible();

    await sidebar
      .getByRole("button", { name: "Add starter Locations", exact: true })
      .click();
    const dialog = starterDialog(page);
    await dialog.getByRole("radio", { name: "Simple" }).click();
    await expectNames(dialog, ["Keep", "Trade binder", "Bulk box"]);
    await expect(notes(dialog).nth(1)).toContainText(
      "Already exists and isn't For trade."
    );

    await names(dialog).nth(0).fill("Keepers");
    await dialog.getByRole("checkbox", { name: "Create Bulk box" }).uncheck();
    await expect(notes(dialog).nth(2)).toContainText("Not created.");
    // Two rows with one name stop the create until one changes.
    await names(dialog).nth(0).fill("trade binder");
    await expect(notes(dialog).nth(0)).toContainText(
      "Another Location in this list has this name."
    );
    await dialog
      .getByRole("button", { name: "Create Locations", exact: true })
      .click();
    await expect(dialog.getByRole("alert")).toHaveText(
      "Fix the names marked below."
    );
    await expect(names(dialog).nth(0)).toBeFocused();
    await names(dialog).nth(0).fill("Keepers");

    await dialog
      .getByRole("button", { name: "Create Locations", exact: true })
      .click();
    await expect(dialog).toBeHidden();
    await expect(
      page.getByText("Created 1 Location. 1 Location already existed.")
    ).toBeVisible();
    expect(await topLevel(page)).toEqual([
      "Keepers",
      "Trade binder",
      "Unsorted",
    ]);
  });
});

test.describe("phone", () => {
  test.use({
    viewport: { width: 375, height: 812 },
    isMobile: true,
    hasTouch: true,
  });

  test("the empty Collection sets up Binder and bulk, and the drawer shows it and offers more", async ({
    page,
  }) => {
    await signIn(page);
    await page
      .getByRole("button", { name: "Set up Locations", exact: true })
      .tap();
    const dialog = starterDialog(page);
    await expect(dialog).toBeVisible();
    // The checkbox's label around it is the tap area.
    await expectTouchTarget(
      dialog
        .getByRole("checkbox", { name: "Create Binder" })
        .locator("xpath=..")
    );
    await expectTouchTarget(names(dialog).first(), ["height"]);
    await dialog
      .getByRole("button", { name: "Create Locations", exact: true })
      .tap();
    await expect(dialog).toBeHidden();
    await expect(page.getByText("Created 5 Locations.")).toBeVisible();

    await page
      .getByRole("banner")
      .getByRole("button", { name: "Open locations" })
      .tap();
    const drawer = page.getByRole("dialog", { name: "Locations", exact: true });
    await expect(drawer).toBeVisible();
    expect(
      await shownTree(drawer.getByRole("navigation", { name: "Locations" }))
    ).toEqual(BINDER_AND_BULK);
    const more = drawer.getByRole("button", {
      name: "Add starter Locations",
      exact: true,
    });
    await expectTouchTarget(more, ["height"]);
    await more.tap();
    await expect(drawer).toBeHidden();
    await expect(dialog).toBeVisible();
    await expect(notes(dialog).first()).toContainText("Already exists.");
    await dialog.getByRole("button", { name: "Cancel", exact: true }).tap();
    await expect(dialog).toBeHidden();
    expect(await topLevel(page)).toEqual(BINDER_AND_BULK);
  });
});
