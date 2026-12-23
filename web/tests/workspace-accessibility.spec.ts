// Ticket 114: the workspace's accessibility baseline (spec "Accessibility baseline", resolution 28).
import AxeBuilder from "@axe-core/playwright";
import { expect, type Page } from "@playwright/test";
import { signInAsOwner } from "./support/sign-in";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { test as collectorTest } from "./support/collectors";
import {
  ORIGIN as LOANS_ORIGIN,
  accountId,
  api as loansApi,
  befriend,
  hold,
  nameCollector,
  seedCatalog,
  unsorted,
} from "./support/loans";
import { animationsFinished } from "./support/motion";
import { startAsNewOwner } from "./support/owner";
import { expectPageChecks } from "./support/page-check";
import { test, artUpstream } from "./support/art-upstream";
import { withView } from "./support/collection-controls";

type TreeNode = { id: string; name: string; version: number };

// Helpers copied from workspace-selection.spec.ts so that spec stays untouched.

/** Replaces the catalog with one Printing per name (set "Fixture Set", number from the id),
 * each with artwork. This also clears every Holding, so All owned holds only what a test adds. */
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
  await expect(page).toHaveURL(/\/collection$/);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("All Owned");
}

/** Creates a Location through the API and returns its id. */
async function createLocation(
  page: Page,
  name: string,
  parentId: string | null
): Promise<string> {
  const api = (path: string) => new URL(path, page.url()).href;
  let parentVersion: number | null = null;
  if (parentId) {
    const tree = await page.request.get(api("/api/location-tree"));
    expect(tree.ok()).toBeTruthy();
    parentVersion = (
      (await tree.json()) as { locations: TreeNode[] }
    ).locations.find((node) => node.id === parentId)!.version;
  }
  const response = await page.request.post(api("/api/location-tree"), {
    headers: { origin: new URL(page.url()).origin },
    data: {
      name,
      parent_id: parentId,
      parent_version: parentVersion,
      idempotency_key: randomUUID(),
    },
  });
  expect(response.status()).toBe(201);
  return ((await response.json()) as { location: TreeNode }).location.id;
}

/** Adds copies of an Edition to a Storage Leaf through the API. */
async function addCopies(
  page: Page,
  locationId: string,
  editionId: string,
  quantity: number
) {
  const response = await page.request.post(
    new URL("/api/holdings", page.url()).href,
    {
      headers: { origin: new URL(page.url()).origin },
      data: {
        location_id: locationId,
        edition_id: editionId,
        quantity: String(quantity),
        idempotency_key: randomUUID(),
      },
    }
  );
  expect(response.status(), await response.text()).toBe(200);
}

/** The normal-finish Edition of a fixture Printing. */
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

const ORIGIN = process.env.TEST_ORIGIN || "http://localhost:5173";
const WCAG_AA = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];
const cards = (page: Page) => page.getByRole("region", { name: "Cards" });
const tiles = (page: Page) => cards(page).getByRole("button");
const bar = (page: Page) => page.getByRole("region", { name: "Selection" });
const sidebar = (page: Page) =>
  page
    .getByRole("complementary", { name: "Sidebar" })
    .getByRole("navigation", { name: "Locations" });
/** The message of ticket 107's toast, in the app's one toast host (#165). */
const toast = (page: Page) =>
  page
    .getByRole("region", { name: "Notifications" })
    .getByRole("paragraph")
    .filter({ hasText: /Moved|Removed|Undo|Dismissed/ });

async function createDeck(page: Page, name: string): Promise<string> {
  const response = await page.request.post(
    new URL("/api/decks", page.url()).href,
    {
      headers: { origin: new URL(page.url()).origin },
      data: { name, idempotency_key: randomUUID() },
    }
  );
  expect(response.status()).toBe(201);
  return ((await response.json()) as { location: TreeNode }).location.id;
}

/** axe under the WCAG 2.0-2.2 A and AA tags, then heading order. Incomplete results (text over artwork) aren't failures. */
async function expectAccessible(page: Page, state: string) {
  const list = (violations: { id: string; nodes: { target: unknown[] }[] }[]) =>
    violations.map(
      (v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(" | ")}`
    );
  // axe measured the Manage locations panel half faded in and reported its muted text's contrast.
  await animationsFinished(page);
  const aa = await new AxeBuilder({ page }).withTags(WCAG_AA).analyze();
  expect(list(aa.violations), `WCAG 2.2 AA violations in ${state}`).toEqual([]);
  const order = await new AxeBuilder({ page })
    .withRules(["heading-order"])
    .analyze();
  expect(list(order.violations), `heading order in ${state}`).toEqual([]);
}

/** Visible controls smaller than `min` px, anywhere on the page (Collection's dialogs, Actions strip and toast draw
 * outside its root since #165); inline links in text are exempt, and a radio or checkbox counts its label. */
async function smallTargets(page: Page, min: number): Promise<string[]> {
  // A drawer still sliding in from the left would have its controls skipped below as off-screen.
  await animationsFinished(page);
  return page.evaluate((min) => {
    const found: string[] = [];
    const controls = document.querySelectorAll<HTMLElement>(
      'button, a[href], input, select, [role="menuitem"]'
    );
    for (const el of controls) {
      if (el.closest("[inert]") || el.closest('[aria-hidden="true"]')) continue;
      const style = getComputedStyle(el);
      if (style.visibility === "hidden" || style.opacity === "0") continue;
      if (el.matches("a") && el.parentElement?.closest("p")) continue;
      let box = el.getBoundingClientRect();
      if (!box.width || !box.height) continue;
      if (box.bottom < 0 || box.right < 0) continue; // the skip links wait above the viewport
      if (el.matches('input[type="checkbox"], input[type="radio"]'))
        box = (el.closest("label") ?? el).getBoundingClientRect();
      if (box.width < min - 0.5 || box.height < min - 0.5)
        found.push(
          `${el.tagName.toLowerCase()} "${(el.getAttribute("aria-label") || el.textContent || "").trim().slice(0, 40)}" ${Math.round(box.width)}x${Math.round(box.height)}`
        );
    }
    return found;
  }, min);
}

/** The longest transition or animation on any element of Collection's page (its root carries
 * data-collection-page since #166), in seconds. */
const longestMotion = (page: Page) =>
  page.evaluate(() => {
    const seconds = (value: string) =>
      Math.max(
        0,
        ...value.split(",").map((part) => {
          const text = part.trim();
          return text.endsWith("ms")
            ? parseFloat(text) / 1000
            : parseFloat(text) || 0;
        })
      );
    let longest = 0;
    for (const el of document.querySelectorAll<HTMLElement>(
      "[data-collection-page], [data-collection-page] *"
    )) {
      const style = getComputedStyle(el);
      longest = Math.max(longest, seconds(style.transitionDuration));
      if (style.animationName !== "none")
        longest = Math.max(longest, seconds(style.animationDuration));
    }
    return longest;
  });

/** Selects the first two tiles, then Moves them through Actions → Move… to the named leaf. */
async function moveTwo(page: Page, destination: string) {
  await tiles(page).nth(0).click();
  await tiles(page)
    .nth(1)
    .click({ modifiers: ["ControlOrMeta"] });
  await bar(page).getByRole("button", { name: "Actions" }).click();
  await bar(page).getByRole("button", { name: "Move…", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Move 2 Copies" });
  await dialog
    .getByRole("searchbox", { name: "Search locations" })
    .fill(destination);
  await dialog.getByRole("button", { name: destination, exact: true }).click();
  await dialog.getByRole("button", { name: "Move 2 Copies" }).click();
}

test.describe("desktop", () => {
  test.use({ viewport: { width: 1280, height: 860 } });

  test("the workspace has no WCAG 2.2 AA violations in its main states", async ({
    page,
  }) => {
    // This walkthrough runs axe in many complete UI states; its budget includes every audit.
    test.setTimeout(60_000);
    promoteCatalog({ "card-1": "Access Abra", "card-2": "Access Bulbasaur" });
    await signIn(page);
    const s = randomUUID().slice(0, 8);
    const access = await createLocation(page, `0 Access ${s}`, null);
    await createLocation(page, `0 Dest ${s}`, null);
    const deck = await createDeck(page, `0 Deck ${s}`);
    const [abra, bulbasaur] = await Promise.all(
      ["card-1", "card-2"].map(editionOf)
    );
    await addCopies(page, access, abra, 3);
    await addCopies(page, access, bulbasaur, 1);
    await addCopies(page, deck, abra, 2);
    await page.reload();
    await expect(tiles(page)).toHaveCount(6);

    await expectAccessible(page, "All Owned");

    await withView(page, async () => {
      await page.getByRole("button", { name: "Names", exact: true }).click();
      await page.getByRole("button", { name: "Prices", exact: true }).click();
    });
    await page.getByRole("button", { name: /^Filters/ }).click();
    await expectAccessible(page, "names, prices and filters");

    await sidebar(page)
      .getByRole("link", { name: `0 Access ${s}`, exact: true })
      .click();
    await expect(tiles(page)).toHaveCount(4);
    await tiles(page).nth(0).click();
    await tiles(page)
      .nth(1)
      .click({ modifiers: ["ControlOrMeta"] });
    await bar(page).getByRole("button", { name: "Actions" }).click();
    await expectAccessible(page, "selection and Actions");

    await bar(page).getByRole("button", { name: "Move…", exact: true }).click();
    const move = page.getByRole("dialog", { name: "Move 2 Copies" });
    await expect(move).toBeVisible();
    await expectAccessible(page, "Move dialog");

    await move
      .getByRole("searchbox", { name: "Search locations" })
      .fill(`0 Dest ${s}`);
    await move
      .getByRole("button", { name: `0 Dest ${s}`, exact: true })
      .click();
    await move.getByRole("button", { name: "Move 2 Copies" }).click();
    await expect(
      toast(page).filter({ hasText: "Moved 2 copies" })
    ).toBeVisible();
    await expectAccessible(page, "toast");

    await tiles(page).nth(0).click();
    await bar(page).getByRole("button", { name: "Actions" }).click();
    await bar(page).getByRole("button", { name: "Remove…" }).click();
    await expect(page.getByRole("dialog")).toBeVisible();
    await expectAccessible(page, "Removal dialog");
    await page
      .getByRole("dialog")
      .getByRole("button", { name: /^Remove \d+ Cop/ })
      .click();
    await expect(
      page.getByRole("region", { name: "Selection", exact: true })
    ).toHaveCount(0);
    expect(
      (await new AxeBuilder({ page }).withRules(["skip-link"]).analyze())
        .violations
    ).toEqual([]);

    // Add cards (#175): Catalog's gallery in Add mode, with a card queued.
    await page.getByRole("button", { name: "Add Cards", exact: true }).click();
    const add = page.getByRole("dialog", {
      name: `Add cards to 0 Access ${s}`,
    });
    await add
      .getByRole("searchbox", { name: "Search the Catalog" })
      .fill("Access");
    await add
      .getByRole("region", { name: "Catalog results" })
      .getByRole("button", {
        name: "One more Access Abra fixture 1 Normal",
        exact: true,
      })
      .click();
    await expect(
      add.getByRole("region", { name: "Add to a Location" })
    ).toContainText("1× Access Abra");
    await expectAccessible(page, "Add Cards");
    await add.getByRole("button", { name: "Close Add Cards" }).click();

    await page
      .getByRole("button", { name: "Add Location", exact: true })
      .click();
    await expect(
      page.getByRole("dialog", { name: "Add Location" })
    ).toBeVisible();
    await expectAccessible(page, "Add Location");
    await page.keyboard.press("Escape");

    await page
      .getByRole("button", { name: "Manage Locations", exact: true })
      .click();
    await expect(
      page.getByRole("dialog", { name: "Manage Locations", exact: true })
    ).toBeVisible();
    await expectAccessible(page, "Manage Locations");
    await page.keyboard.press("Escape");

    await sidebar(page)
      .getByRole("button", { name: `Settings for 0 Deck ${s}`, exact: true })
      .click();
    await expect(
      page.getByRole("dialog", { name: `0 Deck ${s}`, exact: true })
    ).toBeVisible();
    await expectAccessible(page, "Location settings");
    await page.keyboard.press("Escape");

    await sidebar(page)
      .getByRole("link", { name: `0 Deck ${s}`, exact: true })
      .click();
    await expect(
      page.getByRole("region", { name: "Estimated Deck Cost" })
    ).toBeVisible();
    await expectAccessible(page, "Deck heading");

    await addCopies(page, access, bulbasaur, 1);
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await expect(
      page.getByRole("button", { name: "Reload", exact: true })
    ).toBeVisible();
    await expectAccessible(page, "stale banner");
  });

  test("keyboard-only: every stop shows a focus ring, and the skip links bypass the tree and the cards", async ({
    page,
  }) => {
    promoteCatalog({ "card-1": "Keys Abra" });
    await signIn(page);
    const s = randomUUID().slice(0, 8);
    const keys = await createLocation(page, `0 Keys ${s}`, null);
    await createLocation(page, `0 Dest ${s}`, null);
    await addCopies(page, keys, await editionOf("card-1"), 3);
    const url = `${ORIGIN}/collection?location=${keys}`;
    await page.goto(url);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(
      `0 Keys ${s}`
    );
    await expect(tiles(page)).toHaveCount(3);

    // Enough presses for every stop once. The tree holds only this test's Locations (startAsNewOwner), so this sizing is
    // defence in depth: a fixed 150 ran out before the gallery when burn-in repeats shared one owner's tree.
    const stops = await page.evaluate(
      () =>
        document.querySelectorAll(
          'a[href], button, input, select, textarea, [tabindex]:not([tabindex="-1"])'
        ).length
    );
    const names: string[] = [];
    for (let press = 0; press < stops + 10; press++) {
      await page.keyboard.press("Tab");
      const stop = await page.evaluate(() => {
        const el = document.activeElement;
        if (!el || el === document.body) return null;
        const style = getComputedStyle(el);
        const box = el.getBoundingClientRect();
        return {
          name: (el.getAttribute("aria-label") || el.textContent || "").trim(),
          ring:
            style.outlineStyle !== "none" &&
            parseFloat(style.outlineWidth) >= 2,
          visible: box.width > 0 && box.height > 0 && style.opacity !== "0",
        };
      });
      if (!stop) break;
      expect(stop.ring, `focus ring on "${stop.name}"`).toBe(true);
      expect(stop.visible, `"${stop.name}" visible`).toBe(true);
      names.push(stop.name);
    }
    for (const expected of [
      "Skip to Main Content",
      "Collection",
      "Decks",
      "Catalog",
      "Card Reports",
      "Account",
      "Add Location",
      "Manage Locations",
      "All Owned",
      `0 Keys ${s}`,
      `Settings for 0 Keys ${s}`,
      "Add Cards",
      "Search cards",
      "View",
      "More Collection Actions",
    ])
      expect(names, `the Tab walk reaches ${expected}`).toContain(expected);
    expect(names.some((name) => /^Filters/.test(name))).toBe(true);
    expect(names.filter((name) => /, copy \d+, /.test(name))).toHaveLength(3);

    // The top skip link.
    await page.goto(url);
    await expect(tiles(page)).toHaveCount(3);
    await page.keyboard.press("Tab");
    const skip = page.getByRole("link", { name: "Skip to Main Content" });
    await expect(skip).toBeFocused();
    await expect(skip).toBeInViewport();
    await page.keyboard.press("Enter");
    await expect(page.locator("#ws-heading")).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(
      page.getByRole("button", { name: "Add Cards", exact: true })
    ).toBeFocused();

    // The skip link to Undo, after a Move by mouse.
    await moveTwo(page, `0 Dest ${s}`);
    await expect(
      toast(page).filter({ hasText: `Moved 2 copies to 0 Dest ${s}.` })
    ).toBeVisible();
    await expect(page.locator("#ws-heading")).toBeFocused();
    // Undo joins the toast once the Undo list confirms this Move's record, a moment after the message shows
    // (useInventoryActions.ts); until then the dock's first control, where the skip link lands, is Dismiss.
    await expect(
      page.getByRole("button", { name: "Undo", exact: true })
    ).toBeVisible();
    const undoLink = page.getByRole("link", {
      name: "Skip to Selection Actions and Undo",
    });
    for (let press = 0; press < 12; press++) {
      await page.keyboard.press("Tab");
      if (await undoLink.evaluate((el) => el === document.activeElement)) break;
    }
    await expect(undoLink).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(
      page.getByRole("button", { name: "Undo", exact: true })
    ).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(
      toast(page).filter({ hasText: "Undo restored 2 copies" })
    ).toBeVisible();
  });

  test("status lines are mounted before their messages", async ({ page }) => {
    promoteCatalog({ "card-1": "Live Abra" });
    await signIn(page);
    const s = randomUUID().slice(0, 8);
    const live = await createLocation(page, `0 Live ${s}`, null);
    await createLocation(page, `0 Dest ${s}`, null);
    await addCopies(page, live, await editionOf("card-1"), 3);
    await page.reload();
    await sidebar(page)
      .getByRole("link", { name: `0 Live ${s}`, exact: true })
      .click();
    await expect(tiles(page)).toHaveCount(3);

    const before = await page.evaluateHandle(() =>
      Array.from(
        document.querySelectorAll(
          '[role="status"], [role="alert"], [aria-live]'
        )
      )
    );
    await moveTwo(page, `0 Dest ${s}`);
    // The toast's message is drawn inside the toast host's live region, which was there before it.
    const mounted = await toast(page)
      .filter({ hasText: "Moved 2 copies" })
      .evaluate(
        (el, list) => (list as Element[]).includes(el.closest("[aria-live]")!),
        before
      );
    expect(mounted).toBe(true);

    // Add cards (#175): its bar's alert line is there before any failure, and its result is the toast, drawn in the
    // same live region as before.
    await page.getByRole("button", { name: "Add Cards", exact: true }).click();
    const add = page.getByRole("dialog", { name: `Add cards to 0 Live ${s}` });
    const addBar = add.getByRole("region", { name: "Add to a Location" });
    await expect(addBar.getByRole("alert")).toHaveText("");
    await add
      .getByRole("region", { name: "Catalog results" })
      .getByRole("button", {
        name: "One more Live Abra fixture 1 Normal",
        exact: true,
      })
      .click();
    await addBar.getByRole("button", { name: "Add 1 Card" }).click();
    await expect(add).toHaveCount(0);
    const added = await page
      .getByRole("region", { name: "Notifications" })
      .getByRole("paragraph")
      .filter({ hasText: `Added 1 card to 0 Live ${s}.` })
      .evaluate(
        (el, list) => (list as Element[]).includes(el.closest("[aria-live]")!),
        before
      );
    expect(added).toBe(true);
  });

  test("targets are at least 24 px on desktop", async ({ page }) => {
    promoteCatalog({ "card-1": "Target Abra" });
    await signIn(page);
    const s = randomUUID().slice(0, 8);
    const leaf = await createLocation(page, `0 Target ${s}`, null);
    const deck = await createDeck(page, `0 Deck ${s}`);
    const abra = await editionOf("card-1");
    await addCopies(page, leaf, abra, 3);
    await addCopies(page, deck, abra, 1);
    await page.reload();
    await sidebar(page)
      .getByRole("link", { name: `0 Target ${s}`, exact: true })
      .click();
    await expect(tiles(page)).toHaveCount(3);
    await withView(page, async () => {
      await page.getByRole("button", { name: "Names", exact: true }).click();
      await page.getByRole("button", { name: "Prices", exact: true }).click();
    });
    await page.getByRole("button", { name: /^Filters/ }).click();
    await tiles(page).nth(0).click();
    await bar(page).getByRole("button", { name: "Actions" }).click();
    expect(await smallTargets(page, 24)).toEqual([]);
    await bar(page).getByRole("button", { name: "Actions" }).click();

    await sidebar(page)
      .getByRole("link", { name: `0 Deck ${s}`, exact: true })
      .click();
    await expect(
      page.getByRole("region", { name: "Estimated Deck Cost" })
    ).toBeVisible();
    expect(await smallTargets(page, 24)).toEqual([]);

    await page.setViewportSize({ width: 761, height: 800 });
    // Layout settles after the resize, so poll rather than read once.
    await expect
      .poll(() =>
        page.getByRole("banner").evaluate((h) => h.scrollWidth <= h.clientWidth)
      )
      .toBe(true);
    await expect
      .poll(() =>
        page.evaluate(
          () => document.documentElement.scrollWidth <= window.innerWidth
        )
      )
      .toBe(true);
  });

  test("a signed-in reload shows the dark loading screen, not the light one", async ({
    page,
  }) => {
    await signIn(page);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    await page.route("**/auth/session", async (route) => {
      await gate;
      await route.continue();
    });
    await page.reload({ waitUntil: "domcontentloaded" });
    await expect(
      page.getByRole("status").filter({ hasText: "Loading…" })
    ).toBeVisible();
    expect(
      await page.evaluate(
        () => getComputedStyle(document.documentElement).backgroundColor
      )
    ).toBe("rgb(18, 17, 16)");
    release();
    await expect(
      page.getByRole("heading", { level: 1, name: "All Owned" })
    ).toBeVisible();
    await page.unroute("**/auth/session");
  });
});

test.describe("mobile", () => {
  test.use({
    viewport: { width: 375, height: 812 },
    isMobile: true,
    hasTouch: true,
  });

  test("the workspace has no WCAG 2.2 AA violations on a phone", async ({
    page,
  }) => {
    promoteCatalog({ "card-1": "Phone Abra" });
    await signIn(page);
    const s = randomUUID().slice(0, 8);
    const leaf = await createLocation(page, `0 Phone ${s}`, null);
    await addCopies(page, leaf, await editionOf("card-1"), 3);
    await page.reload();
    await expectAccessible(page, "phone All Owned");

    await page.getByRole("button", { name: "Open locations" }).tap();
    const drawer = page.getByRole("dialog", { name: "Locations", exact: true });
    await expect(drawer).toBeVisible();
    await expectAccessible(page, "Locations drawer");
    await drawer
      .getByRole("navigation", { name: "Locations" })
      .getByRole("link", { name: `0 Phone ${s}`, exact: true })
      .tap();
    await expect(tiles(page)).toHaveCount(3);

    await page.getByRole("button", { name: /^Filters & Display/ }).tap();
    await expect(
      page.getByRole("dialog", { name: "Filters & Display" })
    ).toBeVisible();
    await expectAccessible(page, "Filters & Display");
    await page.keyboard.press("Escape");

    await page.getByRole("button", { name: "Select", exact: true }).tap();
    await tiles(page).nth(0).tap();
    await tiles(page).nth(1).tap();
    await expectAccessible(page, "Select mode");
    await bar(page).getByRole("button", { name: "Actions" }).tap();
    await expectAccessible(page, "phone Actions");
    await bar(page).getByRole("button", { name: "Actions" }).tap();

    await page.getByRole("button", { name: "Add Cards", exact: true }).tap();
    await expect(
      page.getByRole("dialog", { name: `Add cards to 0 Phone ${s}` })
    ).toBeVisible();
    await expectAccessible(page, "phone Add cards");
  });

  test("targets are at least 44 px on a phone", async ({ page }) => {
    promoteCatalog({ "card-1": "Touch Abra" });
    await signIn(page);
    const s = randomUUID().slice(0, 8);
    const leaf = await createLocation(page, `0 Touch ${s}`, null);
    await addCopies(page, leaf, await editionOf("card-1"), 3);
    await page.reload();
    const drawer = page.getByRole("dialog", { name: "Locations", exact: true });
    await page.getByRole("button", { name: "Open locations" }).tap();
    await drawer
      .getByRole("navigation", { name: "Locations" })
      .getByRole("link", { name: `0 Touch ${s}`, exact: true })
      .tap();
    await expect(tiles(page)).toHaveCount(3);

    expect(await smallTargets(page, 44), "heading row").toEqual([]);

    await page.getByRole("button", { name: "Select", exact: true }).tap();
    await tiles(page).nth(0).tap();
    await expect(bar(page)).toContainText("1 copy selected");
    expect(await smallTargets(page, 44), "Select mode").toEqual([]);
    await bar(page).getByRole("button", { name: "Actions" }).tap();
    expect(await smallTargets(page, 44), "Actions open").toEqual([]);
    await bar(page).getByRole("button", { name: "Clear Selection" }).tap();

    await page.getByRole("button", { name: "Open locations" }).tap();
    await expect(drawer).toBeVisible();
    expect(await smallTargets(page, 44), "Locations drawer").toEqual([]);
    await page.keyboard.press("Escape");

    await page.getByRole("button", { name: /^Filters & Display/ }).tap();
    await expect(
      page.getByRole("dialog", { name: "Filters & Display" })
    ).toBeVisible();
    expect(await smallTargets(page, 44), "Filters & Display").toEqual([]);
    await page.keyboard.press("Escape");

    // Add cards (#175): a tile's quick buttons are 36 px with a 44 px tap area, which the shared page check measures.
    await page.getByRole("button", { name: "Add Cards", exact: true }).tap();
    const add = page.getByRole("dialog", { name: `Add cards to 0 Touch ${s}` });
    await add
      .getByRole("searchbox", { name: "Search the Catalog" })
      .fill("Touch");
    await add
      .getByRole("region", { name: "Catalog results" })
      .getByRole("button", {
        name: "One more Touch Abra fixture 1 Normal",
        exact: true,
      })
      .tap();
    await expect(
      add.getByRole("region", { name: "Add to a Location" })
    ).toContainText("1× Touch Abra");
    await expectPageChecks(page, "phone Add cards");
  });

  test("transitions last 150 ms or less and stop under reduced motion", async ({
    page,
  }) => {
    await signIn(page);
    await page.getByRole("button", { name: "Open locations" }).tap();
    await expect(
      page.getByRole("dialog", { name: "Locations", exact: true })
    ).toBeVisible();
    expect(await longestMotion(page)).toBeLessThanOrEqual(0.15);
    await page.keyboard.press("Escape");

    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.getByRole("button", { name: "Open locations" }).tap();
    await expect(
      page.getByRole("dialog", { name: "Locations", exact: true })
    ).toBeVisible();
    expect(await longestMotion(page)).toBe(0);
    await page.keyboard.press("Escape");

    await page.getByRole("button", { name: /^Filters & Display/ }).tap();
    await expect(
      page.getByRole("dialog", { name: "Filters & Display" })
    ).toBeVisible();
    expect(await longestMotion(page)).toBe(0);
  });
});

test("theme colours meet AA text contrast and 3:1 for outlines", async ({
  page,
}) => {
  await page.goto(`${ORIGIN}/collection`);
  const roles = [
    "bg",
    "surface",
    "surface-raised",
    "surface-selected",
    "text",
    "text-muted",
    "text-subtle",
    "accent",
    "accent-strong",
    "warning",
    "danger",
    "on-accent",
    "accent-fill",
    "danger-fill",
    "control-outline",
    "accent-border",
    "accent-outline",
    "danger-border",
    "focus",
  ];
  const colours = await page.evaluate(
    (roles) =>
      Object.fromEntries(
        roles.map((role) => [
          role,
          getComputedStyle(document.documentElement)
            .getPropertyValue(`--color-${role}`)
            .trim(),
        ])
      ),
    roles
  );
  for (const [role, value] of Object.entries(colours))
    expect(value, `--color-${role}`).toMatch(/^#[0-9a-f]{6}$/i);
  const luminance = (hex: string) => {
    const [r, g, b] = [1, 3, 5].map((i) => {
      const channel = parseInt(hex.slice(i, i + 2), 16) / 255;
      return channel <= 0.03928
        ? channel / 12.92
        : ((channel + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const ratio = (a: string, b: string) => {
    const [high, low] = [luminance(colours[a]), luminance(colours[b])].sort(
      (x, y) => y - x
    );
    return (high + 0.05) / (low + 0.05);
  };
  const surfaces = ["bg", "surface", "surface-raised", "surface-selected"];
  const failures: string[] = [];
  const check = (foreground: string, background: string, minimum: number) => {
    const value = ratio(foreground, background);
    if (value < minimum)
      failures.push(
        `${foreground} on ${background}: ${value.toFixed(2)} < ${minimum}`
      );
  };
  for (const text of [
    "text",
    "text-muted",
    "text-subtle",
    "accent",
    "accent-strong",
    "warning",
    "danger",
  ])
    for (const surface of surfaces) check(text, surface, 4.5);
  check("text", "accent-fill", 4.5);
  check("text", "danger-fill", 4.5);
  check("on-accent", "accent", 4.5);
  check("on-accent", "accent-strong", 4.5);
  for (const outline of [
    "control-outline",
    "accent-border",
    "accent-outline",
    "danger-border",
    "focus",
  ])
    for (const surface of surfaces) check(outline, surface, 3);
  expect(failures).toEqual([]);
});

// Six tabs with two-digit Loans and Trades badges still fit the desktop header at its narrowest width (Trading #269
// added Trades, #273 its badge).
collectorTest(
  "the header with two-digit Loans and Trades badges fits at 761 px",
  async ({ page, collectors }) => {
    collectorTest.slow();
    const ids = seedCatalog();
    const lender = await collectors.signIn({
      contextOptions: { viewport: { width: 761, height: 800 } },
    });
    await nameCollector(lender.page, "Misty W");
    await hold(lender.page, await unsorted(lender.page), ids["PAL 185"], 12);
    await signInAsOwner(page, "/loans");
    await nameCollector(page, "Ash K");
    await befriend(page, lender.page);
    const lenderId = await accountId(lender.page);
    for (let i = 0; i < 12; i++)
      await loansApi(page, "POST", "/api/loans", {
        lender_id: lenderId,
        lines: [{ edition_id: ids["PAL 185"], quantity: "1" }],
        deck_id: null,
        idempotency_key: randomUUID(),
      });
    // Twelve Trade Proposals that ask for Misty's For trade copy: asking reserves nothing, so each fits.
    const shelf = (
      await loansApi(lender.page, "POST", "/api/location-tree", {
        name: "Trade Shelf",
        parent_id: null,
        parent_version: null,
        idempotency_key: randomUUID(),
      })
    ).location as { id: string; version: number };
    await loansApi(
      lender.page,
      "PUT",
      `/api/location-tree/${shelf.id}/for-trade`,
      {
        for_trade: true,
        version: shelf.version,
        idempotency_key: randomUUID(),
      }
    );
    await hold(lender.page, shelf.id, ids["PAL 185"], 1);
    for (let i = 0; i < 12; i++)
      await loansApi(page, "POST", "/api/trades", {
        recipient_id: lenderId,
        you_give: [],
        you_get: [{ edition_id: ids["PAL 185"], quantity: "1" }],
        idempotency_key: randomUUID(),
      });

    await lender.page.goto(`${LOANS_ORIGIN}/collection`);
    const tab = lender.page
      .getByRole("navigation", { name: "Main views" })
      .getByRole("link", { name: /^Loans/ });
    await expect(tab).toHaveAccessibleName(
      "Loans, 12 need you: 12 waiting on you, 0 with new messages"
    );
    await expect(
      lender.page
        .getByRole("navigation", { name: "Main views" })
        .getByRole("link", { name: /^Trades/ })
    ).toHaveAccessibleName(
      "Trades, 12 need you: 12 waiting on you, 0 with new messages"
    );
    const measure = () =>
      lender.page.evaluate(() => {
        const header = document.querySelector("header")!;
        const avatar = document
          .querySelector('header button[aria-label="Account"]')!
          .getBoundingClientRect();
        return {
          scrollWidth: header.scrollWidth,
          clientWidth: header.clientWidth,
          avatarLeft: avatar.left,
          avatarRight: avatar.right,
          contentRight:
            header.getBoundingClientRect().right -
            parseFloat(getComputedStyle(header).paddingRight),
          innerWidth: window.innerWidth,
        };
      });
    await expect
      .poll(async () => {
        const m = await measure();
        return m.scrollWidth <= m.clientWidth && m.avatarRight <= m.innerWidth;
      })
      .toBe(true);
    const widths = await measure();
    console.log(
      `761px header with Loans 12 and Trades 12: ${JSON.stringify(widths)}`
    );
    const banner = lender.page.getByRole("banner");
    expect(await banner.evaluate((h) => h.scrollWidth <= h.clientWidth)).toBe(
      true
    );
    const avatar = await lender.page
      .getByRole("button", { name: "Account", exact: true })
      .boundingBox();
    expect(avatar!.x).toBeGreaterThanOrEqual(0);
    expect(avatar!.x + avatar!.width).toBeLessThanOrEqual(widths.innerWidth);

    // Where Riftbound is on, the header also holds the game switch (#943).
    await lender.page.route("**/auth/riftbound", (route) =>
      route.fulfill({ status: 204 })
    );
    await lender.page.reload();
    await expect(
      banner.getByRole("button", { name: "Game: Pokémon", exact: true })
    ).toBeVisible();
    await expect(tab).toHaveAccessibleName(/^Loans, 12 need you/);
    const withSwitch = await measure();
    console.log(
      `761px header with the game switch too: ${JSON.stringify(withSwitch)}`
    );
    expect(withSwitch.scrollWidth).toBeLessThanOrEqual(withSwitch.clientWidth);
    expect(withSwitch.avatarRight).toBeLessThanOrEqual(withSwitch.innerWidth);
    // Running into the header's own padding is the first sign of a tight fit: a wider system font would overflow it.
    expect(withSwitch.avatarRight).toBeLessThanOrEqual(
      withSwitch.contentRight + 0.5
    );
  }
);

for (const viewport of [
  { width: 1280, height: 800 },
  { width: 375, height: 812 },
]) {
  test(`removal leaves no broken skip link at ${viewport.width}`, async ({
    page,
  }) => {
    await page.setViewportSize(viewport);
    promoteCatalog({ "card-1": "Removal Abra" });
    await signIn(page);
    const leaf = await createLocation(page, `Removal ${randomUUID()}`, null);
    await addCopies(page, leaf, await editionOf("card-1"), 1);
    await page.reload();
    await expect(tiles(page)).toHaveCount(1);
    if (viewport.width === 375)
      await page.getByRole("button", { name: "Select", exact: true }).click();
    await tiles(page).first().click();
    await bar(page)
      .getByRole("button", { name: "Actions", exact: true })
      .click();
    await bar(page)
      .getByRole("button", { name: "Remove…", exact: true })
      .click();
    await page
      .getByRole("dialog")
      .getByRole("button", { name: "Remove 1 Copy", exact: true })
      .click();
    await expect(bar(page)).toHaveCount(0);
    await expect(
      toast(page).filter({ hasText: "Removed 1 copy" })
    ).toBeVisible();
    expect(
      (await new AxeBuilder({ page }).withRules(["skip-link"]).analyze())
        .violations
    ).toEqual([]);
  });
}
