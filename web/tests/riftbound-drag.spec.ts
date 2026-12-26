// Dragging Riftbound copies onto a Location, and Manage Locations (#954), in the fixture app. The real API is in
// riftbound-connected-drag.spec.ts; the keyboard and phone route for copies, Actions > Move…, is in
// riftbound-collection-writes.spec.ts.
import { expect, type Locator, type Page } from "@playwright/test";
import { test } from "./support/art-upstream";
import { withView } from "./support/collection-controls";
import { expectPageChecks } from "./support/page-check";
import { laterSteps, scrollToEnd } from "./support/riftbound-gallery";

const origin = process.env.TEST_ORIGIN || "http://127.0.0.1:5173";
const entry = `${origin}/src/games/riftbound/local/index.html`;
const fixtures = "/src/games/riftbound/local/collectionFixtures.ts";
const hash = "#riftbound:section=collection";
const desktop = { width: 1280, height: 860 };
const EMBER = "Ember Scout, FL 001, Standard";

type Write = {
  action: string;
  key: string;
  input: {
    parentId?: string | null;
    conversion?: string;
    destinationId?: string;
    items?: { sourceId: string; editionId: string; quantity: string }[];
  };
};
type Watched = Window & {
  writes: Write[];
  gate?: Promise<void>;
  release: (fail?: boolean) => void;
};
type Store = {
  locations: {
    id: string;
    name: string;
    parent_id: string | null;
    kind: string;
    depth: number;
  }[];
  rows: { edition: { id: string }; locationId: string; quantity: number }[];
  revision: number;
};

/** Opens the Collection with every Move, Location and Deck command it sends recorded. */
async function open(page: Page, scenario = "normal", at = hash) {
  await page.goto(`${entry}?collection=${scenario}${at}`);
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await page.evaluate(
    async ({ path, scenario }) => {
      const { collectionFixtureWriter } = await import(path);
      const writer = collectionFixtureWriter("a", scenario);
      const watched = window as unknown as Watched;
      watched.writes = [];
      for (const action of [
        "move",
        "editLocation",
        "moveDeck",
        "createLocation",
      ]) {
        const send = writer[action];
        writer[action] = async (
          input: Write["input"],
          options: { idempotencyKey: string }
        ) => {
          watched.writes.push({ action, input, key: options.idempotencyKey });
          await watched.gate;
          return send(input, options);
        };
      }
    },
    { path: fixtures, scenario }
  );
}
const writes = (page: Page) =>
  page.evaluate(() => (window as unknown as Watched).writes);
/** Holds back every later answer until `release`. */
const hold = (page: Page) =>
  page.evaluate(() => {
    const watched = window as unknown as Watched;
    watched.gate = new Promise<void>((resolve, reject) => {
      watched.release = (fail) => {
        watched.gate = undefined;
        if (fail) reject(new Error("Synthetic lost answer"));
        else resolve();
      };
    });
  });
const release = (page: Page, fail = false) =>
  page.evaluate((fail) => (window as unknown as Watched).release(fail), fail);
const store = (page: Page, scenario = "normal"): Promise<Store> =>
  page.evaluate(
    async ({ path, scenario }) =>
      structuredClone(
        (await import(path)).collectionFixtureStore("a", scenario)
      ),
    { path: fixtures, scenario }
  );
/** Copies of a Card Edition by Location id. */
const held = async (page: Page, edition = "1", scenario = "normal") =>
  Object.fromEntries(
    (await store(page, scenario)).rows
      .filter((row) => row.edition.id === edition)
      .map((row) => [row.locationId, Number(row.quantity)])
  );

const results = (page: Page) =>
  page.getByRole("region", { name: "Collection results" });
const copies = (page: Page, location: string) =>
  results(page).getByRole("button", {
    name: new RegExp(`^Ember Scout, .*, ${location}$`),
  });
const bar = (page: Page) =>
  page.locator('[aria-label="Selected copies"]:not([role])');
const toast = (page: Page) =>
  page.getByRole("region", { name: "Notifications" });
const badge = (page: Page) => page.locator("[data-drag-badge]");
const sidebar = (page: Page) =>
  page
    .getByRole("navigation", { name: "Locations", exact: true })
    .filter({ visible: true });
const place = (page: Page, name: string) =>
  sidebar(page).getByRole("link", { name, exact: true });
const folder = (page: Page, name: string) =>
  sidebar(page).getByRole("button", { name, exact: true });

async function center(target: Locator) {
  await expect(target).toBeVisible();
  const box = (await target.boundingBox())!;
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}
/** Presses `from` and carries it over `to`, still held. */
async function carry(page: Page, from: Locator, to: Locator) {
  const start = await center(from);
  const end = await center(to);
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(end.x, end.y, { steps: 12 });
}
async function drop(page: Page, from: Locator, to: Locator) {
  await carry(page, from, to);
  await page.mouse.up();
}
/** One finger, through Chromium's touch input; `over` runs before it lifts. */
async function touchDrag(
  page: Page,
  from: Locator,
  to: Locator,
  over: () => Promise<void>
) {
  const cdp = await page.context().newCDPSession(page);
  const [a, b] = [await center(from), await center(to)];
  const send = (
    type: "touchStart" | "touchMove" | "touchEnd",
    ...points: { x: number; y: number }[]
  ) =>
    cdp.send("Input.dispatchTouchEvent", {
      type,
      touchPoints: points.map((point) => ({ ...point, id: 1 })),
    });
  await send("touchStart", a);
  for (const part of [0.25, 0.5, 0.75, 1])
    await send("touchMove", {
      x: a.x + (b.x - a.x) * part,
      y: a.y + (b.y - a.y) * part,
    });
  await over();
  await send("touchEnd");
  await cdp.detach();
}
/** Loads two steps and holds the second back whenever the cards are read again, until `laterSteps.release`. */
async function holdReread(page: Page) {
  const tiles = results(page).getByRole("listitem");
  await tiles.last().scrollIntoViewIfNeeded();
  await expect(tiles).toHaveCount(38);
  await page.evaluate(() => window.scrollTo(0, 0));
  await laterSteps.hold(page);
}
const outline = (target: Locator, style: "solid" | "dashed" | "none") =>
  expect(target).toHaveCSS("outline-style", style);

test.describe("dragging copies on a desktop", () => {
  test.use({ viewport: desktop });

  test("copies picked in two Locations move together at once, and one Undo puts them back", async ({
    page,
  }, info) => {
    await open(page);
    await folder(page, "Binders").click();
    const before = await held(page);
    await copies(page, "Unsorted").first().click();
    await copies(page, "Blue binder")
      .first()
      .click({ modifiers: ["ControlOrMeta"] });
    await expect(bar(page)).toContainText("2 copies selected");

    await carry(
      page,
      copies(page, "Unsorted").first(),
      place(page, "Empty binder")
    );
    await expect(badge(page)).toHaveText("2 copies · 1 edition");
    // The place under the pointer is ringed and the others that can take the cards are dashed.
    await outline(place(page, "Empty binder"), "solid");
    await outline(place(page, "Unsorted"), "dashed");
    await outline(place(page, "Blue binder"), "dashed");
    await outline(place(page, "First Light"), "dashed");
    await outline(folder(page, "Binders"), "none");
    await outline(place(page, "All Owned"), "none");
    await page.screenshot({ path: info.outputPath("dragging.png") });
    await page.mouse.up();

    await expect(badge(page)).toHaveCount(0);
    await expect(toast(page)).toContainText("Moved 2 copies to Empty binder");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(bar(page)).toHaveCount(0);
    await expect(page.getByRole("heading", { level: 1 })).toBeFocused();
    expect(await writes(page)).toHaveLength(1);
    expect(await held(page)).toEqual({
      ...before,
      "1": before["1"] - 1,
      "3": before["3"] - 1,
      "5": 2,
    });
    await toast(page)
      .getByRole("button", { name: "Undo", exact: true })
      .click();
    await expect(toast(page)).toContainText("Undone");
    expect(await held(page)).toEqual(before);
  });

  test("an unselected copy goes alone, and only a place that can take it does anything", async ({
    page,
  }) => {
    await open(page);
    await copies(page, "Blue binder").first().click();
    const loose = copies(page, "Unsorted").nth(1);
    // Its own Location, a folder, All Owned and the page itself take nothing.
    for (const target of [
      place(page, "Unsorted"),
      folder(page, "Binders"),
      place(page, "All Owned"),
      page.getByRole("heading", { level: 1 }),
    ]) {
      await carry(page, loose, target);
      await expect(badge(page)).toHaveText("1 copy · 1 edition");
      await outline(place(page, "Unsorted"), "none");
      await outline(target, "none");
      await page.mouse.up();
      await expect(badge(page)).toHaveCount(0);
      // The drop is not also a click: nothing opened and the view is the same.
      await expect(page.getByRole("dialog")).toHaveCount(0);
      await expect(page.getByRole("heading", { level: 1 })).toHaveText(
        "All Owned"
      );
    }
    expect(await writes(page)).toEqual([]);
    // The drag took the selection, as a click would.
    await expect(bar(page)).toContainText("1 copy selected");
    await expect(loose).toHaveAttribute("aria-pressed", "true");

    await drop(
      page,
      copies(page, "Unsorted").nth(2),
      place(page, "First Light")
    );
    await expect(toast(page)).toContainText("Moved 1 copy to First Light");
    const [write] = await writes(page);
    expect(write.input.items).toMatchObject([
      { sourceId: "1", editionId: "1", quantity: "1" },
    ]);
  });

  test("Escape gives up the drag and keeps the selection", async ({ page }) => {
    await open(page);
    await copies(page, "Unsorted").first().click();
    await copies(page, "Unsorted")
      .nth(1)
      .click({ modifiers: ["ControlOrMeta"] });
    await carry(
      page,
      copies(page, "Unsorted").first(),
      place(page, "Empty binder")
    );
    await outline(place(page, "Empty binder"), "solid");
    await page.keyboard.press("Escape");
    await expect(badge(page)).toHaveCount(0);
    await outline(place(page, "Empty binder"), "none");
    await page.mouse.up();
    await expect(bar(page)).toContainText("2 copies selected");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(
      "All Owned"
    );
    expect(await writes(page)).toEqual([]);
  });

  test("a pile carries all its copies, and a partly picked one only those picked", async ({
    page,
  }) => {
    await open(page);
    await withView(page, () =>
      page.getByRole("radio", { name: "Piles", exact: true }).click()
    );
    const pile = (name: string) =>
      results(page).getByRole("button", { name, exact: true });
    await carry(
      page,
      pile(`${EMBER}, Blue binder, 2 copies`),
      place(page, "Empty binder")
    );
    await expect(badge(page)).toHaveText("2 copies · 1 edition");
    await page.mouse.up();
    await expect(toast(page)).toContainText("Moved 2 copies to Empty binder");

    await pile(`${EMBER}, Unsorted, 3 copies`).click();
    const sheet = page.getByRole("dialog", { name: "Ember Scout" });
    await sheet
      .getByRole("button", { name: `${EMBER}, Unsorted, copy 2` })
      .click();
    await page.keyboard.press("Escape");
    await drop(
      page,
      pile(`${EMBER}, Unsorted, 3 copies, 1 selected`),
      place(page, "Empty binder")
    );
    await expect(toast(page)).toContainText("Moved 1 copy to Empty binder");
    expect(await held(page)).toMatchObject({ "1": 2, "5": 3 });
  });

  test("a card far down the gallery still reaches the Locations", async ({
    page,
  }) => {
    await open(page);
    // All of them loaded, so the last one stays put.
    await scrollToEnd(page, results(page).getByRole("listitem"), 38);
    const later = results(page)
      .getByRole("listitem")
      .last()
      .getByRole("button");
    await expect(later).toBeInViewport({ ratio: 1 });
    await expect(place(page, "Empty binder")).toBeInViewport({ ratio: 1 });
    await drop(page, later, place(page, "Empty binder"));
    await expect(toast(page)).toContainText("Moved 1 copy to Empty binder");
  });

  test("a drop that fails opens Move with its Location, and trying again sends the same Move", async ({
    page,
  }) => {
    await open(page, "write-failure");
    await drop(
      page,
      copies(page, "Unsorted").first(),
      place(page, "Empty binder")
    );
    const move = page.getByRole("dialog", { name: "Move 1 Copy", exact: true });
    await expect(move.getByRole("alert")).toContainText("couldn't be saved");
    await expect(move.getByRole("combobox", { name: "Location" })).toHaveValue(
      "5"
    );
    await expect(bar(page)).toContainText("1 copy selected");
    await expectPageChecks(page, "a failed drop");
    await move
      .getByRole("button", { name: "Move 1 Copy", exact: true })
      .click();
    await expect(toast(page)).toContainText("Moved 1 copy to Empty binder");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    const [first, second, ...rest] = await writes(page);
    expect(second).toEqual(first);
    expect(rest).toEqual([]);
  });

  test("a drop of cards that changed elsewhere can be reloaded and sent", async ({
    page,
  }) => {
    await open(page, "stale");
    await drop(
      page,
      copies(page, "Unsorted").first(),
      place(page, "Empty binder")
    );
    const move = page.getByRole("dialog", { name: "Move 1 Copy", exact: true });
    await expect(move.getByRole("alert")).toContainText("These cards changed");
    expect(await held(page, "1", "stale")).not.toHaveProperty("5");
    await move.getByRole("button", { name: "Reload and Retry" }).click();
    await expect(toast(page)).toContainText("Moved 1 copy to Empty binder");
    expect(await held(page, "1", "stale")).toMatchObject({ "1": 2, "5": 1 });
  });

  test("a Location that stops taking cards before the drop is refused unsent", async ({
    page,
  }) => {
    await open(page);
    await carry(
      page,
      copies(page, "Unsorted").first(),
      place(page, "Empty binder")
    );
    await page.evaluate(async (path) => {
      const store = (await import(path)).collectionFixtureStore("a");
      store.locations = store.locations.filter(
        (node: { id: string }) => node.id !== "5"
      );
    }, fixtures);
    await page.mouse.up();
    const move = page.getByRole("dialog", { name: "Move 1 Copy", exact: true });
    await expect(move.getByRole("alert")).toHaveText(
      "That Location can't take these cards anymore. Choose another."
    );
    expect(await writes(page)).toEqual([]);
    await move
      .getByRole("combobox", { name: "Location" })
      .selectOption({ label: "Binders / Red binder" });
    await move
      .getByRole("button", { name: "Move 1 Copy", exact: true })
      .click();
    await expect(toast(page)).toContainText(
      "Moved 1 copy to Binders / Red binder"
    );
  });

  test("while a drop saves nothing else moves, and its answer arrives wherever the collector goes", async ({
    page,
  }) => {
    await open(page);
    await hold(page);
    await drop(
      page,
      copies(page, "Unsorted").first(),
      place(page, "Empty binder")
    );
    await expect.poll(async () => (await writes(page)).length).toBe(1);
    await page.getByRole("button", { name: "Actions", exact: true }).click();
    for (const name of ["Move…", "Remove…"])
      await expect(
        page.getByRole("menuitem", { name, exact: true })
      ).toBeDisabled();
    await page.keyboard.press("Escape");
    await carry(
      page,
      copies(page, "Blue binder").first(),
      place(page, "First Light")
    );
    await expect(badge(page)).toHaveCount(0);
    await page.mouse.up();

    // In another Location with a card of its own picked, the answer leaves both alone.
    await folder(page, "Binders").click();
    await place(page, "Red binder").click();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(
      "Red binder"
    );
    await results(page)
      .getByRole("listitem")
      .getByRole("button")
      .first()
      .click();
    await expect(bar(page)).toContainText("1 copy selected");
    await release(page);
    await expect(toast(page)).toContainText("Moved 1 copy to Empty binder");
    await expect(bar(page)).toContainText("1 copy selected");
    await expect(page.getByRole("heading", { level: 1 })).not.toBeFocused();
    expect(await writes(page)).toHaveLength(1);
    await toast(page)
      .getByRole("button", { name: "Undo", exact: true })
      .click();
    await expect(toast(page)).toContainText("Undone");
    expect(await held(page)).not.toHaveProperty("5");
  });

  test("a drop that fails while Cards is open waits for the collector to come back", async ({
    page,
  }) => {
    await open(page);
    await hold(page);
    await drop(
      page,
      copies(page, "Unsorted").first(),
      place(page, "Empty binder")
    );
    await expect.poll(async () => (await writes(page)).length).toBe(1);
    await page.evaluate(() => {
      location.hash = "#riftbound:section=catalog";
    });
    await expect(
      page.getByRole("region", { name: "Catalog results" })
    ).toBeVisible();
    await release(page, true);
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await page.evaluate((hash) => {
      location.hash = hash;
    }, hash);
    const move = page.getByRole("dialog", { name: "Move 1 Copy", exact: true });
    await expect(move.getByRole("alert")).toContainText("couldn't be saved");
    await move
      .getByRole("button", { name: "Move 1 Copy", exact: true })
      .click();
    await expect(toast(page)).toContainText("Moved 1 copy to Empty binder");
    const [first, second] = await writes(page);
    expect(second.key).toBe(first.key);
  });

  test("a drop made while the cards are read again waits, and moves only the copies still there", async ({
    page,
  }) => {
    await open(page);
    await holdReread(page);
    await drop(
      page,
      copies(page, "Blue binder").first(),
      place(page, "Empty binder")
    );
    await expect(toast(page)).toContainText("Moved 1 copy to Empty binder");
    // The tiles still show both copies in Blue binder; only one is there now.
    await copies(page, "Blue binder").first().click();
    await copies(page, "Blue binder")
      .nth(1)
      .click({ modifiers: ["ControlOrMeta"] });
    await drop(
      page,
      copies(page, "Blue binder").first(),
      place(page, "First Light")
    );
    await expect(
      page.getByRole("button", { name: "Actions", exact: true })
    ).toBeVisible();
    expect(await writes(page)).toHaveLength(1);
    await laterSteps.release(page);
    await expect(toast(page)).toContainText("Moved 1 copy to First Light");
    expect(await held(page)).toEqual({ "1": 3, "5": 1, "deck-1": 3 });
  });

  test("the last copy shown still moves when an earlier drop has taken one of them", async ({
    page,
  }) => {
    await open(page);
    await holdReread(page);
    await drop(
      page,
      copies(page, "Unsorted").first(),
      place(page, "Empty binder")
    );
    await expect(toast(page)).toContainText("Moved 1 copy to Empty binder");
    await expect(copies(page, "Unsorted")).toHaveCount(3);
    await drop(
      page,
      copies(page, "Unsorted").last(),
      place(page, "First Light")
    );
    await laterSteps.release(page);
    await expect(toast(page)).toContainText("Moved 1 copy to First Light");
    expect(await held(page)).toEqual({ "1": 1, "3": 2, "5": 1, "deck-1": 3 });
  });

  test("a drop whose copies have all gone says so", async ({ page }) => {
    await open(page);
    await holdReread(page);
    await copies(page, "Blue binder").first().click();
    await copies(page, "Blue binder")
      .nth(1)
      .click({ modifiers: ["ControlOrMeta"] });
    await drop(
      page,
      copies(page, "Blue binder").first(),
      place(page, "Empty binder")
    );
    await expect(toast(page)).toContainText("Moved 2 copies to Empty binder");
    await drop(
      page,
      copies(page, "Blue binder").first(),
      place(page, "First Light")
    );
    await laterSteps.release(page);
    const dialog = page.getByRole("dialog", { name: "Move 1 Copy" });
    await expect(dialog.getByRole("alert")).toHaveText(
      "These cards changed. Reload and retry."
    );
    await dialog.getByRole("button", { name: "Cancel" }).click();
    expect(await held(page)).toEqual({ "1": 3, "5": 2, "deck-1": 2 });
  });
});

test("nothing drags at phone width", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await open(page);
  const from = await center(copies(page, "Unsorted").first());
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + 80, from.y + 80, { steps: 8 });
  await expect(badge(page)).toHaveCount(0);
  await page.mouse.up();
  await expect(bar(page)).toHaveCount(0);
  expect(await writes(page)).toEqual([]);
});

const panelOf = (page: Page) =>
  page.getByRole("dialog", { name: "Manage Locations", exact: true });
const row = (page: Page, path: string) =>
  panelOf(page).getByRole("group", { name: path, exact: true });
const handle = (page: Page, path: string) =>
  panelOf(page).getByRole("button", { name: `Move ${path}`, exact: true });
const topLevel = (page: Page) =>
  panelOf(page).getByText("Top Level", { exact: true });
const inPanel = (page: Page, name: string) =>
  panelOf(page).getByRole("button", { name, exact: true });
const gear = (page: Page) =>
  page.getByRole("button", { name: "Manage Locations", exact: true });
async function manage(page: Page) {
  await gear(page).click();
  await expect(row(page, "Unsorted")).toBeVisible();
}
const dropState = (target: Locator, state: string) =>
  expect(target).toHaveAttribute("data-drop", state);
const parentOf = async (page: Page, id: string, scenario = "normal") =>
  (await store(page, scenario)).locations.find((node) => node.id === id)!
    .parent_id;
/** Adds Locations another tab made, for the panel to read when it opens. */
const seed = (
  page: Page,
  nodes: { id: string; name: string; parent_id: string | null; depth: number }[]
) =>
  page.evaluate(
    async ({ path, nodes }) => {
      const { locations } = (await import(path)).collectionFixtureStore("a");
      for (const node of nodes)
        locations.push({
          ...locations[0],
          version: 1,
          kind: nodes.some((child) => child.parent_id === node.id)
            ? "organization"
            : "storage_leaf",
          ...node,
        });
    },
    { path: fixtures, nodes }
  );

test.describe("Manage Locations on a desktop", () => {
  test.use({ viewport: desktop });

  test("the whole tree opens from the gear, and a mouse nests a Location and takes it back to Top Level", async ({
    page,
  }, info) => {
    await open(page);
    await manage(page);
    await expect(panelOf(page)).toContainText(
      "Every move asks you to confirm. To rename or delete a location, use the gear beside it in Locations."
    );
    await expect(row(page, "Binders")).toContainText("Folder");
    await expect(row(page, "First Light")).toContainText("Deck · 2 copies");
    await expectPageChecks(page, "Manage Locations");

    await carry(page, handle(page, "Empty binder"), row(page, "Binders"));
    await dropState(row(page, "Empty binder"), "lifted");
    await dropState(row(page, "Binders"), "hover");
    await dropState(row(page, "Unsorted"), "valid");
    await dropState(row(page, "First Light"), "invalid");
    // It is at the top already.
    await dropState(topLevel(page), "invalid");
    await page.screenshot({ path: info.outputPath("nesting.png") });
    await page.mouse.up();
    await expect(panelOf(page)).toContainText(
      "New path: Binders / Empty binder"
    );
    expect(await writes(page)).toEqual([]);
    await inPanel(page, "Move Here").click();
    await expect(panelOf(page).getByRole("status")).toHaveText(
      "Moved Empty binder to Binders."
    );
    expect(await parentOf(page, "5")).toBe("2");
    await expect(handle(page, "Binders / Empty binder")).toBeFocused();
    // The panel says so itself.
    await expect(toast(page)).toBeEmpty();

    await drop(page, handle(page, "Binders / Empty binder"), topLevel(page));
    await inPanel(page, "Move Here").click();
    await expect(panelOf(page).getByRole("status")).toHaveText(
      "Moved Empty binder to Top Level."
    );
    expect(await parentOf(page, "5")).toBeNull();
    await page.keyboard.press("Escape");
    await expect(panelOf(page)).toHaveCount(0);
    await expect(gear(page)).toBeFocused();
    await expect(place(page, "Empty binder")).toBeVisible();
  });

  test("a place that can't take the Location is dimmed, and dropping there sends nothing", async ({
    page,
  }) => {
    await open(page);
    // Twelve levels are the most: one more under Level 11 fits a Location, but not Binders with what it holds.
    await seed(
      page,
      Array.from({ length: 12 }, (_, at) => ({
        id: `level-${at + 1}`,
        name: `Level ${at + 1}`,
        parent_id: at ? `level-${at}` : null,
        depth: at + 1,
      }))
    );
    await manage(page);
    const level = (last: number) =>
      row(
        page,
        Array.from({ length: last }, (_, at) => `Level ${at + 1}`).join(" / ")
      );
    for (const [target, state] of [
      [row(page, "Binders"), "lifted"],
      [row(page, "Binders / Red binder"), "invalid"],
      [row(page, "First Light"), "invalid"],
    ] as const) {
      await carry(page, handle(page, "Binders"), target);
      await dropState(target, state);
      await dropState(level(10), "valid");
      await dropState(level(11), "invalid");
      await page.mouse.up();
      await expect(inPanel(page, "Move Here")).toHaveCount(0);
      await expect(handle(page, "Binders")).toBeVisible();
    }
    // Escape gives up the drag, and neither closes the panel nor opens the list of places.
    await carry(page, handle(page, "Empty binder"), row(page, "Binders"));
    await dropState(row(page, "Binders"), "hover");
    await dropState(level(11), "valid");
    await dropState(level(12), "invalid");
    await page.keyboard.press("Escape");
    await page.mouse.up();
    await expect(row(page, "Empty binder")).not.toHaveAttribute("data-drop");
    await handle(page, "Empty binder").press("Enter");
    await expect(
      panelOf(page).getByRole("list", { name: "New parent" })
    ).toBeVisible();
    expect(await writes(page)).toEqual([]);
    expect((await store(page)).revision).toBe(1);
  });

  test("from the keyboard, Enter on a handle chooses the place from a list", async ({
    page,
  }) => {
    await open(page);
    await gear(page).focus();
    await page.keyboard.press("Enter");
    await handle(page, "New ideas").focus();
    await page.keyboard.press("Enter");
    const parents = panelOf(page).getByRole("list", { name: "New parent" });
    await expect(parents.getByRole("button")).toHaveText([
      "Binders",
      "Binders / Blue binder",
      "Binders / Red binder",
      "Empty binder",
      "Unsorted",
    ]);
    await expect(parents.getByRole("button").first()).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(inPanel(page, "Move Here")).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(panelOf(page).getByRole("status")).toHaveText(
      "Moved New ideas to Binders."
    );
    await expect(handle(page, "Binders / New ideas")).toBeFocused();
    // A Deck goes through its own command.
    const [write] = await writes(page);
    expect(write).toMatchObject({
      action: "moveDeck",
      input: { id: "deck-2", parentId: "2" },
    });
    await page.keyboard.press("Escape");
    await expect(gear(page)).toBeFocused();
    await folder(page, "Binders").click();
    await expect(place(page, "New ideas")).toBeVisible();
  });

  test("a place that holds cards keeps them in a new Unsorted, from a drag and from Add Child", async ({
    page,
  }) => {
    await open(page);
    const count = async (id: string) =>
      (await store(page)).rows
        .filter((held) => held.locationId === id)
        .reduce((sum, held) => sum + Number(held.quantity), 0);
    const [red, blue] = [await count("4"), await count("3")];
    const nested = async (parent: string) =>
      (await store(page)).locations.find(
        (node) => node.name === "Unsorted" && node.parent_id === parent
      )!.id;
    await manage(page);
    await drop(
      page,
      handle(page, "Empty binder"),
      row(page, "Binders / Red binder")
    );
    await expect(panelOf(page)).toContainText(
      `Red binder holds ${red} copies. They move into a new Unsorted child inside it, so every card stays in a storage location.`
    );
    await inPanel(page, "Move Here").click();
    await expect(panelOf(page).getByRole("status")).toHaveText(
      "Moved Empty binder to Binders / Red binder."
    );
    expect((await writes(page))[0].input.conversion).toBe(
      "create_unsorted_child"
    );
    expect(await count("4")).toBe(0);
    expect(await count(await nested("4"))).toBe(red);

    const add = inPanel(page, "Add Child Location to Binders / Blue binder");
    await add.click();
    const create = page.getByRole("dialog", {
      name: "Create Location",
      exact: true,
    });
    await expect(create.getByRole("combobox")).toHaveValue("3");
    await create.getByRole("textbox", { name: "Name" }).fill("Pages");
    await create
      .getByRole("radio", {
        name: "Create a Separate Unsorted Child for Existing Cards",
      })
      .check();
    await create
      .getByRole("button", { name: "Create Location", exact: true })
      .click();
    await expect(create).toHaveCount(0);
    await expect(panelOf(page).getByRole("status")).toHaveText(
      "Added Pages to Binders / Blue binder."
    );
    await expect(row(page, "Binders / Blue binder / Pages")).toBeVisible();
    await expect(add).toBeFocused();
    await expect(toast(page)).toBeEmpty();
    expect(await count(await nested("3"))).toBe(blue);
  });

  test("a refused move changes nothing and says why", async ({ page }) => {
    await open(page);
    await seed(page, [
      { id: "same", name: "empty binder", parent_id: "2", depth: 2 },
    ]);
    await manage(page);
    for (const [path, why] of [
      [
        "Unsorted",
        "The top-level Unsorted Location can only be renamed or moved once it is empty.",
      ],
      ["Empty binder", "Binders already has a Location named Empty binder."],
    ]) {
      await drop(page, handle(page, path), row(page, "Binders"));
      await inPanel(page, "Move Here").click();
      await expect(panelOf(page).getByRole("alert")).toHaveText(why);
      expect((await store(page)).revision).toBe(1);
      await inPanel(page, "Cancel").click();
      await expect(handle(page, path)).toBeFocused();
    }
  });

  test("a move whose answer never came is sent again as the same move", async ({
    page,
  }) => {
    await open(page, "location-failure");
    await manage(page);
    await drop(page, handle(page, "New ideas"), row(page, "Binders"));
    await inPanel(page, "Move Here").click();
    await expect(panelOf(page).getByRole("alert")).toHaveText(
      "Unable to save this change. Please retry."
    );
    await inPanel(page, "Move Here").click();
    await expect(panelOf(page).getByRole("status")).toHaveText(
      "Moved New ideas to Binders."
    );
    const [first, second] = await writes(page);
    expect(second).toEqual(first);
  });

  test("a tree that changed elsewhere is read again before the next try", async ({
    page,
  }) => {
    await open(page, "location-stale");
    await manage(page);
    await drop(page, handle(page, "Empty binder"), row(page, "Binders"));
    await inPanel(page, "Move Here").click();
    await expect(panelOf(page).getByRole("alert")).toHaveText(
      "Your locations changed in another tab or window, so nothing was changed. The list has been refreshed; review it and try again."
    );
    expect(await parentOf(page, "5", "location-stale")).toBeNull();
    await drop(page, handle(page, "Empty binder"), row(page, "Binders"));
    await inPanel(page, "Move Here").click();
    await expect(panelOf(page).getByRole("status")).toHaveText(
      "Moved Empty binder to Binders."
    );
    const [first, second] = await writes(page);
    expect(second.key).not.toBe(first.key);
  });

  test("the panel stays open when a move turns the Location behind it into a folder", async ({
    page,
  }) => {
    await open(page, "normal", `${hash}&location=5`);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(
      "Empty binder"
    );
    await manage(page);
    await drop(page, handle(page, "New ideas"), row(page, "Empty binder"));
    await inPanel(page, "Move Here").click();
    await expect(panelOf(page).getByRole("status")).toHaveText(
      "Moved New ideas to Empty binder."
    );
    await expect(page).toHaveURL(/&location=all&/);
    await expect(row(page, "Empty binder / New ideas")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(gear(page)).toBeFocused();
  });
});

test("on a phone the panel fills the screen and a finger moves a Location", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await open(page);
  await page.getByRole("button", { name: "Locations", exact: true }).click();
  await manage(page);
  await expect
    .poll(() => panelOf(page).boundingBox())
    .toEqual({ x: 0, y: 0, width: 390, height: 844 });
  await expectPageChecks(page, "Manage Locations on a phone");
  await touchDrag(
    page,
    handle(page, "Empty binder"),
    row(page, "Binders"),
    () => dropState(row(page, "Binders"), "hover")
  );
  await inPanel(page, "Move Here").click();
  await expect(panelOf(page).getByRole("status")).toHaveText(
    "Moved Empty binder to Binders."
  );
  expect(await parentOf(page, "5")).toBe("2");
  await panelOf(page)
    .getByRole("button", { name: "Close Manage Locations" })
    .click();
  await expect(panelOf(page)).toHaveCount(0);
  await expect(gear(page).filter({ visible: true })).toBeFocused();
});
