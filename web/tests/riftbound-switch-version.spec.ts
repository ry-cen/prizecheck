// Switching a Riftbound Deck List line to a version of the card the collector already owns, from Complete Deck (#952),
// against a disposable migrated Riftbound database through the real gateway and backend
// (web/tests/support/riftbound-stack.ts). What this proves: the panel lists owned versions of the same card and none held
// for review, a switch changes the Deck List in one step with one Undo that restores its totals and order, and a Deck List
// changed on another device meanwhile is left alone.
import { expect, test, type Page } from "@playwright/test";
import { expectPageChecks } from "./support/page-check";
import {
  startRiftboundStack,
  type RiftboundStack,
} from "./support/riftbound-stack";
import { expectNothingCutOff, useWideFont } from "./support/wide-font";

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
  editions = stack.seed("versions");
});
test.afterAll(async () => {
  if (noSnapshot === undefined) delete process.env.PLAYWRIGHT_NO_COPY_PROMPT;
  else process.env.PLAYWRIGHT_NO_COPY_PROMPT = noSnapshot;
  await stack?.stop();
});
/** The collector the test's page signed in as. */
let owner: string;

const LEGEND = "Synthetic Legend, Keeper of the Long Name";
const legend = (label: string, number: string) =>
  editions[`${LEGEND}${label && ` (${label})`}|${number}`][0];
const plain = () => legend("", "101/100");
const overnumbered = () => legend("Overnumbered", "199/100");
const signature = () => legend("Signature", "199*/100");
const metal = () => legend("Metal) (Prize Wall", "101/100");
const lone = () => editions["Synthetic Lone Card|102/100"][0];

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
/** The Deck List's lines in the database, in order, as Edition id and quantity. */
const listed = async () =>
  (
    await stack.query(
      `SELECT edition_id::text AS edition, quantity::int AS quantity
       FROM deck_list_line WHERE owner_id = $1 ORDER BY position`,
      [owner]
    )
  ).map((row) => [row.edition, row.quantity]);
const holdForReview = (edition: string) =>
  stack.query(
    `INSERT INTO riftbound_held_card(source_id,group_id,card_sha256,printing_id,reasons,card)
     SELECT p.source_id,900,repeat('a',64),p.id,'{held}','{}' FROM catalog_printing p
     JOIN catalog_edition e ON e.printing_id = p.id WHERE e.id = $1`,
    [edition]
  );
const settleReviews = () => stack.query("DELETE FROM riftbound_held_card");

const panel = (page: Page) =>
  page.getByRole("dialog", { name: "Complete Deck", exact: true });
const openPanel = (page: Page) =>
  page.getByRole("button", { name: /^Complete Deck \d+$/ }).click();
const way = (page: Page) =>
  panel(page).getByRole("button", { name: /^Switch to a Version You Own · / });
/** The section starts folded: a Deck List that changed reads its versions again. */
async function openVersions(page: Page) {
  await openPanel(page);
  await way(page).click();
}
const switches = (page: Page) =>
  panel(page).getByRole("button", { name: /^Switch \d+ / });
const switchTo = (page: Page, copies: number, version: string) =>
  panel(page).getByRole("button", {
    name: `Switch ${copies} ${LEGEND}, Synthetic Set 900 · 101/100 · Foil, to ${version}`,
    exact: true,
  });
const toast = (page: Page) =>
  page.getByRole("region", { name: "Notifications" });
const undo = (page: Page) =>
  toast(page).getByRole("button", { name: "Undo", exact: true });
const OVERNUMBERED = `${LEGEND} (Overnumbered), Synthetic Set 900 · 199/100 · Foil`;
const SIGNATURE = `${LEGEND} (Signature), Synthetic Set 900 · 199*/100 · Foil`;
const METAL = `${LEGEND} (Metal) (Prize Wall), Synthetic Set 900 · 101/100 · Metal`;

/** Opens a Deck that lists 2 of the plain Synthetic Legend, then 1 Synthetic Lone Card, and holds neither. A Shelf has 3
 * Overnumbered, 1 Signature and 1 Metal version of the Legend, and the Metal one is held for review. */
async function openShortDeck(page: Page) {
  await settleReviews();
  await holdForReview(metal());
  owner = await stack.signIn(page);
  await page.goto("about:blank");
  await page.goto(stack.entry);
  const deck = (await api(page, "/decks", { name: "Short deck" })).location
    .id as string;
  const shelf = (await api(page, "/location-tree", { name: "Shelf" })).location
    .id as string;
  await api(page, "/holdings/batch", {
    location_id: shelf,
    items: [
      { edition_id: overnumbered(), quantity: "3" },
      { edition_id: signature(), quantity: "1" },
      { edition_id: metal(), quantity: "1" },
    ],
  });
  await list(page, deck, [[plain(), 2]]);
  await list(page, deck, [[lone(), 1]]);
  await page.goto("about:blank");
  await page.goto(`${stack.entry}#riftbound:section=decks&deck=${deck}`);
  await expect(
    page.getByRole("button", { name: "Complete Deck 3", exact: true })
  ).toBeVisible();
  return deck;
}

for (const width of [1280, 390]) {
  test.describe(`at ${width}`, () => {
    test.beforeEach(async ({ page }) => {
      await page.setViewportSize({ width, height: 844 });
    });

    test(`a line switches to an owned version, and Undo restores the list and its order at ${width}`, async ({
      page,
    }) => {
      await openShortDeck(page);
      const before = [
        [plain(), 2],
        [lone(), 1],
      ];
      expect(await listed()).toEqual(before);
      await openPanel(page);
      await expect(way(page)).toContainText("Switch to a Version You Own · 2");
      await way(page).click();
      // The version held for review isn't offered, and neither is any version of the card with none owned.
      await expect(switches(page)).toHaveCount(2);
      await expect(switchTo(page, 1, SIGNATURE)).toBeVisible();
      // The Shelf has 3 of this version and the line needs 2: the row says how many switch.
      await expect(
        panel(page).getByText(`2× ${OVERNUMBERED}`, { exact: true })
      ).toBeVisible();
      await expectNothingCutOff(panel(page));
      await expectPageChecks(page, `Complete Deck at ${width}`);

      await switchTo(page, 2, OVERNUMBERED).focus();
      await page.keyboard.press("Enter");
      await expect(panel(page)).toBeHidden();
      await expect(toast(page)).toContainText(
        `Switched 2 ${LEGEND} to ${OVERNUMBERED}.`
      );
      await expect(undo(page)).toBeFocused();
      expect(await listed()).toEqual([
        [overnumbered(), 2],
        [lone(), 1],
      ]);
      await expect(
        page.getByRole("button", { name: `Edit ${LEGEND} (Overnumbered) Foil` })
      ).toBeVisible();
      await expectNothingCutOff(toast(page));
      await expectPageChecks(page, `after the switch at ${width}`);

      await page.keyboard.press("Enter");
      await expect(toast(page)).toContainText(
        `Undone: Switched 2 ${LEGEND} to ${OVERNUMBERED}.`
      );
      await expect(undo(page)).toHaveCount(0);
      expect(await listed()).toEqual(before);

      // Fewer copies than the line needs: it keeps the rest, with the version just after it.
      await openVersions(page);
      await switchTo(page, 1, SIGNATURE).click();
      await expect(toast(page)).toContainText(
        `Switched 1 ${LEGEND} to ${SIGNATURE}.`
      );
      expect(await listed()).toEqual([
        [plain(), 1],
        [signature(), 1],
        [lone(), 1],
      ]);
      await undo(page).click();
      await expect(toast(page)).toContainText("Undone: ");
      expect(await listed()).toEqual(before);

      // Once its review is settled, the version is offered like any other.
      await settleReviews();
      await openVersions(page);
      await expect(switchTo(page, 1, METAL)).toBeVisible();
      await expect(switches(page)).toHaveCount(3);
    });

    test(`a Deck List changed on another device is left alone, and an unanswered switch says so at ${width}`, async ({
      page,
    }) => {
      const deck = await openShortDeck(page);
      await openVersions(page);
      await expect(switches(page)).toHaveCount(2);
      await list(page, deck, [[lone(), 3]]);
      await switchTo(page, 2, OVERNUMBERED).click();
      await expect(toast(page)).toContainText(
        "This Deck changed, so nothing was switched. The Deck is up to date now."
      );
      await expect(undo(page)).toHaveCount(0);
      expect(await listed()).toEqual([
        [plain(), 2],
        [lone(), 3],
      ]);
      await expect(
        page.getByRole("button", { name: "Complete Deck 5", exact: true })
      ).toBeVisible();

      // The switch lands and its answer is lost: the Deck shows it, with no Undo to press twice.
      await page.route(
        "**/api/riftbound/decks/*/deck-list/changes",
        async (route) => {
          await route.fetch();
          await route.abort();
        },
        { times: 1 }
      );
      await openVersions(page);
      await switchTo(page, 2, OVERNUMBERED).click();
      await expect(toast(page)).toContainText(
        "Your switch may not have been saved. The Deck is up to date now: check it and try again."
      );
      await expect(undo(page)).toHaveCount(0);
      expect(await listed()).toEqual([
        [overnumbered(), 2],
        [lone(), 3],
      ]);
      await expect(
        page.getByRole("button", { name: `Edit ${LEGEND} (Overnumbered) Foil` })
      ).toBeVisible();
    });

    test(`what the Deck needs can be read again when it couldn't be at ${width}`, async ({
      page,
    }) => {
      await openShortDeck(page);
      await page.route("**/api/riftbound/want-list?*", (route) =>
        route.abort()
      );
      await openPanel(page);
      await expect(panel(page).getByRole("status")).toHaveText(
        "What this Deck needs couldn't be loaded."
      );
      await expectPageChecks(page, `failed read at ${width}`);
      await page.unroute("**/api/riftbound/want-list?*");
      await panel(page).getByRole("button", { name: "Retry" }).click();
      await expect(way(page)).toBeVisible();
    });
  });
}

for (const width of [390, 320])
  test(`the versions fit a wide font at ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    await openShortDeck(page);
    await useWideFont(page);
    await openVersions(page);
    await expect(switches(page)).toHaveCount(2);
    await expectNothingCutOff(panel(page));
    await expectPageChecks(page, `Complete Deck in a wide font at ${width}`);
    await switchTo(page, 2, OVERNUMBERED).click();
    await expect(undo(page)).toBeFocused();
    await expectNothingCutOff(toast(page));
    await expectPageChecks(page, `the toast in a wide font at ${width}`);
  });
