import { test, expect, type Page } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import { Pool } from "pg";
import { startAsNewOwner } from "./support/owner";
import { signInAsOwner } from "./support/sign-in";
import { completeDeckPanel, openCompleteDeck } from "./support/deck-builder";
import { layerEntryGone, layerEntryHeld } from "./support/layers";

// Cheaper versions (#794) on the real stack. Furret's Reverse Holo costs $5.00 and its Normal $0.25; a Deck lists 3
// Reverse Holo and holds 1, so 2 copies are still needed and the cheapest playable version saves 2 x $4.75 = $9.50.
// The deck builder's Complete deck panel (in Buy the rest, #877) and the Want List offer the switch, review it, apply it in one batch and Undo it in one
// step; the copy sheet's swap list marks the Normal as the cheapest. A second world adds Sentret, whose Reverse Holo has a
// cheaper Normal too, so a review of two lines can keep one. Desktop and phone width run the same flows.
const ORIGIN = process.env.TEST_ORIGIN || "http://localhost:5173";
const pool = new Pool({ connectionString: process.env.DATABASE_URL });

type Ids = { normal: string; "reverse-holofoil": string };

const python = (code: string, argument: object) => {
  const path = `${process.env.TMPDIR || "/tmp"}/cheaper-versions-${randomUUID()}.json`;
  writeFileSync(path, JSON.stringify(argument));
  return execFileSync(".venv/bin/python", ["-c", code, path], {
    env: { ...process.env, PYTHONPATH: "api:api/tests" },
    maxBuffer: 64 * 1024 * 1024,
  }).toString();
};

/** The price world's catalog (one Printing with a Normal and a Reverse Holo Edition), with both priced. */
function seed(): Ids {
  const out = python(
    `import json, sys
from test_prices import ui_world, ui_apply
ids = ui_world(0)
ui_apply([{'op': 'quote', 'edition': ids['reverse-holofoil'], 'amount': '5'},
          {'op': 'quote', 'edition': ids['normal'], 'amount': '0.25'}])
print('WORLD' + json.dumps(ids))`,
    {}
  );
  return JSON.parse(out.slice(out.lastIndexOf("WORLD") + 5)) as Ids;
}

type TwoCards = Record<
  "furret-normal" | "furret-reverse" | "sentret-normal" | "sentret-reverse",
  string
>;

/** Furret and Sentret, each its own card with a Normal and a Reverse Holo Edition, all four priced. */
function seedTwoCards(): TwoCards {
  const out = python(
    `import json, sys
from test_cheaper_versions import furrets
from test_prices import ui_apply
found = furrets(grouped=False, records={2: {'name': 'Sentret'}})
names = {1: 'furret', 2: 'sentret'}
ids = {names[n] + '-' + ('normal' if finish == 'normal' else 'reverse'): str(row['id'])
       for (n, finish), row in found.items()}
ui_apply([{'op': 'quote', 'edition': ids['furret-reverse'], 'amount': '5'},
          {'op': 'quote', 'edition': ids['furret-normal'], 'amount': '0.25'},
          {'op': 'quote', 'edition': ids['sentret-reverse'], 'amount': '4'},
          {'op': 'quote', 'edition': ids['sentret-normal'], 'amount': '1'}])
print('WORLD' + json.dumps(ids))`,
    {}
  );
  return JSON.parse(out.slice(out.lastIndexOf("WORLD") + 5)) as TwoCards;
}

async function signIn(page: Page) {
  await page.route(/^https:\/\/assets\.tcgdex\.net\//, (route) =>
    route.abort()
  );
  await pool.query("DELETE FROM auth_send_event");
  await startAsNewOwner(pool);
  await signInAsOwner(page, "/decks");
  await expect(
    page.getByRole("navigation", { name: "Main views" })
  ).toBeVisible();
}

async function api(
  page: Page,
  method: "GET" | "POST",
  path: string,
  data?: object
) {
  const response = await page.request.fetch(`${ORIGIN}${path}`, {
    method,
    headers: { origin: ORIGIN },
    data,
  });
  expect(response.ok(), await response.text()).toBe(true);
  return response.json();
}

/** A Deck holding one copy of `held` and listing `lines` ({Edition id: copies}). */
async function deckWith(
  page: Page,
  held: string,
  lines: Record<string, string>
) {
  const name = `Furret ${randomUUID().slice(0, 6)}`;
  const created = await api(page, "POST", "/api/decks", {
    name,
    idempotency_key: randomUUID(),
  });
  const deck = created.location.id as string;
  // A copy arriving in a Deck lists it (migration 031).
  await api(page, "POST", "/api/holdings", {
    location_id: deck,
    edition_id: held,
    quantity: "1",
    idempotency_key: randomUUID(),
  });
  const detail = await api(page, "GET", `/api/decks/${deck}`);
  await api(page, "POST", `/api/decks/${deck}/deck-list/changes`, {
    revision: detail.deck_list.revision,
    idempotency_key: randomUUID(),
    changes: Object.entries(lines).map(([edition_id, quantity]) => ({
      edition_id,
      quantity,
    })),
  });
  return { name, deck };
}

/** A Deck listing 3 Reverse Holo Furret and holding 1 of them. */
const furretDeck = (page: Page, ids: Ids) =>
  deckWith(page, ids["reverse-holofoil"], { [ids["reverse-holofoil"]]: "3" });

async function deckList(page: Page, deck: string) {
  const detail = await api(page, "GET", `/api/decks/${deck}`);
  return Object.fromEntries(
    (detail.deck_list.lines as { edition_id: string; quantity: string }[]).map(
      (line) => [line.edition_id, line.quantity]
    )
  );
}

const notifications = (page: Page) =>
  page.getByRole("region", { name: "Notifications" });

/** The review: one line, ticked; unticking it leaves nothing to switch; ticking it again and applying switches it. */
async function reviewAndApply(page: Page) {
  const review = page.getByRole("dialog", { name: "Use cheaper versions" });
  await expect(review).toBeVisible();
  await expect(review).toContainText("$5.00 → $0.25 each · Save $9.50");
  const line = review.getByRole("checkbox", {
    name: /^Switch 2 copies of Furret, .* · Reverse Holo, to .* · Normal$/,
  });
  await expect(line).toBeChecked();
  await line.uncheck();
  await expect(
    review.getByRole("button", { name: "Switch copies" })
  ).toBeDisabled();
  await line.check();
  await review
    .getByRole("button", { name: "Switch 2 copies · Save $9.50" })
    .click();
  await expect(review).toBeHidden();
}

async function expectNoSidewaysScroll(page: Page) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth
  );
  expect(overflow, "the page scrolls sideways").toBeLessThanOrEqual(0);
}

test.afterAll(async () => {
  await pool.end();
});

for (const [label, viewport] of [
  ["on a desktop", { width: 1280, height: 800 }],
  ["at phone width", { width: 390, height: 844 }],
] as const) {
  test.describe(label, () => {
    test.use({ viewport });
    const phone = viewport.width <= 760;

    test("the deck builder offers the saving, the swap list marks the cheapest, and one switch and one Undo", async ({
      page,
    }) => {
      const ids = seed();
      await signIn(page);
      const { deck } = await furretDeck(page, ids);
      await page.goto(`${ORIGIN}/decks/${deck}`);
      // A phone shows the Library or the Deck List, one tab at a time.
      if (phone) await page.getByRole("tab", { name: /^Deck \d/ }).click();
      const panel = completeDeckPanel(page);
      const offer = panel.getByText("Save $9.50 with cheaper versions");
      await openCompleteDeck(page);
      await expect(offer).toBeVisible();
      await page.keyboard.press("Escape");

      await page
        .getByRole("button", { name: /^Furret, .* · Reverse Holo/ })
        .first()
        .click();
      const sheet = page.getByRole("dialog", { name: "Furret" });
      const swaps = sheet.getByRole("region", { name: "Swap this copy for" });
      await expect(
        swaps.getByRole("button", { name: /· Normal, .*, cheapest$/ })
      ).toBeVisible();
      await expect(swaps.locator('li[aria-current="true"]')).not.toContainText(
        "Cheapest"
      );
      await page.keyboard.press("Escape");
      await expect(sheet).toBeHidden();

      // Use cheaper versions closes the panel and opens the review, which takes the page's entry: Back closes it and
      // stays on the deck builder.
      const review = page.getByRole("dialog", { name: "Use cheaper versions" });
      await openCompleteDeck(page);
      await panel.getByRole("button", { name: "Use cheaper versions" }).click();
      await expect(review).toBeVisible();
      await expect(panel).toBeHidden();
      await layerEntryHeld(page);
      const builder = page.url();
      await page.goBack();
      await expect(review).toBeHidden();
      await layerEntryGone(page);
      expect(page.url()).toBe(builder);

      // Switching sends one batch, and its toast's Undo can be reached.
      await openCompleteDeck(page);
      await panel.getByRole("button", { name: "Use cheaper versions" }).click();
      await reviewAndApply(page);
      await expect(panel).toBeHidden();
      await expect(
        notifications(page).getByText("Switched 2 copies to cheaper versions.")
      ).toBeVisible();
      // The owned copy stays on its Reverse Holo line; the 2 still needed are Normal now.
      await expect
        .poll(() => deckList(page, deck))
        .toEqual({ [ids["reverse-holofoil"]]: "1", [ids.normal]: "2" });
      await expectNoSidewaysScroll(page);
      await openCompleteDeck(page, "Buy the rest");
      await expect(offer).toBeHidden();
      await page.keyboard.press("Escape");

      await notifications(page).getByRole("button", { name: "Undo" }).click();
      await expect
        .poll(() => deckList(page, deck))
        .toEqual({ [ids["reverse-holofoil"]]: "3" });
      await openCompleteDeck(page);
      await expect(offer).toBeVisible();
    });

    test("a review of two lines switches only the ticked one, and Undo puts it back", async ({
      page,
    }) => {
      const ids = seedTwoCards();
      await signIn(page);
      // 2 Furret still needed save 2 x $4.75; 2 Sentret save 2 x $3.00.
      const { deck } = await deckWith(page, ids["furret-reverse"], {
        [ids["furret-reverse"]]: "3",
        [ids["sentret-reverse"]]: "2",
      });
      const before = {
        [ids["furret-reverse"]]: "3",
        [ids["sentret-reverse"]]: "2",
      };
      await page.goto(`${ORIGIN}/decks/${deck}`);
      const panel = await openCompleteDeck(page);
      await expect(
        panel.getByText("Save $15.50 with cheaper versions")
      ).toBeVisible();

      await panel.getByRole("button", { name: "Use cheaper versions" }).click();
      const review = page.getByRole("dialog", { name: "Use cheaper versions" });
      const furret = review.getByRole("checkbox", {
        name: /^Switch 2 copies of Furret, .* · Reverse Holo, to .* · Normal$/,
      });
      const sentret = review.getByRole("checkbox", {
        name: /^Switch 2 copies of Sentret, .* · Reverse Holo, to .* · Normal$/,
      });
      await expect(furret).toBeChecked();
      await expect(sentret).toBeChecked();
      await expect(
        review.getByRole("button", { name: "Switch 4 copies · Save $15.50" })
      ).toBeVisible();
      await sentret.uncheck();
      await review
        .getByRole("button", { name: "Switch 2 copies · Save $9.50" })
        .click();
      await expect(review).toBeHidden();
      await expect(panel).toBeHidden();
      await expect(
        notifications(page).getByText("Switched 2 copies to cheaper versions.")
      ).toBeVisible();
      // Only the ticked line switched: Sentret keeps its Reverse Holo, and still offers its own saving.
      await expect
        .poll(() => deckList(page, deck))
        .toEqual({
          [ids["furret-reverse"]]: "1",
          [ids["furret-normal"]]: "2",
          [ids["sentret-reverse"]]: "2",
        });
      // The Normal Furret goes just after the Furret line it came from, not to the end (#880).
      expect(Object.keys(await deckList(page, deck))).toEqual([
        ids["furret-reverse"],
        ids["furret-normal"],
        ids["sentret-reverse"],
      ]);
      await expectNoSidewaysScroll(page);
      await openCompleteDeck(page);
      await expect(
        panel.getByText("Save $6.00 with cheaper versions")
      ).toBeVisible();
      await page.keyboard.press("Escape");

      await notifications(page).getByRole("button", { name: "Undo" }).click();
      await expect.poll(() => deckList(page, deck)).toEqual(before);
      await openCompleteDeck(page);
      await expect(
        panel.getByText("Save $15.50 with cheaper versions")
      ).toBeVisible();
    });

    test("the Want List shows the saving for the Deck and all Decks, and its section switches and undoes in one step", async ({
      page,
    }) => {
      const ids = seed();
      await signIn(page);
      const { name, deck } = await furretDeck(page, ids);

      await page.goto(`${ORIGIN}/decks/want-list`);
      await expect(
        page.getByText("Save $9.50 with cheaper versions")
      ).toHaveCount(2);
      await page
        .getByRole("button", { name: `Use cheaper versions in ${name}` })
        .click();
      await reviewAndApply(page);
      await expect(
        notifications(page).getByText(
          `Switched 2 copies to cheaper versions in ${name}.`
        )
      ).toBeVisible();
      await expect
        .poll(() => deckList(page, deck))
        .toEqual({ [ids["reverse-holofoil"]]: "1", [ids.normal]: "2" });
      await expect(
        page.getByText("Save $9.50 with cheaper versions")
      ).toHaveCount(0);
      await expectNoSidewaysScroll(page);

      await notifications(page).getByRole("button", { name: "Undo" }).click();
      await expect(
        notifications(page).getByText(
          `Undone: Switched 2 copies to cheaper versions in ${name}.`
        )
      ).toBeVisible();
      await expect
        .poll(() => deckList(page, deck))
        .toEqual({ [ids["reverse-holofoil"]]: "3" });

      // Scoped to the Deck, the summary carries the offer.
      await page.goto(`${ORIGIN}/decks/want-list?deck=${deck}`);
      await expect(
        page.getByText("Save $9.50 with cheaper versions")
      ).toBeVisible();
      await page.getByRole("button", { name: "Use cheaper versions" }).click();
      await reviewAndApply(page);
      await expect
        .poll(() => deckList(page, deck))
        .toEqual({ [ids["reverse-holofoil"]]: "1", [ids.normal]: "2" });
    });
  });
}
