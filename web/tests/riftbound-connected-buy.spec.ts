// Buying what a Riftbound Deck or the Want List still needs on TCGplayer (#1013), against a disposable migrated Riftbound
// database through the real gateway and backend (web/tests/support/riftbound-stack.ts). What this proves: Complete Deck's
// Buy Missing and the Want List's Buy open the export with the Foils of a card that also comes in Normal in their own
// list, a list made for another state is replaced, and each list's text file downloads through the gateway. TCGplayer
// itself is blocked and never opened.
import { readFile } from "node:fs/promises";
import { expect, test, type Locator, type Page } from "@playwright/test";
import {
  buyMissingButton,
  completeDeckButton,
  headerAction,
  openCompleteDeck,
} from "./support/deck-builder";
import { expectPageChecks } from "./support/page-check";
import {
  startRiftboundStack,
  type RiftboundStack,
} from "./support/riftbound-stack";
import { expectNothingCutOff } from "./support/wide-font";

test.describe.configure({ mode: "serial", timeout: 120_000 });
// A trace, screenshot or video would keep cookie headers and the OAuth callback URL (code and state) of the sign-in walk.
test.use({ trace: "off", screenshot: "off", video: "off" });
let stack: RiftboundStack;
let editions: Record<string, string[]>;
let noSnapshot: string | undefined;
test.beforeAll(async () => {
  test.setTimeout(180_000);
  // Playwright's automatic page snapshot keeps the fake consent page's callback URL; off for this file's tests.
  noSnapshot = process.env.PLAYWRIGHT_NO_COPY_PROMPT;
  process.env.PLAYWRIGHT_NO_COPY_PROMPT = "1";
  stack = await startRiftboundStack();
  editions = stack.seed("populated");
});
test.afterAll(async () => {
  if (noSnapshot === undefined) delete process.env.PLAYWRIGHT_NO_COPY_PROMPT;
  else process.env.PLAYWRIGHT_NO_COPY_PROMPT = noSnapshot;
  await stack?.stop();
});

const dragon = () => editions["Synthetic Dragon|001/100"][0];
const foilDragon = () => editions["Synthetic Dragon|001/100"][1];
const sprite = () => editions["Alpha Sprite|P-7"][0];
const FINISH =
  "Turn off Normal on TCGplayer for this list, so you get Foil copies.";

/** Calls the Riftbound API from the page, as another device would, and returns the answer's body. */
async function api(page: Page, path: string, body: object) {
  const answer = await page.evaluate(
    async ({ path, body }) => {
      const response = await fetch(`/api/riftbound${path}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ...body, idempotency_key: crypto.randomUUID() }),
      });
      return { status: response.status, body: await response.json() };
    },
    { path, body }
  );
  expect(answer.status, JSON.stringify(answer.body)).toBeLessThan(300);
  return answer.body;
}
/** Sets lines of the Deck's Deck List, as another device would. */
async function list(page: Page, deck: string, lines: [string, number][]) {
  const [{ revision }] = await stack.query(
    "SELECT revision::int AS revision FROM deck_list WHERE deck_id = $1",
    [deck]
  );
  await api(page, `/decks/${deck}/deck-list/changes`, {
    revision,
    changes: lines.map(([edition_id, quantity]) => ({
      edition_id,
      quantity: String(quantity),
    })),
  });
}
/** Signs a new collector in, with one Deck per list of lines and no cards, and opens `hash` for the Decks' ids. */
async function openDecks(
  page: Page,
  lists: [string, number][][],
  hash: (ids: string[]) => string
) {
  await page
    .context()
    .route("https://www.tcgplayer.com/**", (route) => route.abort());
  await stack.signIn(page);
  await page.goto("about:blank");
  await page.goto(stack.entry);
  const ids: string[] = [];
  for (const lines of lists) {
    const name = ["Dragons", "Sprites"][ids.length];
    const deck = (await api(page, "/decks", { name })).location.id as string;
    await list(page, deck, lines);
    ids.push(deck);
  }
  await page.goto("about:blank");
  await page.goto(stack.entry + hash(ids));
  return ids;
}
const builder = ([deck]: string[]) => `#riftbound:section=decks&deck=${deck}`;
const product = async (edition: string) =>
  (
    await stack.query(
      `SELECT p.source_id FROM catalog_printing p JOIN catalog_edition e ON e.printing_id = p.id WHERE e.id = $1`,
      [edition]
    )
  )[0].source_id;

const part = (dialog: Locator, name: "Main List" | "Foil List") =>
  dialog.getByRole("region", { name, exact: true });
const prepare = (dialog: Locator) =>
  dialog.getByRole("button", { name: "Prepare TCGplayer Export" });
/** What a list's link sends to TCGplayer, read without following it. */
async function sends(list: Locator) {
  await list.getByRole("button", { name: "Open in TCGplayer" }).click();
  const confirm = list.getByRole("dialog", {
    name: "Before you open TCGplayer",
  });
  const href = await confirm
    .getByRole("link", { name: "Continue to TCGplayer" })
    .getAttribute("href");
  const url = new URL(href!);
  expect(url.origin + url.pathname).toBe("https://www.tcgplayer.com/massentry");
  expect(url.searchParams.get("productline")).toBe(
    "Riftbound League of Legends Trading Card Game"
  );
  return url.searchParams.get("c");
}

for (const width of [1280, 390]) {
  test.describe(`at ${width}`, () => {
    test.beforeEach(async ({ page }) => {
      await page.setViewportSize({ width, height: 844 });
    });

    test(`Buy Missing opens a Deck's main and Foil lists at ${width}`, async ({
      page,
    }) => {
      await openDecks(
        page,
        [
          [
            [dragon(), 1],
            [foilDragon(), 2],
            [sprite(), 1],
          ],
        ],
        builder
      );
      const panel = await openCompleteDeck(page, "Buy the Rest");
      // A card's Normal and Foil lines have no order between them.
      const toBuy = panel
        .getByRole("list", { name: "Cards to buy" })
        .getByRole("listitem");
      await expect
        .poll(async () => (await toBuy.allTextContents()).sort())
        .toEqual([
          "1× Alpha SpriteOrigins Synthetic · P-7 · NormalNo price",
          "1× Synthetic DragonSynthetic Set 900 · 001/100 · NormalNo price",
          "2× Synthetic DragonSynthetic Set 900 · 001/100 · FoilNo price",
        ]);
      await expectNothingCutOff(panel);
      await expectPageChecks(page, `Buy the Rest at ${width}`);

      await (await buyMissingButton(page)).click();
      const dialog = page.getByRole("dialog", { name: "Export", exact: true });
      await expect(
        dialog.getByRole("radio", { name: "Cards You Don't Own (4)" })
      ).toBeChecked();
      await prepare(dialog).click();
      const [main, foil] = [
        part(dialog, "Main List"),
        part(dialog, "Foil List"),
      ];
      await expect(main).toContainText("2 Printings, 2 copies.");
      await expect(foil).toContainText("1 Printing, 2 copies.");
      await expect(foil).toContainText(FINISH);
      await expect(main).not.toContainText(FINISH);
      await expectNothingCutOff(dialog);
      await expectPageChecks(page, `both lists at ${width}`);

      const [dragons, sprites] = [
        await product(dragon()),
        await product(sprite()),
      ];
      expect((await sends(main))!.split("||").sort()).toEqual(
        [`1-${dragons}`, `1-${sprites}`].sort()
      );
      await expectPageChecks(page, `the confirmation at ${width}`);
      // Escape leaves the confirmation, not the dialog.
      await page.keyboard.press("Escape");
      await expect(page.getByText("Continue to TCGplayer")).toBeHidden();
      expect(await sends(foil)).toBe(`2-${dragons}`);
      await foil.getByRole("button", { name: "Cancel" }).click();

      await dialog.getByRole("button", { name: "Close export" }).click();
      await expect(dialog).toBeHidden();
      await expect(completeDeckButton(page)).toBeFocused();
    });

    test(`the Want List buys what every Deck or one Deck needs at ${width}`, async ({
      page,
    }) => {
      const [, sprites] = await openDecks(
        page,
        [
          [[foilDragon(), 2]],
          [
            [foilDragon(), 1],
            [sprite(), 3],
          ],
        ],
        () => "#riftbound:section=decks&deck=&want="
      );
      const buy = page.getByRole("button", { name: "Buy on TCGplayer" });
      await buy.click();
      const total = page.getByRole("dialog", {
        name: "Buy the Want List Total",
      });
      await expect(total).toContainText("6 cards, counted as");
      await expect(part(total, "Main List")).toContainText("3 copies.");
      await expect(part(total, "Foil List")).toContainText("3 copies.");
      await expect(total).toContainText(
        "Estimated costs on the Want List are market prices in USD and exclude shipping and taxes."
      );
      await expectNothingCutOff(total);
      await expectPageChecks(page, `the Want List's Buy at ${width}`);

      // A Deck List changed on another device: the lists shown are replaced, never kept.
      await list(page, sprites, [[sprite(), 0]]);
      await prepare(total).click();
      await expect(total.getByRole("status")).toHaveText(
        "The Want List changed; export again"
      );
      await expect(total).toContainText("3 cards, counted as");
      await prepare(total).click();
      // Every copy left to buy is a Foil: one list, with its finish.
      await expect(total).toContainText("1 Printing, 3 copies.");
      await expect(total).toContainText(FINISH);
      await expect(part(total, "Main List")).toHaveCount(0);
      await total
        .getByRole("button", { name: "Close TCGplayer Export" })
        .click();
      await expect(buy).toBeFocused();

      await page.goto("about:blank");
      await page.goto(
        `${stack.entry}#riftbound:section=decks&deck=&want=${sprites}`
      );
      await buy.click();
      await expect(
        page.getByRole("dialog", { name: "Buy What Sprites Needs" })
      ).toContainText("1 Printing, 1 copy.");
    });
  });
}

test("each list downloads its own text file through the gateway", async ({
  page,
}) => {
  const [deck] = await openDecks(
    page,
    [
      [
        [dragon(), 1200],
        [foilDragon(), 1000],
      ],
    ],
    builder
  );
  // A real list too large to show would take thousands of cards, so the page is told these are; the files are real.
  await page.route(/\/exports\/tcgplayer\?/, async (route) => {
    const response = await route.fetch();
    const view = await response.json();
    const large = { text: null, inline: false, byte_length: 300 * 1024 };
    await route.fulfill({
      response,
      json: { ...view, ...large, foil: { ...view.foil, ...large } },
    });
  });
  await headerAction(page, "Export");
  const dialog = page.getByRole("dialog", { name: "Export", exact: true });
  await expect(
    dialog.getByRole("textbox", { name: "Deck List Text" })
  ).toBeVisible();
  await dialog.getByRole("radio", { name: "TCGplayer Mass Entry" }).click();
  await dialog
    .getByRole("radio", { name: "The Whole Deck List (2200)" })
    .check();
  await prepare(dialog).click();
  const link = (name: "Main List" | "Foil List") =>
    part(dialog, name).getByRole("link", { name: "Download Text" });
  for (const [name, text] of [
    ["Main List", "1200 Synthetic Dragon"],
    ["Foil List", "1000 Synthetic Dragon"],
  ] as const) {
    const [download] = await Promise.all([
      page.waitForEvent("download"),
      link(name).click(),
    ]);
    expect(download.suggestedFilename()).toBe("tcgplayer-mass-entry.txt");
    expect((await readFile(await download.path(), "utf8")).trim()).toBe(text);
  }

  // Once the Deck List has moved, the file isn't handed over.
  const stale = await link("Foil List").getAttribute("href");
  await list(page, deck, [[foilDragon(), 1]]);
  expect((await page.request.get(stack.origin + stale)).status()).toBe(409);
});
