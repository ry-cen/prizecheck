// Cross-tab staleness for the connected Riftbound Collection and Decks (#748, M6 item 10 in #683), against a disposable
// migrated Riftbound database through the TEST-ONLY signing relay (web/tests/support/riftbound-stack.ts). Two pages in one
// browser context are two tabs of one collector: a change made in one marks the other stale, at once when the writing tab
// reads the change back and otherwise when the collector comes back to the other tab, and Reload there shows it.
// The relay, not the session, chooses the principal, so the other-collector test switches it between steps. Its tabs are
// in two browser contexts, which share no channel, so it proves only that a tab reading its own collector's revision
// never shows another collector's change. One context holds one session, so two collectors' tabs cannot share a browser
// here; the unit tests check that the channel is named for the collector.
import { expect, test, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { fakeSignIn } from "./support/sign-in";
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
let owner: string;
test.beforeEach(() => {
  stack.relay.mode = "sign";
  owner = `riftbound-collector-${randomUUID()}`;
  stack.relay.principal = owner;
});

const COLLECTION = "#riftbound:section=collection";
const DECKS = "#riftbound:section=decks";
const SPRITE = "Alpha Sprite, OGN P-7, Normal";
const STALE = "Your collection has changed since this view loaded.";
const knight = () => editions["Synthetic Knight|002/100"][0];

const signIn = (page: Page) =>
  fakeSignIn(page, {
    origin: stack.origin,
    sanitized: true,
    databaseUrl: stack.authDatabaseUrl,
  });
const open = async (page: Page, hash = "") => {
  await page.goto("about:blank");
  await page.goto(stack.entry + hash);
};
const phone = (page: Page) => page.viewportSize()!.width < 640;
const notifications = (page: Page) =>
  page.getByRole("region", { name: "Notifications" });
const navigation = (page: Page) =>
  page.getByRole("navigation", {
    name: phone(page) ? "Mobile navigation" : "Main navigation",
  });
const toSection = (page: Page, name: "Collection" | "Decks") =>
  navigation(page).getByRole("button", { name, exact: true }).click();
/** The stale banner's message on the view shown; a hidden view's own banner waits until it is shown. */
const banner = (page: Page) =>
  page.getByRole("status").filter({ hasText: STALE });
const reload = (page: Page) =>
  page.getByRole("button", { name: "Reload", exact: true });
/** Records, from now on, whether the Collection is ever shown with the banner, if only for one frame. */
const watchCollectionBanner = (page: Page) =>
  page.evaluate((stale) => {
    const seen = window as unknown as { collectionBannerSeen: boolean };
    seen.collectionBannerSeen = false;
    new MutationObserver(() => {
      const banner = document.querySelector(
        "[data-collection-content] [data-collection-stale-banner]"
      );
      if (banner?.textContent?.includes(stale) && !banner.closest("[hidden]"))
        seen.collectionBannerSeen = true;
    }).observe(document.body, {
      subtree: true,
      childList: true,
      characterData: true,
      attributes: true,
    });
  }, STALE);
const collectionBannerSeen = (page: Page) =>
  page.evaluate(
    () =>
      (window as unknown as { collectionBannerSeen: boolean })
        .collectionBannerSeen
  );

/** The collector comes back to the tab: the app reads the revision again, as a focused window does. */
async function focus(page: Page) {
  const probe = page.waitForResponse((answer) =>
    answer.url().endsWith("/api/riftbound/collection/revision")
  );
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  expect((await probe).status()).toBe(200);
}

/** Adds copies of a Catalog card to Unsorted from its details, and waits for the confirmation. */
async function add(page: Page, card: string, copies: number) {
  await page
    .getByRole("region", { name: "Catalog results" })
    .getByRole("button", { name: card, exact: true })
    .click();
  await page
    .getByRole("button", { name: "Add to Collection", exact: true })
    .click();
  const dialog = page.getByRole("dialog", {
    name: "Add to Collection",
    exact: true,
  });
  for (let n = 1; n < copies; n++)
    await dialog
      .getByRole("button", { name: "Increase Quantity", exact: true })
      .click();
  await dialog
    .getByRole("button", { name: `Add ${copies} copies`, exact: true })
    .click();
  await expect(notifications(page)).toContainText(
    `Added ${copies} copies to Unsorted`
  );
}

/** Creates a Deck from the Decks page's New Deck dialog. */
async function createDeck(page: Page, name: string) {
  await page.getByRole("button", { name: "New Deck", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "New Deck", exact: true });
  await dialog
    .getByRole("textbox", { name: "Deck name", exact: true })
    .fill(name);
  await dialog
    .getByRole("button", { name: "Create Deck", exact: true })
    .click();
  await expect(dialog).toBeHidden();
}

/** Adds copies to Unsorted through the Riftbound API from the page, as another device would. */
async function addElsewhere(page: Page, edition: string, copies: number) {
  const status = await page.evaluate(
    async ({ edition, copies }) => {
      const tree = await (await fetch("/api/riftbound/location-tree")).json();
      const unsorted = tree.locations.find(
        (l: { name: string; parent_id: string | null }) =>
          l.name === "Unsorted" && l.parent_id === null
      );
      const response = await fetch("/api/riftbound/holdings/batch", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          location_id: unsorted.id,
          items: [{ edition_id: edition, quantity: String(copies) }],
          idempotency_key: crypto.randomUUID(),
        }),
      });
      return response.status;
    },
    { edition, copies }
  );
  expect(status).toBeLessThan(300);
}

for (const width of [1280, 390]) {
  test.describe(`at ${width}`, () => {
    test.beforeEach(async ({ page }) => {
      await page.setViewportSize({ width, height: 844 });
    });

    test(`a change in another tab marks the Collection and the Decks stale, and Reload shows it, at ${width}`, async ({
      page,
      context,
    }) => {
      await signIn(page);
      const other = await context.newPage();
      await other.setViewportSize({ width, height: 844 });
      await open(other, COLLECTION);
      await expect(
        other.getByText("No cards in your Collection yet.")
      ).toBeVisible();
      await expect(banner(other)).toBeHidden();

      // An Add from this tab's Catalog shows in the other tab's Collection when the collector comes back to it; that
      // tab keeps what it showed until Reload.
      await open(page);
      await add(page, SPRITE, 2);
      await focus(other);
      await expect(banner(other)).toBeVisible();
      await expect(
        other.getByText("No cards in your Collection yet.")
      ).toBeVisible();
      await expect(banner(page)).toBeHidden();
      await reload(other).click();
      await expect(other.getByText("2 copies · 1 edition")).toBeVisible();
      await expect(banner(other)).toBeHidden();
      await expect(other.locator("[data-collection-content] h1")).toBeFocused();

      // A new Deck in this tab marks the other tab's Decks stale at once: this tab reads its Decks again and shares the
      // revision it read, and shows no banner itself.
      await toSection(other, "Decks");
      await expect(
        other.getByText("No Decks yet. Create your first Deck.")
      ).toBeVisible();
      await toSection(page, "Decks");
      await createDeck(page, "Shared deck");
      await expect(banner(other)).toBeVisible();
      await expect(banner(page)).toBeHidden();
      await expect(
        other.getByText("No Decks yet. Create your first Deck.")
      ).toBeVisible();
      await reload(other).click();
      await expect(
        other.getByRole("button", {
          name: "Shared deck 0 cards in this Deck",
          exact: true,
        })
      ).toBeVisible();
      await expect(banner(other)).toBeHidden();

      // A change from another device shows when the collector comes back to the tab, on the Want List too.
      await other.getByRole("tab", { name: "Want List", exact: true }).click();
      await expect(
        other.getByRole("heading", { name: "Want List", exact: true })
      ).toBeVisible();
      await addElsewhere(page, knight(), 1);
      await expect(banner(other)).toBeHidden();
      await focus(other);
      await expect(banner(other)).toBeVisible();
      const reread = other.waitForResponse((answer) =>
        answer.url().includes("/api/riftbound/want-list")
      );
      await reload(other).click();
      expect((await reread).status()).toBe(200);
      await expect(banner(other)).toBeHidden();

      // The Collection, hidden meanwhile, shows the other device's copy when it is shown again.
      await toSection(other, "Collection");
      await expect(other.getByText("3 copies · 2 editions")).toBeVisible();
      await expect(banner(other)).toBeHidden();

      // A Collection shown again after another page reads again quietly, as Pokémon's does: a change from another
      // device seen while it was hidden never shows the banner on it, not even until the new answer lands.
      await toSection(other, "Decks");
      await addElsewhere(page, knight(), 1);
      await focus(other);
      await expect(banner(other)).toBeVisible();
      await watchCollectionBanner(other);
      await toSection(other, "Collection");
      await expect(other.getByText("4 copies · 2 editions")).toBeVisible();
      await expect(banner(other)).toBeHidden();
      expect(await collectionBannerSeen(other)).toBe(false);
    });

    test(`another collector's tab never goes stale at ${width}`, async ({
      page,
      browser,
    }) => {
      const first = owner;
      const second = `riftbound-collector-${randomUUID()}`;
      const context = await browser.newContext({
        viewport: { width, height: 844 },
      });
      try {
        const other = await context.newPage();
        await signIn(other);
        stack.relay.principal = second;
        await open(other, COLLECTION);
        await expect(
          other.getByText("No cards in your Collection yet.")
        ).toBeVisible();

        stack.relay.principal = first;
        await signIn(page);
        await open(page);
        await add(page, SPRITE, 2);

        stack.relay.principal = second;
        await focus(other);
        await expect(banner(other)).toBeHidden();
        await expect(
          other.getByText("No cards in your Collection yet.")
        ).toBeVisible();
      } finally {
        await context.close();
      }
    });
  });
}
