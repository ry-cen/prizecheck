// The Sign-Ins section of the connected Riftbound Settings page (#944), through the real gateway and the OAuth test fake
// on the spec-level stack (web/tests/support/riftbound-stack.ts): the list, connecting and removing a sign-in, and the
// return to the Settings of the game Connect was pressed in, whether it worked, was cancelled or was refused.
import { expect, test, type Page } from "@playwright/test";
import { Pool } from "pg";
import { expectPageChecks } from "./support/page-check";
import {
  startRiftboundStack,
  type RiftboundStack,
} from "./support/riftbound-stack";
import { openSettingsSection, sectionToggle } from "./support/settings";
import { expectTouchTarget } from "./support/touch-target";

test.describe.configure({ mode: "serial", timeout: 120_000 });
// A trace, screenshot or video would keep cookie headers and the OAuth callback URL (code and state) of the walks.
test.use({ trace: "off", screenshot: "off", video: "off" });
const OWNER_EMAIL = process.env.OWNER_EMAIL || "owner@example.test";
const OTHER = "riftbound-sign-ins-spec-other-collector";
// The fake's newcomer identity's Discord account id (auth/testing/oauth-fake/core.ts).
const NEWCOMER_DISCORD = "100000000000000003";
let stack: RiftboundStack;
/** The gateway's own database, where accounts and sessions are. */
let pool: Pool;
let noSnapshot: string | undefined;
test.beforeAll(async () => {
  test.setTimeout(180_000);
  // Playwright's automatic page snapshot keeps the fake consent page's callback URL; off for this file's tests.
  noSnapshot = process.env.PLAYWRIGHT_NO_COPY_PROMPT;
  process.env.PLAYWRIGHT_NO_COPY_PROMPT = "1";
  pool = new Pool({ connectionString: process.env.DATABASE_URL });
  stack = await startRiftboundStack();
});
test.afterAll(async () => {
  if (noSnapshot === undefined) delete process.env.PLAYWRIGHT_NO_COPY_PROMPT;
  else process.env.PLAYWRIGHT_NO_COPY_PROMPT = noSnapshot;
  await pool?.end();
  await stack?.stop();
});

const phone = (page: Page) => page.viewportSize()!.width < 640;
const heading = (page: Page) =>
  page.getByRole("heading", { level: 2, name: "Sign-Ins", exact: true });
const signIns = (page: Page) =>
  page.getByRole("region", { name: "Your sign-ins" });
const row = (page: Page, provider: string) =>
  signIns(page).getByRole("listitem").filter({ hasText: provider });
const connect = (page: Page) =>
  signIns(page).getByRole("link", { name: "Connect Discord" });
const removeButtons = (page: Page) =>
  signIns(page).getByRole("button", { name: /^Remove/ });

/** The fake consent page picks this identity for the next provider step (the page's links carry none). */
async function chooseIdentity(page: Page, identity: string) {
  await page
    .context()
    .addCookies([
      { name: "fake_oauth_identity", value: identity, url: stack.origin },
    ]);
}

/** Signs a new collector in with Google alone and opens Riftbound's Settings at Sign-Ins from the account menu. */
async function openSignIns(page: Page): Promise<string> {
  const owner = await stack.signIn(page, "/riftbound");
  await page.getByRole("button", { name: "Account", exact: true }).click();
  if (phone(page))
    await page
      .getByRole("dialog", { name: "Account" })
      .getByRole("button", { name: "Settings", exact: true })
      .click();
  else
    await page.getByRole("menuitem", { name: "Settings", exact: true }).click();
  await openSettingsSection(page, "Sign-Ins");
  return owner;
}

/** Riftbound's Settings with Sign-Ins open, at an address with nothing left of the return. */
async function expectAtSignIns(page: Page) {
  await expect(
    page.getByRole("heading", { level: 1, name: "Settings", exact: true })
  ).toBeVisible();
  await expect(sectionToggle(page, "Sign-Ins")).toHaveAttribute(
    "aria-expanded",
    "true"
  );
  const address = await page.evaluate(() => ({
    page: location.origin + location.pathname,
    query: location.search,
    hash: location.hash,
  }));
  expect(address).toEqual({
    page: stack.entry,
    query: "",
    hash: expect.stringContaining("section=settings&settings=sign-ins&"),
  });
}

/** Presses Connect Discord and waits for the message its return shows, which takes the focus. */
async function connectRefused(page: Page, message: string) {
  await connect(page).click();
  const alert = page.getByRole("alert").filter({ hasText: message });
  await expect(alert).toBeFocused({ timeout: 15_000 });
  await expectAtSignIns(page);
  return alert;
}

for (const width of [1280, 390]) {
  test.describe(`at ${width}`, () => {
    test.beforeEach(async ({ page }) => {
      await page.setViewportSize({ width, height: 844 });
    });

    test(`lists, connects and removes sign-ins, never offering to remove the last, at ${width}`, async ({
      page,
    }) => {
      await openSignIns(page);
      await expect(signIns(page)).toContainText(
        `Your account email: ${OWNER_EMAIL}`
      );
      await expect(row(page, "Google")).toContainText("Connected");
      await expect(row(page, "Discord")).toContainText("Not connected");
      await expect(removeButtons(page)).toHaveCount(0);
      await expectPageChecks(page, "Riftbound Settings, one sign-in");
      if (phone(page)) {
        await expectTouchTarget(sectionToggle(page, "Sign-Ins"));
        await expectTouchTarget(connect(page));
      }

      await chooseIdentity(page, "different-email");
      await connect(page).click();
      await expect(sectionToggle(page, "Sign-Ins")).toHaveAccessibleDescription(
        "Connected: Google, Discord",
        { timeout: 15_000 }
      );
      await expect(heading(page)).toBeFocused();
      await expectAtSignIns(page);
      await expect(row(page, "Discord")).toContainText("Connected");
      const remove = signIns(page).getByRole("button", {
        name: "Remove Discord",
      });
      await expect(removeButtons(page)).toHaveCount(2);
      await expectPageChecks(page, "Riftbound Settings, two sign-ins");
      if (phone(page)) await expectTouchTarget(remove);

      await remove.click();
      await expect(signIns(page).getByRole("status")).toHaveText(
        "Discord sign-in removed."
      );
      await expect(connect(page)).toBeVisible();
      await expect(removeButtons(page)).toHaveCount(0);
    });

    test(`a consent cancelled at the provider comes back with its message once, at ${width}`, async ({
      page,
    }) => {
      await openSignIns(page);
      await chooseIdentity(page, "cancel");
      await connectRefused(page, "Sign-in was cancelled.");
      await expect(row(page, "Discord")).toContainText("Not connected");
      await expectPageChecks(page, "Riftbound Settings, a cancelled Connect");

      await page.reload();
      await expect(heading(page)).toBeFocused();
      await expect(row(page, "Google")).toContainText("Connected");
      await expect(page.getByRole("alert")).toHaveCount(0);
      await expectAtSignIns(page);
    });

    test(`refuses a sign-in another collector holds, without naming them, at ${width}`, async ({
      page,
    }) => {
      await pool.query('DELETE FROM "user" WHERE id=$1', [OTHER]);
      await pool.query(
        `INSERT INTO "user"(id, name, email, "emailVerified") VALUES ($1, 'Other', 'riftbound-sign-ins-other@example.test', true)`,
        [OTHER]
      );
      try {
        await pool.query(
          `INSERT INTO account(id, "accountId", "providerId", "userId", "updatedAt") VALUES ($1, $2, 'discord', $3, now())`,
          [`${OTHER}-discord`, NEWCOMER_DISCORD, OTHER]
        );
        await openSignIns(page);
        await chooseIdentity(page, "newcomer");
        const alert = await connectRefused(
          page,
          "That Discord sign-in is already connected to a different PrizeCheck account."
        );
        const main = page.locator("[data-settings-content]");
        await expect(main).not.toContainText("riftbound-sign-ins-other");
        await expect(main).not.toContainText("newcomer");
        await expect(connect(page)).toBeVisible();
        const back = alert.getByRole("button", { name: "Back to Sign-Ins" });
        if (phone(page)) await expectTouchTarget(back);
        await back.click();
        await expect(alert).toHaveCount(0);
        await expect(heading(page)).toBeFocused();
      } finally {
        await pool.query('DELETE FROM "user" WHERE id=$1', [OTHER]);
      }
    });

    test(`asks a stale session to sign in again, then returns to Riftbound's Settings, at ${width}`, async ({
      page,
    }) => {
      const owner = await openSignIns(page);
      await pool.query(
        `UPDATE session SET "createdAt"=now()-interval '25 hours' WHERE "userId"=$1`,
        [owner]
      );
      const alert = await connectRefused(
        page,
        "For your security, sign in again to change your sign-ins."
      );
      const again = alert.getByRole("button", { name: "Sign In Again" });
      if (phone(page)) await expectTouchTarget(again);
      await again.click();
      await expect(page).toHaveURL(
        `${stack.origin}/sign-in?next=%2Friftbound%3Fsettings%3Dsign-ins`
      );
      await chooseIdentity(page, "owner");
      await page.getByRole("link", { name: "Continue with Google" }).click();
      await expect(heading(page)).toBeFocused({ timeout: 15_000 });
      await expectAtSignIns(page);
      await expect(row(page, "Google")).toContainText("Connected");
      await expect(page.getByRole("alert")).toHaveCount(0);
    });

    test(`a Connect pressed in Pokémon's Settings still returns there, at ${width}`, async ({
      page,
    }) => {
      await stack.signIn(page, "/settings");
      await openSettingsSection(page, "Sign-Ins");
      await chooseIdentity(page, "different-email");
      await connect(page).click();
      await expect(sectionToggle(page, "Sign-Ins")).toHaveAccessibleDescription(
        "Connected: Google, Discord",
        { timeout: 15_000 }
      );
      await expect(heading(page)).toBeFocused();
      expect(await page.evaluate(() => location.href)).toBe(
        `${stack.origin}/settings`
      );
    });
  });
}
