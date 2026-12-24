// Riftbound's card pictures (#935) against a disposable migrated Riftbound database: page -> /api/riftbound/art -> the
// real gateway -> the Riftbound backend's redirect. The file starts its own stack (web/tests/support/riftbound-stack.ts),
// so it is not tagged @slow. The picture host itself is a stand-in (web/tests/support/riftbound-pictures.ts).
import { expect, test, type Locator, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import {
  startRiftboundStack,
  type RiftboundStack,
} from "./support/riftbound-stack";

test.describe.configure({ mode: "serial", timeout: 120_000 });
// A trace, screenshot or video would keep cookie headers and the OAuth callback URL (code and state) of the sign-in walk.
test.use({ trace: "off", screenshot: "off", video: "off" });
let stack: RiftboundStack;
let editions: Record<string, string[]>;
let noSnapshot: string | undefined;
/** One Printing with a picture, one whose picture the host refuses, one with no product id. */
const PICTURED = "Synthetic Dragon|001/100";
const REFUSED = "Alpha Sprite|P-7";
const MANUAL = "Synthetic Knight|002/100";
const PRODUCT = "652798";
const LINK =
  /^https:\/\/tcgplayer-cdn\.tcgplayer\.com\/product\/[1-9][0-9]{0,8}_(200|400)w\.jpg$/;

test.beforeAll(async () => {
  test.setTimeout(180_000);
  // Playwright's automatic page snapshot keeps the fake consent page's callback URL; off for this file's tests.
  noSnapshot = process.env.PLAYWRIGHT_NO_COPY_PROMPT;
  process.env.PLAYWRIGHT_NO_COPY_PROMPT = "1";
  stack = await startRiftboundStack();
  editions = stack.seed("populated");
  const source = (edition: string, kind: string, product: string | null) =>
    stack.query(
      `UPDATE catalog_printing SET source = $2, source_id = $3
       WHERE id = (SELECT printing_id FROM catalog_edition WHERE id = $1)`,
      [edition, kind, product]
    );
  await source(editions[PICTURED][0], "tcgcsv", PRODUCT);
  await source(editions[REFUSED][0], "tcgcsv", "726160");
  await source(editions[MANUAL][0], "manual", null);
  stack.pictures.refused.add("726160");
});
test.afterAll(async () => {
  if (noSnapshot === undefined) delete process.env.PLAYWRIGHT_NO_COPY_PROMPT;
  else process.env.PLAYWRIGHT_NO_COPY_PROMPT = noSnapshot;
  await stack?.stop();
});

const open = async (page: Page, hash = "") => {
  await page.goto("about:blank");
  await page.goto(stack.entry + hash);
};
/** The width of the file an image shows, 0 until it has loaded: 200 is the small picture and 400 the large one. */
const pictureWidth = (image: Locator) =>
  image.evaluate((img: HTMLImageElement) =>
    img.complete ? img.naturalWidth : 0
  );
const showsPicture = (image: Locator, width: 200 | 400) =>
  expect.poll(() => pictureWidth(image)).toBe(width);
/** A refused picture is asked for again after 1.5 and 5 seconds before the words take its place. */
const settles = { timeout: 15_000 };
const UNAVAILABLE = "Artwork unavailable";

/** The collector holds one copy of each of the three cards, and their Deck wants two of each. */
async function stock(owner: string) {
  const cards = [PICTURED, REFUSED, MANUAL].map((key) => editions[key][0]);
  await stack.query(
    "INSERT INTO inventory_owner(user_id) VALUES ($1) ON CONFLICT DO NOTHING",
    [owner]
  );
  const [shelf, deck] = [randomUUID(), randomUUID()];
  await stack.query(
    `INSERT INTO location(id, owner_id, name, kind)
     VALUES ($1, $3, 'Shelf', 'storage_leaf'), ($2, $3, 'Morning deck', 'deck')`,
    [shelf, deck, owner]
  );
  await stack.query(
    `INSERT INTO holding(owner_id, location_id, edition_id, quantity, version)
     SELECT $1, $2, edition::uuid, 1, 1 FROM unnest($3::text[]) AS edition`,
    [owner, shelf, cards]
  );
  await stack.query(
    `INSERT INTO deck_list_line(owner_id, deck_id, edition_id, quantity)
     SELECT $1, $2, edition::uuid, 2 FROM unnest($3::text[]) AS edition`,
    [owner, deck, cards]
  );
  return deck;
}

for (const width of [1280, 390]) {
  test.describe(`at ${width}`, () => {
    const phone = width === 390;
    let owner: string;
    let paths: string[];
    test.beforeEach(async ({ page }) => {
      await page.setViewportSize({ width, height: 844 });
      owner = await stack.signIn(page);
      stack.pictures.links.length = 0;
      paths = [];
      page.on("request", (request) => {
        const url = new URL(request.url());
        if (url.pathname.includes("/art/")) paths.push(url.pathname);
      });
    });
    // Every picture came through Riftbound's own route, and every redirect named TCGplayer's file for a product.
    test.afterEach(() => {
      expect(paths.length).toBeGreaterThan(0);
      for (const path of paths)
        expect(path).toMatch(
          /^\/api\/riftbound\/art\/[0-9a-f-]{36}\/(small|large)$/
        );
      expect(stack.pictures.links.length).toBeGreaterThan(0);
      for (const link of stack.pictures.links) expect(link).toMatch(LINK);
    });

    test(`the Catalog and its card popup show pictures, the popup the larger file, and say when there is none at ${width}`, async ({
      page,
    }) => {
      await open(page);
      const tile = (key: string) =>
        page.locator(`[data-edition-id="${editions[key][0]}"]`);
      await showsPicture(tile(PICTURED).locator("img"), 200);
      await expect(tile(MANUAL)).toContainText(UNAVAILABLE);
      await expect(tile(REFUSED)).toContainText(UNAVAILABLE, settles);

      const popup = page.getByRole("dialog");
      await tile(PICTURED).getByRole("button").first().click();
      await showsPicture(
        popup.getByRole("img", { name: "Synthetic Dragon card art" }),
        400
      );
      expect(stack.pictures.links).toContain(
        `https://tcgplayer-cdn.tcgplayer.com/product/${PRODUCT}_400w.jpg`
      );
      await page.keyboard.press("Escape");
      await expect(popup).toHaveCount(0);
      await tile(REFUSED).getByRole("button").first().click();
      await expect(
        popup.getByRole("img", {
          name: "Artwork unavailable for Alpha Sprite",
        })
      ).toBeVisible(settles);
      await page.keyboard.press("Escape");
      await tile(MANUAL).getByRole("button").first().click();
      await expect(
        popup.getByRole("img", {
          name: "Artwork unavailable for Synthetic Knight",
        })
      ).toBeVisible();
    });

    test(`the Collection shows pictures on its copies and the larger file in Card Details at ${width}`, async ({
      page,
    }) => {
      await stock(owner);
      await open(page, "#riftbound:section=collection");
      const copy = (name: string) =>
        page
          .getByRole("region", { name: "Collection results" })
          .getByRole("button", { name: new RegExp(`^${name},`) });
      await showsPicture(copy("Synthetic Dragon").locator("img"), 200);
      // A copy without a picture shows its name, as Pokémon's does.
      await expect(copy("Alpha Sprite").locator("img")).toHaveCount(0, settles);
      const details = phone
        ? page.getByRole("dialog")
        : page.getByRole("complementary", { name: "Card Details" });
      await copy("Synthetic Dragon").click();
      await showsPicture(
        details.getByRole("img", { name: "Synthetic Dragon card art" }),
        400
      );
      if (phone) await page.keyboard.press("Escape");
      await copy("Alpha Sprite").click();
      await expect(
        details.getByRole("img", {
          name: "Artwork unavailable for Alpha Sprite",
        })
      ).toBeVisible(settles);
    });

    test(`a Deck's tile, its Deck List, a copy sheet and the Want List show pictures at ${width}`, async ({
      page,
    }) => {
      const deck = await stock(owner);
      const tile = page.getByRole("button", {
        name: /^Morning deck \d+ cards in this Deck$/,
      });
      await open(page, "#riftbound:section=decks");
      // Each card has two copies, so the first by name leads: its picture is refused, and its name takes the place.
      await expect(tile).toContainText("Alpha Sprite", settles);
      await expect(tile.locator("img")).toHaveCount(0);
      await stack.query(
        "INSERT INTO deck_cover(owner_id, deck_id, edition_id) VALUES ($1, $2, $3)",
        [owner, deck, editions[PICTURED][0]]
      );
      await open(page, "#riftbound:section=decks");
      await showsPicture(tile.locator("img"), 200);
      const line = (name: string) =>
        page.getByRole("button", { name: `Edit ${name} Normal`, exact: true });
      const unspecified = page.getByRole("button", {
        name: /^Edit Synthetic Knight /,
      });
      for (const layout of ["rows", "spread", "piles"]) {
        await open(
          page,
          `#riftbound:section=decks&deck=${deck}&layout=${layout}`
        );
        await showsPicture(line("Synthetic Dragon").locator("img"), 200);
        // A row names the card beside its small image, so it leaves the words out.
        const words = layout === "rows" ? 0 : 1;
        await expect(unspecified.getByText(UNAVAILABLE)).toHaveCount(words);
        await expect(line("Alpha Sprite").locator("img")).toHaveCount(
          0,
          settles
        );
        await expect(line("Alpha Sprite").getByText(UNAVAILABLE)).toHaveCount(
          words,
          settles
        );
      }
      await line("Synthetic Dragon").click();
      await showsPicture(page.getByRole("dialog").locator("img"), 200);

      await open(page, "#riftbound:section=decks&want=");
      const needs = page
        .getByRole("list", { name: "What Morning deck needs", exact: true })
        .getByRole("listitem");
      await showsPicture(
        needs.filter({ hasText: "Synthetic Dragon" }).locator("img"),
        200
      );
      await expect(needs.filter({ hasText: "Synthetic Knight" })).toContainText(
        UNAVAILABLE
      );
      await expect(needs.filter({ hasText: "Alpha Sprite" })).toContainText(
        UNAVAILABLE,
        settles
      );
      if (phone) await page.getByText(/^Combined Total/).click();
      await showsPicture(
        page
          .getByRole("list", { name: "Cards to get", exact: true })
          .getByRole("listitem")
          .filter({ hasText: "Synthetic Dragon" })
          .locator("img"),
        200
      );
    });
  });
}
