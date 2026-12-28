// The connected Riftbound Collection and Locations (#662, WP-D2 in #683) against a disposable migrated Riftbound
// database: page -> generated client -> /api/riftbound -> the real gateway -> the Riftbound backend -> database. The file
// starts its own stack (web/tests/support/riftbound-stack.ts), so it is not tagged @slow.
//
// Each test signs a new collector in, so it starts with an empty Collection; the two-owner test signs a second one in, in
// its own browser context. What this proves: Collection and Location reads and writes, Undo and idempotent retries, that
// each collector sees only their own, with the user id the gateway signs, and that Layout, Card size and Names follow the
// collector's account to a second device (#793), and that the filters (#948) list and act on the same cards.
import { expect, test, type Locator, type Page } from "@playwright/test";
import { openQueue } from "./support/add-bar";
import {
  startRiftboundStack,
  type RiftboundStack,
} from "./support/riftbound-stack";
import { filterChoice, openFilters } from "./support/catalog-filters";
import { openView, withView } from "./support/collection-controls";
import { drag, handle } from "./support/range-slider";
import { scrollToEnd } from "./support/riftbound-gallery";

test.describe.configure({ mode: "serial", timeout: 120_000 });
// A trace, screenshot or video would keep cookie headers and the OAuth callback URL (code and state) of the sign-in walk.
test.use({ trace: "off", screenshot: "off", video: "off" });
let stack: RiftboundStack;
let noSnapshot: string | undefined;
test.beforeAll(async () => {
  test.setTimeout(180_000);
  // Playwright's automatic page snapshot keeps the fake consent page's callback URL; off for this file's tests.
  noSnapshot = process.env.PLAYWRIGHT_NO_COPY_PROMPT;
  process.env.PLAYWRIGHT_NO_COPY_PROMPT = "1";
  stack = await startRiftboundStack();
  stack.seed("populated");
});
test.afterAll(async () => {
  if (noSnapshot === undefined) delete process.env.PLAYWRIGHT_NO_COPY_PROMPT;
  else process.env.PLAYWRIGHT_NO_COPY_PROMPT = noSnapshot;
  await stack?.stop();
});
/** The collector the test's page signed in as. */
let owner: string;

const COLLECTION = "#riftbound:section=collection";
const SPRITE = "Alpha Sprite, OGN P-7, Normal";
const KNIGHT = "Synthetic Knight, 002/100, Unspecified Variant";
const DRAGON = "Synthetic Dragon, 001/100, Normal";

/** Chooses one of the Location's actions from the ⋯ menu in its settings. */
async function choose(settings: Locator, name: "Rename" | "Move" | "Delete") {
  await settings.getByRole("button", { name: /^More Actions for / }).click();
  await settings.getByRole("menuitem", { name, exact: true }).click();
}

/** Signs a new collector in through the stack's own gateway with Pokémon sentinels stored, and returns the storage to compare. */
async function signIn(page: Page) {
  owner = await stack.signIn(page);
  await page.goto(`${stack.origin}/auth/session`);
  await page.evaluate(() => {
    localStorage.setItem(
      "prizecheck:workspace:preferences:v1:1",
      '{"sentinel":"local"}'
    );
    sessionStorage.setItem("prizecheck:session:sentinel", "session");
  });
  return storage(page);
}
const storage = (page: Page) =>
  page.evaluate(() => ({
    local: Object.fromEntries(Object.entries(localStorage)),
    session: Object.fromEntries(Object.entries(sessionStorage)),
  }));
const open = async (page: Page, hash = "") => {
  await page.goto("about:blank");
  await page.goto(stack.entry + hash);
};
/** This test's Holdings in the database, as "<Location name>: <quantity>" with exact quantities. */
const held = async (collector = owner) =>
  (
    await stack.query(
      `SELECT l.name || ': ' || h.quantity::text AS line FROM holding h
       JOIN location l ON l.owner_id = h.owner_id AND l.id = h.location_id
       WHERE h.owner_id = $1 ORDER BY l.name`,
      [collector]
    )
  ).map((row) => row.line);
/** This test's Locations in the database by path, each with the copies stored directly in it. */
const tree = async () =>
  (
    await stack.query(
      `WITH RECURSIVE at AS (
         SELECT id, name AS path FROM location WHERE owner_id = $1 AND parent_id IS NULL
         UNION ALL
         SELECT l.id, at.path || ' / ' || l.name FROM location l JOIN at ON l.parent_id = at.id)
       SELECT at.path || coalesce(': ' || (SELECT sum(quantity) FROM holding WHERE location_id = at.id)::text, '') AS line
       FROM at`,
      [owner]
    )
  )
    .map((row) => row.line as string)
    .sort();
const phone = (page: Page) => page.viewportSize()!.width < 640;
const catalogResults = (page: Page) =>
  page.getByRole("region", { name: "Catalog results" });
const addBar = (page: Page) =>
  page.getByRole("region", { name: "Add to a Location" });
const notifications = (page: Page) =>
  page.getByRole("region", { name: "Notifications" });
const results = (page: Page) =>
  page.getByRole("region", { name: "Collection results" });
const navigation = (page: Page) =>
  page.getByRole("navigation", {
    name: phone(page) ? "Mobile navigation" : "Main navigation",
  });
const toCollection = (page: Page) =>
  navigation(page)
    .getByRole("button", { name: "Collection", exact: true })
    .click();
/** The Locations sidebar, or at phone width the drawer, opened. */
async function locations(page: Page): Promise<Locator> {
  if (!phone(page))
    return page.locator("aside").filter({
      has: page.getByRole("navigation", { name: "Locations", exact: true }),
    });
  const drawer = page.getByRole("dialog", { name: "Locations", exact: true });
  if (!(await drawer.isVisible()))
    await page.getByRole("button", { name: "Locations", exact: true }).click();
  return drawer;
}

/** The collector's Collection preferences as the Riftbound API answers them. */
async function accountPreferences(page: Page) {
  const response = await page.request.get(
    `${stack.origin}/api/riftbound/settings/preferences`
  );
  expect(response.status()).toBe(200);
  return response.json();
}
/** Waits until this device has no preference change the account hasn't answered. */
const accountSettled = (page: Page) =>
  expect
    .poll(() =>
      page.evaluate(() => {
        const state = Object.entries(localStorage).find(([key]) =>
          key.startsWith("prizecheck:riftbound:account-preferences:v1:")
        )?.[1];
        return state ? JSON.parse(state).unsent : null;
      })
    )
    .toEqual({});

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
  await expect(
    dialog.getByRole("combobox", { name: "Location" }).locator("option:checked")
  ).toHaveText("Unsorted");
  for (let n = 1; n < copies; n++)
    await dialog
      .getByRole("button", { name: "Increase Quantity", exact: true })
      .click();
  const label = `Add ${copies} ${copies === 1 ? "Copy" : "Copies"}`;
  await dialog.getByRole("button", { name: label, exact: true }).click();
  await expect(notifications(page)).toContainText(
    `Added ${copies} ${copies === 1 ? "copy" : "copies"} to Unsorted`
  );
  await expect(dialog).toHaveCount(0);
}

/** Opens Move or Remove for a Sprite copy in `location`, where the change before left one. Until the list is read again
 * it draws the old tiles, and a copy picked on one is dropped if its Location no longer holds the card. */
async function act(page: Page, action: "Move…" | "Remove…", location: string) {
  await results(page)
    .getByRole("button", { name: `${SPRITE}, ${location}`, exact: true })
    .first()
    .click();
  if (phone(page))
    await page
      .getByRole("dialog")
      .getByRole("button", { name: action, exact: true })
      .click();
  else {
    await page.getByRole("button", { name: "Actions", exact: true }).click();
    await page.getByRole("menuitem", { name: action, exact: true }).click();
  }
}

/** The copy tiles on the Collection page (not the end's Retry). */
const copyTiles = (page: Page) =>
  results(page).getByRole("listitem").getByRole("button");
/** The selection bar's Actions, then one of its items. */
async function selectionAction(page: Page, action: "Move…" | "Remove…") {
  await page.getByRole("button", { name: "Actions", exact: true }).click();
  await page.getByRole("menuitem", { name: action, exact: true }).click();
}
/** Drags a marquee from empty grid space past the last tile back over every tile. */
async function marqueeAll(page: Page) {
  const boxes = await Promise.all(
    (await copyTiles(page).all()).map((tile) => tile.boundingBox())
  );
  const first = boxes[0]!;
  const last = boxes[boxes.length - 1]!;
  const from = { x: last.x + last.width + 24, y: last.y + 8 };
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(first.x + 8, first.y + first.height - 8, {
    steps: 8,
  });
  await expect(page.locator("[data-marquee-band]")).toBeVisible();
  await page.mouse.up();
  await expect(page.locator("[data-marquee-band]")).toHaveCount(0);
}

async function createLocation(page: Page, name: string, parent = "") {
  await (
    await locations(page)
  )
    .getByRole("button", { name: "Create Location", exact: true })
    .click();
  const dialog = page.getByRole("dialog", {
    name: "Create Location",
    exact: true,
  });
  await dialog.getByRole("textbox", { name: "Name", exact: true }).fill(name);
  await dialog
    .getByRole("combobox", { name: "Parent", exact: true })
    .selectOption({ label: parent || "Top Level" });
  await dialog
    .getByRole("button", { name: "Create Location", exact: true })
    .click();
  await expect(dialog).toHaveCount(0);
  await closeLocations(page);
}
/** At phone width, closes the Locations drawer so the copy tiles take clicks again. */
async function closeLocations(page: Page) {
  const drawer = page.getByRole("dialog", { name: "Locations", exact: true });
  if (phone(page) && (await drawer.isVisible())) {
    await page.keyboard.press("Escape");
    await expect(drawer).toBeHidden();
  }
}

for (const width of [1280, 390]) {
  test.describe(`at ${width}`, () => {
    test.beforeEach(async ({ page }) => {
      await page.setViewportSize({ width, height: 844 });
    });

    test(`signed out, the entry offers the Catalog with no way to add and no Collection, and signed in every tile has a + at ${width}`, async ({
      page,
    }) => {
      await open(page);
      await expect(
        navigation(page).getByRole("button", { name: "Catalog", exact: true })
      ).toBeVisible();
      await expect(
        navigation(page).getByRole("button", {
          name: "Collection",
          exact: true,
        })
      ).toHaveCount(0);
      // Signed out the connected Catalog asks for a sign-in: nothing can be queued, so no + and no add bar.
      await expect(catalogResults(page)).toHaveCount(0);
      await expect(page.getByRole("alert")).toContainText(
        "Sign in to see the Catalog."
      );
      await expect(
        page.getByRole("button", { name: /^One more / })
      ).toHaveCount(0);
      await expect(addBar(page)).toHaveCount(0);

      // Signed in, every tile has its +, and the bar waits for a queued card.
      await signIn(page);
      await open(page);
      await expect(
        navigation(page).getByRole("button", {
          name: "Collection",
          exact: true,
        })
      ).toBeVisible();
      await expect(
        catalogResults(page).getByRole("button", {
          name: "One more Alpha Sprite OGN P-7 Normal",
          exact: true,
        })
      ).toBeVisible();
      await expect(addBar(page)).toHaveCount(0);
    });

    test(`browse, Add, Move and Remove, each with Undo, in game-scoped state at ${width}`, async ({
      page,
    }) => {
      const before = await signIn(page);
      const requests: string[] = [];
      page.on("request", (request) => {
        const path = new URL(request.url()).pathname;
        if (path.startsWith("/api/")) requests.push(path);
      });
      await open(page);
      await add(page, SPRITE, 3);
      expect(await held()).toEqual(["Unsorted: 3"]);
      await notifications(page)
        .getByRole("button", { name: "Undo", exact: true })
        .click();
      await expect(notifications(page)).toContainText("Undone");
      await expect.poll(held).toEqual([]);
      await add(page, SPRITE, 2);

      await toCollection(page);
      expect(await page.evaluate(() => history.state?.game)).toBe("riftbound");
      await expect(page.getByText("2 copies · 1 edition")).toBeVisible();
      await expect(
        results(page).getByRole("button", {
          name: `${SPRITE}, Unsorted`,
          exact: true,
        })
      ).toHaveCount(2);
      await createLocation(page, "Binder");

      await act(page, "Move…", "Unsorted");
      const move = page.getByRole("dialog", { name: "Move 1 Copy" });
      await move
        .getByRole("combobox", { name: "Location" })
        .selectOption({ label: "Binder" });
      await move.getByRole("button", { name: "Move 1 Copy" }).click();
      await expect(notifications(page)).toContainText("Moved 1 copy to Binder");
      expect(await held()).toEqual(["Binder: 1", "Unsorted: 1"]);
      await notifications(page)
        .getByRole("button", { name: "Undo", exact: true })
        .click();
      await expect(notifications(page)).toContainText("Undone");
      await expect.poll(held).toEqual(["Unsorted: 2"]);

      await act(page, "Remove…", "Unsorted");
      await page
        .getByRole("dialog", { name: "Remove 1 Copy from Your Collection" })
        .getByRole("button", { name: "Remove 1 Copy" })
        .click();
      await expect(notifications(page)).toContainText(
        "Removed 1 copy from your Collection"
      );
      expect(await held()).toEqual(["Unsorted: 1"]);
      await expect(page.getByText("1 copy · 1 edition")).toBeVisible();
      await notifications(page)
        .getByRole("button", { name: "Undo", exact: true })
        .click();
      await expect(notifications(page)).toContainText("Undone");
      await expect.poll(held).toEqual(["Unsorted: 2"]);
      await expect(page.getByText("2 copies · 1 edition")).toBeVisible();

      // Game-scoped state: only Riftbound's API, a Riftbound history entry, and the Pokémon sentinels untouched.
      expect(page.url()).toContain("#riftbound:");
      expect(await page.evaluate(() => history.state?.game)).toBe("riftbound");
      expect(requests.length).toBeGreaterThan(0);
      for (const path of requests)
        expect(path.startsWith("/api/riftbound/"), path).toBe(true);
      expect(requests).toContain("/api/riftbound/holdings/batch");
      await page.goto(`${stack.origin}/auth/session`);
      expect(await storage(page)).toEqual(before);
    });

    test(`dismissing a refused Undo offers the earlier one, and a dismissed Undo is never offered again, at ${width}`, async ({
      page,
    }) => {
      await signIn(page);
      await open(page);
      const undoIds = async (): Promise<string[]> => {
        const response = await page.request.get(
          `${stack.origin}/api/riftbound/moves/undo`
        );
        expect(response.status()).toBe(200);
        return (await response.json()).map((entry: { id: string }) => entry.id);
      };
      const press = (name: string) =>
        notifications(page).getByRole("button", { name, exact: true }).click();
      const moveOne = async (from: string, destination: string) => {
        await act(page, "Move…", from);
        const move = page.getByRole("dialog", { name: "Move 1 Copy" });
        await move
          .getByRole("combobox", { name: "Location" })
          .selectOption({ label: destination });
        await move.getByRole("button", { name: "Move 1 Copy" }).click();
        await expect(notifications(page)).toContainText(
          `Moved 1 copy to ${destination}`
        );
      };
      await add(page, SPRITE, 1);
      const [added] = await undoIds();
      await toCollection(page);
      await createLocation(page, "Binder");
      await createLocation(page, "Tin");
      await moveOne("Unsorted", "Binder");
      await moveOne("Binder", "Tin");
      const [toTin, toBinder] = await undoIds();

      // The moved copy leaves the Tin, so undoing the second Move is refused. The copy is back in the Binder, so the
      // first Move can still be undone.
      await stack.query(
        `UPDATE holding SET location_id =
           (SELECT id FROM location WHERE owner_id = $1 AND name = 'Binder')
         WHERE owner_id = $1`,
        [owner]
      );
      await press("Undo");
      await expect(notifications(page)).toContainText(
        "Cards changed since then, so this can't be undone. Dismiss it to reach an earlier action."
      );
      await press("Dismiss Undo");
      await expect(notifications(page)).toContainText(
        "Dismissed. You can still undo your earlier move from Unsorted to Binder."
      );
      expect(await undoIds()).toEqual([toBinder, added]);
      await press("Undo");
      await expect(notifications(page)).toContainText("Undone");
      await expect.poll(held).toEqual(["Unsorted: 1"]);

      // Closing a notice dismisses its Undo too. After a reload, neither dismissed Undo comes back as the earlier one.
      await moveOne("Unsorted", "Tin");
      const [closed] = await undoIds();
      await press("Dismiss");
      await expect.poll(undoIds).toEqual([added]);
      await page.reload();
      await moveOne("Tin", "Binder");
      expect(await undoIds()).not.toContain(closed);
      expect(await undoIds()).not.toContain(toTin);
      await stack.query(
        `UPDATE holding SET location_id =
           (SELECT id FROM location WHERE owner_id = $1 AND name = 'Unsorted')
         WHERE owner_id = $1`,
        [owner]
      );
      await press("Undo");
      await press("Dismiss Undo");
      await expect(notifications(page)).toContainText(
        "Dismissed. You can still undo your earlier add to Unsorted."
      );
      await press("Undo");
      await expect(notifications(page)).toContainText("Undone");
      await expect.poll(held).toEqual([]);
    });

    test(`select copies across two Locations, Move them and Remove them, each with one Undo, at ${width}`, async ({
      page,
    }) => {
      await signIn(page);
      await open(page);
      await add(page, SPRITE, 2);
      await add(page, KNIGHT, 1);
      await toCollection(page);
      await createLocation(page, "Binder");
      await createLocation(page, "Box");
      // One copy at a time still works: the first Sprite goes to Binder.
      await act(page, "Move…", "Unsorted");
      const single = page.getByRole("dialog", { name: "Move 1 Copy" });
      await single
        .getByRole("combobox", { name: "Location" })
        .selectOption({ label: "Binder" });
      await single.getByRole("button", { name: "Move 1 Copy" }).click();
      await expect(notifications(page)).toContainText("Moved 1 copy to Binder");
      await expect(copyTiles(page)).toHaveCount(3);
      const before = (await held()).sort();
      expect(before).toEqual(["Binder: 1", "Unsorted: 1", "Unsorted: 1"]);
      const sprite = (location: string) =>
        results(page).getByRole("button", {
          name: `${SPRITE}, ${location}`,
          exact: true,
        });
      const knight = results(page).getByRole("button", {
        name: /^Synthetic Knight, .*, Unsorted$/,
      });
      const bar = page.locator('[aria-label="Selected copies"]');

      // The list shows the Move before the copies are selected.
      await expect(sprite("Binder")).toHaveCount(1);
      // Every copy, from Binder and Unsorted: a marquee on desktop, Select mode taps on a phone.
      if (phone(page)) {
        const select = page.getByRole("button", {
          name: "Select",
          exact: true,
        });
        await select.click();
        await expect(select).toHaveAttribute("aria-pressed", "true");
        for (const tile of await copyTiles(page).all()) await tile.click();
        await expect(page.getByRole("dialog")).toHaveCount(0);
      } else await marqueeAll(page);
      await expect(
        results(page).locator('li button[aria-pressed="true"]')
      ).toHaveCount(3);
      await expect(bar).toContainText("3 copies selected");
      await expect(bar).toContainText("2 editions · 2 locations");
      await selectionAction(page, "Move…");
      const move = page.getByRole("dialog", { name: "Move 3 Copies" });
      await move
        .getByRole("combobox", { name: "Location" })
        .selectOption({ label: "Box" });
      await move.getByRole("button", { name: "Move 3 Copies" }).click();
      await expect(notifications(page)).toContainText("Moved 3 copies to Box");
      await expect(bar).toHaveCount(0);
      expect((await held()).sort()).toEqual(["Box: 1", "Box: 2"]);
      await notifications(page)
        .getByRole("button", { name: "Undo", exact: true })
        .click();
      await expect(notifications(page)).toContainText("Undone");
      await expect.poll(async () => (await held()).sort()).toEqual(before);

      // Two copies from two Locations: Ctrl-click on desktop, Select mode taps on a phone.
      await expect(sprite("Binder")).toBeVisible();
      await sprite("Binder").click();
      if (phone(page)) await knight.click();
      else await knight.click({ modifiers: ["ControlOrMeta"] });
      await expect(bar).toContainText("2 copies selected");
      await expect(bar).toContainText("2 editions · 2 locations");
      await selectionAction(page, "Remove…");
      const remove = page.getByRole("dialog", {
        name: "Remove 2 Copies from Your Collection",
      });
      await expect(remove).toContainText("From Binder");
      await expect(remove).toContainText("From Unsorted");
      await remove.getByRole("button", { name: "Remove 2 Copies" }).click();
      await expect(notifications(page)).toContainText(
        "Removed 2 copies from your Collection"
      );
      expect(await held()).toEqual(["Unsorted: 1"]);
      await expect(sprite("Unsorted")).toBeVisible();
      await expect(copyTiles(page)).toHaveCount(1);
      await notifications(page)
        .getByRole("button", { name: "Undo", exact: true })
        .click();
      await expect(notifications(page)).toContainText("Undone");
      await expect.poll(async () => (await held()).sort()).toEqual(before);
      await expect(copyTiles(page)).toHaveCount(3);
    });

    // #1053: the list's read is held after each Move, so everything picked here is picked on the tiles from before it.
    test(`a copy picked right after its Move stays picked when the list updates, unless it is really gone, at ${width}`, async ({
      page,
    }) => {
      await signIn(page);
      await open(page);
      await add(page, SPRITE, 1);
      const [{ edition }] = await stack.query(
        `SELECT edition_id::text AS edition FROM holding WHERE owner_id = $1`,
        [owner]
      );
      await add(page, KNIGHT, 1);
      await toCollection(page);
      await createLocation(page, "Binder");
      await createLocation(page, "Box");
      const tile = (location: string) =>
        results(page).getByRole("button", {
          name: `${SPRITE}, ${location}`,
          exact: true,
        });
      const bar = page.locator('[aria-label="Selected copies"]');
      const card = page.getByRole("dialog", {
        name: "Alpha Sprite",
        exact: true,
      });
      /** Moves the picked copy with the list's next reads held; gives what lets them through. */
      const moveHeld = async (destination: string) => {
        const move = page.getByRole("dialog", { name: "Move 1 Copy" });
        await move
          .getByRole("combobox", { name: "Location" })
          .selectOption({ label: destination });
        let release = () => {};
        const free = new Promise<void>((resolve) => (release = resolve));
        const list = /\/api\/riftbound\/collection\/holdings\?/;
        await page.route(list, async (route) => {
          await free;
          await route.continue();
        });
        const asked = page.waitForRequest(list);
        await move.getByRole("button", { name: "Move 1 Copy" }).click();
        await expect(notifications(page)).toContainText(
          `Moved 1 copy to ${destination}`
        );
        await asked;
        await expect(bar).toHaveCount(0);
        return release;
      };
      /** The phone's card sheet, or the selection bar, opens Move. */
      const askToMove = async () => {
        if (phone(page))
          await card
            .getByRole("button", { name: "Move…", exact: true })
            .click();
        else await selectionAction(page, "Move…");
      };

      await act(page, "Move…", "Unsorted");
      let release = await moveHeld("Binder");
      await tile("Unsorted").click();
      await expect(bar).toContainText("1 copy selected");
      release();
      await expect(tile("Binder")).toHaveAttribute("aria-pressed", "true");
      await expect(
        results(page).locator('li button[aria-pressed="true"]')
      ).toHaveCount(1);
      await expect(bar).toContainText("1 copy selected");
      if (phone(page)) await expect(card).toBeVisible();

      // Move… takes the copy from where it is now, also when it is pressed before the list has updated.
      await askToMove();
      release = await moveHeld("Box");
      await tile("Binder").click();
      await askToMove();
      release();
      release = await moveHeld("Unsorted");
      expect((await held()).sort()).toEqual(["Unsorted: 1", "Unsorted: 1"]);

      // Removed on another device before the list updates: nothing stays picked.
      await tile("Box").click();
      await expect(bar).toContainText("1 copy selected");
      await stack.query(
        `DELETE FROM holding WHERE owner_id = $1 AND edition_id = $2`,
        [owner, edition]
      );
      release();
      await expect(copyTiles(page)).toHaveCount(1);
      await expect(bar).toHaveCount(0);
      await expect(page.getByRole("dialog")).toHaveCount(0);
      expect(await held()).toEqual(["Unsorted: 1"]);
    });

    test(`Location commands at ${width}`, async ({ page }) => {
      await signIn(page);
      await open(page, COLLECTION);
      await expect(
        page.getByText("No cards in your Collection yet.")
      ).toBeVisible();
      await createLocation(page, "Shelf");
      await createLocation(page, "Box");
      await createLocation(page, "Spare");
      const settings = page.getByRole("dialog", {
        name: /^(Box|Deck box|Spare)$/,
      });
      const settingsFor = async (path: string) =>
        (await locations(page))
          .getByRole("button", { name: `Settings for ${path}`, exact: true })
          .click();
      /** A Location's row in the visible Location tree. */
      const row = async (name: string) =>
        (await locations(page)).getByRole("link", { name, exact: true });
      await expect(await row("Box")).toBeVisible();

      await settingsFor("Box");
      await choose(settings, "Rename");
      await settings.getByRole("textbox", { name: "New Name" }).fill("Shelf");
      await settings.getByRole("button", { name: "Save Name" }).click();
      await expect(settings.getByRole("alert")).toContainText(
        "A sibling already has that name."
      );
      await settings
        .getByRole("textbox", { name: "New Name" })
        .fill("Deck box");
      await settings.getByRole("button", { name: "Save Name" }).click();
      await expect(settings).toHaveCount(0);
      await expect(await row("Deck box")).toBeVisible();
      await expect(await row("Box")).toHaveCount(0);

      await settingsFor("Deck box");
      await choose(settings, "Move");
      await settings.getByRole("combobox").selectOption({ label: "Shelf" });
      await settings
        .getByRole("button", { name: "Move Location", exact: true })
        .click();
      await expect(settings).toHaveCount(0);
      // Shelf now holds Deck box: it turns into a folder, and Deck box shows only inside it.
      const shelf = (await locations(page)).getByRole("button", {
        name: "Shelf",
        exact: true,
      });
      await expect(shelf).toHaveAttribute("aria-expanded", "false");
      await expect(await row("Deck box")).toHaveCount(0);
      await shelf.click();
      await expect(
        (await locations(page))
          .getByRole("list", { name: "Shelf", exact: true })
          .getByRole("link", { name: "Deck box", exact: true })
      ).toBeVisible();
      await expect(await row("Deck box")).toHaveCount(1);
      await expect(await row("Spare")).toBeVisible();

      await settingsFor("Spare");
      await choose(settings, "Delete");
      await settings
        .getByRole("textbox", { name: "Location Name" })
        .fill("Spare");
      await settings
        .getByRole("button", { name: "Delete Location", exact: true })
        .click();
      await expect(settings).toHaveCount(0);
      await expect(await row("Spare")).toHaveCount(0);
      await expect(await row("Deck box")).toBeVisible();

      expect(await tree()).toEqual(["Shelf", "Shelf / Deck box", "Unsorted"]);
    });

    /** Opens a Location's settings and chooses one of its actions. */
    async function settingsStep(
      page: Page,
      path: string,
      action: "Rename" | "Move" | "Delete"
    ) {
      await (
        await locations(page)
      )
        .getByRole("button", { name: `Settings for ${path}`, exact: true })
        .click();
      const settings = page.getByRole("dialog", {
        name: path.split(" / ").at(-1)!,
        exact: true,
      });
      await choose(settings, action);
      return settings;
    }

    test(`an empty Unsorted is renamed, moved and deleted, and cards still have a default Location, at ${width}`, async ({
      page,
    }) => {
      await signIn(page);
      await open(page, COLLECTION);
      await createLocation(page, "Shelf");

      const rename = await settingsStep(page, "Unsorted", "Rename");
      await rename.getByRole("textbox", { name: "New Name" }).fill("Inbox");
      await rename.getByRole("button", { name: "Save Name" }).click();
      await expect(rename).toHaveCount(0);
      expect(await tree()).toEqual(["Inbox", "Shelf"]);
      const back = await settingsStep(page, "Inbox", "Rename");
      await back.getByRole("textbox", { name: "New Name" }).fill("Unsorted");
      await back.getByRole("button", { name: "Save Name" }).click();
      await expect(back).toHaveCount(0);

      const move = await settingsStep(page, "Unsorted", "Move");
      await move.getByRole("combobox").selectOption({ label: "Shelf" });
      await move
        .getByRole("button", { name: "Move Location", exact: true })
        .click();
      await expect(move).toHaveCount(0);
      expect(await tree()).toEqual(["Shelf", "Shelf / Unsorted"]);
      await (
        await locations(page)
      )
        .getByRole("button", { name: "Shelf", exact: true })
        .click();
      const out = await settingsStep(page, "Shelf / Unsorted", "Move");
      await out.getByRole("combobox").selectOption({ label: "Top Level" });
      await out
        .getByRole("button", { name: "Move Location", exact: true })
        .click();
      await expect(out).toHaveCount(0);
      expect(await tree()).toEqual(["Shelf", "Unsorted"]);

      const remove = await settingsStep(page, "Unsorted", "Delete");
      await remove
        .getByRole("textbox", { name: "Location Name" })
        .fill("Unsorted");
      await remove
        .getByRole("button", { name: "Delete Location", exact: true })
        .click();
      await expect(remove).toHaveCount(0);
      expect(await tree()).toEqual(["Shelf"]);

      // It stays deleted after a fresh start, and an Add offers the first Storage Leaf instead.
      await open(page);
      await catalogResults(page)
        .getByRole("button", {
          name: "One more Alpha Sprite OGN P-7 Normal",
          exact: true,
        })
        .click();
      await openQueue(addBar(page));
      await expect(
        addBar(page)
          .getByRole("combobox", { name: "Location to add to" })
          .locator("option:checked")
      ).toHaveText("Shelf");
      await addBar(page)
        .getByRole("button", { name: "Add 1 Card", exact: true })
        .click();
      await expect(notifications(page)).toContainText("Added 1 card to Shelf");
      expect(await tree()).toEqual(["Shelf: 1"]);
    });

    test(`with no Storage Leaves the Add dialog says so, not that it is loading, and a failed load is retried, at ${width}`, async ({
      page,
    }) => {
      await signIn(page);
      await open(page, COLLECTION);
      const remove = await settingsStep(page, "Unsorted", "Delete");
      await remove
        .getByRole("textbox", { name: "Location Name" })
        .fill("Unsorted");
      await remove
        .getByRole("button", { name: "Delete Location", exact: true })
        .click();
      await expect(remove).toHaveCount(0);
      expect(await tree()).toEqual([]);

      await open(page);
      let release = () => {};
      let held = new Promise<void>((resolve) => (release = resolve));
      let failing = true;
      await page.route("**/api/riftbound/location-tree", async (route) => {
        await held;
        if (failing) await route.fulfill({ status: 503, json: {} });
        else await route.continue();
      });
      await catalogResults(page)
        .getByRole("button", { name: SPRITE, exact: true })
        .click();
      await page
        .getByRole("button", { name: "Add to Collection", exact: true })
        .click();
      const dialog = page.getByRole("dialog", {
        name: "Add to Collection",
        exact: true,
      });
      await expect(dialog.getByText("Loading Locations…")).toBeVisible();
      release();
      await expect(dialog).toContainText("Locations couldn't be loaded.");

      failing = false;
      held = new Promise<void>((resolve) => (release = resolve));
      await dialog.getByRole("button", { name: "Retry" }).click();
      await expect(dialog.getByText("Loading Locations…")).toBeVisible();
      release();
      await expect(
        dialog
          .getByRole("combobox", { name: "Location" })
          .locator("option:checked")
      ).toHaveText("No Storage Leaves yet");
      await expect(dialog.getByText("Loading Locations…")).toHaveCount(0);
      await expect(
        dialog.getByRole("button", { name: "Add 1 Copy", exact: true })
      ).toBeDisabled();
      await page.screenshot({
        path: test
          .info()
          .outputPath(`riftbound-no-storage-leaves-${width}.png`),
      });
    });

    test(`a stocked Unsorted takes Locations and keeps its cards in a nested Unsorted, at ${width}`, async ({
      page,
    }) => {
      await signIn(page);
      await open(page);
      await add(page, SPRITE, 2);
      await toCollection(page);
      await createLocation(page, "Binder");

      // While it holds cards it can't be renamed, moved or deleted.
      const refused = await settingsStep(page, "Unsorted", "Rename");
      await refused.getByRole("textbox", { name: "New Name" }).fill("Inbox");
      await refused.getByRole("button", { name: "Save Name" }).click();
      await expect(refused.getByRole("alert")).toContainText(
        "The top-level Unsorted Location can only be renamed or moved once it is empty."
      );
      await page.keyboard.press("Escape");
      await expect(refused).toHaveCount(0);

      // Binder moves in, and the cards go to a nested Unsorted.
      const move = await settingsStep(page, "Binder", "Move");
      await move.getByRole("combobox").selectOption({ label: "Unsorted" });
      await expect(move).toContainText(
        "Unsorted holds 2 copies. They move into a new Unsorted child inside it, so every card stays in a storage location."
      );
      await move
        .getByRole("button", { name: "Move Location", exact: true })
        .click();
      await expect(move).toHaveCount(0);
      expect(await tree()).toEqual([
        "Unsorted",
        "Unsorted / Binder",
        "Unsorted / Unsorted: 2",
      ]);

      // The nested Unsorted is stocked in turn: a new Location in it takes the cards.
      await (
        await locations(page)
      )
        .getByRole("button", { name: "Unsorted", exact: true })
        .click();
      await (
        await locations(page)
      )
        .getByRole("button", {
          name: "Add Child Location to Unsorted / Unsorted",
          exact: true,
        })
        .click();
      const create = page.getByRole("dialog", {
        name: "Create Location",
        exact: true,
      });
      await create
        .getByRole("textbox", { name: "Name", exact: true })
        .fill("Pages");
      await expect(create.getByRole("radio", { checked: true })).toHaveCount(0);
      await create
        .getByRole("radio", { name: "Move Existing Cards into Pages" })
        .check();
      await create
        .getByRole("button", { name: "Create Location", exact: true })
        .click();
      await expect(create).toHaveCount(0);
      expect(await tree()).toEqual([
        "Unsorted",
        "Unsorted / Binder",
        "Unsorted / Unsorted",
        "Unsorted / Unsorted / Pages: 2",
      ]);

      // The other choice: Pages keeps its cards in its own nested Unsorted, beside the new Location.
      await (
        await locations(page)
      )
        .getByTitle("Unsorted / Unsorted", { exact: true })
        .click();
      await (
        await locations(page)
      )
        .getByRole("button", {
          name: "Add Child Location to Unsorted / Unsorted / Pages",
          exact: true,
        })
        .click();
      await create
        .getByRole("textbox", { name: "Name", exact: true })
        .fill("Page 1");
      await create
        .getByRole("radio", {
          name: "Create a Separate Unsorted Child for Existing Cards",
        })
        .check();
      await create
        .getByRole("button", { name: "Create Location", exact: true })
        .click();
      await expect(create).toHaveCount(0);
      expect(await tree()).toEqual([
        "Unsorted",
        "Unsorted / Binder",
        "Unsorted / Unsorted",
        "Unsorted / Unsorted / Pages",
        "Unsorted / Unsorted / Pages / Page 1",
        "Unsorted / Unsorted / Pages / Unsorted: 2",
      ]);
    });

    test(`an exact quantity above 2^53 lists, moves and undoes exactly at ${width}`, async ({
      page,
    }) => {
      await signIn(page);
      await open(page);
      await add(page, SPRITE, 1);
      await stack.sql(
        `UPDATE holding SET quantity = 9007199254740993 WHERE owner_id = '${owner}'`
      );
      await open(page, COLLECTION);
      await expect(
        page.getByText("9007199254740993 copies · 1 edition")
      ).toBeVisible();
      // A pile of any size loads a step at a time.
      await expect(copyTiles(page).first()).toBeVisible();
      const loaded = await copyTiles(page).count();
      await copyTiles(page).last().scrollIntoViewIfNeeded();
      await expect.poll(() => copyTiles(page).count()).toBeGreaterThan(loaded);
      await page.evaluate(() => window.scrollTo(0, 0));
      await createLocation(page, "Binder");
      await act(page, "Move…", "Unsorted");
      const move = page.getByRole("dialog", { name: "Move 1 Copy" });
      await move
        .getByRole("combobox", { name: "Location" })
        .selectOption({ label: "Binder" });
      await move.getByRole("button", { name: "Move 1 Copy" }).click();
      await expect(notifications(page)).toContainText("Moved 1 copy to Binder");
      expect(await held()).toEqual(["Binder: 1", "Unsorted: 9007199254740992"]);
      await expect(
        page.getByText("9007199254740993 copies · 1 edition")
      ).toBeVisible();
      await notifications(page)
        .getByRole("button", { name: "Undo", exact: true })
        .click();
      await expect(notifications(page)).toContainText("Undone");
      await expect.poll(held).toEqual(["Unsorted: 9007199254740993"]);
    });

    test(`sorts on the server with exact quantities above 2^53, through Back, Forward and reload, at ${width}`, async ({
      page,
    }) => {
      await signIn(page);
      await open(page);
      await add(page, SPRITE, 1);
      await add(page, KNIGHT, 1);
      await add(page, DRAGON, 1);
      const hold = (card: string, quantity: string) =>
        stack.sql(
          `UPDATE holding h SET quantity = ${quantity} FROM catalog_edition e
           JOIN catalog_printing p ON p.id = e.printing_id JOIN catalog_identity ci ON ci.id = p.identity_id
           WHERE h.edition_id = e.id AND h.owner_id = '${owner}' AND ci.display_name = '${card}'`
        );
      // One apart above 2^53, where a JS number would hold the same value for both.
      await hold("Synthetic Knight", "9007199254740993");
      await hold("Alpha Sprite", "9007199254740992");
      await hold("Synthetic Dragon", "5");
      const asked: string[] = [];
      page.on("request", (request) => {
        const url = new URL(request.url());
        if (url.pathname === "/api/riftbound/collection/holdings")
          asked.push(url.searchParams.get("sort") ?? "");
      });
      await open(page, COLLECTION);
      await expect(
        page.getByText("18014398509481990 copies · 3 editions")
      ).toBeVisible();
      const sort = page.getByRole("combobox", { name: "Sort", exact: true });
      // The first copy names the card the order puts first.
      const first = (card: string) =>
        expect(copyTiles(page).first()).toHaveAccessibleName(
          new RegExp(`^${card}, `)
        );
      await openView(page);
      await expect(sort).toHaveValue("name-asc");
      await first("Alpha Sprite");
      const orders = [
        ["name-desc", "Synthetic Knight"],
        ["set-asc", "Alpha Sprite"],
        ["set-desc", "Synthetic Knight"],
        ["quantity-asc", "Synthetic Dragon"],
        ["quantity-desc", "Synthetic Knight"],
      ];
      for (const [value, card] of orders) {
        asked.length = 0;
        await sort.selectOption(value);
        await first(card);
        expect(new Set(asked)).toEqual(new Set([value]));
      }

      await page.goBack();
      await openView(page);
      await expect(sort).toHaveValue("quantity-asc");
      await first("Synthetic Dragon");
      await page.goBack();
      await openView(page);
      await expect(sort).toHaveValue("set-desc");
      await first("Synthetic Knight");
      await page.goForward();
      await openView(page);
      await expect(sort).toHaveValue("quantity-asc");
      await first("Synthetic Dragon");
      await page.goForward();
      await openView(page);
      await expect(sort).toHaveValue("quantity-desc");
      await page.reload();
      await openView(page);
      await expect(sort).toHaveValue("quantity-desc");
      await first("Synthetic Knight");

      // A new order starts at the first card and clears the selection.
      await copyTiles(page).nth(23).scrollIntoViewIfNeeded();
      await expect.poll(() => copyTiles(page).count()).toBeGreaterThan(24);
      if (phone(page))
        await page.getByRole("button", { name: "Select", exact: true }).click();
      await copyTiles(page).nth(24).click();
      const bar = page.locator('[aria-label="Selected copies"]');
      await expect(bar).toContainText("1 copy selected");
      await openView(page);
      await sort.selectOption("name-asc");
      await first("Alpha Sprite");
      await expect(copyTiles(page).first()).toBeInViewport();
      await expect(bar).toHaveCount(0);
      await expect(
        results(page).locator('li button[aria-pressed="true"]')
      ).toHaveCount(0);
    });

    test(`filters a near-miss search in both layouts, and Move takes only the cards they show, at ${width}`, async ({
      page,
    }) => {
      await signIn(page);
      await open(page, COLLECTION);
      await createLocation(page, "Binder");
      const cards = {
        "Synthetic Dragon": 2,
        "Synthetic Knight": 1,
        "Alpha Sprite": 1,
        // A Battlefield, which has no cost, and a card with nothing recorded.
        "Synthetic Unit 01": 1,
        "Synthetic Unit 02": 1,
        "Synthetic Unit 08": 3,
      };
      await stack.query(
        `INSERT INTO holding (owner_id, location_id, edition_id, quantity, version)
         SELECT DISTINCT ON (ci.display_name) l.owner_id, l.id, e.id, held.quantity::bigint, 1
         FROM json_each_text($2::json) held(name, quantity)
         JOIN catalog_identity ci ON ci.display_name = held.name
         JOIN catalog_printing p ON p.identity_id = ci.id JOIN catalog_edition e ON e.printing_id = p.id
         JOIN location l ON l.owner_id = $1 AND l.name = 'Unsorted'
         ORDER BY ci.display_name, e.descriptor_key DESC`,
        [owner, JSON.stringify(cards)]
      );
      const places = async () =>
        Object.fromEntries(
          (
            await stack.query(
              `SELECT ci.display_name AS name, l.name || ': ' || h.quantity AS place FROM holding h
               JOIN location l ON l.owner_id = h.owner_id AND l.id = h.location_id
               JOIN catalog_edition e ON e.id = h.edition_id JOIN catalog_printing p ON p.id = e.printing_id
               JOIN catalog_identity ci ON ci.id = p.identity_id WHERE h.owner_id = $1`,
              [owner]
            )
          ).map((row) => [row.name, row.place])
        );
      const unsorted = Object.fromEntries(
        Object.entries(cards).map(([name, n]) => [name, `Unsorted: ${n}`])
      );
      expect(await places()).toEqual(unsorted);
      await page.reload();
      const totals = (text: string) =>
        expect(page.getByText(text, { exact: true })).toBeVisible();
      await totals("9 copies · 6 editions");

      await page
        .getByRole("searchbox", { name: "Search your cards" })
        .fill("synthetci");
      await totals("8 copies · 5 editions");
      await openFilters(page);
      await filterChoice(page, "Set", "Any Set").click();
      await page
        .getByRole("dialog", { name: "Choose a Set" })
        .getByRole("button", { name: "Synthetic Set 900", exact: true })
        .click();
      // Unit takes in the Champion Unit.
      await filterChoice(page, "Card Type", "Unit").click();
      await totals("6 copies · 3 editions");
      await filterChoice(page, "Domain", "Mind").click();
      await totals("2 copies · 1 edition");
      await filterChoice(page, "Domain", "Any").click();
      const power = handle(page, "Highest", "Power Cost");
      await drag(power, 0, phone(page));
      await totals("4 copies · 2 editions");
      await drag(power, 2, phone(page));
      await totals("6 copies · 3 editions");
      await drag(handle(page, "Highest", "Energy Cost"), 3, phone(page));
      await totals("4 copies · 2 editions");
      await expect(copyTiles(page)).toHaveCount(4);
      const layout = (name: string) =>
        withView(page, () =>
          page.getByRole("radio", { name, exact: true }).click()
        );
      await layout("Piles");
      await expect(copyTiles(page)).toHaveCount(2);
      await totals("4 copies · 2 editions");
      await layout("Spread");
      await expect(copyTiles(page)).toHaveCount(4);
      await page.reload();
      await totals("4 copies · 2 editions");

      if (phone(page))
        await page.getByRole("button", { name: "Select", exact: true }).click();
      for (const [n, tile] of (await copyTiles(page).all()).entries())
        await tile.click(
          n && !phone(page) ? { modifiers: ["ControlOrMeta"] } : {}
        );
      await selectionAction(page, "Move…");
      const move = page.getByRole("dialog", { name: "Move 4 Copies" });
      await move
        .getByRole("combobox", { name: "Location" })
        .selectOption({ label: "Binder" });
      await move.getByRole("button", { name: "Move 4 Copies" }).click();
      await expect(notifications(page)).toContainText(
        "Moved 4 copies to Binder"
      );
      expect(await places()).toEqual({
        ...unsorted,
        "Synthetic Knight": "Binder: 1",
        "Synthetic Unit 08": "Binder: 3",
      });
      await totals("4 copies · 2 editions");
    });

    test(`Card size and Names apply and are remembered for this collector on the account and in Riftbound's own storage at ${width}`, async ({
      page,
    }) => {
      const before = await signIn(page);
      await open(page);
      await add(page, SPRITE, 1);
      await toCollection(page);
      const tile = copyTiles(page).first();
      const size = page.getByRole("combobox", {
        name: "Card Size",
        exact: true,
      });
      const names = page.getByRole("button", { name: "Names", exact: true });
      await openView(page);
      // The panel stays on the screen at every width.
      const panel = (await page
        .getByRole("group", { name: "View", exact: true })
        .boundingBox())!;
      expect(panel.x).toBeGreaterThanOrEqual(0);
      expect(panel.x + panel.width).toBeLessThanOrEqual(
        page.viewportSize()!.width
      );
      await expect(size).toHaveValue("small");
      await expect(names).toHaveAttribute("aria-pressed", "false");
      await expect(
        page.getByRole("button", { name: "Prices", exact: true })
      ).toHaveAttribute("aria-pressed", "false");
      await expect(tile).not.toContainText("OGN · P-7 · Normal");
      const small = (await tile.boundingBox())!.width;
      await size.selectOption("medium");
      await expect
        .poll(async () => (await tile.boundingBox())!.width)
        .toBeGreaterThan(small);
      await names.click();
      await expect(names).toHaveAttribute("aria-pressed", "true");
      await expect(tile).toContainText("OGN · P-7 · Normal");
      await accountSettled(page);

      await page.reload();
      await openView(page);
      await expect(size).toHaveValue("medium");
      await expect(names).toHaveAttribute("aria-pressed", "true");
      await expect(tile).toContainText("OGN · P-7 · Normal");
      expect(await accountPreferences(page)).toEqual({
        preferences: {
          layout: "spread",
          card_size: "medium",
          names: true,
          prices: false,
        },
        revision: expect.any(Number),
      });
      // Two Riftbound keys hold the choice and its sync state; the Pokémon preferences and the session storage are
      // untouched.
      await page.goto(`${stack.origin}/auth/session`);
      const after = await storage(page);
      expect(after.session).toEqual(before.session);
      const added = Object.keys(after.local)
        .filter((key) => !(key in before.local))
        .sort();
      expect(added).toEqual([
        `prizecheck:riftbound:account-preferences:v1:${owner}`,
        `prizecheck:riftbound:collection-display:v1:${owner}`,
      ]);
      expect(JSON.parse(after.local[added[0]])).toEqual({
        revision: expect.any(Number),
        unsent: {},
      });
      expect(JSON.parse(after.local[added[1]])).toEqual({
        layout: "spread",
        size: "medium",
        names: true,
        prices: false,
      });
      const kept = { ...after.local };
      for (const key of added) delete kept[key];
      expect(kept).toEqual(before.local);
    });

    test(`queues Editions from the Catalog, adds them in one batch with one Undo, and keeps an unfinished queue through a reload at ${width}`, async ({
      page,
    }) => {
      await signIn(page);
      const userId = await page.evaluate(
        async () =>
          ((await (await fetch("/auth/session")).json()) as { userId: string })
            .userId
      );
      // The same collector's Pokémon Add queue, kept in this tab beside Riftbound's.
      const pokemonKey = `prizecheck:add-queue:${userId}:page`;
      const pokemonDraft = JSON.stringify({
        items: [{ editionId: "e-1", printingId: "p-1", quantity: 2 }],
        target: null,
        uncertain: false,
      });
      await page.evaluate(
        ([key, value]) => sessionStorage.setItem(key, value),
        [pokemonKey, pokemonDraft]
      );
      const before = await storage(page);
      const riftboundKey = `prizecheck:riftbound:add-queue:${userId}:page`;
      // Any request outside Riftbound's API (Pokémon's Catalog or Locations) is recorded and refused.
      const elsewhere: string[] = [];
      await page.route(
        (url) =>
          url.pathname.startsWith("/api/") &&
          !url.pathname.startsWith("/api/riftbound/"),
        (route) => {
          elsewhere.push(new URL(route.request().url()).pathname);
          return route.abort();
        }
      );
      const batches: unknown[] = [];
      page.on("request", (request) => {
        if (new URL(request.url()).pathname === "/api/riftbound/holdings/batch")
          batches.push(request.postDataJSON());
      });
      page.on("dialog", (dialog) => void dialog.accept());

      await open(page, COLLECTION);
      await createLocation(page, "Binder");
      const [binder] = await stack.query(
        "SELECT id::text AS id FROM location WHERE owner_id = $1 AND name = 'Binder'",
        [owner]
      );
      await navigation(page)
        .getByRole("button", { name: "Catalog", exact: true })
        .click();
      // No mode to choose: a tile's + brings up the bar, set to Unsorted.
      const bar = addBar(page);
      const catalog = catalogResults(page);
      const sprite = "Alpha Sprite OGN P-7 Normal";
      const knight = "Synthetic Knight 002/100 Unspecified Variant";
      await expect(
        catalog.getByRole("button", { name: `One more ${sprite}` })
      ).toBeVisible();
      await expect(bar).toHaveCount(0);
      await catalog.getByRole("button", { name: `One more ${sprite}` }).click();
      // On a phone the bar is one row; its Location picker and queued cards open from it.
      await openQueue(bar);
      const picker = bar.getByRole("combobox", { name: "Location to add to" });
      await expect(picker.locator("option:checked")).toHaveText("Unsorted");
      await picker.selectOption({ label: "Binder" });
      await catalog.getByRole("button", { name: `One more ${sprite}` }).click();
      await catalog.getByRole("button", { name: `One more ${knight}` }).click();
      await expect(
        catalog.getByRole("button", { name: `${SPRITE}, 2 to add` })
      ).toBeVisible();
      // A tap on a tile closes a phone's open queue; it opens again from the bar.
      await openQueue(bar);
      const queued = bar.getByRole("list", { name: "Cards to add" });
      await expect(queued.getByRole("listitem")).toHaveText([
        `2× ${sprite}`,
        `1× ${knight}`,
      ]);

      // Riftbound's queue adds exactly one session key, under its own game; nothing else in storage changes.
      const mid = await storage(page);
      expect(mid.local).toEqual(before.local);
      expect({ ...mid.session, [riftboundKey]: undefined }).toEqual({
        ...before.session,
        [riftboundKey]: undefined,
      });
      expect(JSON.parse(mid.session[riftboundKey])).toEqual({
        items: [
          {
            editionId: expect.any(String),
            printingId: expect.any(String),
            quantity: 2,
          },
          {
            editionId: expect.any(String),
            printingId: expect.any(String),
            quantity: 1,
          },
        ],
        target: binder.id,
        uncertain: false,
        unresolved: false,
        pending: null,
      });

      // Opened again without its address, the entry brings back the bar with the queue and its Location.
      await open(page);
      await openQueue(bar);
      await expect(queued.getByRole("listitem")).toHaveText([
        `2× ${sprite}`,
        `1× ${knight}`,
      ]);
      await expect(picker.locator("option:checked")).toHaveText("Binder");
      expect(elsewhere).toEqual([]);
      expect((await storage(page)).session[pokemonKey]).toBe(pokemonDraft);

      await bar
        .getByRole("button", { name: "Add 3 Cards", exact: true })
        .click();
      await expect(notifications(page)).toContainText(
        "Added 3 cards to Binder."
      );
      expect((await held()).sort()).toEqual(["Binder: 1", "Binder: 2"]);
      expect(batches).toHaveLength(1);
      expect(batches[0]).toMatchObject({
        location_id: binder.id,
        items: [
          { edition_id: expect.any(String), quantity: "2" },
          { edition_id: expect.any(String), quantity: "1" },
        ],
      });
      // The queue is added, so the bar goes, and the toast's Undo takes focus.
      await expect(bar).toHaveCount(0);
      await expect(
        notifications(page).getByRole("button", { name: "Undo", exact: true })
      ).toBeFocused();
      await notifications(page)
        .getByRole("button", { name: "Undo", exact: true })
        .click();
      await expect(notifications(page)).toContainText("Undone");
      await expect.poll(held).toEqual([]);

      // An emptied queue leaves no key behind; the Pokémon draft and the sentinels are exactly as they were.
      expect(elsewhere).toEqual([]);
      await page.goto(`${stack.origin}/auth/session`);
      expect(await storage(page)).toEqual(before);
    });

    test(`an old link's mode is dropped, and Clear hides the add bar with an Undo toast that brings it back at ${width}`, async ({
      page,
    }) => {
      await signIn(page);
      page.on("dialog", (dialog) => void dialog.accept());
      // A link from when the Catalog had a Browse / Add to a Location switch.
      await open(page, "#riftbound:search=Sprite&page=1&view=catalog&mode=add");
      await expect(
        page.getByRole("searchbox", { name: "Search cards" })
      ).toHaveValue("Sprite");
      await expect
        .poll(() =>
          page.evaluate(() => {
            const p = new URLSearchParams(location.hash.slice(11));
            return { mode: p.has("mode"), search: p.get("search") };
          })
        )
        .toEqual({ mode: false, search: "Sprite" });
      await expect(
        page.getByRole("radiogroup", { name: "Catalog mode" })
      ).toHaveCount(0);
      const bar = addBar(page);
      const catalog = catalogResults(page);
      const sprite = "Alpha Sprite OGN P-7 Normal";
      const queued = bar
        .getByRole("list", { name: "Cards to add" })
        .getByRole("listitem");
      await expect(
        catalog.getByRole("button", { name: SPRITE, exact: true })
      ).toBeVisible();
      await expect(bar).toHaveCount(0);

      await catalog.getByRole("button", { name: `One more ${sprite}` }).click();
      await catalog.getByRole("button", { name: `One more ${sprite}` }).click();
      await openQueue(bar);
      await expect(queued).toHaveText([`2× ${sprite}`]);

      // Clear empties the queue and the bar goes; the toast's Undo takes focus and brings both back.
      await bar
        .getByRole("button", { name: "Clear Queue", exact: true })
        .click();
      await expect(bar).toHaveCount(0);
      await expect(notifications(page)).toContainText("Queue cleared.");
      const undo = notifications(page).getByRole("button", {
        name: "Undo",
        exact: true,
      });
      await expect(undo).toBeFocused();
      await undo.click();
      await expect(
        bar.getByRole("button", { name: "Add 2 Cards", exact: true })
      ).toBeFocused();
      await openQueue(bar);
      await expect(queued).toHaveText([`2× ${sprite}`]);
      await expect(notifications(page)).not.toContainText("Queue cleared.");

      // Taking the last copy off with − empties the queue too, and the bar goes with it.
      for (let n = 0; n < 2; n++)
        await catalog
          .getByRole("button", { name: `One fewer ${sprite}` })
          .click();
      await expect(bar).toHaveCount(0);
      expect(await held()).toEqual([]);
    });

    test(`Undo of a Clear pressed before the Locations arrive puts focus on Add, which works once they do at ${width}`, async ({
      page,
    }) => {
      await signIn(page);
      page.on("dialog", (dialog) => void dialog.accept());
      let arrive!: () => void;
      const arrived = new Promise<void>((resolve) => (arrive = resolve));
      await page.route("**/api/riftbound/location-tree", async (route) => {
        await arrived;
        // Clear stopped the first read, so it has no page to answer.
        await route.continue().catch(() => undefined);
      });
      await open(page, "#riftbound:search=Sprite&page=1&view=catalog");
      const bar = addBar(page);
      await catalogResults(page)
        .getByRole("button", { name: "One more Alpha Sprite OGN P-7 Normal" })
        .click();
      await openQueue(bar);
      await bar
        .getByRole("button", { name: "Clear Queue", exact: true })
        .click();
      await expect(bar).toHaveCount(0);
      await notifications(page)
        .getByRole("button", { name: "Undo", exact: true })
        .click();
      const add = bar.getByRole("button", { name: "Add 1 Card", exact: true });
      await expect(add).toBeFocused();
      await expect(add).toBeDisabled();
      arrive();
      await expect(add).toBeEnabled();
      await expect(add).toBeFocused();
      await page.keyboard.press("Enter");
      await expect(notifications(page)).toContainText(
        "Added 1 card to Unsorted."
      );
    });

    test(`a batch whose answer was lost is restored by a reload with its Location, and Add again adds it once at ${width}`, async ({
      page,
    }) => {
      await signIn(page);
      const elsewhere: string[] = [];
      await page.route(
        (url) =>
          url.pathname.startsWith("/api/") &&
          !url.pathname.startsWith("/api/riftbound/"),
        (route) => {
          elsewhere.push(new URL(route.request().url()).pathname);
          return route.abort();
        }
      );
      const batches: { idempotency_key: string }[] = [];
      page.on("request", (request) => {
        if (new URL(request.url()).pathname === "/api/riftbound/holdings/batch")
          batches.push(request.postDataJSON());
      });
      page.on("dialog", (dialog) => void dialog.accept());

      await open(page, COLLECTION);
      await createLocation(page, "Binder");
      await navigation(page)
        .getByRole("button", { name: "Catalog", exact: true })
        .click();
      const bar = addBar(page);
      const catalog = catalogResults(page);
      const sprite = "Alpha Sprite OGN P-7 Normal";
      const knight = "Synthetic Knight 002/100 Unspecified Variant";
      await catalog.getByRole("button", { name: `One more ${sprite}` }).click();
      await openQueue(bar);
      const picker = bar.getByRole("combobox", { name: "Location to add to" });
      await picker.selectOption({ label: "Binder" });
      await catalog.getByRole("button", { name: `One more ${sprite}` }).click();
      await catalog.getByRole("button", { name: `One more ${knight}` }).click();

      // The batch reaches the API and applies, but its answer is lost on the way back.
      const batch = "**/api/riftbound/holdings/batch";
      await page.route(batch, async (route) => {
        await route.fetch();
        await route.abort("failed");
      });
      await bar
        .getByRole("button", { name: "Add 3 Cards", exact: true })
        .click();
      const retry =
        "Adding may have completed. Press Add again to check safely.";
      await expect(bar).toContainText(retry);
      expect((await held()).sort()).toEqual(["Binder: 1", "Binder: 2"]);
      await page.unroute(batch);

      // A reload restores the unresolved batch: its cards, its Location and the safe retry.
      await open(page);
      await openQueue(bar);
      const queued = bar.getByRole("list", { name: "Cards to add" });
      await expect(queued.getByRole("listitem")).toHaveText([
        `2× ${sprite}`,
        `1× ${knight}`,
      ]);
      await expect(picker.locator("option:checked")).toHaveText("Binder");
      await expect(bar).toContainText(retry);

      await bar
        .getByRole("button", { name: "Add 3 Cards", exact: true })
        .click();
      await expect(notifications(page)).toContainText(
        "Added 3 cards to Binder."
      );
      await expect(bar).toHaveCount(0);
      expect(batches).toHaveLength(2);
      expect(batches[1].idempotency_key).toBe(batches[0].idempotency_key);
      expect((await held()).sort()).toEqual(["Binder: 1", "Binder: 2"]);
      expect(elsewhere).toEqual([]);
    });

    test(`two owners see only their own Collection and Locations at ${width}`, async ({
      page,
      browser,
    }) => {
      await signIn(page);
      await open(page);
      await add(page, SPRITE, 1);
      await toCollection(page);
      await createLocation(page, "First binder");
      await expect(results(page).getByRole("listitem")).toHaveCount(1);

      const context = await browser.newContext({
        viewport: { width, height: 844 },
      });
      try {
        const other = await context.newPage();
        const second = await stack.signIn(other);
        await open(other, COLLECTION);
        await expect(
          other.getByText("No cards in your Collection yet.")
        ).toBeVisible();
        await expect(
          (await locations(other)).getByRole("link", { name: "First binder" })
        ).toHaveCount(0);
        await open(other);
        await add(other, "Synthetic Knight, 002/100, Unspecified Variant", 2);
        expect(await held(second)).toEqual(["Unsorted: 2"]);
      } finally {
        await context.close();
      }

      await open(page, COLLECTION);
      await expect(page.getByText("1 copy · 1 edition")).toBeVisible();
      await expect(
        results(page).getByRole("button", {
          name: `${SPRITE}, Unsorted`,
          exact: true,
        })
      ).toHaveCount(1);
      await expect(
        (await locations(page)).getByRole("link", { name: "First binder" })
      ).toBeVisible();
      expect(await held(owner)).toEqual(["Unsorted: 1"]);
    });

    test(`a server failure shows the failure, and Retry and a same-key retry recover at ${width}`, async ({
      page,
    }) => {
      await signIn(page);
      await open(page);
      await add(page, SPRITE, 2);
      await toCollection(page);
      await createLocation(page, "Binder");
      let renamed = false;
      try {
        await stack.sql("ALTER TABLE holding RENAME TO holding_unavailable");
        renamed = true;
        await page.reload();
        const failure = page
          .getByRole("alert")
          .filter({ hasText: "Cards couldn't be loaded." });
        await expect(failure).toBeVisible();
        const locationsFailure = page
          .getByRole("alert")
          .filter({ hasText: "Locations couldn't be loaded." });
        if (phone(page)) await locations(page);
        await expect(locationsFailure).toBeVisible();
        await stack.sql("ALTER TABLE holding_unavailable RENAME TO holding");
        renamed = false;
        await locationsFailure.getByRole("button", { name: "Retry" }).click();
        await expect(locationsFailure).toHaveCount(0);
        await closeLocations(page);
        await failure.getByRole("button", { name: "Retry" }).click();
        await expect(results(page).getByRole("listitem")).toHaveCount(2);

        await act(page, "Move…", "Unsorted");
        const move = page.getByRole("dialog", { name: "Move 1 Copy" });
        await move
          .getByRole("combobox", { name: "Location" })
          .selectOption({ label: "Binder" });
        await stack.sql("ALTER TABLE holding RENAME TO holding_unavailable");
        renamed = true;
        await move.getByRole("button", { name: "Move 1 Copy" }).click();
        await expect(move.getByRole("alert")).toContainText(
          "Your change couldn't be saved. Try again."
        );
        await stack.sql("ALTER TABLE holding_unavailable RENAME TO holding");
        renamed = false;
        await move.getByRole("button", { name: "Move 1 Copy" }).click();
        await expect(notifications(page)).toContainText(
          "Moved 1 copy to Binder"
        );
        expect(await held()).toEqual(["Binder: 1", "Unsorted: 1"]);
      } finally {
        if (renamed)
          await stack.sql("ALTER TABLE holding_unavailable RENAME TO holding");
      }
    });

    test(`a network failure shows the failure, and a lost answer retries without applying twice at ${width}`, async ({
      page,
    }) => {
      await signIn(page);
      await open(page);
      await add(page, SPRITE, 3);
      await open(page, COLLECTION);
      await expect(results(page).getByRole("listitem")).toHaveCount(3);
      const listing = "**/api/riftbound/collection/holdings**";
      await page.route(listing, (route) => route.abort("failed"));
      await page.reload();
      const failure = page
        .getByRole("alert")
        .filter({ hasText: "Cards couldn't be loaded." });
      await expect(failure).toBeVisible();
      await page.unroute(listing);
      await failure.getByRole("button", { name: "Retry" }).click();
      await expect(results(page).getByRole("listitem")).toHaveCount(3);

      // The removal reaches the API and applies, but its answer is lost on the way back.
      const removal = "**/api/riftbound/moves/manifests/*/remove";
      let removals = 0;
      await page.route(removal, async (route) => {
        removals += 1;
        if (removals > 1) return route.continue();
        await route.fetch();
        await route.abort("failed");
      });
      await act(page, "Remove…", "Unsorted");
      const dialog = page.getByRole("dialog", {
        name: "Remove 1 Copy from Your Collection",
      });
      await dialog.getByRole("button", { name: "Remove 1 Copy" }).click();
      await expect(dialog.getByRole("alert")).toContainText(
        "Your change couldn't be saved. Try again."
      );
      expect(await held()).toEqual(["Unsorted: 2"]);
      await dialog.getByRole("button", { name: "Remove 1 Copy" }).click();
      await expect(notifications(page)).toContainText(
        "Removed 1 copy from your Collection"
      );
      expect(removals).toBe(2);
      expect(await held()).toEqual(["Unsorted: 2"]);
      await page.unroute(removal);
    });
  });
}

test("Layout, Card size and Names chosen on one device are where a second signed-in device starts, and two devices keep different changes", async ({
  page,
  browser,
}) => {
  await page.setViewportSize({ width: 1280, height: 844 });
  await signIn(page);
  await open(page);
  await add(page, SPRITE, 1);
  await toCollection(page);
  const revision = await stack.query(
    "SELECT revision FROM inventory_owner WHERE user_id = $1",
    [owner]
  );
  const size = (on: Page) =>
    on.getByRole("combobox", { name: "Card Size", exact: true });
  const names = (on: Page) =>
    on.getByRole("button", { name: "Names", exact: true });
  const piles = (on: Page) =>
    on.getByRole("radio", { name: "Piles", exact: true });
  await openView(page);
  await piles(page).click();
  await accountSettled(page);
  await size(page).selectOption("medium");
  await accountSettled(page);

  // A second device: its own browser storage, signed in as the same collector.
  const context = await browser.newContext({
    viewport: { width: 1280, height: 844 },
  });
  try {
    await context.addCookies(await page.context().cookies());
    const other = await context.newPage();
    await open(other, COLLECTION);
    await expect(copyTiles(other)).toHaveCount(1);
    await openView(other);
    await expect(piles(other)).toBeChecked();
    await expect(copyTiles(other)).toContainText("×1");
    await expect(size(other)).toHaveValue("medium");
    await expect(names(other)).toHaveAttribute("aria-pressed", "false");

    // Each device changes a different preference from the same revision: both changes stay.
    await names(other).click();
    await openView(page);
    await size(page).selectOption("small");
    await accountSettled(other);
    await accountSettled(page);
    for (const device of [page, other]) {
      await device.reload();
      await expect(copyTiles(device)).toHaveCount(1);
      await openView(device);
      await expect(size(device)).toHaveValue("small");
      await expect(names(device)).toHaveAttribute("aria-pressed", "true");
      await expect(copyTiles(device).first()).toContainText(
        "OGN · P-7 · Normal"
      );
      await expect(
        device.getByText("Your collection has changed", { exact: false })
      ).toHaveCount(0);
    }
    expect(await accountPreferences(page)).toEqual({
      preferences: {
        layout: "piles",
        card_size: "small",
        names: true,
        prices: false,
      },
      revision: 4,
    });
    // Preferences are not an inventory change.
    expect(
      await stack.query(
        "SELECT revision FROM inventory_owner WHERE user_id = $1",
        [owner]
      )
    ).toEqual(revision);
  } finally {
    await context.close();
  }
});

test("copies selected over several steps move with one Undo, and a change elsewhere between two reads of a long Collection skips and repeats nothing", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 844 });
  await signIn(page);
  await open(page, COLLECTION);
  await createLocation(page, "Binder");
  await createLocation(page, "Away");
  // One copy of every card in each of 24 boxes: 696 Holdings, more than the API answers at once.
  await stack.query(
    `INSERT INTO location(id, owner_id, name, kind)
     SELECT gen_random_uuid(), $1, 'Box ' || lpad(n::text, 2, '0'), 'storage_leaf' FROM generate_series(1, 24) n`,
    [owner]
  );
  const editions = await stack.query(
    `INSERT INTO holding(owner_id, location_id, edition_id, quantity, version)
     SELECT l.owner_id, l.id, e.id, 1, 1 FROM location l CROSS JOIN catalog_edition e
     WHERE l.owner_id = $1 AND l.name LIKE 'Box %' RETURNING edition_id`,
    [owner]
  );
  const everything = editions.length;
  expect(everything).toBeGreaterThan(500);
  const reads: (string | null)[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.pathname === "/api/riftbound/collection/holdings")
      reads.push(url.searchParams.get("cursor"));
  });
  await page.reload();
  await expect(copyTiles(page).first()).toBeVisible();

  const before = await held();
  await copyTiles(page).first().click();
  await expect(async () => {
    await copyTiles(page).last().scrollIntoViewIfNeeded();
    await expect(copyTiles(page).nth(60)).toBeAttached({ timeout: 200 });
  }).toPass();
  await copyTiles(page)
    .nth(59)
    .click({ modifiers: ["Shift"] });
  const bar = page.locator('[aria-label="Selected copies"]');
  await expect(bar).toContainText("60 copies selected");
  // Every step so far came from one read.
  expect(reads).toEqual([null]);
  await selectionAction(page, "Move…");
  const move = page.getByRole("dialog", { name: "Move 60 Copies" });
  await move
    .getByRole("combobox", { name: "Location" })
    .selectOption({ label: "Binder" });
  await move.getByRole("button", { name: "Move 60 Copies" }).click();
  await expect(notifications(page)).toContainText("Moved 60 copies to Binder");
  await expect.poll(held).not.toEqual(before);
  await notifications(page)
    .getByRole("button", { name: "Undo", exact: true })
    .click();
  await expect(notifications(page)).toContainText("Undone");
  await expect.poll(held).toEqual(before);

  // Another device adds a copy before the second read, whose cursor names the revision of the first.
  await expect(
    results(page).getByRole("list", { includeHidden: true })
  ).toHaveAttribute("aria-busy", "false");
  const status = await page.evaluate(async () => {
    const tree = await (await fetch("/api/riftbound/location-tree")).json();
    const away = tree.locations.find(
      (l: { name: string }) => l.name === "Away"
    );
    const { editions } = await (
      await fetch("/api/riftbound/catalog/editions?page=1")
    ).json();
    const answer = await fetch("/api/riftbound/holdings/batch", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        location_id: away.id,
        items: [{ edition_id: editions[0].id, quantity: "1" }],
        idempotency_key: crypto.randomUUID(),
      }),
    });
    return answer.status;
  });
  expect(status).toBeLessThan(300);
  await scrollToEnd(page, copyTiles(page), everything + 1);
  await expect(
    results(page)
      .getByRole("status")
      .filter({ hasText: /changed/ })
  ).toBeVisible();
  const labels = await copyTiles(page).evaluateAll((tiles) =>
    tiles.map((tile) => tile.getAttribute("aria-label"))
  );
  expect(new Set(labels).size).toBe(everything + 1);
  await expect(
    page.getByText(`All ${(everything + 1).toLocaleString()} copies shown`)
  ).toBeInViewport();
});
