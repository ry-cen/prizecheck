import type { Page } from "@playwright/test";
import { test, expect } from "./support/collectors";
import { befriend, nameCollector } from "./support/loans";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import { Pool } from "pg";
import { startAsNewOwner } from "./support/owner";
import { expectPageChecks } from "./support/page-check";
import { signInAsOwner } from "./support/sign-in";
import { expectTouchTarget } from "./support/touch-target";
import {
  chooseDeck,
  deckChoice,
  decksPicker,
  expectDeckScope,
} from "./support/deckPicker";

// The Want List view inside Decks (decklist import #209). The spec's worked example on one Edition, standing in for
// Iono PAL 185: Charizard ex (older) lists 4 and holds 1, Gardevoir ex (newer) lists 3 and holds none, one copy is
// loose on a Shelf, and Miraidon ex (newest) lists and holds one copy of another Edition. Under Every Deck built at once
// (the default) Charizard ex takes the loose copy and needs 2, Gardevoir ex needs all 3 and the total is 5; under One
// Deck at a time Gardevoir ex counts the loose copy and Charizard ex's and needs 1, and the total is the largest need,
// 2. Prices are fresh cached quotes, so the Decks index rows' cost reads never wait for a refresh.

const ORIGIN = process.env.TEST_ORIGIN || "http://localhost:5173";
const pool = new Pool({ connectionString: process.env.DATABASE_URL });

/** Runs Python against the live stack's database, passing `argument` as a JSON file. */
function python(code: string, argument: object = {}): string {
  const path = `${process.env.TMPDIR || "/tmp"}/want-list-${randomUUID()}.json`;
  writeFileSync(path, JSON.stringify(argument));
  return execFileSync(".venv/bin/python", ["-c", code, path], {
    env: { ...process.env, PYTHONPATH: "api:api/tests" },
    maxBuffer: 64 * 1024 * 1024,
  }).toString();
}

/** The price spec's catalog with a fresh $0.25 quote on its normal and reverse Editions. */
function editions(): { iono: string; other: string } {
  const out = python(`import json
from test_prices import ui_world
print('WORLD' + json.dumps(ui_world(0)))`);
  const ids = JSON.parse(out.slice(out.lastIndexOf("WORLD") + 5)) as {
    normal: string;
    "reverse-holofoil": string;
  };
  const ago = (hours: number) =>
    new Date(Date.now() - hours * 3_600_000).toISOString();
  python(
    `import json, sys
from test_prices import ui_apply
ui_apply(json.load(open(sys.argv[1])))`,
    [ids.normal, ids["reverse-holofoil"]].map((edition) => ({
      op: "quote",
      edition,
      amount: "0.25",
      updated: ago(1),
      checked: ago(0.1),
    }))
  );
  return { iono: ids.normal, other: ids["reverse-holofoil"] };
}

async function signIn(page: Page, next = "/decks") {
  // Card artwork never reaches the network.
  await page.route(/^https:\/\/assets\.tcgdex\.net\//, (route) =>
    route.abort()
  );
  await pool.query("DELETE FROM auth_send_event");
  await startAsNewOwner(pool);
  await signInAsOwner(page, next);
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

async function createDeck(page: Page, name: string, daysAgo: number) {
  const created = await api(page, "POST", "/api/decks", {
    name,
    idempotency_key: randomUUID(),
  });
  const id = created.location.id as string;
  // Creation time decides the section order and which Deck counts a spare copy first; set it so it never depends on
  // timing.
  await pool.query(
    "UPDATE location SET created_at=now()-$2::interval WHERE id=$1",
    [id, `${daysAgo} days`]
  );
  return id;
}

const hold = (
  page: Page,
  location: string,
  edition: string,
  quantity: number
) =>
  api(page, "POST", "/api/holdings", {
    location_id: location,
    edition_id: edition,
    quantity: String(quantity),
    idempotency_key: randomUUID(),
  });

async function setLine(
  page: Page,
  deckId: string,
  edition: string,
  quantity: number
) {
  const detail = await api(page, "GET", `/api/decks/${deckId}`);
  await api(page, "POST", `/api/decks/${deckId}/deck-list/changes`, {
    revision: detail.deck_list.revision,
    idempotency_key: randomUUID(),
    changes: [{ edition_id: edition, quantity: String(quantity) }],
  });
}

/** The worked example's three Decks and a loose copy; returns their names and ids. */
async function world(page: Page) {
  const { iono, other } = editions();
  const suffix = randomUUID().slice(0, 6);
  const names = {
    charizard: `Charizard ex ${suffix}`,
    gardevoir: `Gardevoir ex ${suffix}`,
    miraidon: `Miraidon ex ${suffix}`,
  };
  const ids = {
    charizard: await createDeck(page, names.charizard, 3),
    gardevoir: await createDeck(page, names.gardevoir, 2),
    miraidon: await createDeck(page, names.miraidon, 1),
  };
  await hold(page, ids.charizard, iono, 1); // a copy arriving in a Deck lists it (migration 031)
  await setLine(page, ids.charizard, iono, 4);
  await setLine(page, ids.gardevoir, iono, 3);
  await hold(page, ids.miraidon, other, 1); // complete
  const shelf = await api(page, "POST", "/api/location-tree", {
    name: `Shelf ${suffix}`,
    parent_id: null,
    parent_version: null,
    idempotency_key: randomUUID(),
  });
  await hold(page, shelf.location.id, iono, 1);
  return { names, ids };
}

const views = (page: Page) => page.getByRole("tablist", { name: "Decks view" });
const deckSection = (page: Page, name: string) =>
  page.getByRole("region", { name, exact: true });
const needs = (page: Page, name: string) =>
  page.getByRole("list", { name: `What ${name} needs` }).getByRole("listitem");
/**
 * Waits for what arrives after the list draws: prices, Friends' cards and Trade Wants. Each can change the page's
 * height, so a scroll position read or scrolled to before then moves. Call it once the list is on the page.
 */
const settled = (page: Page) =>
  expect(page.getByRole("main").locator("[data-page-loading]")).toHaveCount(0);
/**
 * The costs still being read on screen. The Catalog is mounted hidden a few seconds after a page loads, and its cards ask
 * for their prices only once it is opened, so a count of the whole document would depend on how fast the costs came.
 */
const checkingPrices = (page: Page) =>
  page.getByText("Checking prices…", { exact: true }).filter({ visible: true });
const total = (page: Page) =>
  page.getByRole("complementary", { name: /^Combined Total/ });
const indexRow = (page: Page, name: string) =>
  page
    .getByRole("navigation", { name: "Deck index" })
    .getByRole("listitem")
    .filter({ has: page.getByRole("link", { name, exact: true }) });

test.afterEach(async () => {
  // ui_world activates a matching rule that verifies new Editions' mappings; later specs on this stack seed their own.
  await pool.query("UPDATE catalog_rule_state SET activation_id=NULL");
});
test.afterAll(async () => {
  await pool.end();
});

test.describe("on a desktop", () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test("the switch shows every Deck's section and the combined total, and a Deck page or the Decks picker scopes it to one Deck", async ({
    page,
  }) => {
    await signIn(page);
    const { names, ids } = await world(page);

    // My Decks shows the cost to complete.
    await page.goto(`${ORIGIN}/decks`);
    await expect(
      views(page).getByRole("tab", { name: "My Decks" })
    ).toHaveAttribute("aria-selected", "true");
    await expect(indexRow(page, names.charizard)).toContainText(
      "$0.50 to complete (2/2 priced)"
    );
    await expect(indexRow(page, names.gardevoir)).toContainText(
      "$0.75 to complete (3/3 priced)"
    );
    await expect(indexRow(page, names.miraidon)).not.toContainText(
      "Nothing to get"
    );
    await expect(
      indexRow(page, names.miraidon).getByRole("button", { name: /^Want List/ })
    ).toHaveCount(0);

    await indexRow(page, names.miraidon)
      .getByRole("link", { name: names.miraidon, exact: true })
      .click();
    await page.getByRole("button", { name: "More Deck actions" }).click();
    await page.getByRole("menuitem", { name: "Open in Want List" }).click();
    await expect(page).toHaveURL(
      `${ORIGIN}/decks/want-list?deck=${ids.miraidon}`
    );
    await expect(page.getByText("Nothing to get")).toBeVisible();
    await views(page).getByRole("tab", { name: "My Decks" }).click();

    // The switch opens All Decks: a section per Deck, oldest first, and the combined total.
    await views(page).getByRole("tab", { name: "Want List" }).click();
    await expect(page).toHaveURL(`${ORIGIN}/decks/want-list`);
    await expect(
      views(page).getByRole("tab", { name: "Want List" })
    ).toBeFocused();
    await expectDeckScope(page, "All Decks");
    await expect(
      page
        .getByRole("heading", { level: 3 })
        .filter({ hasNotText: "Combined Total" })
    ).toHaveText([names.charizard, names.gardevoir, names.miraidon]);
    await expect(
      page.getByRole("heading", { level: 2, name: "Want List" })
    ).toBeVisible();
    await expect(page.getByText("To Get", { exact: true })).toBeVisible();
    await expect(page.getByText("5 cards", { exact: true })).toBeVisible();
    await expect(needs(page, names.charizard)).toHaveCount(1);
    await expect(needs(page, names.charizard)).toContainText("2 of 4");
    await expect(needs(page, names.charizard)).toContainText(
      "Have 1 in this Deck · 1 spare"
    );
    await expect(needs(page, names.gardevoir)).toContainText("3 of 3");
    await expect(needs(page, names.gardevoir)).toContainText(
      "Your 2 are counted for other Decks"
    );
    await expect(deckSection(page, names.miraidon)).toContainText(
      "Nothing to get"
    );
    await expect(total(page)).toHaveAccessibleName(
      "Combined Total (Decks Only) · 5 cards · $1.25"
    );
    await expect(total(page).getByRole("listitem")).toHaveCount(1);
    await expect(total(page).getByRole("listitem")).toContainText(
      `${names.charizard} 2 · ${names.gardevoir} 3`
    );
    // The total stays in view beside the sections as the page scrolls.
    await expect(total(page)).toHaveCSS("position", "sticky");
    await expect(
      page.getByText("Counting: Every Deck Built at Once.")
    ).toBeVisible();
    const countingDetails = page
      .locator("details")
      .filter({ has: page.locator("summary", { hasText: "How It Counts" }) });
    await countingDetails.locator("summary").click();
    await expect(countingDetails).toContainText(
      "Each spare copy counts toward one Deck only, oldest Deck first."
    );
    await expect(countingDetails.locator("p")).toBeVisible();
    await countingDetails.locator("summary").click();
    await expect(
      page.getByRole("link", { name: "Change it in Settings" })
    ).toHaveAttribute("href", "/settings");
    await expectPageChecks(page, "the Want List, All Decks");

    // The Decks picker scopes the view to one Deck: its section only, no combined total.
    await chooseDeck(page, names.gardevoir);
    await expect(page).toHaveURL(
      `${ORIGIN}/decks/want-list?deck=${ids.gardevoir}`
    );
    await expectDeckScope(page, names.gardevoir);
    await expect(
      page.getByRole("heading", {
        level: 2,
        name: `Want List · ${names.gardevoir}`,
      })
    ).toBeVisible();
    // m6 r3: the scoped summary names the Deck in its title and labels the count Needs.
    await expect(page.getByText("Needs", { exact: true })).toBeVisible();
    await expect(page.getByText("3 cards", { exact: true })).toBeVisible();
    await expect(page.getByRole("heading", { level: 3 })).toHaveText([
      names.gardevoir,
    ]);
    await expect(total(page)).toHaveCount(0);
    await expectPageChecks(page, "the Want List, one Deck");
    // A reload keeps the scope.
    await page.reload();
    await expectDeckScope(page, names.gardevoir);
    await chooseDeck(page, "All Decks");
    await expect(page).toHaveURL(`${ORIGIN}/decks/want-list`);
    await expect(total(page)).toBeVisible();

    // A Deck page opens its scoped view; the switch always opens All Decks.
    await views(page).getByRole("tab", { name: "My Decks" }).click();
    await expect(page).toHaveURL(`${ORIGIN}/decks`);
    await indexRow(page, names.gardevoir)
      .getByRole("link", { name: names.gardevoir, exact: true })
      .click();
    await page.getByRole("button", { name: "More Deck actions" }).click();
    await page.getByRole("menuitem", { name: "Open in Want List" }).click();
    await expect(page).toHaveURL(
      `${ORIGIN}/decks/want-list?deck=${ids.gardevoir}`
    );
    await expectDeckScope(page, names.gardevoir);
    await expect(page.getByRole("heading", { level: 3 })).toHaveText([
      names.gardevoir,
    ]);
    await views(page).getByRole("tab", { name: "My Decks" }).click();
    await views(page).getByRole("tab", { name: "Want List" }).click();
    await expectDeckScope(page, "All Decks");
    await expect(total(page)).toBeVisible();

    // Open Deck goes to the builder.
    await deckSection(page, names.charizard)
      .getByRole("link", { name: `Open Deck ${names.charizard}` })
      .click();
    await expect(page).toHaveURL(`${ORIGIN}/decks/${ids.charizard}`);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(
      names.charizard
    );
    await expect(page).toHaveTitle(`${names.charizard} · PrizeCheck`);
  });

  test("One Deck at a time names the Deck whose copies a line counts and the total takes the largest need", async ({
    page,
  }) => {
    await signIn(page);
    const { names } = await world(page);
    await page.goto(`${ORIGIN}/decks/want-list`);
    await page.getByRole("link", { name: "Change it in Settings" }).click();
    await expect(page).toHaveURL(`${ORIGIN}/settings`);
    // The link asks for the Decks section, so it is open.
    await page
      .getByRole("group", { name: "Want List Counting" })
      .getByRole("radio", { name: "One Deck at a Time" })
      .click();
    await expect(
      page.getByRole("region", { name: "Decks" }).getByRole("status")
    ).toHaveText("Want List counting set to One Deck at a Time.");

    await page.goto(`${ORIGIN}/decks/want-list`);
    await expect(page.getByText("Counting: One Deck at a Time.")).toBeVisible();
    await page.locator("summary", { hasText: "How It Counts" }).click();
    await expect(
      page.getByText(
        "Every copy you own counts for every Deck, even copies sleeved in another Deck."
      )
    ).toBeVisible();
    await expect(needs(page, names.gardevoir)).toContainText("1 of 3");
    await expect(needs(page, names.gardevoir)).toContainText(
      `Have 1 spare · 1 in ${names.charizard}`
    );
    await expect(needs(page, names.charizard)).toContainText("2 of 4");
    await expect(page.getByText("2 cards", { exact: true })).toBeVisible();
    await expect(total(page)).toHaveAccessibleName(
      "Combined Total (Decks Only) · 2 cards · $0.50"
    );
    await expect(total(page).getByRole("listitem")).toContainText(
      `${names.charizard} 2 · ${names.gardevoir} 1`
    );

    // The Deck card shows the updated cost to complete.
    await views(page).getByRole("tab", { name: "My Decks" }).click();
    await expect(indexRow(page, names.gardevoir)).toContainText(
      "$0.25 to complete (1/1 priced)"
    );

    // An address scoped to a Deck that isn't one of yours falls back to All Decks.
    await page.goto(`${ORIGIN}/decks/want-list?deck=${randomUUID()}`);
    await expect(
      page.getByText("That Deck wasn't found. Showing All Decks.")
    ).toBeVisible();
    await expectDeckScope(page, "All Decks");

    // So does an address whose Deck isn't an id at all.
    await page.goto(`${ORIGIN}/decks/want-list?deck=not-a-uuid`);
    await expectDeckScope(page, "All Decks");
    await expect(
      page.getByText("The Want List couldn't be loaded.")
    ).toHaveCount(0);
    await expect(page).toHaveURL(`${ORIGIN}/decks/want-list`);
    await expect(total(page)).toBeVisible();
  });

  test("the Decks picker is closed at rest, and the keyboard opens it, chooses a Deck in place and returns focus", async ({
    page,
  }) => {
    await signIn(page);
    const { names, ids } = await world(page);
    await page.goto(`${ORIGIN}/decks`);
    await views(page).getByRole("tab", { name: "Want List" }).click();
    const picker = decksPicker(page);
    await expectDeckScope(page, "All Decks");
    await expect(picker).toHaveAttribute("aria-expanded", "false");
    await expect(page.getByRole("menu")).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: names.gardevoir, exact: true })
    ).toHaveCount(0);
    const entries = await page.evaluate(() => history.length);

    await picker.focus();
    await page.keyboard.press("Enter");
    await expect(picker).toHaveAttribute("aria-expanded", "true");
    await expect(deckChoice(page, "All Decks")).toBeFocused();
    await expect(deckChoice(page, "All Decks")).toHaveAttribute(
      "aria-checked",
      "true"
    );
    await page.keyboard.press("Escape");
    await expect(page.getByRole("menu")).toHaveCount(0);
    await expect(picker).toBeFocused();

    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowDown");
    const next = page.getByRole("menuitemradio").nth(1);
    await expect(next).toBeFocused();
    const chosen = (await next.textContent())!.trim();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("menu")).toHaveCount(0);
    await expectDeckScope(page, chosen);
    await expect(picker).toBeFocused();
    const id = chosen === names.gardevoir ? ids.gardevoir : ids.charizard;
    await expect(page).toHaveURL(`${ORIGIN}/decks/want-list?deck=${id}`);
    // The scope replaces the address, so Back leaves the Want List.
    expect(await page.evaluate(() => history.length)).toBe(entries);
    await page.goBack();
    await expect(page).toHaveURL(`${ORIGIN}/decks`);
  });

  test("two Decks with the same name are each listed, and choosing the second scopes to it", async ({
    page,
  }) => {
    await signIn(page);
    const name = "Twin Deck";
    // Names are unique among siblings only, so the older one is moved into a Binder.
    const first = await createDeck(page, name, 2);
    const binder = (
      await api(page, "POST", "/api/location-tree", {
        name: "Binder",
        idempotency_key: randomUUID(),
      })
    ).location;
    const moved = await page.request.patch(`${ORIGIN}/api/decks/${first}`, {
      headers: { origin: ORIGIN },
      data: {
        parent_id: binder.id,
        parent_version: binder.version,
        version: 1,
        idempotency_key: randomUUID(),
      },
    });
    expect(moved.ok(), await moved.text()).toBe(true);
    const second = await createDeck(page, name, 1);
    await page.goto(`${ORIGIN}/decks/want-list`);
    await decksPicker(page).click();
    await expect(deckChoice(page, name)).toHaveCount(2);
    await deckChoice(page, name).nth(1).click();
    await expect(page).toHaveURL(`${ORIGIN}/decks/want-list?deck=${second}`);
    await expectDeckScope(page, name);
    await decksPicker(page).click();
    await expect(deckChoice(page, name).nth(0)).toHaveAttribute(
      "aria-checked",
      "false"
    );
    await expect(deckChoice(page, name).nth(1)).toHaveAttribute(
      "aria-checked",
      "true"
    );
  });

  test("a long list of Decks scrolls in the menu, and its last Deck can be chosen", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 600 });
    await signIn(page);
    let last = "";
    for (let index = 1; index <= 24; index++)
      last = await createDeck(page, `Deck ${index}`, 25 - index);
    await page.goto(`${ORIGIN}/decks/want-list`);
    await decksPicker(page).click();
    const choices = page.getByRole("menuitemradio");
    await expect(choices).toHaveCount(25);
    const final = deckChoice(page, "Deck 24");
    await expect(final).not.toBeInViewport();
    await page.keyboard.press("End");
    await expect(final).toBeFocused();
    await expect(final).toBeInViewport({ ratio: 1 });
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(`${ORIGIN}/decks/want-list?deck=${last}`);
    await expectDeckScope(page, "Deck 24");
  });
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 375, height: 812 }, hasTouch: true });

  for (const width of [320, 375, 390]) {
    test(`a long Deck name is cut short in the Decks picker at ${width}px`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 844 });
      await signIn(page);
      // Near the 120-character limit, so the menu item needs more than its two lines at every width.
      const name =
        "Charizard ex with a very long Deck name for the regional championship finals and the league night after them, list two";
      const deck = await createDeck(page, name, 1);
      const { iono } = editions();
      await setLine(page, deck, iono, 2);
      const fits = () =>
        expect.soft
          .poll(() =>
            page.evaluate(
              () =>
                document.documentElement.scrollWidth -
                document.documentElement.clientWidth
            )
          )
          .toBeLessThanOrEqual(0);
      const cutShort = async (text: Locator) => {
        await expect(text).toHaveCSS("text-overflow", "ellipsis");
        await expect
          .poll(() =>
            text.evaluate(
              (element) => element.scrollWidth > element.clientWidth
            )
          )
          .toBe(true);
      };

      for (const scoped of [false, true]) {
        await page.goto(
          `${ORIGIN}/decks/want-list${scoped ? `?deck=${deck}` : ""}`
        );
        const picker = decksPicker(page);
        await expectDeckScope(page, scoped ? name : "All Decks");
        await expectTouchTarget(picker);
        if (scoped) await cutShort(picker.locator("[title]"));
        // The chevron keeps its size beside a long name.
        await expect
          .poll(async () => (await picker.locator("svg").boundingBox())?.width)
          .toBe(14);
        await fits();
        await picker.tap();
        const item = deckChoice(page, name);
        await expect(item).toHaveAttribute("aria-checked", String(scoped));
        await expectTouchTarget(item);
        // The label wraps to a second line and is cut short there.
        const label = item.locator("span").last();
        await expect(label).toHaveCSS("-webkit-line-clamp", "2");
        await expect
          .poll(() =>
            label.evaluate((element) => ({
              // line-height is normal, about 1.2 times the font size.
              lines: Math.round(
                element.clientHeight /
                  (parseFloat(getComputedStyle(element).fontSize) * 1.2)
              ),
              cut: element.scrollHeight > element.clientHeight,
            }))
          )
          .toEqual({ lines: 2, cut: true });
        await expect(item).toBeInViewport({ ratio: 1 });
        await fits();
        await page.keyboard.press("Escape");
        await expect(picker).toBeFocused();
      }
    });
  }

  test("the combined total is a collapsed row under the summary, and nothing scrolls sideways", async ({
    page,
  }) => {
    await signIn(page);
    const { names } = await world(page);
    await page.goto(`${ORIGIN}/decks`);
    await expectTouchTarget(
      indexRow(page, names.gardevoir).getByRole("link", {
        name: names.gardevoir,
        exact: true,
      })
    );
    await expectPageChecks(page, "My Decks on a phone");

    await views(page).getByRole("tab", { name: "Want List" }).tap();
    await expect(page).toHaveURL(`${ORIGIN}/decks/want-list`);
    const row = page.getByText("Combined Total (Decks Only) · 5 cards");
    await expect(row).toBeVisible();
    // Collapsed: the cards it lists are hidden until it is opened.
    await expect(page.getByRole("list", { name: "Cards to get" })).toBeHidden();
    await expect(total(page)).toHaveCount(0);
    await expectTouchTarget(row);
    await expectTouchTarget(decksPicker(page));
    await expectTouchTarget(
      page.getByRole("link", { name: "Change it in Settings" })
    );
    await expectTouchTarget(
      page.locator("summary", { hasText: "How It Counts" })
    );
    await expectTouchTarget(
      page.getByRole("link", { name: `Open Deck ${names.charizard}` })
    );
    await expectPageChecks(page, "the Want List on a phone, total closed");
    await row.tap();
    await expect(
      page.getByRole("list", { name: "Cards to get" }).getByRole("listitem")
    ).toContainText(`${names.charizard} 2 · ${names.gardevoir} 3`);
    await expectPageChecks(page, "the Want List on a phone, total open");

    await chooseDeck(page, names.gardevoir);
    await expect(page.getByRole("heading", { level: 3 })).toHaveText([
      names.gardevoir,
    ]);
    await expect(page.getByText(/^Combined Total/)).toHaveCount(0);
    await expectPageChecks(page, "the Want List on a phone, one Deck");
  });
});

test("phone Want List restores its history entry scroll after opening a Deck", async ({
  page,
}) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await signIn(page);
  const { names } = await world(page);
  await page.goto(`${ORIGIN}/decks/want-list`);
  const open = deckSection(page, names.gardevoir).getByRole("link", {
    name: `Open Deck ${names.gardevoir}`,
  });
  await expect(open).toBeVisible();
  await settled(page);
  await open.scrollIntoViewIfNeeded();
  const saved = await page.evaluate(() => window.scrollY);
  expect(saved).toBeGreaterThan(0);
  await open.click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(
    names.gardevoir
  );
  await page.goBack();
  await expect(page).toHaveURL(/want-list/);
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(saved);
  // Focus returns to the Open Deck link that left, so the next Tab continues from there.
  await expect(open).toBeFocused();
  await test.info().attach("continuity-scroll.json", {
    body: JSON.stringify({
      saved,
      restored: await page.evaluate(() => window.scrollY),
    }),
    contentType: "application/json",
  });
});

for (const width of [375, 1280]) {
  test(`history restoration survives late prices and Back/Forward at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 812 });
    await signIn(page);
    // Two missing-card sections provide scroll room; the worked example's Holdings and Shelf are unnecessary here.
    const { iono } = editions();
    const suffix = randomUUID().slice(0, 6);
    const names = {
      charizard: `Charizard ex ${suffix}`,
      gardevoir: `Gardevoir ex ${suffix}`,
    };
    const first = await createDeck(page, names.charizard, 3);
    const second = await createDeck(page, names.gardevoir, 2);
    await setLine(page, first, iono, 4);
    await setLine(page, second, iono, 3);
    let returning = false;
    let releaseData!: () => void;
    let releaseCost!: () => void;
    let sawData!: () => void;
    let sawCost!: () => void;
    const dataGate = new Promise<void>((resolve) => {
      releaseData = resolve;
    });
    const costGate = new Promise<void>((resolve) => {
      releaseCost = resolve;
    });
    const dataSeen = new Promise<void>((resolve) => {
      sawData = resolve;
    });
    const costSeen = new Promise<void>((resolve) => {
      sawCost = resolve;
    });
    const isCost = (response: { url(): string }) =>
      new URL(response.url()).pathname === "/api/pokemon/want-list/cost";
    await page.route("**/api/pokemon/want-list", async (route) => {
      if (returning) {
        sawData();
        await dataGate;
      }
      await route.continue();
    });
    await page.route("**/api/pokemon/want-list/cost**", async (route) => {
      if (returning) {
        sawCost();
        await costGate;
      }
      await route.continue();
    });
    try {
      const firstCost = page.waitForResponse(isCost);
      await page.goto(`${ORIGIN}/decks/want-list`);
      await firstCost;
      await expect(checkingPrices(page)).toHaveCount(0);
      const open = deckSection(page, names.gardevoir).getByRole("link", {
        name: `Open Deck ${names.gardevoir}`,
      });
      await open.scrollIntoViewIfNeeded();
      const saved = await page.evaluate(() => window.scrollY);
      const linkTop = await open.evaluate(
        (element) => element.getBoundingClientRect().top
      );
      expect(saved).toBeGreaterThan(0);
      await open.click();
      await expect(page.getByRole("heading", { level: 1 })).toHaveText(
        names.gardevoir
      );
      const deckScroll = await page.evaluate(() => window.scrollY);
      returning = true;
      await page.goBack();
      await dataSeen;
      releaseData();
      await costSeen;
      // Reach the history position before prices add their later layout change.
      await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(saved);
      const costReturned = page.waitForResponse(isCost);
      releaseCost();
      await costReturned;
      await expect(checkingPrices(page)).toHaveCount(0);
      await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(saved);
      await expect
        .poll(() =>
          open.evaluate((element) => element.getBoundingClientRect().top)
        )
        .toBe(linkTop);
      await page.goForward();
      await expect(page.getByRole("heading", { level: 1 })).toHaveText(
        names.gardevoir
      );
      await expect
        .poll(() => page.evaluate(() => window.scrollY))
        .toBe(deckScroll);
      const nextCost = page.waitForResponse(isCost);
      await page.goBack();
      await nextCost;
      await expect(checkingPrices(page)).toHaveCount(0);
      await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(saved);
    } finally {
      releaseData();
      releaseCost();
    }
  });
}
test("Want List Back returns to where the page was when Open Deck was pressed, after a scripted scroll", async ({
  page,
}) => {
  // The review's path: window.scrollTo, then the first Open Deck link. Playwright scrolls that link into view before
  // it clicks, so the position to come back to is the one at the click, not the one scrolled to. At the phone size the
  // link is centred below the top (the review measured 393); at 1280×800 it lands at 0, which proves nothing.
  await page.setViewportSize({ width: 375, height: 812 });
  await signIn(page);
  await world(page);
  await page.goto(`${ORIGIN}/decks/want-list`);
  const open = page
    .getByRole("main")
    .getByRole("link", { name: /^Open Deck / })
    .first();
  await expect(open).toBeVisible();
  await settled(page);
  await page.evaluate(() => window.scrollTo(0, 9999));
  const scripted = await page.evaluate(() => window.scrollY);
  await page.evaluate(() => {
    document.addEventListener(
      "click",
      () => {
        (window as unknown as { atClick: number }).atClick = window.scrollY;
      },
      { capture: true, once: true }
    );
  });
  await open.click();
  const atClick = await page.evaluate(
    () => (window as unknown as { atClick: number }).atClick
  );
  expect(atClick).toBeGreaterThan(0);
  expect(atClick).not.toBe(scripted);
  await expect(page).not.toHaveURL(/want-list/);
  await page.goBack();
  await expect(page).toHaveURL(/want-list/);
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(atClick);
  await expect(open).toBeFocused();
});

for (const width of [375, 1280]) {
  test.describe(`lower Want List entry return at ${width}px`, () => {
    test.use({
      viewport: { width, height: width === 375 ? 812 : 800 },
      isMobile: width === 375,
      hasTouch: width === 375,
    });
    test("Back restores the lower entry and its focused Open Deck link", async ({
      page,
      collectors,
    }) => {
      const friend = await collectors.signIn();
      await nameCollector(friend.page, "Scroll Friend");
      await signIn(page);
      await nameCollector(page, "Scroll Collector");
      await befriend(page, friend.page);
      const { iono } = editions();
      const suffix = randomUUID().slice(0, 6);
      for (const [index, name] of [
        "Weekend",
        "Standard",
        "Published",
      ].entries()) {
        const id = await createDeck(page, `${name} ${suffix}`, 3 - index);
        await setLine(page, id, iono, 4);
      }
      await page.goto(`${ORIGIN}/decks/want-list`);
      await expect(
        page.getByRole("radio", { name: "Buy", exact: true })
      ).toBeVisible();
      await expect(checkingPrices(page)).toHaveCount(0);
      const open = deckSection(page, `Published ${suffix}`).getByRole("link", {
        name: `Open Deck Published ${suffix}`,
      });
      await open.evaluate((element) =>
        element.scrollIntoView({ block: "center" })
      );
      const saved = await page.evaluate(() => window.scrollY);
      expect(saved).toBeGreaterThan(0);
      await open.click();
      // Wait for the actual Deck, rather than returning while its lazy module is still loading.
      await expect(
        page.locator("main:visible").getByRole("heading", { level: 1 })
      ).toHaveText(`Published ${suffix}`);
      let releaseMatches!: () => void;
      const matchesGate = new Promise<void>((resolve) => {
        releaseMatches = resolve;
      });
      await page.route("**/api/social/want-list-matches**", async (route) => {
        await matchesGate;
        await route.continue();
      });
      try {
        await page.goBack();
        await expect(open).toBeFocused();
        // Mount Buy/Friends only after restoration has moved into the lower sections.
        await expect
          .poll(() => page.evaluate(() => window.scrollY))
          .toBeGreaterThan(0);
      } finally {
        releaseMatches();
      }
      await expect(
        page.getByRole("radio", { name: "Buy", exact: true })
      ).toBeVisible();
      await expect(checkingPrices(page)).toHaveCount(0);
      await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(saved);
      await expect(open).toBeInViewport();
    });
  });
}
