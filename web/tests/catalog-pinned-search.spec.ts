// Ticket #773: the Catalog's search box and filter row (and, in Add mode, the add bar) stay pinned while the collector
// scrolls the gallery, in Pokémon's Catalog, Collection's Add cards dialog and Riftbound's Catalog, at desktop and
// phone width; the pinned controls don't overlap, and a tile that gets focus back is not left under them.
import { expect, type Locator, type Page } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { Pool } from "pg";
import { signInAsOwner } from "./support/sign-in";
import { startAsNewOwner } from "./support/owner";
import { test, artUpstream } from "./support/art-upstream";

const ORIGIN = process.env.TEST_ORIGIN || "http://localhost:5173";
const RIFTBOUND = `${ORIGIN}/src/games/riftbound/local/index.html`;
const WIDTHS = [
  { name: "desktop", width: 1280, height: 800 },
  { name: "phone", width: 375, height: 812 },
];

/** 70 Printings with one Edition each (api/tests/test_catalog_browse.py seed_gallery): more than the first page of 60. */
function seedGallery() {
  execFileSync(
    ".venv/bin/python",
    ["-c", "from test_catalog_browse import seed_gallery\nseed_gallery()"],
    { env: { ...process.env, PYTHONPATH: "api:api/tests" } }
  );
}

async function signIn(page: Page, path: string) {
  (await artUpstream()).reset();
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  try {
    await startAsNewOwner(pool);
    await pool.query("DELETE FROM auth_send_event");
  } finally {
    await pool.end();
  }
  await signInAsOwner(page, path);
}

const results = (scope: Page | Locator) =>
  scope.getByRole("region", { name: "Catalog results" });
const filters = (scope: Page | Locator) =>
  scope.getByRole("group", { name: "Filters" });
const addBar = (scope: Page | Locator) =>
  scope.getByRole("region", { name: "Add to a Location" });
const mode = (page: Page, name: string) =>
  page
    .getByRole("radiogroup", { name: "Catalog mode" })
    .getByRole("radio", { name });

/** The element's place in the box that scrolls it (the window, or a dialog's body): where its bottom edge sits in the
 * scrolled content, and how far that box is scrolled now. */
const placeIn = (element: Locator) =>
  element.evaluate((el) => {
    let box = el.parentElement;
    while (box && !/auto|scroll/.test(getComputedStyle(box).overflowY))
      box = box.parentElement;
    const scroller = box ?? document.scrollingElement!;
    const origin = box ? box.getBoundingClientRect().top : 0;
    return {
      bottom: el.getBoundingClientRect().bottom - origin + scroller.scrollTop,
      scrolled: scroller.scrollTop,
    };
  });

/** Nothing is drawn over the element: the points just inside its top and bottom edges hit it, not a tile under it. */
async function expectUncovered(element: Locator) {
  await expect(element).toBeInViewport({ ratio: 1 });
  const hits = await element.evaluate((el) => {
    const box = el.getBoundingClientRect();
    const x = box.left + box.width / 2;
    return [box.top + 1, box.bottom - 1].map((y) => {
      const at = document.elementFromPoint(x, y);
      return !!at && (at === el || el.contains(at));
    });
  });
  expect(hits).toEqual([true, true]);
}

/** The pinned controls, in order, uncovered and stacked without overlap. */
async function expectPinned(controls: Locator[]) {
  let above = -Infinity;
  for (const control of controls) {
    await expectUncovered(control);
    const box = (await control.boundingBox())!;
    expect(box.y).toBeGreaterThanOrEqual(above);
    above = box.y + box.height;
  }
}

/** Scrolls the gallery well past where the search box sat, so without pinning it would have left the view. */
async function scrollPast(search: Locator, last: Locator) {
  const { bottom } = await placeIn(search);
  await last.scrollIntoViewIfNeeded();
  await expect
    .poll(async () => (await placeIn(search)).scrolled)
    .toBeGreaterThan(bottom);
}

for (const size of WIDTHS) {
  test.describe(`at ${size.name} width`, () => {
    test.use({ viewport: { width: size.width, height: size.height } });

    test("Pokémon's Catalog keeps search, filters and the add bar pinned, and a returned tile clears them (#773)", async ({
      page,
    }) => {
      seedGallery();
      await signIn(page, "/catalog");
      const search = page.getByRole("searchbox", {
        name: "Search the catalog",
      });
      const tiles = results(page).getByRole("listitem");
      await expect(tiles).toHaveCount(60);

      // Browse: scrolled to the end of the gallery (the next page loads), search and filters are still in view.
      await scrollPast(search, tiles.last());
      await expect(tiles).toHaveCount(70);
      await expect(tiles.first()).not.toBeInViewport();
      await expectPinned([search, filters(page)]);

      // A tile in the row hidden under the pinned controls: open the card below it, step back to it and close the
      // card. Focus returns to that tile, scrolled out from under the controls.
      const tops = await tiles.evaluateAll((items) =>
        items.map((item) => item.getBoundingClientRect().top)
      );
      const columns = tops.filter((top) => top === tops[0]).length;
      const row = columns * 4;
      const pinnedBottom = (await filters(page).boundingBox())!;
      await tiles.nth(row).evaluate(
        (el, below) => {
          window.scrollBy(0, el.getBoundingClientRect().top - below);
        },
        pinnedBottom.y + pinnedBottom.height + 24
      );
      await expect(tiles.nth(row)).toBeInViewport({ ratio: 1 });
      const hidden = tiles.nth(row - 1);
      await expect(hidden).not.toBeInViewport({ ratio: 1 });
      await tiles.nth(row).getByRole("button").first().click();
      const card = page.getByRole("dialog").last();
      await expect(card).toBeVisible();
      await page.keyboard.press("ArrowLeft");
      await page.keyboard.press("Escape");
      await expect(card).toBeHidden();
      await expect(hidden.getByRole("button").first()).toBeFocused();
      await expectUncovered(hidden);

      // The pinned search still works from down here.
      await search.fill("Bulbasaur");
      await expect(tiles).toHaveCount(1);

      // Add mode: the bar joins the pinned controls, above search and filters, none overlapping.
      await search.fill("");
      await mode(page, "Add to a Location").click();
      await expect(tiles).toHaveCount(60);
      await page.evaluate(() => window.scrollTo(0, 0));
      await scrollPast(search, tiles.last());
      await expectPinned([addBar(page), search, filters(page)]);
    });
  });
}

test("Collection's Add cards pins its add bar, search and filters to the top of the dialog (#773)", async ({
  page,
}) => {
  seedGallery();
  await signIn(page, "/collection");
  await page.getByRole("button", { name: "Add cards", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Add cards", exact: true });
  const tiles = results(dialog).getByRole("listitem");
  await expect(tiles).toHaveCount(60);
  const search = dialog.getByRole("searchbox", { name: "Search the catalog" });
  await scrollPast(search, tiles.last());
  await expect(tiles).toHaveCount(70);
  await expectPinned([addBar(dialog), search, filters(dialog)]);
});

for (const size of WIDTHS) {
  test(`Riftbound's Catalog keeps search, filters and the add bar pinned at ${size.name} width (#773)`, async ({
    page,
  }) => {
    // A short window, so one page of eight tiles scrolls at desktop width too.
    await page.setViewportSize({ width: size.width, height: 560 });
    await page.goto(RIFTBOUND);
    await expect(
      page.getByRole("heading", { name: "Catalog", exact: true })
    ).toBeVisible();
    const search = page.getByRole("searchbox", { name: "Search cards" });
    const tiles = results(page).getByRole("listitem");
    await expect(tiles).toHaveCount(8);
    await scrollPast(search, tiles.last());
    await expectPinned([search, filters(page)]);
    // Under Riftbound's header, which stays at every width.
    const header = (await page.getByRole("banner").boundingBox())!;
    expect((await search.boundingBox())!.y).toBeGreaterThanOrEqual(
      header.y + header.height
    );

    await search.fill("001");
    await expect(tiles).toHaveCount(2);
    await search.fill("");
    await expect(tiles).toHaveCount(8);

    await mode(page, "Add to a Location").click();
    await expect(addBar(page)).toBeVisible();
    await page.evaluate(() => window.scrollTo(0, 0));
    await scrollPast(search, tiles.last());
    await expectPinned([addBar(page), search, filters(page)]);
  });
}
