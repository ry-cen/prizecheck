// Starter Locations in the connected Riftbound Collection (#953), against a disposable migrated Riftbound database
// through the real gateway (web/tests/support/riftbound-stack.ts), as workspace-starter-locations.spec.ts proves them for
// Pokémon: a collector reviews a ready-made set of Locations and creates it in one step, and creating it again makes
// nothing. Each test signs a new collector in, so it starts with an empty Collection.
import { randomUUID } from "node:crypto";
import { expect, test, type Locator, type Page } from "@playwright/test";
import {
  startRiftboundStack,
  type RiftboundStack,
} from "./support/riftbound-stack";
import { expectTouchTarget } from "./support/touch-target";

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

const COLLECTION = "#riftbound:section=collection";
const BATCH = "/api/riftbound/location-tree/batch";
const BINDER_AND_BULK = ["Binder", "Bulk box", "Deck staging", "Runes"];
/** The collector the test's page signed in as. */
let owner: string;

const phone = (page: Page) => page.viewportSize()!.width < 640;
/** Signs a new collector in and opens their empty Collection. */
async function openEmpty(page: Page) {
  owner = await stack.signIn(page);
  await page.goto("about:blank");
  await page.goto(stack.entry + COLLECTION);
  await expect(
    page.getByText("No cards in your Collection yet.")
  ).toBeVisible();
}
const button = (scope: Page | Locator, name: string) =>
  scope.getByRole("button", { name, exact: true });
const review = (page: Page) =>
  page.getByRole("dialog", { name: "Starter Locations", exact: true });
const names = (page: Page) =>
  review(page).getByRole("textbox", { name: "Location name", exact: true });
const create = (page: Page) => button(review(page), "Create Locations");
const drawer = (page: Page) =>
  page.getByRole("dialog", { name: "Locations", exact: true });
const notifications = (page: Page) =>
  page.getByRole("region", { name: "Notifications" });
const banner = (page: Page) =>
  page
    .getByRole("status")
    .filter({ hasText: "Your collection has changed since this view loaded." });

/** The Locations sidebar, or at phone width the drawer, opened. */
async function locations(page: Page): Promise<Locator> {
  if (!phone(page))
    return page.locator("aside").filter({
      has: page.getByRole("navigation", { name: "Locations", exact: true }),
    });
  if (!(await drawer(page).isVisible()))
    await button(page, "Locations").click();
  await expect(drawer(page)).toBeVisible();
  return drawer(page);
}
/** The Locations the tree on screen lists, then the drawer closed again. */
async function expectTree(page: Page, expected: string[]) {
  const rows = (await locations(page)).locator("[data-location-name]");
  await expect(rows).toHaveText(expected);
  if (!phone(page)) return;
  await page.keyboard.press("Escape");
  await expect(drawer(page)).toBeHidden();
}
/** Opens the review below the Location tree. A drawer closes first. */
async function addStarter(page: Page) {
  await button(await locations(page), "Add Starter Locations").click();
  await expect(drawer(page)).toBeHidden();
  await expect(review(page)).toBeVisible();
}
async function setUp(page: Page) {
  await button(page, "Set Up Locations").click();
  await expect(review(page)).toBeVisible();
}
/** Each row's note, which describes its name field, in order. */
async function expectNotes(page: Page, expected: string[]) {
  await expect(names(page)).toHaveCount(expected.length);
  for (const [row, note] of expected.entries())
    await expect(names(page).nth(row)).toHaveAccessibleDescription(note);
}
/** The collector's Locations in the database, by name. */
const stored = async () =>
  (
    await stack.query(
      "SELECT id, name, kind, parent_id, version FROM location WHERE owner_id = $1 ORDER BY name",
      [owner]
    )
  ).map(({ id, name, kind, parent_id, version }) => ({
    id,
    name,
    kind,
    parent: parent_id,
    version: Number(version),
  }));
const storedNames = async () => (await stored()).map(({ name }) => name);
/** Sends a command as the collector's other device would, past anything the page intercepts. */
async function elsewhere(page: Page, path: string, data: object) {
  const response = await page.request.post(stack.origin + path, {
    headers: { origin: stack.origin },
    data: { ...data, idempotency_key: randomUUID() },
  });
  expect(response.status()).toBe(201);
}

for (const width of [1600, 390]) {
  test.describe(`at ${width}`, () => {
    test.beforeEach(async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
    });

    test(`the empty Collection sets up Binder and Bulk, and adding it again creates nothing, at ${width}`, async ({
      page,
    }) => {
      await openEmpty(page);
      const results = page.getByRole("region", { name: "Collection results" });
      await expect(results.getByRole("button").first()).toHaveText(
        "Set Up Locations"
      );
      await setUp(page);
      await expect(
        review(page).getByRole("radio", { name: "Binder and Bulk" })
      ).toBeChecked();
      await expect(names(page).first()).toHaveValue("Binder");
      await expectNotes(page, ["New.", "New.", "New.", "New."]);
      await create(page).click();
      await expect(review(page)).toBeHidden();
      await expect(notifications(page)).toContainText("Created 4 Locations.");
      // There is no Undo, as in Pokémon's Collection.
      await expect(button(notifications(page), "Undo")).toHaveCount(0);
      // The Collection is read again behind the review, and its button takes focus once it is back.
      await expect(button(page, "Set Up Locations")).toBeFocused();
      await expect(banner(page)).toBeHidden();
      await expectTree(page, [...BINDER_AND_BULK, "Unsorted"]);
      const made = await stored();
      expect(made.map(({ name }) => name)).toEqual([
        ...BINDER_AND_BULK,
        "Unsorted",
      ]);
      expect(
        made.every((l) => l.kind === "storage_leaf" && l.parent === null)
      ).toBe(true);

      await addStarter(page);
      await expectNotes(page, Array(4).fill("Already exists."));
      await create(page).click();
      await expect(review(page)).toBeHidden();
      await expect(notifications(page)).toContainText(
        "These Locations already exist."
      );
      await expect(
        button(page, phone(page) ? "Locations" : "Add Starter Locations")
      ).toBeFocused();
      await expect(banner(page)).toBeHidden();
      expect(await stored()).toEqual(made);

      // Cancel creates nothing. One Location's own page offers only the button below the tree.
      await addStarter(page);
      await button(review(page), "Cancel").click();
      await expect(review(page)).toBeHidden();
      await expect(
        button(page, phone(page) ? "Locations" : "Add Starter Locations")
      ).toBeFocused();
      await (
        await locations(page)
      )
        .getByRole("link", { name: "Runes", exact: true })
        .click();
      await expect(
        page.getByRole("heading", { level: 1, name: "Runes", exact: true })
      ).toBeVisible();
      await expect(
        page.getByText("No cards in your Collection yet.")
      ).toBeVisible();
      await expect(button(page, "Set Up Locations")).toHaveCount(0);
      expect(await stored()).toEqual(made);
    });

    test(`a renamed or unticked Location is created as the review shows, and two alike stop it, at ${width}`, async ({
      page,
    }) => {
      await openEmpty(page);
      await elsewhere(page, "/api/riftbound/location-tree", {
        name: "bulk BOX",
      });
      await page.reload();
      await setUp(page);
      await expectNotes(page, ["New.", "Already exists.", "New.", "New."]);
      await review(page).getByRole("radio", { name: "Simple" }).click();
      await expectNotes(page, ["New.", "Already exists."]);
      await names(page).first().fill("BULK box");
      await expectNotes(
        page,
        Array(2).fill("Another Location in this list has this name.")
      );
      await create(page).click();
      await expect(review(page).getByRole("alert")).toHaveText(
        "Fix the names marked below."
      );
      await expect(names(page).first()).toBeFocused();
      await names(page).first().fill("Keepers");

      // The first set kept its rows. Untick two of them and rename a third.
      await review(page)
        .getByRole("radio", { name: "Binder and Bulk" })
        .click();
      await names(page).nth(2).fill("Rune box");
      for (const name of ["Binder", "Deck staging"])
        await review(page)
          .getByRole("checkbox", { name: `Create ${name}`, exact: true })
          .uncheck();
      await expectNotes(page, [
        "Not created.",
        "Already exists.",
        "New.",
        "Not created.",
      ]);
      await create(page).click();
      await expect(review(page)).toBeHidden();
      await expect(notifications(page)).toContainText(
        "Created 1 Location. 1 Location already existed."
      );
      await expectTree(page, ["bulk BOX", "Rune box", "Unsorted"]);
      expect((await storedNames()).sort()).toEqual([
        "Rune box",
        "Unsorted",
        "bulk BOX",
      ]);
    });

    test(`a create whose answer is lost is sent again under the same key and applied once, at ${width}`, async ({
      page,
    }) => {
      await openEmpty(page);
      const sent: string[] = [];
      // The server creates the Locations, but its answer is lost; then the gateway fails; then all is well.
      await page.route(`**${BATCH}`, async (route) => {
        sent.push(route.request().postData()!);
        if (sent.length === 1) {
          await route.fetch();
          return route.abort("failed");
        }
        if (sent.length === 2) return route.fulfill({ status: 502 });
        return route.continue();
      });
      await setUp(page);
      for (let lost = 1; lost <= 2; lost++) {
        await create(page).click();
        await expect.poll(() => sent.length).toBe(lost);
        await expect(review(page).getByRole("alert")).toHaveText(
          "Creating may not have finished. Press Create Locations again to check safely."
        );
      }
      await create(page).click();
      await expect(review(page)).toBeHidden();
      await expect(notifications(page)).toContainText("Created 4 Locations.");
      expect(sent).toHaveLength(3);
      expect(new Set(sent).size).toBe(1);
      expect(JSON.parse(sent[0]).locations[0]).toEqual({
        key: "binder",
        name: "Binder",
      });
      await expectTree(page, [...BINDER_AND_BULK, "Unsorted"]);
      expect(await storedNames()).toEqual([...BINDER_AND_BULK, "Unsorted"]);
    });

    test(`a refused create keeps the review open, marks the row it refused and starts a new create, at ${width}`, async ({
      page,
    }) => {
      await openEmpty(page);
      const keys: string[] = [];
      page.on("request", (request) => {
        if (new URL(request.url()).pathname === BATCH)
          keys.push(request.postDataJSON().idempotency_key);
      });
      await setUp(page);
      await elsewhere(page, "/api/riftbound/decks", { name: "RUNES" });
      await create(page).click();
      await expect(review(page).getByRole("alert")).toHaveText(
        "A Location changed while you were choosing. Review the list and create again."
      );
      await expectNotes(page, [
        "New.",
        "New.",
        "A Deck has this name. Choose another name.",
        "New.",
      ]);
      await expect(names(page).nth(2)).toHaveAttribute("aria-invalid", "true");
      expect(await storedNames()).toEqual(["RUNES", "Unsorted"]);

      await names(page).nth(2).fill("Rune box");
      await create(page).click();
      await expect(review(page)).toBeHidden();
      await expect(notifications(page)).toContainText("Created 4 Locations.");
      await expect(button(page, "Set Up Locations")).toBeFocused();
      await expect(banner(page)).toBeHidden();
      expect(new Set(keys).size).toBe(2);
      expect(keys).toHaveLength(2);
    });

    test(`the same set created on another device while the review is open is used, not doubled, at ${width}`, async ({
      page,
    }) => {
      await openEmpty(page);
      await setUp(page);
      await expectNotes(page, ["New.", "New.", "New.", "New."]);
      await elsewhere(page, BATCH, {
        locations: ["Binder", "Bulk box", "Runes", "Deck staging"].map(
          (name) => ({ key: name, name })
        ),
      });
      const made = await stored();
      await create(page).click();
      await expect(review(page)).toBeHidden();
      await expect(notifications(page)).toContainText(
        "These Locations already exist."
      );
      await expect(button(page, "Set Up Locations")).toBeFocused();
      await expect(banner(page)).toBeHidden();
      await expectTree(page, [...BINDER_AND_BULK, "Unsorted"]);
      expect(await stored()).toEqual(made);
    });

    test(`pressing Create Locations twice sends one request at ${width}`, async ({
      page,
    }) => {
      await openEmpty(page);
      let sent = 0;
      let answer!: () => void;
      const held = new Promise<void>((resolve) => (answer = resolve));
      await page.route(`**${BATCH}`, async (route) => {
        sent++;
        await held;
        await route.continue();
      });
      await setUp(page);
      await create(page).dblclick();
      await expect(button(review(page), "Creating…")).toBeDisabled();
      // Nor does it close while the outcome is unknown.
      await page.keyboard.press("Escape");
      await expect(review(page)).toBeVisible();
      answer();
      await expect(review(page)).toBeHidden();
      await expect(notifications(page)).toContainText("Created 4 Locations.");
      expect(sent).toBe(1);
    });
  });
}

/** Presses Tab until `target` has focus. */
async function tabTo(page: Page, target: Locator) {
  for (let presses = 0; presses < 40; presses++) {
    if (await target.evaluate((element) => element === document.activeElement))
      return;
    await page.keyboard.press("Tab");
  }
  await expect(target).toBeFocused();
}

test("a collector sets up Locations with the keyboard alone, and focus returns to where they were", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1600, height: 900 });
  await openEmpty(page);
  const opener = button(page, "Set Up Locations");
  await tabTo(page, opener);
  await page.keyboard.press("Enter");
  await expect(review(page)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(review(page)).toBeHidden();
  await expect(opener).toBeFocused();

  await page.keyboard.press("Enter");
  await tabTo(
    page,
    review(page).getByRole("radio", { name: "Binder and Bulk" })
  );
  await page.keyboard.press("ArrowRight");
  const simple = review(page).getByRole("radio", { name: "Simple" });
  await expect(simple).toBeFocused();
  await expect(simple).toBeChecked();
  await tabTo(page, names(page).first());
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.type("Keepers");
  await tabTo(
    page,
    review(page).getByRole("checkbox", { name: "Create Bulk box" })
  );
  await page.keyboard.press("Space");
  await tabTo(page, create(page));
  await page.keyboard.press("Enter");
  await expect(review(page)).toBeHidden();
  await expect(notifications(page)).toContainText("Created 1 Location.");
  await expect(opener).toBeFocused();
  expect(await storedNames()).toEqual(["Keepers", "Unsorted"]);
});

for (const width of [390, 320])
  test(`the buttons and the review are easy to tap and never scroll sideways at ${width}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 700 });
    await openEmpty(page);
    // Neither it nor a scroll area inside it is wider than its box.
    const fits = (locator: Locator) =>
      expect
        .poll(() =>
          locator.evaluate((element) =>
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
    await expectTouchTarget(button(page, "Set Up Locations"), ["height"]);
    await fits(page.locator("html"));
    await button(page, "Locations").click();
    await expectTouchTarget(button(drawer(page), "Add Starter Locations"), [
      "height",
    ]);
    await fits(drawer(page));
    await addStarter(page);
    await fits(review(page));
    // The checkbox's label around it is the tap area.
    await expectTouchTarget(
      review(page)
        .getByRole("checkbox", { name: "Create Binder", exact: true })
        .locator("xpath=..")
    );
    await expectTouchTarget(names(page).first(), ["height"]);
    for (const name of ["Binder and Bulk", "Simple"])
      await expectTouchTarget(review(page).getByRole("radio", { name }));
    for (const name of ["Cancel", "Create Locations"])
      await expectTouchTarget(button(review(page), name), ["height"]);
    // The longest name a Location may have still fits its row.
    await names(page).first().fill("W".repeat(120));
    await fits(review(page));
    await create(page).click();
    await expect(review(page)).toBeHidden();
    await expect(notifications(page)).toContainText("Created 4 Locations.");
    await expect(button(page, "Locations")).toBeFocused();
    await fits(page.locator("html"));
  });
