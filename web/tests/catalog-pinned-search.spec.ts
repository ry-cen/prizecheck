// Ticket #773: the Catalog's search box and Filters button (and, once a card is queued, the add bar) stay pinned while the collector
// scrolls the gallery, in Pokémon's Catalog, Collection's Add cards dialog and Riftbound's Catalog, at desktop and
// phone width; the pinned controls don't overlap, and a tile that gets focus back is not left under them. They sit under
// the app header, whose menus open over them. A phone pins them too, with the bar kept to one row (#775), and a screen
// 480 px tall or less at any width (a phone on its side, a short desktop window) pins nothing, so the tiles keep the room.
// The bar coming or going leaves the tiles where they were on screen (#775), so a second tap on the same + lands on it.
import { expect, type Locator, type Page } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { Pool } from "pg";
import {
  filterChoice,
  filtersButton,
  openFilters,
} from "./support/catalog-filters";
import { signInAsOwner } from "./support/sign-in";
import { startAsNewOwner } from "./support/owner";
import { openQueue } from "./support/add-bar";
import { expectFlushPinned, gapAbovePinned } from "./support/pinned";
import { test, artUpstream } from "./support/art-upstream";
import { scrollToEnd } from "./support/riftbound-gallery";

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
const addBar = (scope: Page | Locator) =>
  scope.getByRole("region", { name: "Add to a Location" });
/** Loads all of Riftbound's fixture Catalog, so its tiles stay put, and goes back to the top. */
async function allTiles(page: Page, tiles: Locator) {
  await scrollToEnd(page, tiles, 14);
  await page.evaluate(() => window.scrollTo(0, 0));
}
/** Queues one copy of the first tile, which brings up the add bar. */
const queueFirst = (tiles: Locator) =>
  tiles
    .first()
    .getByRole("button", { name: /^One more / })
    .click();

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

/** Neither pinned nor left in view: scrolled away with the page. */
const expectScrolledAway = (element: Locator) =>
  expect(element).not.toBeInViewport();

/** Scrolls the gallery well past where the search box sat, so without pinning it would have left the view. */
async function scrollPast(search: Locator, last: Locator) {
  const { bottom } = await placeIn(search);
  await last.scrollIntoViewIfNeeded();
  await expect
    .poll(async () => (await placeIn(search)).scrolled)
    .toBeGreaterThan(bottom);
}

/** The open Filters panel while the gallery is scrolled: tiles still show below it, and its last row (Set) can be
 * reached, scrolling inside the panel, and gives focus back after its picker closes. Leaves the panel closed. */
async function expectOpenPanelLeavesTiles(page: Page) {
  await openFilters(page);
  // A strip of the gallery worth seeing, under everything pinned.
  const strip = 48;
  expect(await tileRoom(page)).toBeGreaterThan(strip);
  const set = filterChoice(page, "Set", "Any Set");
  await set.scrollIntoViewIfNeeded();
  await expectUncovered(set);
  await set.click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toBeHidden();
  await expect(set).toBeFocused();
  expect(await tileRoom(page)).toBeGreaterThan(strip);
  await filtersButton(page).click();
  await expect(filtersButton(page)).toHaveAttribute("aria-expanded", "false");
}

/** A tile in the row hidden under the lowest pinned control: open the card below it, step back to it and close the
 * card. Focus returns to that tile, scrolled out from under the controls. Returns that tile. */
async function expectReturnedTileClears(
  page: Page,
  tiles: Locator,
  lowest: Locator
) {
  const tops = await tiles.evaluateAll((items) =>
    items.map((item) => item.getBoundingClientRect().top)
  );
  const columns = tops.filter((top) => top === tops[0]).length;
  const row = columns * 4;
  const pinned = (await lowest.boundingBox())!;
  await tiles.nth(row).evaluate(
    (el, below) => {
      window.scrollBy(0, el.getBoundingClientRect().top - below);
    },
    pinned.y + pinned.height + 24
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
  return hidden;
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
        name: "Search the Catalog",
      });
      const tiles = results(page).getByRole("listitem");
      await expect(tiles).toHaveCount(60);

      // Nothing queued: scrolled to the end of the gallery (the next page loads), search and filters are still in view.
      await scrollPast(search, tiles.last());
      await expect(tiles).toHaveCount(70);
      await expect(tiles.first()).not.toBeInViewport();
      // The Filters button sits beside the search, pinned with it.
      await expectPinned([search]);
      await expectUncovered(filtersButton(page));

      if (size.name === "desktop") {
        // Under the app header, and the Account menu opens over the pinned controls: every item is drawn on top and
        // takes the click.
        const header = (await page.getByRole("banner").boundingBox())!;
        expect((await search.boundingBox())!.y).toBeGreaterThanOrEqual(
          header.y + header.height
        );
        await page.getByRole("button", { name: "Account" }).click();
        const items = page.getByRole("menu").getByRole("menuitem");
        const first = (await items.first().boundingBox())!;
        const pinned = (await search.boundingBox())!;
        expect(first.y).toBeLessThan(pinned.y + pinned.height);
        for (const item of await items.all()) {
          await expectUncovered(item);
          await item.click({ trial: true });
        }
        await page.keyboard.press("Escape");
        await expect(page.getByRole("menu")).toBeHidden();
      }

      await expectReturnedTileClears(page, tiles, search);
      await scrollPast(search, tiles.last());
      await expectOpenPanelLeavesTiles(page);

      // The pinned search still works from down here.
      await search.fill("Bulbasaur");
      await expect(tiles).toHaveCount(1);

      // A queued card brings up the bar, which joins the pinned controls above search and filters, none overlapping,
      // and a returned tile clears them.
      await search.fill("");
      await expect(tiles).toHaveCount(60);
      await expect(addBar(page)).toHaveCount(0);
      await queueFirst(tiles);
      await expect(addBar(page)).toBeVisible();
      await page.evaluate(() => window.scrollTo(0, 0));
      await scrollPast(search, tiles.last());
      await expectPinned([addBar(page), search]);
      await expectReturnedTileClears(page, tiles, search);
      await scrollPast(search, tiles.last());
      await expectOpenPanelLeavesTiles(page);
    });
  });
}

for (const size of WIDTHS) {
  test(`Collection's Add cards pins its add bar, search and filters to the top of the dialog at ${size.name} width (#773)`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: size.width, height: size.height });
    seedGallery();
    await signIn(page, "/collection");
    await page.getByRole("button", { name: "Add Cards", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Add Cards", exact: true });
    const tiles = results(dialog).getByRole("listitem");
    await expect(tiles).toHaveCount(60);
    const search = dialog.getByRole("searchbox", {
      name: "Search the Catalog",
    });
    // Before scrolling, the pinned box starts at the dialog body's 16 px padding.
    expect(await gapAbovePinned(search)).toBeCloseTo(16, 0);
    await scrollPast(search, tiles.last());
    await expect(tiles).toHaveCount(70);
    await expectPinned([addBar(dialog), search]);
    await expectUncovered(filtersButton(dialog));
    // Flush with the top of the dialog's body, so no scrolled tile shows above them (#890).
    await expectFlushPinned(search);

    // The same fold as the Catalog (#895): the panel opens in the pinned controls, and a filter shows as a chip.
    await openFilters(dialog);
    await filterChoice(dialog, "Card Type", "Item").click();
    await expect(tiles).not.toHaveCount(70);
    await filtersButton(dialog).click();
    await expect(filtersButton(dialog)).toHaveAccessibleName(
      "Filters, 1 active"
    );
    await dialog
      .getByRole("button", { name: "Remove filter: Item", exact: true })
      .click();
    await expect(filtersButton(dialog)).toBeFocused();
  });
}

for (const size of WIDTHS) {
  test(`Riftbound's Catalog keeps search, filters and the add bar pinned at ${size.name} width (#773)`, async ({
    page,
  }) => {
    // A short window, so its fourteen tiles scroll at desktop width too.
    await page.setViewportSize({ width: size.width, height: 560 });
    await page.goto(RIFTBOUND);
    await expect(
      page.getByRole("heading", { name: "Catalog", exact: true })
    ).toBeVisible();
    const search = page.getByRole("searchbox", { name: "Search cards" });
    const tiles = results(page).getByRole("listitem");
    await allTiles(page, tiles);
    await scrollPast(search, tiles.last());
    await expectPinned([search]);
    await expectUncovered(filtersButton(page));
    // Under Riftbound's header, which stays at every width.
    const header = (await page.getByRole("banner").boundingBox())!;
    expect((await search.boundingBox())!.y).toBeGreaterThanOrEqual(
      header.y + header.height
    );

    await search.fill("001");
    await expect(tiles).toHaveCount(2);
    await search.fill("");
    await allTiles(page, tiles);

    await expect(addBar(page)).toHaveCount(0);
    await queueFirst(tiles);
    await expect(addBar(page)).toBeVisible();
    await page.evaluate(() => window.scrollTo(0, 0));
    await scrollPast(search, tiles.last());
    await expectPinned([addBar(page), search]);
    await expectUncovered(filtersButton(page));
    // The open panel is checked at a real phone's height: with the bar up, a 560 px window has only about 19 px of
    // gallery between the panel and the tab bar, which is accepted.
    if (size.name === "phone") {
      await page.setViewportSize({ width: size.width, height: 667 });
      await page.evaluate(() => window.scrollTo(0, 0));
      await scrollPast(search, tiles.last());
    }
    await expectOpenPanelLeavesTiles(page);
  });
}

// A short screen pins none of the controls at any width: a small phone on its side, and a wider one (an iPhone 15)
// that is past the phone breakpoint.
for (const size of [
  { width: 667, height: 375 },
  { width: 852, height: 393 },
]) {
  test(`Riftbound's Catalog pins nothing on a ${size.width}x${size.height} screen, so every tile stays in reach (#773)`, async ({
    page,
  }) => {
    await page.setViewportSize(size);
    await page.goto(RIFTBOUND);
    const search = page.getByRole("searchbox", { name: "Search cards" });
    const tiles = results(page).getByRole("listitem");
    await allTiles(page, tiles);
    await scrollPast(search, tiles.last());
    await expectScrolledAway(search);
    await expectScrolledAway(filtersButton(page));

    // Every tile queued: the bar scrolls away with the controls, and each tile's + takes its click.
    await page.evaluate(() => window.scrollTo(0, 0));
    for (const tile of await tiles.all())
      await tile.getByRole("button", { name: /^One more / }).click();
    await page.evaluate(() =>
      window.scrollTo(0, document.scrollingElement!.scrollHeight)
    );
    await expectScrolledAway(addBar(page));
    await expectScrolledAway(search);
    const more = tiles.last().getByRole("button", { name: /^One more / });
    await expectUncovered(more);
    await more.click();
  });
}

test("A returned tile sits just under the app header once a short window stops pinning the controls (#773)", async ({
  page,
}) => {
  // Tall enough to pin search and filters, then a short window: no room is kept for controls that no longer pin.
  await page.setViewportSize({ width: 852, height: 800 });
  seedGallery();
  await signIn(page, "/catalog");
  const search = page.getByRole("searchbox", { name: "Search the Catalog" });
  const tiles = results(page).getByRole("listitem");
  await expect(tiles).toHaveCount(60);
  await scrollPast(search, tiles.last());
  await expectPinned([search]);
  await expectUncovered(filtersButton(page));
  const pinned = (await search.boundingBox())!;
  await page.setViewportSize({ width: 852, height: 393 });
  await page.evaluate(() => window.scrollTo(0, 0));
  await scrollPast(search, tiles.last());
  await expectScrolledAway(filtersButton(page));

  const header = page.getByRole("banner");
  const hidden = await expectReturnedTileClears(page, tiles, header);
  // Just under the header (its focus ring's width away), well short of where the pinned controls ended.
  const below = (await header.boundingBox())!;
  const top = (await hidden.boundingBox())!.y;
  expect(top - (below.y + below.height)).toBeLessThan(24);
  expect(top).toBeLessThan(pinned.y + pinned.height);
});

/** Where the tile and its quick-add control sit on screen, once the page has drawn the frame after a change. The +
 * becomes a −/N/+ stepper when queued, so its x moves within the tile; what must hold is how far down the screen. */
async function screenPlace(tile: Locator, control: Locator) {
  await tile
    .page()
    .evaluate(
      () =>
        new Promise((done) =>
          requestAnimationFrame(() => requestAnimationFrame(done))
        )
    );
  const box = (await control.boundingBox())!;
  return {
    tile: (await tile.boundingBox())!.y,
    control: { x: box.x, y: box.y },
  };
}

type Place = Awaited<ReturnType<typeof screenPlace>>;

/** Taps the tile's + to bring up the bar, its − to take it away, then + and the bar's Clear: the tile and the tapped
 * control stay at the same height on screen each time (within a pixel). Returns the places, for the report. */
async function expectTileHeld(page: Page, tile: Locator) {
  const more = tile.getByRole("button", { name: /^One more / });
  const fewer = tile.getByRole("button", { name: /^One fewer / });
  const places: Record<string, Place> = {};
  // Fully in view, so the click itself does not scroll the page first.
  await expect(more).toBeInViewport({ ratio: 1 });
  const held = async (control: Locator, step: string) => {
    const before = places[`${step} before`];
    const after = (places[`${step} after`] = await screenPlace(tile, control));
    expect(Math.abs(after.tile - before.tile)).toBeLessThanOrEqual(1);
    expect(Math.abs(after.control.y - before.control.y)).toBeLessThanOrEqual(1);
  };
  places["+ before"] = await screenPlace(tile, more);
  await more.click();
  await expect(addBar(page)).toBeVisible();
  await held(more, "+");
  places["− before"] = await screenPlace(tile, fewer);
  await fewer.click();
  await expect(addBar(page)).toHaveCount(0);
  await held(more, "−");
  await more.click();
  await expect(addBar(page)).toBeVisible();
  await openQueue(addBar(page));
  places["Clear before"] = await screenPlace(tile, more);
  await addBar(page).getByRole("button", { name: "Clear" }).click();
  await expect(addBar(page)).toHaveCount(0);
  await held(more, "Clear");
  return places;
}

/** Scrolls the page so the tile's middle is at the middle of the window, which must take some scrolling. */
async function toMiddle(tile: Locator) {
  await tile.evaluate((el) => {
    const box = el.getBoundingClientRect();
    window.scrollBy(0, box.top + box.height / 2 - window.innerHeight / 2);
  });
  expect(await tile.page().evaluate(() => window.scrollY)).toBeGreaterThan(0);
}

for (const size of WIDTHS) {
  test(`the add bar coming and going leaves the tapped tile in place in both Catalogs at ${size.name} width (#775)`, async ({
    page,
  }) => {
    await page.setViewportSize(size);
    seedGallery();
    await signIn(page, "/catalog");
    const tiles = results(page).getByRole("listitem");
    await expect(tiles).toHaveCount(60);
    const report: Record<string, unknown> = {};

    // At the top of the page, the first tile's +.
    await page.evaluate(() => window.scrollTo(0, 0));
    report["Pokémon top"] = await expectTileHeld(page, tiles.first());

    // Scrolled into the gallery, a tile in the middle of the screen.
    await toMiddle(tiles.nth(20));
    report["Pokémon scrolled"] = await expectTileHeld(page, tiles.nth(20));

    await page.goto(RIFTBOUND);
    const riftbound = results(page).getByRole("listitem");
    await allTiles(page, riftbound);
    report["Riftbound top"] = await expectTileHeld(page, riftbound.first());
    // A short window, so Riftbound's fourteen tiles scroll at either width.
    await page.setViewportSize({ width: size.width, height: 560 });
    await toMiddle(riftbound.nth(7));
    report["Riftbound scrolled"] = await expectTileHeld(page, riftbound.nth(7));
    test.info().annotations.push({
      type: "tile places",
      description: JSON.stringify(report),
    });
  });
}

/** The height on screen where tiles show while the gallery is scrolled: from the first point down the middle that is in
 * the results (not under a pinned control) to the top of the tab bar, or to the bottom of the dialog or the window. */
async function tileRoom(scope: Page | Locator) {
  return results(scope).evaluate((region) => {
    const x = innerWidth / 2;
    const dialog = region.closest("dialog");
    // The phone's tab bar: Pokémon's "Main views" or Riftbound's "Mobile navigation". The desktop header's nav is a
    // separate element (also "Main views" in Pokémon, and hidden on a phone), so take the one showing in the lower half.
    const tabbar = [
      ...document.querySelectorAll<HTMLElement>(
        'nav[aria-label="Main views"], nav[aria-label="Mobile navigation"]'
      ),
    ].find(
      (nav) =>
        nav.getClientRects().length > 0 &&
        nav.getBoundingClientRect().top > innerHeight / 2
    );
    const bottom = dialog
      ? dialog.getBoundingClientRect().bottom
      : tabbar
        ? tabbar.getBoundingClientRect().top
        : innerHeight;
    for (let y = 0; y < bottom; y++) {
      const at = document.elementFromPoint(x, y);
      if (at && region.contains(at)) return Math.round(bottom - y);
    }
    return 0;
  });
}

// The phone loop (#775): search, queue a card, scroll on and search again, without going back to the top. While the bar
// shows, the search box and filters stay pinned with it, and the bar keeps to one row (how many cards go where, and
// Add), so the tiles keep nearly the room they had before anything was queued. The queued cards, the Location and Clear
// open from that row. Collection's Add cards pins the same one-row bar, which shows there with nothing queued too.
for (const size of [
  { width: 375, height: 667 },
  { width: 390, height: 844 },
]) {
  test(`On a ${size.width}x${size.height} phone the search box stays pinned above a one-row add bar while the collector searches and queues (#775)`, async ({
    page,
  }) => {
    await page.setViewportSize(size);
    seedGallery();
    await signIn(page, "/catalog");
    const search = page.getByRole("searchbox", { name: "Search the Catalog" });
    const tiles = results(page).getByRole("listitem");
    await expect(tiles).toHaveCount(60);
    await scrollPast(search, tiles.nth(30));
    await expectPinned([search]);
    await expectUncovered(filtersButton(page));
    const browsing = await tileRoom(page);

    // Four cards queued, from down the gallery.
    for (const n of [30, 31, 32, 33])
      await tiles
        .nth(n)
        .getByRole("button", { name: /^One more / })
        .click();
    const bar = addBar(page);
    await expect(bar).toBeVisible();
    await scrollPast(search, tiles.nth(40));
    const queued = await tileRoom(page);
    const row = (await search.boundingBox())!.height;
    const room = `${size.width}x${size.height}: ${browsing} px browsing, ${queued} px with 4 queued, bar ${(await bar.boundingBox())!.height} px, a control row ${row} px`;
    console.log(`tile room ${room}`);
    test.info().annotations.push({ type: "tile room", description: room });
    await expectPinned([bar, search]);
    await expectUncovered(filtersButton(page));
    // At most about one row of controls goes: the bar's own row, its padding and the gap above the search box.
    expect(browsing - queued).toBeLessThanOrEqual(row + 32);
    await expect(
      bar.getByRole("button", { name: "4 cards to Unsorted" })
    ).toHaveAttribute("aria-expanded", "false");
    await expect(bar.getByRole("list", { name: "Cards to add" })).toBeHidden();

    // Search again from down here, queue the match, and clear the search.
    await search.fill("Bulbasaur");
    await expect(tiles).toHaveCount(1);
    await tiles
      .first()
      .getByRole("button", { name: /^One more / })
      .click();
    await search.fill("");
    await expect(tiles).toHaveCount(60);
    await scrollPast(search, tiles.nth(40));
    await expectPinned([bar, search]);
    await expectUncovered(filtersButton(page));

    // The queued cards, the Location and Clear open from the row.
    const summary = bar.getByRole("button", { name: "5 cards to Unsorted" });
    await summary.click();
    await expect(summary).toHaveAttribute("aria-expanded", "true");
    await expect(
      bar.getByRole("list", { name: "Cards to add" }).getByRole("listitem")
    ).toHaveCount(5);
    await expect(
      bar.getByRole("combobox", { name: "Location to add to" })
    ).toHaveValue(/.+/);
    await expect(
      bar.getByRole("button", { name: "Clear Queue" })
    ).toBeVisible();
    // They drop down over the controls and tiles, so no tile moves; Escape or a tap elsewhere closes them.
    await page.keyboard.press("Escape");
    await expect(summary).toHaveAttribute("aria-expanded", "false");
    await expect(summary).toBeFocused();
    await summary.click();
    await expect(bar.getByRole("list", { name: "Cards to add" })).toBeVisible();
    // A tap in the page's side gutter, clear of every control.
    await page.mouse.click(2, size.height - 100);
    await expect(bar.getByRole("list", { name: "Cards to add" })).toBeHidden();

    await bar.getByRole("button", { name: "Add 5 Cards" }).click();
    await expect(
      page.getByRole("region", { name: "Notifications" }).getByRole("paragraph")
    ).toHaveText("Added 5 cards to Unsorted.");

    // Collection's Add cards: the bar keeps one row before and after cards are queued, so the room stays the same.
    await page.goto(`${ORIGIN}/collection`);
    await page.getByRole("button", { name: "Add Cards", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Add Cards", exact: true });
    const inDialog = results(dialog).getByRole("listitem");
    const dialogSearch = dialog.getByRole("searchbox", {
      name: "Search the Catalog",
    });
    await expect(inDialog).toHaveCount(60);
    await scrollPast(dialogSearch, inDialog.nth(30));
    await expectPinned([addBar(dialog), dialogSearch]);
    await expectUncovered(filtersButton(dialog));
    const empty = await tileRoom(dialog);
    for (const n of [30, 31, 32, 33])
      await inDialog
        .nth(n)
        .getByRole("button", { name: /^One more / })
        .click();
    await expect(
      addBar(dialog).getByRole("button", { name: "Add 4 Cards" })
    ).toBeVisible();
    await scrollPast(dialogSearch, inDialog.nth(40));
    await expectPinned([addBar(dialog), dialogSearch]);
    await expectUncovered(filtersButton(dialog));
    const full = await tileRoom(dialog);
    const dialogRoom = `${size.width}x${size.height} Add cards: ${empty} px with nothing queued, ${full} px with 4 queued`;
    console.log(`tile room ${dialogRoom}`);
    test
      .info()
      .annotations.push({ type: "tile room", description: dialogRoom });
    expect(Math.abs(empty - full)).toBeLessThanOrEqual(2);
  });
}
