// The connected Riftbound Collection and Locations (#662, WP-D2 in #683) against a disposable migrated Riftbound
// database: page -> generated client -> /api/riftbound -> the real gateway -> the TEST-ONLY signing relay -> the Riftbound
// backend -> database. The file starts its own stack (web/tests/support/riftbound-stack.ts), so it is not tagged @slow.
//
// Each test signs a principal of its own through the relay, so it starts with an empty Collection; the two-owner test
// switches the principal between page loads. What this proves: Collection and Location reads and writes, Undo and
// idempotent retries for principals the relay signs. What it does NOT prove: identity propagation from the gateway to
// the backend, or per-user authorization (#531): the relay, not the session, chooses the principal.
import { expect, test, type Locator, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { fakeSignIn } from "./support/sign-in";
import {
  startRiftboundStack,
  type RiftboundStack,
} from "./support/riftbound-stack";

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
let owner: string;
test.beforeEach(() => {
  stack.relay.mode = "sign";
  owner = `riftbound-collector-${randomUUID()}`;
  stack.relay.principal = owner;
});

const COLLECTION = "#riftbound:section=collection";
const SPRITE = "Alpha Sprite, OGN P-7, Normal";

/** Signs in through the stack's own gateway with Pokémon sentinels stored, and returns the storage to compare. */
async function signIn(page: Page) {
  await fakeSignIn(page, {
    origin: stack.origin,
    sanitized: true,
    databaseUrl: stack.authDatabaseUrl,
  });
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
const held = async (principal = owner) =>
  (
    await stack.query(
      `SELECT l.name || ': ' || h.quantity::text AS line FROM holding h
       JOIN location l ON l.owner_id = h.owner_id AND l.id = h.location_id
       WHERE h.owner_id = $1 ORDER BY l.name`,
      [principal]
    )
  ).map((row) => row.line);
const phone = (page: Page) => page.viewportSize()!.width < 640;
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
  const label = `Add ${copies} ${copies === 1 ? "copy" : "copies"}`;
  await dialog.getByRole("button", { name: label, exact: true }).click();
  await expect(notifications(page)).toContainText(
    `Added ${copies} ${copies === 1 ? "copy" : "copies"} to Unsorted`
  );
  await expect(dialog).toHaveCount(0);
}

/** Opens Move or Remove for the first copy tile. */
async function act(page: Page, action: "Move…" | "Remove…") {
  await results(page).getByRole("button").first().click();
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

async function createLocation(page: Page, name: string, parent = "") {
  await (
    await locations(page)
  )
    .getByRole("button", { name: "Create location", exact: true })
    .click();
  const dialog = page.getByRole("dialog", {
    name: "Create location",
    exact: true,
  });
  await dialog.getByRole("textbox", { name: "Name", exact: true }).fill(name);
  await dialog
    .getByRole("combobox", { name: "Parent", exact: true })
    .selectOption({ label: parent || "Top level" });
  await dialog
    .getByRole("button", { name: "Create location", exact: true })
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

    test(`signed out, the entry offers the Catalog but no Collection at ${width}`, async ({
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

      await signIn(page);
      await open(page);
      await expect(
        navigation(page).getByRole("button", {
          name: "Collection",
          exact: true,
        })
      ).toBeVisible();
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

      await act(page, "Move…");
      const move = page.getByRole("dialog", { name: "Move 1 copy" });
      await move
        .getByRole("combobox", { name: "Location" })
        .selectOption({ label: "Binder" });
      await move.getByRole("button", { name: "Move 1 copy" }).click();
      await expect(notifications(page)).toContainText("Moved 1 copy to Binder");
      expect(await held()).toEqual(["Binder: 1", "Unsorted: 1"]);
      await notifications(page)
        .getByRole("button", { name: "Undo", exact: true })
        .click();
      await expect(notifications(page)).toContainText("Undone");
      await expect.poll(held).toEqual(["Unsorted: 2"]);

      await act(page, "Remove…");
      await page
        .getByRole("dialog", { name: "Remove 1 copy from your Collection" })
        .getByRole("button", { name: "Remove 1 copy" })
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

    test(`Location commands, with the root Unsorted fixed, at ${width}`, async ({
      page,
    }) => {
      await signIn(page);
      await open(page, COLLECTION);
      await expect(
        page.getByText("No cards in your Collection yet.")
      ).toBeVisible();
      await createLocation(page, "Shelf");
      await createLocation(page, "Box");
      await createLocation(page, "Spare");
      const settings = page.getByRole("dialog", {
        name: /^(Box|Deck box|Spare|Unsorted)$/,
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
      await settings
        .getByRole("button", { name: "Rename", exact: true })
        .click();
      await settings.getByRole("textbox", { name: "New name" }).fill("Shelf");
      await settings.getByRole("button", { name: "Save name" }).click();
      await expect(settings.getByRole("alert")).toContainText(
        "A sibling already has that name."
      );
      await settings
        .getByRole("textbox", { name: "New name" })
        .fill("Deck box");
      await settings.getByRole("button", { name: "Save name" }).click();
      await expect(settings).toHaveCount(0);
      await expect(await row("Deck box")).toBeVisible();
      await expect(await row("Box")).toHaveCount(0);

      await settingsFor("Deck box");
      await settings.getByRole("button", { name: "Move", exact: true }).click();
      await settings.getByRole("combobox").selectOption({ label: "Shelf" });
      await settings
        .getByRole("button", { name: "Move location", exact: true })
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
      await settings
        .getByRole("button", { name: "Delete", exact: true })
        .click();
      await settings
        .getByRole("textbox", { name: "Location name" })
        .fill("Spare");
      await settings
        .getByRole("button", { name: "Delete location", exact: true })
        .click();
      await expect(settings).toHaveCount(0);
      await expect(await row("Spare")).toHaveCount(0);
      await expect(await row("Deck box")).toBeVisible();

      await settingsFor("Unsorted");
      await expect(settings).toContainText(
        "Unsorted's Locations can't be changed here."
      );
      await page.keyboard.press("Escape");
      const tree = await stack.query(
        `SELECT child.name, parent.name AS parent FROM location child
         LEFT JOIN location parent ON parent.owner_id = child.owner_id AND parent.id = child.parent_id
         WHERE child.owner_id = $1 ORDER BY child.name`,
        [owner]
      );
      expect(tree).toEqual([
        { name: "Deck box", parent: "Shelf" },
        { name: "Shelf", parent: null },
        { name: "Unsorted", parent: null },
      ]);
      // The root Unsorted is fixed: the API refuses to rename it, and nothing changes.
      const refused = await page.evaluate(async () => {
        const tree = await (await fetch("/api/riftbound/location-tree")).json();
        const unsorted = tree.locations.find(
          (n: { name: string; parent_id: string | null }) =>
            n.name === "Unsorted" && n.parent_id === null
        );
        const response = await fetch(
          `/api/riftbound/location-tree/${unsorted.id}`,
          {
            method: "PATCH",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              name: "Inbox",
              version: unsorted.version,
              idempotency_key: crypto.randomUUID(),
            }),
          }
        );
        return [response.status, (await response.json()).detail.code];
      });
      expect(refused).toEqual([409, "UNSORTED_FIXED"]);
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
      await expect(page.getByText("Page 1 of 375299968947542")).toBeVisible();
      await expect(results(page).getByRole("listitem")).toHaveCount(24);
      await createLocation(page, "Binder");
      await act(page, "Move…");
      const move = page.getByRole("dialog", { name: "Move 1 copy" });
      await move
        .getByRole("combobox", { name: "Location" })
        .selectOption({ label: "Binder" });
      await move.getByRole("button", { name: "Move 1 copy" }).click();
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

    test(`two owners see only their own Collection and Locations at ${width}`, async ({
      page,
    }) => {
      const first = owner;
      const second = `riftbound-collector-${randomUUID()}`;
      await signIn(page);
      await open(page);
      await add(page, SPRITE, 1);
      await toCollection(page);
      await createLocation(page, "First binder");
      await expect(results(page).getByRole("listitem")).toHaveCount(1);

      stack.relay.principal = second;
      await open(page, COLLECTION);
      await expect(
        page.getByText("No cards in your Collection yet.")
      ).toBeVisible();
      await expect(
        (await locations(page)).getByRole("link", { name: "First binder" })
      ).toHaveCount(0);
      await open(page);
      await add(page, "Synthetic Knight, 002/100, Unspecified Variant", 2);
      expect(await held(second)).toEqual(["Unsorted: 2"]);

      stack.relay.principal = first;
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
      expect(await held(first)).toEqual(["Unsorted: 1"]);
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
        await stack.sql("ALTER TABLE holding_unavailable RENAME TO holding");
        renamed = false;
        await failure.getByRole("button", { name: "Retry" }).click();
        await expect(results(page).getByRole("listitem")).toHaveCount(2);

        await act(page, "Move…");
        const move = page.getByRole("dialog", { name: "Move 1 copy" });
        await move
          .getByRole("combobox", { name: "Location" })
          .selectOption({ label: "Binder" });
        await stack.sql("ALTER TABLE holding RENAME TO holding_unavailable");
        renamed = true;
        await move.getByRole("button", { name: "Move 1 copy" }).click();
        await expect(move.getByRole("alert")).toContainText(
          "Your change couldn't be saved. Try again."
        );
        await stack.sql("ALTER TABLE holding_unavailable RENAME TO holding");
        renamed = false;
        await move.getByRole("button", { name: "Move 1 copy" }).click();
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
      await act(page, "Remove…");
      const dialog = page.getByRole("dialog", {
        name: "Remove 1 copy from your Collection",
      });
      await dialog.getByRole("button", { name: "Remove 1 copy" }).click();
      await expect(dialog.getByRole("alert")).toContainText(
        "Your change couldn't be saved. Try again."
      );
      expect(await held()).toEqual(["Unsorted: 2"]);
      await dialog.getByRole("button", { name: "Remove 1 copy" }).click();
      await expect(notifications(page)).toContainText(
        "Removed 1 copy from your Collection"
      );
      expect(removals).toBe(2);
      expect(await held()).toEqual(["Unsorted: 2"]);
      await page.unroute(removal);
    });
  });
}
