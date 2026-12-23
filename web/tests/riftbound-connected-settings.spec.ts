// The connected Riftbound Settings page (#944) against a disposable migrated Riftbound database through the real gateway
// (web/tests/support/riftbound-stack.ts): the account menu opens it, its choice is saved to the collector's account, and
// Riftbound's Want List follows it while Pokémon's own setting stays as it was. The second device is another browser
// context, signed in to a session of its own as the same collector. riftbound-connected-sign-ins.spec.ts covers Sign-Ins.
import { expect, test, type Page } from "@playwright/test";
import { expectPageChecks } from "./support/page-check";
import {
  startRiftboundStack,
  type RiftboundStack,
} from "./support/riftbound-stack";
import { openSettingsSection, sectionToggle } from "./support/settings";
import { fakeSignIn } from "./support/sign-in";
import { expectTouchTarget } from "./support/touch-target";

test.describe.configure({ mode: "serial", timeout: 120_000 });
// A trace, screenshot or video would keep cookie headers and the OAuth callback URL (code and state) of the sign-in walk.
test.use({ trace: "off", screenshot: "off", video: "off" });
let stack: RiftboundStack;
let sprite: string;
let noSnapshot: string | undefined;
test.beforeAll(async () => {
  test.setTimeout(180_000);
  // Playwright's automatic page snapshot keeps the fake consent page's callback URL; off for this file's tests.
  noSnapshot = process.env.PLAYWRIGHT_NO_COPY_PROMPT;
  process.env.PLAYWRIGHT_NO_COPY_PROMPT = "1";
  stack = await startRiftboundStack();
  sprite = stack.seed("populated")["Alpha Sprite|P-7"][0];
});
test.afterAll(async () => {
  if (noSnapshot === undefined) delete process.env.PLAYWRIGHT_NO_COPY_PROMPT;
  else process.env.PLAYWRIGHT_NO_COPY_PROMPT = noSnapshot;
  await stack?.stop();
});

const EVERY_DECK = "Every Deck Built at Once";
const ONE_DECK = "One Deck at a Time";
const WANT_LIST = "#riftbound:section=decks&deck=&want=";

const open = async (page: Page, hash = "") => {
  await page.goto("about:blank");
  await page.goto(stack.entry + hash);
};
const phone = (page: Page) => page.viewportSize()!.width < 640;
const navigation = (page: Page) =>
  page.getByRole("navigation", {
    name: phone(page) ? "Mobile navigation" : "Main navigation",
  });
const title = (page: Page) =>
  page.getByRole("heading", { level: 1, name: "Settings", exact: true });
const counting = (page: Page) =>
  page.getByRole("group", { name: "Want List Counting" });
const option = (page: Page, name: string) =>
  counting(page).getByRole("radio", { name });

/** Chooses how the Want List counts, by the option's label as a finger would, and waits until it is saved. */
async function choose(page: Page, name: string) {
  await counting(page).getByText(name, { exact: true }).click();
  await expect(
    page.getByRole("region", { name: "Decks" }).getByRole("status")
  ).toHaveText(`Want List counting set to ${name}.`);
  await expect(option(page, name)).toBeChecked();
}

/** Opens Settings from the account menu, or on a phone the account sheet. */
async function openFromAccount(page: Page) {
  await page.getByRole("button", { name: "Account", exact: true }).click();
  if (phone(page))
    await page
      .getByRole("dialog", { name: "Account" })
      .getByRole("button", { name: "Settings", exact: true })
      .click();
  else
    await page.getByRole("menuitem", { name: "Settings", exact: true }).click();
  await expect(title(page)).toBeFocused();
}

/** The Want List names the counting it uses and shows the copies to get under it. */
async function expectWantList(page: Page, name: string, toGet: string) {
  await expect(page.getByText(`Counting: ${name}.`)).toBeVisible();
  await expect(page.getByText(toGet, { exact: true })).toBeVisible();
}

/** Calls the Riftbound API from the page and returns the answer's body. */
async function api(page: Page, method: string, path: string, body?: object) {
  const answer = await page.evaluate(
    async ({ method, path, body }) => {
      const response = await fetch(`/api/riftbound${path}`, {
        method,
        ...(body && {
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            ...body,
            idempotency_key: crypto.randomUUID(),
          }),
        }),
      });
      return { status: response.status, body: await response.json() };
    },
    { method, path, body }
  );
  expect(answer.status).toBeLessThan(300);
  return answer.body;
}

/** Two Decks that each list 3 copies of a card the collector owns 2 of: 4 to get built at once, 1 one at a time. */
async function shareCopies(page: Page) {
  const tree = await api(page, "GET", "/location-tree");
  await api(page, "POST", "/holdings/batch", {
    location_id: tree.locations.find(
      (location: { name: string }) => location.name === "Unsorted"
    ).id,
    items: [{ edition_id: sprite, quantity: "2" }],
  });
  for (const name of ["Morning deck", "Evening deck"]) {
    const { location } = await api(page, "POST", "/decks", { name });
    await api(page, "POST", `/decks/${location.id}/deck-list/changes`, {
      revision: 1,
      changes: [{ edition_id: sprite, quantity: "3" }],
    });
  }
}

/** Pokémon's own settings for this collector, as its API answers them. */
async function pokemonSettings(page: Page) {
  const response = await page.request.get(`${stack.origin}/api/settings`);
  expect(response.status()).toBe(200);
  return response.json();
}

for (const width of [1280, 390]) {
  test.describe(`at ${width}`, () => {
    test.beforeEach(async ({ page }) => {
      await page.setViewportSize({ width, height: 844 });
    });

    test(`the account menu opens Settings with its sections folded, and every main tab leaves it, at ${width}`, async ({
      page,
    }) => {
      await stack.signIn(page);
      await open(page);
      await openFromAccount(page);
      expect(page.url()).toContain("section=settings");
      for (const name of ["Decks", "Sign-Ins"])
        await expect(sectionToggle(page, name)).toHaveAttribute(
          "aria-expanded",
          "false"
        );
      await expect(sectionToggle(page, "Decks")).toHaveAccessibleDescription(
        `Want List counting: ${EVERY_DECK}`
      );
      await expect(sectionToggle(page, "Sign-Ins")).toHaveAccessibleDescription(
        "Connected: Google"
      );
      await expect(counting(page)).toBeHidden();
      await expect(navigation(page).locator("[aria-current]")).toHaveCount(0);
      await expectPageChecks(page, "Riftbound Settings, folded");

      await openSettingsSection(page, "Decks");
      await expect(option(page, EVERY_DECK)).toBeChecked();
      await expectPageChecks(page, "Riftbound Settings, open");
      if (phone(page)) {
        await expectTouchTarget(sectionToggle(page, "Decks"));
        for (const name of [EVERY_DECK, ONE_DECK])
          await expectTouchTarget(
            counting(page).getByText(name, { exact: true })
          );
        await page
          .getByRole("button", { name: "Account", exact: true })
          .click();
        const sheet = page.getByRole("dialog", { name: "Account" });
        await expect(
          sheet.getByRole("button", { name: "Settings", exact: true })
        ).toHaveAttribute("aria-current", "page");
        await page.keyboard.press("Escape");
      }

      const skip = page.getByRole("link", { name: "Skip to Content" });
      await skip.focus();
      await page.keyboard.press("Enter");
      await expect(title(page)).toBeFocused();

      for (const name of ["Collection", "Decks", "Catalog"]) {
        const tab = navigation(page).getByRole("button", { name, exact: true });
        await tab.click();
        await expect(tab).toHaveAttribute("aria-current", "page");
        await expect(title(page)).toHaveCount(0);
        await page.goBack();
        await expect(title(page)).toBeVisible();
      }
    });

    test(`the choice follows the collector to another device and changes Riftbound's Want List only, at ${width}`, async ({
      page,
      browser,
    }) => {
      const owner = await stack.signIn(page);
      await open(page);
      await shareCopies(page);
      const pokemon = await pokemonSettings(page);
      expect(pokemon.want_list_counting).toBe("all_at_once");
      await open(page, WANT_LIST);
      await expectWantList(page, EVERY_DECK, "4 cards");

      await openFromAccount(page);
      await openSettingsSection(page, "Decks");
      await choose(page, ONE_DECK);
      await page.reload();
      await openSettingsSection(page, "Decks");
      await expect(option(page, ONE_DECK)).toBeChecked();
      await navigation(page)
        .getByRole("button", { name: "Decks", exact: true })
        .click();
      await page.getByRole("tab", { name: "Want List", exact: true }).click();
      await expectWantList(page, ONE_DECK, "1 card");

      // The collector's other device shows the choice, and changes it back.
      const context = await browser.newContext({
        viewport: { width, height: 844 },
      });
      try {
        await stack.pictures.install(context);
        const other = await context.newPage();
        await fakeSignIn(other, { origin: stack.origin, sanitized: true });
        const session = await other.request.get(`${stack.origin}/auth/session`);
        expect((await session.json()).userId).toBe(owner);
        await open(other, "#riftbound:section=settings");
        await openSettingsSection(other, "Decks");
        await expect(option(other, ONE_DECK)).toBeChecked();
        await choose(other, EVERY_DECK);
      } finally {
        await context.close();
      }

      // The Want List's link opens the section with its heading focused, where the other device's choice shows.
      const link = page.getByRole("link", {
        name: "Change it in Settings",
        exact: true,
      });
      await link.click();
      await expect(title(page)).toBeVisible();
      await expect(sectionToggle(page, "Decks")).toHaveAttribute(
        "aria-expanded",
        "true"
      );
      await expect(
        page.getByRole("heading", { level: 2, name: "Decks", exact: true })
      ).toBeFocused();
      await expect(option(page, EVERY_DECK)).toBeChecked();
      await page.goBack();
      await expectWantList(page, EVERY_DECK, "4 cards");

      // Back from Settings reads the Want List again, so it counts the new way.
      await link.click();
      await choose(page, ONE_DECK);
      await page.goBack();
      await expectWantList(page, ONE_DECK, "1 card");

      expect(await pokemonSettings(page)).toEqual(pokemon);
    });
  });
}
