// Sort Unsorted and Sort This Location in the connected Riftbound Collection (#953), against a disposable migrated
// Riftbound database through the real gateway (web/tests/support/riftbound-stack.ts), as workspace-sort-unsorted.spec.ts
// proves them for Pokémon: a collector sorts one Location's cards by set or by Card Type into several Locations in one
// step with one Undo. Each test signs a new collector in.
import { randomUUID } from "node:crypto";
import { expect, test, type Locator, type Page } from "@playwright/test";
import {
  startRiftboundStack,
  type RiftboundStack,
} from "./support/riftbound-stack";
import { moreAction } from "./support/collection-controls";
import { expectTouchTarget } from "./support/touch-target";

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

const SORT = "/api/riftbound/moves/sort";
const DRAGON = "Synthetic Dragon|001/100";
/** What a collector starts with: 3 Units, a Champion Unit and a Battlefield, 2 Spells from another set, and 2 copies of a
 * card whose Card Type nobody recorded. */
const CARDS = {
  [DRAGON]: 3,
  "Synthetic Knight|002/100": 1,
  "Alpha Sprite|P-7": 2,
  "Synthetic Unit 01|003/100": 1,
  "Synthetic Unit 02|004/100": 2,
};
const START = ["Unsorted: 9"];
let owner: string;
let unsorted: string;

/** `POST /api/holdings/batch` takes at most this many Card Editions. */
const ADD_LIMIT = 200;
const phone = (page: Page) => page.viewportSize()!.width < 640;
const button = (scope: Page | Locator, name: string) =>
  scope.getByRole("button", { name, exact: true });
const sortDialog = (page: Page, name = "Unsorted") =>
  page.getByRole("dialog", { name: `Sort ${name}`, exact: true });
const piles = (page: Page, name?: string) =>
  sortDialog(page, name)
    .getByRole("list", { name: "Piles" })
    .getByRole("listitem");
const setup = (page: Page) =>
  sortDialog(page).getByRole("combobox", { name: "Sorting Setup" });
const notifications = (page: Page) =>
  page.getByRole("region", { name: "Notifications" });
const banner = (page: Page) =>
  page
    .getByRole("status")
    .filter({ hasText: "Your collection has changed since this view loaded." });

/** Sends a command as the collector's other device would, past anything the page intercepts. */
async function elsewhere(page: Page, path: string, data: object) {
  const response = await page.request.post(stack.origin + path, {
    headers: { origin: stack.origin },
    data: { ...data, idempotency_key: randomUUID() },
  });
  expect(response.ok()).toBe(true);
  return response.json();
}
async function add(page: Page, cards: Record<string, number>, to = unsorted) {
  const items = Object.entries(cards).map(([card, copies]) => ({
    edition_id: editions[card][0],
    quantity: String(copies),
  }));
  for (let at = 0; at < items.length; at += ADD_LIMIT)
    await elsewhere(page, "/api/riftbound/holdings/batch", {
      location_id: to,
      items: items.slice(at, at + ADD_LIMIT),
    });
}
async function show(page: Page, location: string, name: string) {
  await page.goto("about:blank");
  await page.goto(
    `${stack.entry}#riftbound:section=collection&location=${location}`
  );
  await expect(
    page.getByRole("heading", { level: 1, name, exact: true })
  ).toBeVisible();
}
async function start(page: Page, cards: Record<string, number> = CARDS) {
  owner = await stack.signIn(page);
  const tree = await page.request.get(
    `${stack.origin}/api/riftbound/location-tree`
  );
  unsorted = (await tree.json()).locations[0].id;
  await add(page, cards);
  await show(page, unsorted, "Unsorted");
}
const holdings = async () =>
  (
    await stack.query(
      `SELECT concat_ws(' / ', p.name, l.name) || ': ' || sum(h.quantity)::text AS line FROM holding h
       JOIN location l ON l.id = h.location_id LEFT JOIN location p ON p.id = l.parent_id
       WHERE l.owner_id = $1 GROUP BY p.name, l.name`,
      [owner]
    )
  )
    .map(({ line }) => line as string)
    .sort();
const openSort = async (page: Page) => {
  await moreAction(page, "Sort Unsorted");
  await expect(sortDialog(page)).toBeVisible();
};

for (const width of [1600, 390]) {
  test.describe(`at ${width}`, () => {
    test.beforeEach(async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
    });

    test(`sorts Unsorted by set in one step, and one Undo puts every card back, at ${width}`, async ({
      page,
    }) => {
      await start(page);
      await openSort(page);
      await expect(setup(page)).toHaveValue("By Set");
      // Riftbound has no sort by price, no For trade and no counted Deck need to sort by.
      await expect(setup(page).getByRole("option")).toHaveText([
        "By Set",
        "By Card Type",
      ]);
      await expect(piles(page)).toHaveCount(1);
      await expect(piles(page)).toContainText(
        /A · One Location per Set\s*9 cards/
      );
      await expect(piles(page)).toContainText(
        "One Location for each of 2 sets, in a new Location."
      );
      await button(sortDialog(page), "Sort 9 Cards").click();
      await expect(sortDialog(page)).toBeHidden();
      await expect(notifications(page)).toContainText(
        "Sorted 9 cards from Unsorted."
      );
      expect(await holdings()).toEqual([
        "Binder / Origins Synthetic: 2",
        "Binder / Synthetic Set 900: 7",
      ]);
      await expect(page.getByText("No cards in this Location.")).toBeVisible();
      await expect(button(page, "More Collection Actions")).toBeFocused();
      await expect(banner(page)).toBeHidden();
      await button(page, "More Collection Actions").click();
      await expect(
        page.getByRole("menuitem", { name: "Import…" })
      ).toBeVisible();
      await expect(
        page.getByRole("menuitem", { name: "Sort Unsorted" })
      ).toHaveCount(0);
      await page.keyboard.press("Escape");

      await button(notifications(page), "Undo").click();
      await expect(notifications(page)).toContainText("Undone");
      expect(await holdings()).toEqual(START);
    });

    test(`sorts by Card Type, and a card of no known type goes with every other card, at ${width}`, async ({
      page,
    }) => {
      await start(page);
      await openSort(page);
      await setup(page).selectOption("By Card Type");
      await expect(piles(page).locator("p:first-child")).toHaveText([
        /^A · Legends\s*0 cards$/,
        /^B · Units\s*4 cards$/,
        /^C · Spells\s*2 cards$/,
        /^D · Gear\s*0 cards$/,
        /^E · Battlefields\s*1 card$/,
        /^F · Runes\s*0 cards$/,
        /^G · Every Other Card\s*2 cards$/,
      ]);
      await sortDialog(page)
        .getByRole("checkbox", { name: "Sort Pile C" })
        .uncheck();
      await expect(piles(page).nth(2)).toContainText(
        "Not sorted. Stays in Unsorted."
      );
      await button(sortDialog(page), "Sort 7 Cards").click();
      await expect(sortDialog(page)).toBeHidden();
      await expect(notifications(page)).toContainText(
        "Sorted 7 cards from Unsorted."
      );
      expect(await holdings()).toEqual([
        "Battlefields: 1",
        "Other Cards: 2",
        "Units: 4",
        "Unsorted: 2",
      ]);

      await openSort(page);
      await expect(setup(page)).toHaveValue("By Card Type");
      await expect(
        sortDialog(page).getByRole("checkbox", { name: "Sort Pile C" })
      ).not.toBeChecked();
      await expect(
        sortDialog(page).getByRole("combobox", { name: "Pile B Location" })
      ).toHaveAccessibleDescription("");
      await button(sortDialog(page), "Cancel").click();
      await expect(button(page, "More Collection Actions")).toBeFocused();
    });

    test(`a card changed on another device draws the Piles again, before the sort and when it refuses, at ${width}`, async ({
      page,
    }) => {
      await start(page);
      await openSort(page);
      await button(sortDialog(page), "Sort 9 Cards").waitFor();
      await add(page, { [DRAGON]: 1 });
      // The collector comes back to the page, which reads what changed.
      await page.evaluate(() => window.dispatchEvent(new Event("focus")));
      await button(sortDialog(page), "Sort 10 Cards").waitFor();

      await page.route(
        `**${SORT}`,
        async (route) => {
          await add(page, { [DRAGON]: 1 });
          await route.continue();
        },
        { times: 1 }
      );
      await button(sortDialog(page), "Sort 10 Cards").click();
      await expect(sortDialog(page).getByRole("alert")).toHaveText(
        "Some cards here changed since the Piles were drawn. Nothing moved. Check the Piles and sort again."
      );
      expect(await holdings()).toEqual(["Unsorted: 11"]);
      await button(sortDialog(page), "Sort 11 Cards").click();
      await expect(sortDialog(page)).toBeHidden();
      expect(await holdings()).toEqual([
        "Binder / Origins Synthetic: 2",
        "Binder / Synthetic Set 900: 9",
      ]);
      await expect(banner(page)).toBeHidden();
    });

    test(`a sort whose answer is lost is sent again under the same key and applied once, at ${width}`, async ({
      page,
    }) => {
      await start(page);
      const sent: string[] = [];
      await page.route(`**${SORT}`, async (route) => {
        sent.push(route.request().postData()!);
        if (sent.length === 1) {
          await route.fetch();
          return route.abort("failed");
        }
        if (sent.length === 2) return route.fulfill({ status: 502 });
        return route.continue();
      });
      await openSort(page);
      for (let lost = 1; lost <= 2; lost++) {
        await button(sortDialog(page), "Sort 9 Cards").click();
        await expect.poll(() => sent.length).toBe(lost);
        await expect(sortDialog(page).getByRole("alert")).toHaveText(
          "Sorting may not have finished. Press Sort again to check safely."
        );
        await expect(setup(page)).toBeDisabled();
      }
      await button(sortDialog(page), "Sort 9 Cards").click();
      await expect(sortDialog(page)).toBeHidden();
      await expect(notifications(page)).toContainText(
        "Sorted 9 cards from Unsorted."
      );
      expect(sent).toHaveLength(3);
      expect(new Set(sent).size).toBe(1);
      await button(notifications(page), "Undo").click();
      await expect(notifications(page)).toContainText("Undone");
      expect(await holdings()).toEqual(START);
    });

    test(`any Location with cards is sorted from its settings, but not an empty one, a folder or a Deck, at ${width}`, async ({
      page,
    }) => {
      await start(page);
      const make = async (name: string, parent?: object) =>
        (
          await elsewhere(page, "/api/riftbound/location-tree", {
            name,
            ...parent,
          })
        ).location;
      const shelf = await make("Shelf");
      const box = await make("Box", {
        parent_id: shelf.id,
        parent_version: shelf.version,
      });
      await make("Spare Box");
      const deck = (
        await elsewhere(page, "/api/riftbound/decks", { name: "Aggro" })
      ).location;
      await add(page, CARDS, box.id);
      await add(page, CARDS, deck.id);
      await show(page, box.id, "Box");
      await button(page, "More Collection Actions").click();
      await expect(
        page.getByRole("menuitem", { name: "Sort Unsorted" })
      ).toHaveCount(0);
      await page.keyboard.press("Escape");

      const settings = async (path: string) => {
        const drawer = page.getByRole("dialog", {
          name: "Locations",
          exact: true,
        });
        if (phone(page) && !(await drawer.isVisible()))
          await button(page, "Locations").click();
        await button(
          phone(page) ? drawer : page.locator("aside").first(),
          `Settings for ${path}`
        ).click();
        const name = path.split(" / ").pop()!;
        const dialog = page.getByRole("dialog", { name, exact: true });
        await expect(dialog).toBeVisible();
        return dialog;
      };
      for (const path of ["Shelf", "Spare Box", "Aggro"]) {
        const dialog = await settings(path);
        await expect(button(dialog, "Sort This Location")).toHaveCount(0);
        await button(dialog, "Close").click();
        await expect(dialog).toBeHidden();
      }

      const opener = phone(page) ? "Locations" : "Settings for Shelf / Box";
      await button(await settings("Shelf / Box"), "Sort This Location").click();
      await expect(sortDialog(page, "Box")).toBeVisible();
      await expect(page.getByRole("dialog")).toHaveCount(1);
      await button(sortDialog(page, "Box"), "Cancel").click();
      await expect(button(page, opener)).toBeFocused();

      const unsortedSettings = await settings("Unsorted");
      await expect(
        button(unsortedSettings, "Sort This Location")
      ).toBeVisible();
      await button(unsortedSettings, "Close").click();
      await expect(unsortedSettings).toBeHidden();
      await button(await settings("Shelf / Box"), "Sort This Location").click();
      const into = sortDialog(page, "Box").getByRole("combobox", {
        name: "Pile A Set Locations Go In",
      });
      await expect(into.getByRole("option")).toHaveText([
        "Shelf",
        "Spare Box",
        "New Location…",
      ]);
      await into.selectOption("Spare Box");
      await button(sortDialog(page, "Box"), "Sort 9 Cards").click();
      await expect(sortDialog(page, "Box")).toBeHidden();
      await expect(notifications(page)).toContainText(
        "Sorted 9 cards from Box."
      );
      await expect(button(page, opener)).toBeFocused();
      expect(await holdings()).toEqual([
        "Aggro: 9",
        "Spare Box / Origins Synthetic: 2",
        "Spare Box / Synthetic Set 900: 7",
        "Unsorted: 9",
      ]);
    });
  });
}

test("the sort is easy to tap and never scrolls sideways at 320", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 700 });
  await start(page);
  await openSort(page);
  await setup(page).selectOption("By Card Type");
  await expect(piles(page)).toHaveCount(7);
  await expectTouchTarget(setup(page), ["height"]);
  await expectTouchTarget(
    sortDialog(page)
      .getByRole("checkbox", { name: "Sort Pile A" })
      .locator("xpath=..")
  );
  for (const name of ["Cancel", "Sort 9 Cards"])
    await expectTouchTarget(button(sortDialog(page), name), ["height"]);
  await expect
    .poll(() =>
      sortDialog(page).evaluate((element) =>
        [element, ...element.querySelectorAll("*")]
          .filter(
            (each) =>
              each === element ||
              /auto|scroll/.test(getComputedStyle(each).overflowX)
          )
          .filter((each) => each.scrollWidth > each.clientWidth)
          .map((each) => each.className)
      )
    )
    .toEqual([]);
});

// Last, since it replaces the Catalog the tests above use.
test.describe("with more cards than one sort takes", () => {
  test.beforeAll(() => {
    editions = stack.seed("many");
  });
  for (const width of [1600, 390])
    test(`310 cards go in two sorts at ${width}`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      await start(
        page,
        Object.fromEntries(Object.keys(editions).map((card) => [card, 1]))
      );
      await openSort(page);
      await expect(sortDialog(page)).toContainText(
        "This one moves 300 cards; sort again for the other 10 cards."
      );
      await button(sortDialog(page), "Sort 300 Cards").click();
      await expect(sortDialog(page)).toBeHidden();
      expect(await holdings()).toEqual([
        "Binder / Synthetic Set 900: 300",
        "Unsorted: 10",
      ]);
      await openSort(page);
      await button(sortDialog(page), "Sort 10 Cards").click();
      await expect(sortDialog(page)).toBeHidden();
      expect(await holdings()).toEqual(["Binder / Synthetic Set 900: 310"]);
      await button(notifications(page), "Undo").click();
      await expect(notifications(page)).toContainText("Undone");
      expect(await holdings()).toEqual([
        "Binder / Synthetic Set 900: 300",
        "Unsorted: 10",
      ]);
    });
});
