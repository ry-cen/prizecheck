// Riftbound's galleries load as the collector scrolls (#949): the Catalog, the Collection and a Deck's Library, with
// selections across everything loaded and Back to the same place. In the fixture app; its steps after the first can be
// held back or failed. Through the real API they are in riftbound-connected*.spec.ts.
import { expect, type Locator, type Page } from "@playwright/test";
import { test } from "./support/art-upstream";
import { openFilters, filterChoice } from "./support/catalog-filters";
import { expectPageChecks } from "./support/page-check";
import { laterSteps, scrollToEnd } from "./support/riftbound-gallery";

const origin = process.env.TEST_ORIGIN || "http://127.0.0.1:5173";
const entry = `${origin}/src/games/riftbound/local/index.html?scenario=long&collection=long`;
const COLLECTION = "#riftbound:section=collection";
const DECKS = "#riftbound:section=decks";
const LIBRARY = "#riftbound:section=decks&deck=deck-1&deckTab=library";

const catalog = (page: Page) =>
  page.getByRole("region", { name: "Catalog results" });
const collection = (page: Page) =>
  page.getByRole("region", { name: "Collection results" });
const library = (page: Page) => page.getByRole("tabpanel", { name: "Library" });
const cards = (gallery: Locator) => gallery.getByRole("listitem");
const tile = (gallery: Locator, index: number) =>
  cards(gallery).nth(index).getByRole("button").first();
const labels = (gallery: Locator) =>
  cards(gallery).evaluateAll((items) =>
    items.map((item) =>
      item.querySelector("button")!.getAttribute("aria-label")!
    )
  );
const bar = (page: Page) => page.locator('[aria-label="Selected copies"]');
const toast = (page: Page) =>
  page.getByRole("region", { name: "Notifications" });
/** The copies the owner holds, as "<Edition id> in <Location id>: <copies>", sorted. */
const held = (page: Page) =>
  page.evaluate(async () => {
    const { collectionFixtureStore } = await import(
      /* @vite-ignore */ "/src/games/riftbound/local/collectionFixtures.ts" as string
    );
    const { rows } = collectionFixtureStore("a", "long") as {
      rows: { edition: { id: string }; locationId: string; quantity: number }[];
    };
    return rows
      .map((r) => `${r.edition.id} in ${r.locationId}: ${r.quantity}`)
      .sort();
  });
/** Where a tile is on the screen, to compare before and after. */
const top = async (at: Locator) => (await at.boundingBox())!.y;
const inPlace = (at: Locator, before: number) =>
  expect
    .poll(async () => Math.abs((await top(at)) - before))
    .toBeLessThanOrEqual(2);
/** Puts a tile in the middle of the window. */
const center = (at: Locator) =>
  at.evaluate((element) => element.scrollIntoView({ block: "center" }));
/** Loads until the gallery has at least `count` tiles, then centers the one before that. */
async function reach(gallery: Locator, count: number) {
  await expect(async () => {
    await center(cards(gallery).last());
    await expect(cards(gallery).nth(count - 1)).toBeAttached({ timeout: 200 });
  }).toPass({ timeout: 25_000, intervals: [100] });
  const at = tile(gallery, count - 1);
  await center(at);
  return at;
}

for (const viewport of [
  { width: 1280, height: 860 },
  { width: 390, height: 844 },
]) {
  const phone = viewport.width < 640;
  const use = (control: Locator) => (phone ? control.tap() : control.click());
  const go = (page: Page, tab: "Catalog" | "Collection" | "Decks") =>
    use(
      page
        .getByRole("navigation", {
          name: phone ? "Mobile navigation" : "Main navigation",
        })
        .getByRole("button", { name: tab, exact: true })
    );

  test.describe(`at ${viewport.width} px`, () => {
    test.use({ viewport, hasTouch: phone });

    test("the Catalog loads to its end, and a search changed while a step is on its way lists only its own cards", async ({
      page,
    }) => {
      await page.goto(entry + COLLECTION);
      await expect(tile(collection(page), 0)).toBeVisible();
      await laterSteps.hold(page);
      await go(page, "Catalog");
      const results = catalog(page);
      await expect(cards(results)).toHaveCount(8);
      await expect(results).toContainText("Showing 8 of 120 cards");
      await expect(results.getByRole("list")).toHaveAttribute(
        "aria-busy",
        "true"
      );
      await expect(results).toContainText("Loading more cards…");
      await expect(page.getByRole("button", { name: /Page$/ })).toHaveCount(0);

      const search = page.getByRole("searchbox", { name: "Search cards" });
      await search.fill("Tide Caller 01");
      await expect(results).toContainText("Showing 8 of 10 cards");
      await laterSteps.release(page);
      await scrollToEnd(page, cards(results), 10);
      expect(await labels(results)).toEqual(
        Array.from(
          { length: 10 },
          (_, n) => `Tide Caller 01${n}, DS ${109 + n}, Standard`
        )
      );
      await expect(results.getByText("All 10 cards shown")).toBeVisible();

      // Another search starts at the top of its cards.
      await search.fill("Tide Caller 00");
      await expect(tile(results, 0)).toBeInViewport();
      await expect(results).toContainText("of 9 cards");
      await search.fill("");
      await scrollToEnd(page, cards(results), 120);
      const all = await labels(results);
      expect(new Set(all).size).toBe(120);
      expect(all.slice(-2)).toEqual([
        "Tide Caller 105, DS 204, Standard",
        "Tide Caller 106, DS 205, Standard",
      ]);
      await expect(results.getByText("All 120 cards shown")).toBeInViewport();
      await expect(results.getByRole("list")).toHaveAttribute(
        "aria-busy",
        "false"
      );
      await expectPageChecks(page, "the whole Catalog");
      // One step has no end to say.
      await search.fill("Quiet");
      await expect(
        results.getByText("Showing 1 of 1 card", { exact: true })
      ).toBeVisible();
      await expect(results.getByText(/^All/)).toHaveCount(0);
    });

    test("a step that fails keeps the cards shown, and Retry goes on from there", async ({
      page,
    }) => {
      await page.goto(entry + DECKS);
      await laterSteps.fail(page);
      await go(page, "Collection");
      const results = collection(page);
      const alert = results.getByRole("alert");
      await cards(results).last().scrollIntoViewIfNeeded();
      await expect(alert).toContainText("More cards couldn't be loaded.");
      const shown = await cards(results).count();
      expect(shown).toBeGreaterThanOrEqual(24);
      // Nothing is asked for again until Retry.
      await page.evaluate(() => window.scrollTo(0, 0));
      await alert.scrollIntoViewIfNeeded();
      // flake-exempt wait-for-timeout (quiet): a step asked for without Retry has no event to wait for
      await page.waitForTimeout(400);
      await expect(cards(results)).toHaveCount(shown);
      await expectPageChecks(page, "a failed step");
      await use(alert.getByRole("button", { name: "Retry" }));
      await expect(alert).toHaveCount(0);
      // The keyboard stays at the end of the gallery, not back at the top of the page.
      await expect
        .poll(() =>
          results.evaluate((region) => region.contains(document.activeElement))
        )
        .toBe(true);
      await scrollToEnd(page, cards(results), 356);
      await expect(results.getByText("All 356 copies shown")).toBeVisible();
    });

    test("a change made elsewhere between steps neither skips nor repeats a card, and says so", async ({
      page,
    }) => {
      await page.goto(entry + DECKS);
      await laterSteps.hold(page);
      await go(page, "Collection");
      const results = collection(page);
      await expect(cards(results)).toHaveCount(24);
      await cards(results).last().scrollIntoViewIfNeeded();
      await expect(results).toContainText("Loading more cards…");
      // Two Holdings already shown are gone, and one is new among them.
      await page.evaluate(async () => {
        const { collectionFixtureStore } = await import(
          /* @vite-ignore */ "/src/games/riftbound/local/collectionFixtures.ts" as string
        );
        const store = collectionFixtureStore("a", "long");
        const [first] = store.rows.splice(0, 2);
        store.rows.push({
          ...first,
          edition: { ...first.edition, id: "new", name: "Aster" },
          quantity: 2,
        });
        store.revision++;
      });
      await laterSteps.release(page);
      // The step on its way was read before the change; the next one finds it.
      await reach(results, 49);
      await expect(
        results.getByRole("status").filter({ hasText: /changed/ })
      ).toBeVisible();
      await expect(tile(results, 0)).toHaveAccessibleName(/^Aster/);
      await scrollToEnd(page, cards(results), 353);
      const count = new Map<string, number>();
      for (const label of await labels(results))
        count.set(label, (count.get(label) ?? 0) + 1);
      const copies = [...count.values()];
      expect(copies.reduce((sum, n) => sum + n, 0)).toBe(353);
      expect(
        [...count].filter(([label]) => /^(Shore|Tide)/.test(label))
      ).toEqual(
        [...count.keys()]
          .filter((label) => /^(Shore|Tide)/.test(label))
          .map((label) => [label, 3])
      );
      expect(count.size).toBe(1 + 1 + 1 + 1 + 1 + 115);
    });

    test("copies selected across steps move and leave as one change, each with one Undo", async ({
      page,
    }) => {
      await page.goto(entry + COLLECTION);
      const results = collection(page);
      const before = await (async () => {
        await expect(tile(results, 0)).toBeVisible();
        return held(page);
      })();
      const selected = phone ? 26 : 61;
      const select = async () => {
        if (phone) {
          // Tapped one by one in Select mode, over the end of the first step.
          await page.evaluate(() => window.scrollTo(0, 0));
          const mode = page.getByRole("button", {
            name: "Select",
            exact: true,
          });
          if ((await mode.getAttribute("aria-pressed")) !== "true")
            await use(mode);
          await reach(results, 40);
          for (let index = 8; index < 8 + selected; index++)
            await use(tile(results, index));
        } else {
          await tile(results, 0).click();
          const last = await reach(results, selected);
          await last.click({ modifiers: ["Shift"] });
        }
        await expect(bar(page)).toContainText(`${selected} copies selected`);
        // Loading on keeps it.
        const shown = await cards(results).count();
        await reach(results, shown + 1);
        await expect(bar(page)).toContainText(`${selected} copies selected`);
        await expect(
          results.locator('li button[aria-pressed="true"]')
        ).toHaveCount(selected);
      };
      const act = async (item: string) => {
        await use(page.getByRole("button", { name: "Actions", exact: true }));
        await use(page.getByRole("menuitem", { name: item, exact: true }));
      };
      const undo = async () => {
        await use(
          toast(page).getByRole("button", { name: "Undo", exact: true })
        );
        await expect(toast(page)).toContainText("Undone");
        await expect.poll(() => held(page)).toEqual(before);
      };

      await select();
      await act("Move…");
      const move = page.getByRole("dialog", {
        name: `Move ${selected} Copies`,
        exact: true,
      });
      const destination = move.getByRole("combobox", { name: "Location" });
      const confirm = move.getByRole("button", { name: /^Move \d+ Cop/ });
      // However many cards are listed, the choice and the button are in reach.
      await expect(destination).toBeInViewport({ ratio: 1 });
      await expect(confirm).toBeInViewport({ ratio: 1 });
      await expectPageChecks(page, "Move with many copies");
      await destination.selectOption({ label: "Empty binder" });
      const place = tile(results, selected + 10);
      const at = phone ? null : await top(place);
      await use(confirm);
      await expect(toast(page)).toContainText(
        `Moved ${selected} copies to Empty binder`
      );
      await expect(
        page.getByRole("heading", { name: "All Owned", exact: true })
      ).toBeFocused();
      await expect(bar(page)).toHaveCount(0);
      // The collector keeps their place while the cards are read again, and as many stay loaded.
      if (at !== null) await inPlace(place, at);
      await expect(cards(results).nth(selected)).toBeAttached();
      expect(await held(page)).not.toEqual(before);
      await undo();

      await select();
      await act("Remove…");
      await use(
        page
          .getByRole("dialog", {
            name: `Remove ${selected} Copies from Your Collection`,
          })
          .getByRole("button", { name: `Remove ${selected} Copies` })
      );
      await expect(toast(page)).toContainText(
        `Removed ${selected} copies from your Collection`
      );
      await undo();
    });

    test("Back returns to the same place from a card, another tab, another Location and a reload", async ({
      page,
    }) => {
      await page.goto(entry);
      const results = catalog(page);
      const card = await reach(results, 60);
      const at = await top(card);
      await use(card);
      const popup = page.getByRole("dialog");
      await expect(popup).toBeVisible();
      await page.goBack();
      await expect(popup).toHaveCount(0);
      await inPlace(card, at);
      await expect(card).toBeFocused();

      await go(page, "Collection");
      const mine = collection(page);
      await expect(tile(mine, 0)).toBeInViewport();
      expect(await page.evaluate(() => window.scrollY)).toBe(0);
      await page.goBack();
      await expect(card).toBeInViewport();
      await inPlace(card, at);

      await page.goForward();
      const copy = await reach(mine, 90);
      const copyAt = await top(copy);
      if (phone)
        await page
          .getByRole("button", { name: "Locations", exact: true })
          .evaluate((button: HTMLElement) => button.click());
      const blue = page
        .getByRole("link", { name: "Blue binder", exact: true })
        .filter({ visible: true });
      const binders = page
        .getByRole("button", { name: "Binders", exact: true })
        .filter({ visible: true });
      // Opened by the keyboard, without scrolling the page to the sidebar.
      const press = (control: Locator) =>
        control.evaluate((element: HTMLElement) => element.click());
      await press(binders);
      await press(blue);
      await expect(
        page.getByRole("heading", { name: "Blue binder", exact: true })
      ).toBeVisible();
      await expect(tile(mine, 0)).toBeInViewport();
      expect(await page.evaluate(() => window.scrollY)).toBe(0);
      await page.goBack();
      await expect(
        page.getByRole("heading", { name: "All Owned", exact: true })
      ).toBeFocused();
      await inPlace(copy, copyAt);

      // A reload loads as many cards again.
      await page.reload();
      await expect(copy).toBeInViewport();
      await inPlace(copy, copyAt);
    });

    test("the Library keeps its filters, its cards and its place while the collector is elsewhere", async ({
      page,
    }) => {
      await page.goto(entry + LIBRARY);
      const list = library(page);
      await expect(list).toContainText("of 118 cards");
      await openFilters(page);
      await use(filterChoice(list, "Domain", "Fury"));
      const search = list.getByRole("searchbox", {
        name: "Search the library",
      });
      await search.fill("Tide");
      await expect(list).toContainText("of 53 cards");
      const card = await reach(list, 30);
      await expect(card).toHaveAccessibleName(
        "Tide Caller 059, DS 158, Standard"
      );
      const at = await top(card);

      await go(page, "Catalog");
      await expect(tile(catalog(page), 0)).toBeInViewport();
      await page.goBack();
      await expect(search).toHaveValue("Tide");
      // The Filters panel is open as it was, too: closed, it would move the cards.
      await expect(filterChoice(list, "Domain", "Fury")).toBeChecked();
      await inPlace(card, at);

      // A card's popup is no step of the history; the cards go on behind it.
      await laterSteps.hold(page);
      const last = cards(list).last();
      await center(last);
      await expect(list).toContainText("Loading more cards…");
      const loaded = await cards(list).count();
      await use(last.getByRole("button").first());
      const popup = page.getByRole("dialog");
      const next = popup.getByRole("button", { name: "Next card" });
      await expect(popup).toContainText(`${loaded} / 53`);
      await use(next);
      await expect(popup).toContainText(`${loaded} / 53`);
      await laterSteps.release(page);
      await expect(popup).toContainText(`${loaded + 1} / 53`);
      await page.keyboard.press("Escape");
      await expect(
        cards(list).nth(loaded).getByRole("button").first()
      ).toBeFocused();

      await scrollToEnd(page, cards(list), 53);
      await expect(list.getByText("All 53 cards shown")).toBeInViewport();
      await expectPageChecks(page, "the whole Library");

      // Opened anew, a Deck's Library starts fresh.
      await go(page, "Decks");
      await use(page.getByRole("button", { name: /^First Light/ }));
      await use(page.getByRole("tab", { name: "Library" }));
      await expect(search).toHaveValue("");
      await expect(list).toContainText("of 118 cards");
    });
  });
}

test("the keyboard goes on past the last card loaded", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 860 });
  await page.goto(entry + COLLECTION);
  const results = collection(page);
  await expect(tile(results, 0)).toBeVisible();
  for (let step = 0; step < 3; step++) {
    const shown = await cards(results).count();
    const last = tile(results, shown - 1);
    await last.focus();
    await expect.poll(() => cards(results).count()).toBeGreaterThan(shown);
    // The tiles after it join the list, and focus stays where it was.
    await expect(last).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(tile(results, shown)).toBeFocused();
  }
  await tile(results, 0).focus();
  await page.keyboard.press("Space");
  await tile(results, 70).click({ modifiers: ["Shift"] });
  await expect(bar(page)).toContainText("71 copies selected");
});
