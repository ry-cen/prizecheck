import type { Page } from "@playwright/test";
import { test, expect } from "./support/collectors";
import { api, createDeck, ORIGIN, seedCatalog, setLine } from "./support/loans";
import { expectTouchRow } from "./support/deck-rows";

// Hill-climb m13 s2 (Sol m12 B-02, B-03): a Deck keeps the Deck List layout the collector chose, and the Want List
// keeps its place, when a collector comes back with Back, Forward or a reload.

const VIEWPORTS = [
  { name: "desktop", width: 1280, height: 800, phone: false },
  { name: "phone", width: 375, height: 812, phone: true },
] as const;

const KEYS = ["PAL 185", "PAL 254", "PAF 80", "SVE 5", "SVE 13"];

async function seed(page: Page, decks: string[]) {
  // Card artwork never reaches the network.
  await page.route(/^https:\/\/assets\.tcgdex\.net\//, (route) =>
    route.abort()
  );
  const ids = seedCatalog();
  const created: string[] = [];
  for (const name of decks) {
    const id = await createDeck(page, name);
    // Cards the collector doesn't own, so the Deck needs them and the Want List has a section for it.
    for (const key of KEYS) await setLine(page, id, ids[key], 4);
    created.push(id);
  }
  return { ids, created };
}

const layoutChoice = (page: Page, name: string) =>
  page
    .getByRole("radiogroup", { name: "Deck List view" })
    .getByRole("radio", { name, exact: true });

async function expectLayout(page: Page, name: string) {
  for (const other of ["Rows", "Spread", "Piles"])
    await expect(layoutChoice(page, other)).toHaveAttribute(
      "aria-checked",
      other === name ? "true" : "false"
    );
}

for (const viewport of VIEWPORTS) {
  test.describe(`${viewport.name} ${viewport.width}×${viewport.height}`, () => {
    test("a Deck keeps its chosen layout across Want List, Back, Forward and reload", async ({
      collectors,
    }) => {
      const { page } = await collectors.signIn({
        contextOptions: {
          viewport: { width: viewport.width, height: viewport.height },
          isMobile: viewport.phone,
          hasTouch: viewport.phone,
        },
      });
      const {
        created: [deck],
      } = await seed(page, ["Garden practice"]);
      const base = `${ORIGIN}/decks/${deck}`;
      // Rows is the default at every width (#878).
      const standard = "Rows";

      // Nothing chosen: the default, and the address stays clean.
      await page.goto(base);
      await expectLayout(page, standard);
      expect(new URL(page.url()).search).toBe("");

      // Choosing a layout rewrites the entry; it adds none.
      const entries = await page.evaluate(() => history.length);
      await layoutChoice(page, "Spread").click();
      await expectLayout(page, "Spread");
      await expect(page).toHaveURL(/[?&]layout=spread(&|$)/);
      expect(await page.evaluate(() => history.length)).toBe(entries);

      // Deck, Want List, Back: the Deck comes back in Spread.
      await page.getByRole("button", { name: "More Deck actions" }).click();
      await page.getByRole("menuitem", { name: "Open in Want List" }).click();
      await expect(page).toHaveURL(/\/decks\/want-list\?deck=/);
      await expect(
        page.getByRole("heading", { name: /^Want List · Garden practice$/ })
      ).toBeVisible();
      await page.goBack();
      await expect(page).toHaveURL(
        new RegExp(`/decks/${deck}\\?layout=spread$`)
      );
      await expectLayout(page, "Spread");

      // Forward to the Want List and Back again, then a reload.
      await page.goForward();
      await expect(page).toHaveURL(/\/decks\/want-list/);
      await page.goBack();
      await expectLayout(page, "Spread");
      await page.reload();
      await expectLayout(page, "Spread");
      await expect(page).toHaveURL(
        new RegExp(`/decks/${deck}\\?layout=spread$`)
      );

      // A layout picked on its own is kept too, including the default's own name.
      await layoutChoice(page, standard).click();
      await expectLayout(page, standard);
      await page.getByRole("button", { name: "More Deck actions" }).click();
      await page.getByRole("menuitem", { name: "Open in Want List" }).click();
      await expect(page).toHaveURL(/\/decks\/want-list\?deck=/);
      await page.goBack();
      await expectLayout(page, standard);

      // Deep links open in that layout, links from before #878 in the view that replaced theirs (List became Rows and
      // Stacked became Piles), and an unknown value reads as the default.
      await page.goto(`${base}?layout=piles`);
      await expectLayout(page, "Piles");
      await page.goto(`${base}?layout=spread`);
      await expectLayout(page, "Spread");
      await page.goto(`${base}?layout=stacked`);
      await expectLayout(page, "Piles");
      await page.goto(`${base}?layout=list`);
      await expectLayout(page, "Rows");
      await page.goto(`${base}?layout=nonsense`);
      await expectLayout(page, standard);
    });

    test("the Deck sheet keeps the chosen layout through its own history", async ({
      collectors,
    }) => {
      const { page } = await collectors.signIn({
        contextOptions: {
          viewport: { width: viewport.width, height: viewport.height },
          isMobile: viewport.phone,
          hasTouch: viewport.phone,
        },
      });
      const {
        created: [deck],
      } = await seed(page, ["Sheet practice"]);
      await page.goto(`${ORIGIN}/decks/${deck}`);
      await layoutChoice(page, "Piles").click();
      await expectLayout(page, "Piles");
      await page.locator("[data-edition-id]").first().click();
      const sheet = page.getByRole("dialog").first();
      await expect(sheet).toBeVisible();
      await expect(page).toHaveURL(
        /layout=piles.*edition=|edition=.*layout=piles/
      );
      await page.goBack();
      await expect(sheet).toBeHidden();
      await expectLayout(page, "Piles");
      await expect(page).toHaveURL(
        new RegExp(`/decks/${deck}\\?layout=piles$`)
      );
      await page.goForward();
      await expect(sheet).toBeVisible();
      await page.goBack();
      await expectLayout(page, "Piles");
    });

    test("the Want List returns to the same place after leaving for another page", async ({
      collectors,
    }) => {
      const { page } = await collectors.signIn({
        contextOptions: {
          viewport: { width: viewport.width, height: viewport.height },
          isMobile: viewport.phone,
          hasTouch: viewport.phone,
        },
      });
      const { ids } = await seed(page, ["Practice", "Weekend", "Tournament"]);
      for (const key of KEYS.slice(0, 3))
        await api(page, "PUT", `/api/trade-wants/${ids[key]}`, {
          quantity: "2",
        });
      await page.goto(`${ORIGIN}/decks/want-list`);
      const wants = page.getByRole("region", {
        name: "Trade Wants",
        exact: true,
      });
      const entriesList = wants.getByRole("list", {
        name: "Your Trade Wants",
      });
      await expect(entriesList).toBeVisible();
      // Near the bottom, as the review scrolled: the Trade Wants panel in view.
      await wants.scrollIntoViewIfNeeded();
      await page.evaluate(() => window.scrollBy(0, 200));
      const saved = await page.evaluate(() => window.scrollY);
      expect(saved).toBeGreaterThan(viewport.height);
      await page
        .getByRole("navigation", { name: "Main views" })
        .getByRole("link", { name: "Catalog", exact: true })
        .click();
      await expect(page).toHaveURL(/\/catalog/);
      await page.goBack();
      await expect(page).toHaveURL(/\/decks\/want-list/);
      await expect(entriesList).toBeVisible();
      // The late layout (prices, Friends' cards, Trade Wants) has arrived: the position is the one left.
      await expect
        .poll(() => page.evaluate(() => window.scrollY))
        .toBeGreaterThanOrEqual(saved - 2);
      await page.evaluate(
        () =>
          new Promise((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(resolve))
          )
      );
      const settled = await page.evaluate(() => window.scrollY);
      expect(Math.abs(settled - saved)).toBeLessThanOrEqual(2);
    });
  });
}

test.describe("touch tablet 768×1024", () => {
  test("a row in the two-column Deck List puts its marks and price under the Edition, beside tap-size −1 and +1", async ({
    collectors,
  }) => {
    const { page } = await collectors.signIn({
      contextOptions: {
        viewport: { width: 768, height: 1024 },
        isMobile: true,
        hasTouch: true,
      },
    });
    const {
      created: [deck],
    } = await seed(page, ["Garden practice"]);
    await page.goto(`${ORIGIN}/decks/${deck}`);
    await expectLayout(page, "Rows");
    const row = page.getByRole("button", { name: /^Iono, / }).first();
    await expect(row).toContainText("×4");
    await expectTouchRow(
      row,
      "Iono",
      {
        add: page.getByRole("button", { name: "Add one Iono" }).first(),
        remove: page.getByRole("button", { name: "Remove one Iono" }).first(),
      },
      "narrow"
    );
    // The price shares the line under the Edition with the marks.
    const price = row.locator(
      `[id="${await row.evaluate((b) => b.getAttribute("aria-describedby")!.split(" ")[0])}"]`
    );
    const marks = (await row
      .locator("[data-copy-state]")
      .first()
      .boundingBox())!;
    const priceBox = (await price.boundingBox())!;
    expect(
      Math.abs(priceBox.y + priceBox.height / 2 - (marks.y + marks.height / 2))
    ).toBeLessThan(12);
  });
});
