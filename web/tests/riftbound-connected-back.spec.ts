// Back over an open panel in the connected Riftbound app (#1115), against a disposable migrated Riftbound database through
// the real gateway (web/tests/support/riftbound-stack.ts): Back closes the phone Account sheet and Locations drawer,
// Complete Deck, Export, Put Away, Delete Deck and Move, and leaves the page where it was. Closing one another way leaves
// no step behind.
// dialog-history.spec.ts covers Pokémon.
import { expect, test, type Locator, type Page } from "@playwright/test";
import { headerAction } from "./support/deck-builder";
import { layerEntryGone } from "./support/layers";
import {
  startRiftboundStack,
  type RiftboundStack,
} from "./support/riftbound-stack";
import { openSettingsSection } from "./support/settings";

test.describe.configure({ mode: "default", timeout: 120_000 });
// A trace, screenshot or video would keep cookie headers and the OAuth callback URL (code and state) of the sign-in walk.
test.use({
  trace: "off",
  screenshot: "off",
  video: "off",
  actionTimeout: 15_000,
});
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

/** Calls the Riftbound API as the page's collector and returns the answer's body. */
async function api(page: Page, path: string, data: object) {
  const response = await page.request.post(
    `${stack.origin}/api/riftbound${path}`,
    {
      headers: { origin: stack.origin },
      data: { ...data, idempotency_key: crypto.randomUUID() },
    }
  );
  expect(response.ok(), path).toBe(true);
  return response.json();
}
/** Signs in and opens, from Decks, a Deck that holds 4 copies its Deck List no longer asks for and lacks 2 others. */
async function openDeckFromDecks(page: Page) {
  await stack.signIn(page, "/riftbound");
  const sprite = editions["Alpha Sprite|P-7"][0];
  const knight = editions["Synthetic Knight|002/100"][0];
  const deck = (await api(page, "/decks", { name: "Back deck" })).location.id;
  await api(page, "/holdings/batch", {
    location_id: deck,
    items: [{ edition_id: sprite, quantity: "4" }],
  });
  const [{ revision }] = await stack.query(
    "SELECT revision::int AS revision FROM deck_list WHERE deck_id = $1",
    [deck]
  );
  await api(page, `/decks/${deck}/deck-list/changes`, {
    revision,
    changes: [
      { edition_id: sprite, quantity: "0" },
      { edition_id: knight, quantity: "2" },
    ],
  });
  await page.goto("about:blank");
  await page.goto(`${stack.entry}#riftbound:section=decks`);
  await page
    .getByRole("button", { name: /Back deck/ })
    .first()
    .click();
  await expect(page).toHaveURL(new RegExp(`deck=${deck}`));
  await expect(
    page.getByRole("button", { name: "Put Away All", exact: true })
  ).toBeVisible();
}
const account = (page: Page) =>
  page.getByRole("button", { name: "Account", exact: true });
const accountSheet = (page: Page) =>
  page.getByRole("dialog", { name: "Account", exact: true });
const settingsTitle = (page: Page) =>
  page.getByRole("heading", { level: 1, name: "Settings", exact: true });

for (const width of [1280, 375]) {
  test.describe(`at ${width}`, () => {
    test.beforeEach(async ({ page }) => {
      await page.setViewportSize({ width, height: 812 });
    });

    test(`Back closes a Deck's panels and stays on the Deck, Forward doesn't reopen them, and Escape leaves no step, at ${width}`, async ({
      page,
    }) => {
      await openDeckFromDecks(page);
      const deck = page.url();
      const button = (name: string | RegExp) =>
        page.getByRole("button", { name, exact: true });
      const press = async (opener: Locator) => {
        await opener.click();
        return opener;
      };
      const panels: {
        name: string | RegExp;
        /** Opens it and returns the button that did. */
        open: () => Promise<Locator>;
      }[] = [
        {
          name: "Complete Deck",
          open: () => press(button(/^Complete Deck \d+$/)),
        },
        {
          name: "Export",
          open: () => headerAction(page, "Export"),
        },
        {
          name: /^Put Away /,
          open: () => press(button("Put Away All")),
        },
        {
          name: "Delete Deck",
          open: async () => {
            const more = await press(button("More Deck actions"));
            await page
              .getByRole("menuitem", { name: "Delete Deck…", exact: true })
              .click();
            return more;
          },
        },
        ...(width < 640
          ? [
              {
                name: "Account",
                open: () => press(account(page)),
              },
            ]
          : []),
      ];
      for (const { name, open } of panels) {
        const panel = page.getByRole("dialog", { name });
        const opener = await open();
        await expect(panel).toBeVisible();
        await page.goBack();
        await expect(panel).toHaveCount(0);
        await expect(page).toHaveURL(deck);
        await expect(opener).toBeFocused();
        await page.goForward();
        await layerEntryGone(page);
        await expect(page).toHaveURL(deck);
        await expect(panel).toHaveCount(0);

        await open();
        await expect(panel).toBeVisible();
        await page.keyboard.press("Escape");
        await expect(panel).toHaveCount(0);
        await layerEntryGone(page);
      }
      // One Back leaves the Deck: nothing was left behind.
      await page.goBack();
      await expect(page).toHaveURL(/section=decks$/);
    });

    test(`Put Away confirmed, and a Deck deleted, leave no step behind, at ${width}`, async ({
      page,
    }) => {
      await openDeckFromDecks(page);
      const deck = page.url();
      await page
        .getByRole("button", { name: "Put Away All", exact: true })
        .click();
      const panel = page.getByRole("dialog");
      await panel
        .getByRole("button", { name: "Unsorted", exact: true })
        .click();
      await panel
        .getByRole("button", { name: "Put Away 4 Copies", exact: true })
        .click();
      await expect(page.getByText(/^Put away 4 copies/)).toBeVisible();
      await expect(panel).toHaveCount(0);
      await layerEntryGone(page);
      await expect(page).toHaveURL(deck);
      await page.goBack();
      await expect(page).toHaveURL(/section=decks$/);

      await page
        .getByRole("button", { name: /Back deck/ })
        .first()
        .click();
      await expect(page).toHaveURL(deck);
      await page
        .getByRole("button", { name: "More Deck actions", exact: true })
        .click();
      await page
        .getByRole("menuitem", { name: "Delete Deck…", exact: true })
        .click();
      const name = panel.getByRole("textbox");
      if (await name.count()) await name.fill("Back deck");
      await panel
        .getByRole("button", { name: "Delete Deck", exact: true })
        .click();
      await expect(panel).toHaveCount(0);
      await expect(page).not.toHaveURL(deck);
      await layerEntryGone(page);
      await expect(page).toHaveURL(/section=decks/);
      await expect(page.getByRole("button", { name: /Back deck/ })).toHaveCount(
        0
      );
    });

    test(`Back closes Move${width < 640 ? " and the Locations drawer" : ""} and stays in the Collection, at ${width}`, async ({
      page,
    }) => {
      await stack.signIn(page, "/riftbound");
      const unsorted = (await page.request
        .get(`${stack.origin}/api/riftbound/location-tree`)
        .then((response) => response.json())) as {
        locations: { id: string; name: string }[];
      };
      const shelf = (
        await api(page, "/location-tree", {
          name: "Shelf",
          parent_id: null,
          parent_version: null,
        })
      ).location.id;
      await api(page, "/holdings/batch", {
        location_id: unsorted.locations.find((l) => l.name === "Unsorted")!.id,
        items: [{ edition_id: editions["Alpha Sprite|P-7"][0], quantity: "1" }],
      });
      await page.goto("about:blank");
      await page.goto(`${stack.entry}#riftbound:section=collection`);
      const tile = page.getByRole("button", {
        name: "Alpha Sprite, OGN P-7, Normal, Unsorted",
        exact: true,
      });
      await expect(tile).toBeVisible();
      if (width < 640) {
        const collection = page.url();
        const opener = page.getByRole("button", {
          name: "Locations",
          exact: true,
        });
        const drawer = page.getByRole("dialog", { name: "Locations" });
        await opener.click();
        await expect(drawer).toBeVisible();
        await page.goBack();
        await expect(drawer).toHaveCount(0);
        await expect(opener).toBeFocused();
        await expect(page).toHaveURL(collection);

        // A Location chosen there is one step from the page the drawer was opened on.
        await opener.click();
        await drawer.getByRole("link", { name: "Shelf", exact: true }).click();
        await expect(page).toHaveURL(new RegExp(`location=${shelf}`));
        await expect(drawer).toHaveCount(0);
        await layerEntryGone(page);
        await page.goBack();
        await expect(page).toHaveURL(collection);
        await expect(drawer).toHaveCount(0);
        await expect(tile).toBeVisible();
      }
      const collection = page.url();
      await tile.click();
      if (width < 640)
        await page
          .getByRole("dialog")
          .getByRole("button", { name: "Move…", exact: true })
          .click();
      else {
        await page
          .getByRole("button", { name: "Actions", exact: true })
          .click();
        await page
          .getByRole("menuitem", { name: "Move…", exact: true })
          .click();
      }
      const move = page.getByRole("dialog", { name: "Move 1 Copy" });
      await expect(move).toBeVisible();
      await page.goBack();
      await expect(move).toHaveCount(0);
      await expect(page).toHaveURL(collection);
      await expect(tile).toBeVisible();
    });

    test(`a reload with a panel open shows the page without it, and one Back leaves, at ${width}`, async ({
      page,
    }) => {
      await openDeckFromDecks(page);
      const deck = page.url();
      await page.getByRole("button", { name: /^Complete Deck \d+$/ }).click();
      await expect(page.getByRole("dialog")).toBeVisible();
      await page.reload();
      await expect(
        page.getByRole("button", { name: /^Complete Deck \d+$/ })
      ).toBeVisible();
      await expect(page.getByRole("dialog")).toHaveCount(0);
      await layerEntryGone(page);
      await expect(page).toHaveURL(deck);
      await page.goBack();
      await expect(page).toHaveURL(/section=decks$/);
    });

    test(`Complete Deck's link to the Want List opens it, and Back returns to the Deck, at ${width}`, async ({
      page,
    }) => {
      await openDeckFromDecks(page);
      const deck = page.url();
      await page.getByRole("button", { name: /^Complete Deck \d+$/ }).click();
      await page
        .getByRole("dialog", { name: "Complete Deck" })
        .getByRole("button", { name: "Open in Want List" })
        .click();
      await expect(page).toHaveURL(/want/);
      await expect(page.getByRole("dialog")).toHaveCount(0);
      await page.goBack();
      await expect(page).toHaveURL(deck);
      await expect(page.getByRole("dialog")).toHaveCount(0);
      await page.goBack();
      await expect(page).toHaveURL(/section=decks$/);
    });
  });
}

test("Back over the phone Account sheet keeps a half-typed name and the page's place, and its Settings item opens Settings", async ({
  page,
}) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await stack.signIn(page, "/riftbound");
  await page.goto("about:blank");
  await page.goto(stack.entry);
  await expect(page.locator("[data-edition-id]").first()).toBeVisible();
  const catalog = page.url();
  await expect(async () => {
    await page.evaluate(() => window.scrollTo(0, 300));
    expect(await page.evaluate(() => window.scrollY)).toBe(300);
  }).toPass();
  await account(page).click();
  await expect(accountSheet(page)).toBeVisible();
  await page.goBack();
  await expect(accountSheet(page)).toHaveCount(0);
  await expect(account(page)).toBeFocused();
  await expect(page).toHaveURL(catalog);
  expect(await page.evaluate(() => window.scrollY)).toBe(300);
  // The page under it scrolls again.
  await page.evaluate(() => window.scrollTo(0, 400));
  expect(await page.evaluate(() => document.body.style.overflow)).toBe("");

  await account(page).click();
  await accountSheet(page).getByRole("button", { name: "Settings" }).click();
  await expect(settingsTitle(page)).toBeFocused();
  await expect(accountSheet(page)).toHaveCount(0);
  await openSettingsSection(page, "Privacy");
  const name = page.getByRole("textbox", { name: "Display Name", exact: true });
  await name.fill("Ash Ket");
  const settings = page.url();
  await account(page).click();
  await expect(accountSheet(page)).toBeVisible();
  await page.goBack();
  await expect(accountSheet(page)).toHaveCount(0);
  await expect(page).toHaveURL(settings);
  await expect(name).toHaveValue("Ash Ket");
  await page.goBack();
  await expect(page).toHaveURL(catalog);
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(400);
});
