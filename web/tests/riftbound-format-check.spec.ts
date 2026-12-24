// The Standard result in Riftbound's deck builder (#959) against a disposable migrated Riftbound database: page -> the
// real gateway -> the Riftbound backend and its rules file -> database. The file starts its own stack
// (web/tests/support/riftbound-stack.ts). Its whole Decks also show the Legend as the Deck's automatic cover (#950). The cards are made up, apart from Called Shot, which the rules file bans.
import { expect, test, type Page } from "@playwright/test";
import { headerAction } from "./support/deck-builder";
import { expectPageChecks } from "./support/page-check";
import {
  startRiftboundStack,
  type RiftboundStack,
} from "./support/riftbound-stack";

test.describe.configure({ mode: "serial", timeout: 120_000 });
// A trace, screenshot or video would keep cookie headers and the OAuth callback URL (code and state) of the sign-in walk.
test.use({ trace: "off", screenshot: "off", video: "off" });
let stack: RiftboundStack;
let editions: Record<string, string>;
let noSnapshot: string | undefined;
test.beforeAll(async () => {
  test.setTimeout(180_000);
  // Playwright's automatic page snapshot keeps the fake consent page's callback URL; off for this file's tests.
  noSnapshot = process.env.PLAYWRIGHT_NO_COPY_PROMPT;
  process.env.PLAYWRIGHT_NO_COPY_PROMPT = "1";
  stack = await startRiftboundStack();
  editions = Object.fromEntries(
    Object.entries(stack.seed("standard")).map(([card, ids]) => [
      card.split("|")[0],
      ids[0],
    ])
  );
});
test.afterAll(async () => {
  if (noSnapshot === undefined) delete process.env.PLAYWRIGHT_NO_COPY_PROMPT;
  else process.env.PLAYWRIGHT_NO_COPY_PROMPT = noSnapshot;
  await stack?.stop();
});

const unit = (n: number) => `Synthetic Unit ${String(n).padStart(2, "0")}`;
/** 1 Legend, 40 Main Deck cards, 12 Runes and 3 Battlefields. */
const LEGAL: Record<string, number> = {
  "Synthetic Legend": 1,
  "Synthetic Champion": 3,
  ...Object.fromEntries(
    Array.from({ length: 12 }, (_, index) => [unit(index + 1), 3])
  ),
  [unit(13)]: 1,
  "Synthetic Rune": 12,
  "Synthetic Field 1": 1,
  "Synthetic Field 2": 1,
  "Synthetic Field 3": 1,
};

/** Signs a new collector in and opens a Deck of the legal Deck List with some quantities changed. Returns its id. */
async function openDeck(page: Page, changes: Record<string, number> = {}) {
  await stack.signIn(page);
  await page.goto(stack.entry);
  const lines = Object.entries({ ...LEGAL, ...changes })
    .filter(([, quantity]) => quantity)
    .map(([card, quantity]) => ({
      edition_id: editions[card],
      quantity: String(quantity),
    }));
  const id = await page.evaluate(async (lines) => {
    const response = await fetch("/api/riftbound/decks/import", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: "Ember Deck",
        lines,
        idempotency_key: crypto.randomUUID(),
      }),
    });
    return (await response.json()).location.id as string;
  }, lines);
  await openAgain(page, id);
  return id;
}
async function openAgain(page: Page, id: string) {
  await page.goto("about:blank");
  await page.goto(`${stack.entry}#riftbound:section=decks&deck=${id}`);
}

const control = (page: Page) =>
  page.getByRole("group", { name: "Standard result", exact: true });
const result = (page: Page) => control(page).getByRole("button");
const dialog = (page: Page) =>
  page.getByRole("dialog", { name: "Standard Result", exact: true });
const line = (page: Page, card: string) =>
  page.getByRole("button", { name: `Edit ${card} Normal`, exact: true });
const step = (page: Page, change: "Add" | "Remove", card: string) =>
  page
    .getByRole("button", { name: `${change} one ${card} Normal`, exact: true })
    .click();
const toast = (page: Page) =>
  page.getByRole("region", { name: "Notifications" });
/** Opens the result from the keyboard. */
async function openResult(page: Page) {
  await result(page).focus();
  await page.keyboard.press("Enter");
  await expect(dialog(page)).toBeVisible();
}
/** Closes the result from the keyboard; the button that opened it has the focus again. */
async function closeResult(page: Page) {
  await page.keyboard.press("Escape");
  await expect(dialog(page)).toBeHidden();
  await expect(result(page)).toBeFocused();
}
const issues = (page: Page, name: "Deck Issues" | "Card Issues") =>
  dialog(page).getByRole("region", { name, exact: true }).getByRole("listitem");
const checks = (id: string) => (url: URL) =>
  url.pathname === `/api/riftbound/decks/${id}/format-checks`;

for (const viewport of [
  { width: 1280, height: 800 },
  { width: 375, height: 812 },
]) {
  test.describe(`at ${viewport.width}`, () => {
    test.use({ viewport });

    test(`a Deck's tile shows its Legend until the collector picks a cover or the Legend leaves, at ${viewport.width}`, async ({
      page,
    }) => {
      const id = await openDeck(page);
      const picture = page
        .getByRole("button", { name: /^Ember Deck \d+ cards in this Deck$/ })
        .locator("img");
      const toDecks = () =>
        page.getByRole("button", { name: "‹ All Decks", exact: true }).click();
      const showsCover = async (card: string) => {
        const [{ printing }] = await stack.query(
          `SELECT printing_id::text AS printing FROM catalog_edition WHERE id = $1`,
          [editions[card]]
        );
        await expect(picture).toHaveAttribute(
          "src",
          `/api/riftbound/art/${printing}/small`
        );
        await expect(picture).toBeVisible();
      };
      const cover = async (card: string, press: string) => {
        await line(page, card).click();
        const sheet = page.getByRole("dialog", { name: card, exact: true });
        await sheet.getByRole("button", { name: press, exact: true }).click();
        await expect(
          sheet.getByText(/^This card is (now|no longer) the Deck's cover\.$/)
        ).toBeVisible();
        await page.keyboard.press("Escape");
        await expect(sheet).toBeHidden();
      };
      // One Legend against 12 Runes.
      await toDecks();
      await showsCover("Synthetic Legend");
      await openAgain(page, id);
      await cover("Synthetic Champion", "Set as Cover");
      await toDecks();
      await showsCover("Synthetic Champion");
      await openAgain(page, id);
      await cover("Synthetic Champion", "Remove as Cover");

      // The Legend leaves and Undo brings it back: it is the cover again. Once it is gone, the card with the most copies is.
      const removeLegend = async () => {
        await line(page, "Synthetic Legend").hover();
        await step(page, "Remove", "Synthetic Legend");
        await expect(line(page, "Synthetic Legend")).toHaveCount(0);
        await expect(page.locator("[data-save-status]")).toHaveText("Saved");
      };
      await removeLegend();
      await toast(page)
        .getByRole("button", { name: "Undo", exact: true })
        .click();
      await expect(line(page, "Synthetic Legend")).toBeVisible();
      await expect(page.locator("[data-save-status]")).toHaveText("Saved");
      await toDecks();
      await showsCover("Synthetic Legend");
      await openAgain(page, id);
      await removeLegend();
      await toDecks();
      await showsCover("Synthetic Rune");
    });

    test(`the result follows an edit, its Undo and an import at ${viewport.width}`, async ({
      page,
    }) => {
      await openDeck(page);
      await expect(result(page)).toHaveText(/^✓\s*Legal$/);
      await expect(result(page)).toHaveAccessibleName(
        "Legal. Show the Standard result"
      );
      await expect(line(page, unit(1))).not.toHaveAccessibleDescription(
        /format issue/
      );
      await expectPageChecks(page, "Riftbound deck builder, Legal");
      await openResult(page);
      await expect(dialog(page)).toContainText(
        /Legal\s*in Standard as of .*No issues found\./
      );
      await expect(dialog(page)).toContainText(
        "This is a guide, not a ruling. Check with your event before you play."
      );
      await expect(dialog(page)).not.toContainText(/version/i);
      await expectPageChecks(page, "Standard Result, Legal");
      // Before the rules start nothing can be said, and the Deck's own result stays today's.
      await dialog(page).getByLabel("As Of").fill("2026-11-22");
      await expect(issues(page, "Deck Issues")).toHaveText(
        /We can only check from November 23, 2026/
      );
      await closeResult(page);
      await expect(result(page)).toHaveText(/^✓\s*Legal$/);

      // A fourth copy is one too many.
      await line(page, unit(1)).hover();
      await step(page, "Add", unit(1));
      await expect(result(page)).toHaveText(/^✕\s*Not legal$/);
      await expect(result(page)).toHaveAccessibleName(
        "Not legal, 1 issue. Show the Standard result"
      );
      await expect(control(page).getByRole("status")).toHaveText(
        "Standard: Not legal"
      );
      for (const view of ["Rows", "Spread", "Piles"]) {
        await page.getByRole("radio", { name: view, exact: true }).click();
        await expect(line(page, unit(1))).toHaveAccessibleDescription(
          /format issue/
        );
        await expect(line(page, unit(2))).not.toHaveAccessibleDescription(
          /format issue/
        );
        await expectPageChecks(page, `Riftbound ${view} with a marked card`);
      }
      await toast(page)
        .getByRole("button", { name: "Undo", exact: true })
        .click();
      await expect(result(page)).toHaveText(/^✓\s*Legal$/);

      const opener = await headerAction(page, "Import");
      const replace = page.getByRole("dialog", {
        name: "Replace List",
        exact: true,
      });
      await replace
        .getByRole("textbox", { name: "Decklist", exact: true })
        .fill("1 Synthetic Legend\n12 Synthetic Rune");
      await replace
        .getByRole("button", { name: "Check List", exact: true })
        .click();
      await replace
        .getByRole("button", { name: "Replace Deck List", exact: true })
        .click();
      await expect(replace).toBeHidden();
      await expect(opener).toBeFocused();
      await expect(result(page)).toHaveText(/^✕\s*Not legal$/);
      await expect(result(page)).toHaveAccessibleName(
        "Not legal, 3 issues. Show the Standard result"
      );
      await openResult(page);
      await expect(issues(page, "Deck Issues")).toHaveText([
        /exactly 3 Battlefields; this one has none/,
        /exactly 40 Main Deck cards; this one has none/,
        /No Champion Unit matches your Legend/,
      ]);
      await closeResult(page);
    });

    test(`a banned card and a sideboard say so at ${viewport.width}`, async ({
      page,
    }) => {
      await openDeck(page, { [unit(13)]: 3, "Called Shot": 1 });
      await expect(result(page)).toHaveText(/^✕\s*Not legal$/);
      await expect(result(page)).toHaveAccessibleName(
        "Not legal, 1 issue. Show the Standard result"
      );
      await expect(line(page, "Called Shot")).toHaveAccessibleDescription(
        /format issue/
      );
      await openResult(page);
      await expect(issues(page, "Card Issues")).toHaveText(
        /Not legal\s*Banned in Standard since March 31, 2026\s*Called Shot/
      );
      await expect(dialog(page)).toContainText(
        "3 cards over 40 count as your sideboard"
      );
      await expectPageChecks(page, "Standard Result, a banned card");
      await closeResult(page);

      await line(page, "Called Shot").focus();
      await page.keyboard.press("Delete");
      await expect(result(page)).toHaveText(/^✓\s*Legal$/);
      await openResult(page);
      await expect(dialog(page)).toContainText(
        "2 cards over 40 count as your sideboard"
      );
      await expect(issues(page, "Deck Issues")).toHaveCount(0);
      await closeResult(page);
    });

    test(`cards that can't be checked are counted together, with their names behind a click, at ${viewport.width}`, async ({
      page,
    }) => {
      await openDeck(
        page,
        Object.fromEntries(
          [1, 2, 3, 4, 5].map((n) => [`Unrecorded Card ${n}`, 1])
        )
      );
      await expect(result(page)).toHaveText(/^\?\s*Unknown$/);
      await expect(result(page)).toHaveAccessibleName(
        "Unknown, 2 issues. Show the Standard result"
      );
      await openResult(page);
      await expect(issues(page, "Deck Issues")).toHaveCount(1);
      await expect(issues(page, "Card Issues")).toHaveCount(1);
      await expect(issues(page, "Deck Issues")).toContainText(
        "We can't count every part of this deck yet, because we can't check every card"
      );
      await expect(issues(page, "Card Issues")).toContainText(
        "We can't check 5 cards yet"
      );
      const names = dialog(page).getByText(/Unrecorded Card 5/);
      await expect(names).toBeHidden();
      const show = dialog(page).getByRole("button", {
        name: "Show 5 Cards",
        exact: true,
      });
      await show.focus();
      await page.keyboard.press("Enter");
      await expect(show).toHaveAttribute("aria-expanded", "true");
      await expect(names).toBeVisible();
      await dialog(page)
        .getByRole("button", { name: "Show What We Can't Count", exact: true })
        .click();
      await expect(dialog(page)).toContainText("We can't count the Runes yet");
      await expectPageChecks(page, "Standard Result, Unknown with its lists");
      await closeResult(page);
    });

    test(`a failed check offers Retry and leaves the Deck List editable at ${viewport.width}`, async ({
      page,
    }) => {
      const id = await openDeck(page);
      await expect(result(page)).toHaveText(/^✓\s*Legal$/);
      const failing = checks(id);
      await page.route(failing, (route) => route.abort());
      await line(page, unit(1)).focus();
      await page.keyboard.press("Delete");
      await expect(result(page)).toHaveText("Couldn't check. Retry");
      await expect(line(page, unit(1))).toHaveAccessibleDescription(/2 copies/);
      await expect(page.locator("[data-save-status]")).toHaveText("Saved");
      await expectPageChecks(page, "Riftbound deck builder, a failed check");
      // The Deck List still takes a change.
      await line(page, unit(13)).focus();
      await page.keyboard.press("Delete");
      await expect(line(page, unit(13))).toHaveCount(0);
      await expect(page.locator("[data-save-status]")).toHaveText("Saved");
      await expect(result(page)).toHaveText("Couldn't check. Retry");

      await page.unroute(failing);
      await result(page).focus();
      await page.keyboard.press("Enter");
      await expect(result(page)).toHaveText(/^✕\s*Not legal$/);
      await expect(result(page)).toHaveAccessibleName(
        "Not legal, 1 issue. Show the Standard result"
      );
      await expect(result(page)).toBeFocused();
      // The same in the dialog, for a date the collector picks.
      await openResult(page);
      await expect(dialog(page)).toContainText("this one has 38");
      await page.route(failing, (route) => route.abort());
      await dialog(page).getByLabel("As Of").fill("2026-12-01");
      const retry = dialog(page).getByRole("button", {
        name: "Retry",
        exact: true,
      });
      await expect(retry).toBeVisible();
      await page.unroute(failing);
      await retry.focus();
      await page.keyboard.press("Enter");
      await expect(dialog(page)).toContainText("as of Dec 1, 2026");
      expect(
        await dialog(page).evaluate((el) => el.contains(document.activeElement))
      ).toBe(true);
      await closeResult(page);
    });

    test(`an answer for an older Deck List never shows, and a Deck changed on another device catches up, at ${viewport.width}`, async ({
      page,
    }) => {
      const id = await openDeck(page);
      await expect(result(page)).toHaveText(/^✓\s*Legal$/);
      // The check of the first edit is held until the second edit's has answered.
      let release = () => {};
      const held = new Promise<void>((resolve) => (release = resolve));
      let asked = 0;
      const checking = checks(id);
      await page.route(checking, async (route) => {
        const response = await route.fetch();
        if (++asked === 1) await held;
        await route.fulfill({ response }).catch(() => {});
      });
      await line(page, unit(1)).focus();
      await page.keyboard.press("Delete");
      await expect.poll(() => asked).toBe(1);
      await expect(result(page)).toHaveText("Checking…");
      await expect(result(page)).toHaveAccessibleName(
        "Checking the Standard result"
      );
      await line(page, unit(1)).hover();
      await step(page, "Add", unit(1));
      await expect(result(page)).toHaveText(/^✓\s*Legal$/);
      release();
      // flake-exempt wait-for-timeout (quiet): a late answer must change nothing, which has no event to wait for
      await page.waitForTimeout(300);
      await expect(result(page)).toHaveText(/^✓\s*Legal$/);
      await page.unroute(checking);

      // Another device takes the Legend off. Showing the Deck tab again checks the list as it is now.
      const status = await page.evaluate(
        async ({ id, legend }) => {
          const path = `/api/riftbound/decks/${id}`;
          const deck = await (await fetch(path)).json();
          const response = await fetch(`${path}/deck-list/changes`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              revision: deck.deck_list.revision,
              idempotency_key: crypto.randomUUID(),
              changes: [{ edition_id: legend, quantity: "0" }],
            }),
          });
          return response.status;
        },
        { id, legend: editions["Synthetic Legend"] }
      );
      expect(status).toBe(200);
      await page.getByRole("tab", { name: "Library", exact: true }).click();
      await page.getByRole("tab", { name: /^Deck/ }).click();
      await expect(result(page)).toHaveText(/^✕\s*Not legal$/);
      await expect(result(page)).toHaveAccessibleName(
        "Not legal, 1 issue. Show the Standard result"
      );
      await expect(line(page, "Synthetic Legend")).toHaveCount(0);
    });
  });
}
