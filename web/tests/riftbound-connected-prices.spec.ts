// Riftbound's card prices (#1009) in the Catalog, the card popup, a deck builder's Library and the Collection, from prices
// stored in a disposable Riftbound database: page -> generated client -> /api/riftbound -> the real gateway -> the
// Riftbound backend -> database (web/tests/support/riftbound-stack.ts). Only the failed and the late read are staged.
import { expect, test, type Locator, type Page } from "@playwright/test";
import { listAnyFormat } from "./support/catalog-filters";
import { openView, withView } from "./support/collection-controls";
import {
  startRiftboundStack,
  type RiftboundStack,
} from "./support/riftbound-stack";

test.describe.configure({ mode: "serial", timeout: 90_000 });
// A trace, screenshot or video would keep cookie headers and the OAuth callback URL (code and state) of the sign-in walk.
test.use({ trace: "off", screenshot: "off", video: "off" });
let stack: RiftboundStack;
let made: Record<string, string[]>;
let noSnapshot: string | undefined;

const LEGEND = "Synthetic Legend, Keeper of the Long Name";
/** The source prices this Metal card as Normal. */
const PRICED_METAL = `${LEGEND} (Metal) (Prize Wall)`;
const UNPRICED_METAL = `${LEGEND} (Metal) (Best Of)`;
const plainTile = `${LEGEND}, 101/100, Foil`;
const pricedMetalTile = `${PRICED_METAL}, 101/100, Metal`;
const unpricedMetalTile = `${UNPRICED_METAL}, 101/100, Metal`;
const PRICES = "**/api/riftbound/prices/editions";
/** A page gives a price read up after 3.5 seconds, and one asked for meanwhile can wait for that too. */
const WAIT = { timeout: 12_000 };

test.beforeAll(async () => {
  test.setTimeout(180_000);
  // Playwright's automatic page snapshot would hold the fake consent page's callback URL (see riftbound-connected.spec.ts).
  noSnapshot = process.env.PLAYWRIGHT_NO_COPY_PROMPT;
  process.env.PLAYWRIGHT_NO_COPY_PROMPT = "1";
  stack = await startRiftboundStack();
  made = stack.seed("versions");
  await price(LEGEND, "foil", "1234.5");
  await price(PRICED_METAL, "normal", "60.5");
});
test.afterAll(async () => {
  if (noSnapshot === undefined) delete process.env.PLAYWRIGHT_NO_COPY_PROMPT;
  else process.env.PLAYWRIGHT_NO_COPY_PROMPT = noSnapshot;
  await stack?.stop();
});

/** Stores a market price for a card's product, as the daily card load does. */
const price = (card: string, finish: string, amount: string) =>
  stack.query(
    `INSERT INTO riftbound_price(source_id, finish, market_price, seen_at, source_updated_at)
     SELECT p.source_id, $2, $3, now(), now() FROM catalog_edition e
     JOIN catalog_printing p ON p.id = e.printing_id WHERE e.id = $1`,
    [made[`${card}|101/100`][0], finish, amount]
  );
/** Signs in a new collector with two copies of the plain card and one of the Metal card without a price in a Binder. */
async function signIn(page: Page) {
  const owner = await stack.signIn(page);
  await stack.query(
    "INSERT INTO inventory_owner(user_id) VALUES ($1) ON CONFLICT DO NOTHING",
    [owner]
  );
  await stack.query(
    `WITH leaf AS (
       INSERT INTO location(id, owner_id, name, kind)
       VALUES (gen_random_uuid(), $1, 'Binder', 'storage_leaf') RETURNING id
     )
     INSERT INTO holding(owner_id, location_id, edition_id, quantity, version)
     SELECT $1, leaf.id, held.edition, held.quantity, 1
     FROM leaf, (VALUES ($2::uuid, 2), ($3::uuid, 1)) AS held(edition, quantity)`,
    [owner, made[`${LEGEND}|101/100`][0], made[`${UNPRICED_METAL}|101/100`][0]]
  );
}
const open = async (page: Page, hash: string) => {
  await page.goto("about:blank");
  await page.goto(stack.entry + hash);
};
const openCatalog = (page: Page) =>
  open(page, "#riftbound:search=101%2F100&view=catalog");
const openCollection = (page: Page) =>
  open(page, "#riftbound:section=collection");
async function openLibrary(page: Page) {
  await open(page, "#riftbound:section=decks&deck=new&deckTab=library");
  const library = page.getByRole("tabpanel", { name: "Library" });
  // These cards are in no set the Standard rules have.
  await listAnyFormat(library);
  await library
    .getByRole("searchbox", { name: "Search the library" })
    .fill("101/100");
  return library;
}
const phone = (page: Page) => page.viewportSize()!.width < 640;
const catalog = (page: Page) =>
  page.getByRole("region", { name: "Catalog results" });
const collection = (page: Page) =>
  page.getByRole("region", { name: "Collection results" });
const popup = (page: Page) => page.getByRole("dialog");
const tile = (scope: Locator, name: string | RegExp) =>
  scope.getByRole("button", { name, exact: true });
/** The Editions the popup lists. */
const version = (page: Page, label: RegExp) =>
  popup(page)
    .getByRole("group", { name: "Editions", exact: true })
    .getByRole("button", { name: label });
/** Scrolls to a price below the fold of the popup, which is asked for only once it shows, and reads the words around it. */
async function says(of: Locator, words: string | RegExp) {
  await of.scrollIntoViewIfNeeded();
  await expect(of).toContainText(words, WAIT);
}
/** The shown card's details in the Collection: beside the gallery, or on a phone in a sheet. */
const details = (page: Page) =>
  phone(page)
    ? popup(page)
    : page.getByRole("complementary", { name: "Card Details" });
const pricesChoice = (page: Page) =>
  page.getByRole("button", { name: "Prices", exact: true });
/** Nothing says where a price came from, when, or why there is none. */
const saysNoMore = (page: Page) =>
  expect(page.locator("body")).not.toContainText(
    /tcgplayer|tcgcsv|no_price|not_found|updated|checked|\bago\b/i
  );
/** Every shown price has room for its words. */
const nothingCut = (page: Page) =>
  expect
    .poll(() =>
      page
        .locator(".edition-price:visible")
        .evaluateAll((slots) =>
          slots
            .filter((slot) => slot.scrollWidth > slot.clientWidth)
            .map((slot) => slot.textContent)
        )
    )
    .toEqual([]);

for (const width of [1280, 390]) {
  test.describe(`at ${width}`, () => {
    test.beforeEach(async ({ page }) => {
      await page.setViewportSize({ width, height: 844 });
      await signIn(page);
    });

    test(`the Catalog and the card popup show each Edition's own price, or that it has none, at ${width}`, async ({
      page,
    }) => {
      await openCatalog(page);
      const plain = tile(catalog(page), plainTile);
      await expect(plain).toHaveAccessibleDescription("$1,234.50");
      await expect(
        tile(catalog(page), pricedMetalTile)
      ).toHaveAccessibleDescription("$60.50");
      const metal = tile(catalog(page), unpricedMetalTile);
      await expect(metal).toHaveAccessibleDescription("Price unavailable");
      await nothingCut(page);

      // The tile's + stays on the art, clear of the words under it, and still queues the card.
      const more = catalog(page).getByRole("button", {
        name: `One more ${LEGEND} 101/100 Foil`,
      });
      const art = (await plain.locator("span").first().boundingBox())!;
      const button = (await more.boundingBox())!;
      expect(button.y + button.height).toBeLessThanOrEqual(art.y + art.height);
      await more.click();
      await expect(tile(catalog(page), `${plainTile}, 1 to add`)).toBeVisible();

      await metal.click();
      await says(
        version(page, /^Metal, Best Of/),
        /^Metal, Best Of.*1 ownedPrice unavailable$/
      );
      await says(
        version(page, /^Metal, Prize Wall/),
        /^Metal, Prize Wall.*Not owned\$60\.50$/
      );
      await says(version(page, /^Foil/), /^Foil.*2 owned\$1,234\.50$/);
      // An Edition listed later asks for its own price then.
      await popup(page)
        .getByRole("button", { name: "Show All 25 Editions" })
        .click();
      await says(version(page, /^R04b · Normal/), "Price unavailable");
      await nothingCut(page);
      await saysNoMore(page);
    });

    test(`the deck builder's Library shows each card's price at ${width}`, async ({
      page,
    }) => {
      const library = await openLibrary(page);
      await expect(tile(library, plainTile)).toHaveAccessibleDescription(
        "$1,234.50"
      );
      const metal = tile(library, unpricedMetalTile);
      await expect(metal).toHaveAccessibleDescription("Price unavailable");
      await nothingCut(page);
      // Names of different lengths leave a row's prices in line, above the + Add buttons.
      const [first, ...row] = await library
        .locator("[data-edition-id] .edition-price")
        .evaluateAll((prices) =>
          prices.slice(0, 3).map((price) => {
            const { top, bottom } = price.getBoundingClientRect();
            return { top, bottom };
          })
        );
      expect(row).toEqual([first, first]);
      const add = library.getByRole("button", { name: /^Add / }).first();
      expect(first.bottom).toBeLessThanOrEqual((await add.boundingBox())!.y);
      await metal.click();
      await says(version(page, /^Metal, Best Of/), "Price unavailable");
      await says(version(page, /^Metal, Prize Wall/), "$60.50");
      await saysNoMore(page);
    });

    test(`the Collection prices the shown card, and with Prices on every tile, at ${width}`, async ({
      page,
      browser,
    }) => {
      await openCollection(page);
      const plain = tile(collection(page), `${plainTile}, Binder`).first();
      const metal = tile(collection(page), `${unpricedMetalTile}, Binder`);
      await expect(plain).toBeVisible();
      await expect(collection(page).locator(".edition-price")).toHaveCount(0);
      // The details say the price whatever the choice.
      await plain.click();
      await says(details(page).locator(".edition-price"), "$1,234.50");
      if (phone(page)) await page.keyboard.press("Escape");
      await metal.click();
      await says(details(page).locator(".edition-price"), "Price unavailable");
      if (phone(page)) await page.keyboard.press("Escape");

      await openView(page);
      await expect(pricesChoice(page)).toHaveAttribute("aria-pressed", "false");
      const saved = page.waitForResponse(
        (response) =>
          response.url().endsWith("/api/riftbound/settings/preferences") &&
          response.request().method() !== "GET"
      );
      await pricesChoice(page).click();
      expect((await saved).ok()).toBe(true);
      await expect(plain).toHaveAccessibleDescription("$1,234.50");
      await expect(metal).toHaveAccessibleDescription("Price unavailable");
      await nothingCut(page);
      await saysNoMore(page);

      await page.reload();
      await expect(plain).toHaveAccessibleDescription("$1,234.50");

      // Another browser, signed in as the same collector.
      const context = await browser.newContext({
        viewport: page.viewportSize()!,
      });
      try {
        await context.addCookies(await page.context().cookies());
        const other = await context.newPage();
        await stack.pictures.install(context);
        await openCollection(other);
        await expect(
          tile(collection(other), `${plainTile}, Binder`).first()
        ).toHaveAccessibleDescription("$1,234.50");
        await withView(other, () =>
          expect(pricesChoice(other)).toHaveAttribute("aria-pressed", "true")
        );
      } finally {
        await context.close();
      }

      // A pile's price is one copy's, and its sheet has the price too.
      await withView(page, () =>
        page.getByRole("radio", { name: "Piles", exact: true }).click()
      );
      const pile = tile(collection(page), `${plainTile}, Binder, 2 copies`);
      await expect(pile).toHaveAccessibleDescription("$1,234.50 each");
      await nothingCut(page);
      await pile.click();
      await says(popup(page).locator(".edition-price"), "$1,234.50");
    });

    for (const { read, words, stage } of [
      {
        read: "failed",
        words: "Price unavailable",
        stage: (page: Page) => page.route(PRICES, (route) => route.abort()),
      },
      {
        read: "late",
        words: "Price check timed out",
        // Never answered: the page stops waiting by itself.
        stage: (page: Page) => page.route(PRICES, () => {}),
      },
    ])
      test(`a ${read} price read leaves the rest of each page working at ${width}`, async ({
        page,
      }) => {
        await stage(page);
        // Each page says it in the price's place alone.
        const settles = async (of: Locator) => {
          await expect(of).toHaveAccessibleDescription(words, WAIT);
          await nothingCut(page);
          await expect(page.getByRole("alert")).toHaveCount(0);
        };

        await openCatalog(page);
        const plain = tile(catalog(page), plainTile);
        if (read === "late")
          await expect(plain).toHaveAccessibleDescription("Checking prices…");
        // The page works while the prices are out: the popup opens, and a card is added from it.
        await plain.click();
        await expect(popup(page)).toContainText("Legality");
        await says(version(page, /^Foil/), "2 owned");
        await popup(page)
          .getByRole("button", { name: "Add to Collection", exact: true })
          .click();
        await page.getByRole("button", { name: "Add 1 Copy" }).click();
        await expect(
          page.getByRole("region", { name: "Notifications" })
        ).toContainText("Added 1 copy to Binder");
        await settles(plain);
        await plain.click();
        await says(version(page, /^Foil/), new RegExp(`3 owned${words}$`));
        await page.keyboard.press("Escape");

        const library = await openLibrary(page);
        await library
          .getByRole("button", { name: `Add ${LEGEND} Foil`, exact: true })
          .click();
        await expect(page.getByRole("tab", { name: "Deck" })).toContainText(
          "1"
        );
        await settles(tile(library, plainTile));

        await openCollection(page);
        await withView(page, () => pricesChoice(page).click());
        const held = tile(collection(page), `${unpricedMetalTile}, Binder`);
        await held.click();
        await expect(details(page)).toContainText("Binder · 1");
        await says(details(page).locator(".edition-price"), words);
        if (phone(page)) await page.keyboard.press("Escape");
        await settles(held);
        await page
          .getByRole("searchbox", { name: "Search your cards" })
          .fill("Best Of");
        await expect(collection(page).getByRole("listitem")).toHaveCount(1);
      });
  });
}
