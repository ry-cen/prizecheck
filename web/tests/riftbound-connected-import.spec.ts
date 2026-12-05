// Riftbound Collection Import (M6 item 8 in #683) on the connected entry against a disposable migrated Riftbound
// database: page -> generated client -> /api/riftbound -> the real gateway -> the TEST-ONLY signing relay -> the Riftbound
// backend -> database. The file starts its own stack (web/tests/support/riftbound-stack.ts), so it is not tagged @slow.
//
// Each test signs a principal of its own through the relay; the two-owner test switches it between page loads. What
// this does NOT prove: identity propagation from the gateway to the backend (#531), or a start body above the gateway's
// 16 KiB, which the page refuses before it uploads.
import { expect as baseExpect, test, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { fakeSignIn } from "./support/sign-in";
import {
  startRiftboundStack,
  type RiftboundStack,
} from "./support/riftbound-stack";

test.describe.configure({ mode: "serial", timeout: 120_000 });
// Every start, change and save reads and matches on the server, which a shared test host can take seconds to answer.
const expect = baseExpect.configure({ timeout: 30_000 });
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
const IMPORT = "#riftbound:section=import";
// Alpha Sprite by set and number; Synthetic Dragon named in a set that doesn't hold it (Pick one, then Pick a finish:
// it has Normal and Foil, no Unspecified Variant); Synthetic Knight by set and number (its one Edition).
const CSV = [
  "Name,Set,Number,Quantity,Finish",
  "Alpha Sprite,Origins Synthetic,P-7,2,Normal",
  "Synthetic Dragon,Origins Synthetic,,1,",
  "Synthetic Knight,Synthetic Set 900,002/100,3,",
].join("\n");
const DRAGON = "Synthetic Dragon · Synthetic Set 900 001/100";

async function signIn(page: Page) {
  await fakeSignIn(page, {
    origin: stack.origin,
    sanitized: true,
    databaseUrl: stack.authDatabaseUrl,
  });
}
const open = async (page: Page, hash = "") => {
  await page.goto("about:blank");
  await page.goto(stack.entry + hash);
};
/** This test's Holdings in the database, as "<Location name>: <quantity>", exact quantities, sorted. */
const held = async (principal = owner) =>
  (
    await stack.query(
      `SELECT l.name || ': ' || h.quantity::text AS line FROM holding h
       JOIN location l ON l.owner_id = h.owner_id AND l.id = h.location_id
       WHERE h.owner_id = $1 ORDER BY 1`,
      [principal]
    )
  ).map((row) => row.line);
const phone = (page: Page) => page.viewportSize()!.width < 640;
const notifications = (page: Page) =>
  page.getByRole("region", { name: "Notifications" });
const heading = (page: Page, name: string) =>
  page.getByRole("heading", { level: 1, name, exact: true });
const saveBar = (page: Page) => page.getByRole("region", { name: "Save" });
/** The start requests the page sent to the import routes. */
function starts(page: Page): string[] {
  const sent: string[] = [];
  page.on("request", (request) => {
    const path = new URL(request.url()).pathname;
    if (
      request.method() === "POST" &&
      path === "/api/riftbound/collection-imports"
    )
      sent.push(path);
  });
  return sent;
}

/** Opens Collection Import from the Collection's Import… button. */
async function openImport(page: Page) {
  await open(page, COLLECTION);
  await page.getByRole("button", { name: "Import…", exact: true }).click();
  await expect(heading(page, "Import your collection")).toBeVisible();
}
async function chooseFile(page: Page, name: string, text: string | Buffer) {
  const chooser = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "Choose file", exact: true }).click();
  await (
    await chooser
  ).setFiles({
    name,
    mimeType: "text/csv",
    buffer: typeof text === "string" ? Buffer.from(text) : text,
  });
}
async function paste(page: Page, text: string) {
  await page.getByRole("tab", { name: "Paste", exact: true }).click();
  await page
    .getByRole("textbox", { name: "Your list", exact: true })
    .fill(text);
}
async function review(page: Page) {
  await page
    .getByRole("button", { name: "Review import", exact: true })
    .click();
  await expect(heading(page, "Review import")).toBeVisible();
}
async function createLocation(page: Page, name: string) {
  await open(page, COLLECTION);
  if (phone(page))
    await page.getByRole("button", { name: "Locations", exact: true }).click();
  await page
    .getByRole("button", { name: "Create location", exact: true })
    .first()
    .click();
  const dialog = page.getByRole("dialog", {
    name: "Create location",
    exact: true,
  });
  await dialog.getByRole("textbox", { name: "Name", exact: true }).fill(name);
  await dialog
    .getByRole("button", { name: "Create location", exact: true })
    .click();
  await expect(dialog).toHaveCount(0);
}

for (const width of [1280, 390]) {
  test.describe(`at ${width}`, () => {
    test.beforeEach(async ({ page }) => {
      await page.setViewportSize({ width, height: 844 });
    });

    test(`a CSV file is reviewed, fixed and added to the chosen Location once, even after a lost answer at ${width}`, async ({
      page,
    }) => {
      await signIn(page);
      await createLocation(page, "Binder");
      await openImport(page);
      await chooseFile(page, "my-cards.csv", CSV);
      await page
        .getByRole("combobox", { name: "Put cards in", exact: true })
        .selectOption({ label: "Binder" });
      await review(page);
      await expect(page.getByText("my-cards.csv · 3 rows")).toBeVisible();

      // Row 2 names a set that doesn't hold its card: the collector picks it, then its finish.
      await page
        .getByRole("button", { name: "Fix row 2", exact: true })
        .click();
      await page
        .getByRole("group", { name: "Fix row 2", exact: true })
        .getByRole("list", { name: "Cards this row could be" })
        .getByRole("button", { name: DRAGON, exact: true })
        .click();
      await expect(page.getByText(`Row 2 is now ${DRAGON}.`)).toBeVisible();
      await page
        .getByRole("button", {
          name: "Finish of row 2: Pick a finish",
          exact: true,
        })
        .click();
      await page.getByRole("menuitemradio", { name: "Foil" }).click();
      await expect(page.getByText("Set Foil on 1 row.")).toBeVisible();
      await page.getByRole("button", { name: "All 3", exact: true }).click();
      await expect(
        page.getByRole("button", { name: "Finish of row 2: Foil", exact: true })
      ).toBeVisible();

      // The first save's answer is lost on its way back: the cards are added, and the page says nothing was confirmed.
      const saves: { idempotency_key: string }[] = [];
      const upstreamBefore = stack.relay.upstream.length;
      let lose = true;
      await page.route(
        "**/api/riftbound/collection-imports/*/save",
        async (route) => {
          saves.push(route.request().postDataJSON());
          if (!lose) return route.continue();
          lose = false;
          await route.fetch();
          await route.abort("connectionreset");
        }
      );
      const add = saveBar(page).getByRole("button", {
        name: "Add 6 cards to Binder",
        exact: true,
      });
      await add.click();
      await expect(
        saveBar(page).getByText("Couldn't add the cards. Try again.")
      ).toBeVisible();
      await expect.poll(held).toEqual(["Binder: 1", "Binder: 2", "Binder: 3"]);

      // Adding again is the same save: the server answers the first result and adds nothing more.
      await add.click();
      await expect(notifications(page)).toContainText(
        "Added 6 cards to Binder."
      );
      await expect(heading(page, "Binder")).toBeVisible();
      await expect(page.getByText("6 copies · 3 editions")).toBeVisible();
      expect(saves).toHaveLength(2);
      expect(saves[1].idempotency_key).toBe(saves[0].idempotency_key);
      expect(await held()).toEqual(["Binder: 1", "Binder: 2", "Binder: 3"]);
      const answered = stack.relay.upstream
        .slice(upstreamBefore)
        .filter((call) => call.path.endsWith("/save"));
      expect(answered.map((call) => call.status)).toEqual([200, 200]);
    });

    test(`a pasted list is added to Unsorted at ${width}`, async ({ page }) => {
      await signIn(page);
      await openImport(page);
      await paste(page, "2 Alpha Sprite\nSynthetic Knight\n");
      await expect(
        page.getByRole("combobox", { name: "Put cards in", exact: true })
      ).toHaveValue(/.+/);
      await review(page);
      await expect(page.getByText("Pasted list · 2 rows")).toBeVisible();
      await expect(
        page.getByText("You pasted: 2 · Alpha Sprite")
      ).toBeVisible();
      await saveBar(page)
        .getByRole("button", { name: "Add 3 cards to Unsorted", exact: true })
        .click();
      await expect(notifications(page)).toContainText(
        "Added 3 cards to Unsorted."
      );
      await expect(heading(page, "Unsorted")).toBeVisible();
      expect(await held()).toEqual(["Unsorted: 1", "Unsorted: 2"]);
    });

    test(`one open import is kept for its collector through a reload, and only for them at ${width}`, async ({
      page,
    }) => {
      const first = owner;
      const second = `riftbound-collector-${randomUUID()}`;
      await signIn(page);
      await openImport(page);
      await paste(page, "2 Alpha Sprite\nSynthetic Knight\n");
      await review(page);

      await page.reload();
      await expect(heading(page, "Import your collection")).toBeVisible();
      await expect(
        page.getByText(
          "You have an import you haven't added yet: 3 cards to add."
        )
      ).toBeVisible();
      await page
        .getByRole("button", { name: "Continue import", exact: true })
        .click();
      await expect(heading(page, "Review import")).toBeVisible();
      await expect(page.getByText("2 rows", { exact: true })).toBeVisible();

      // Another collector has no open import, and starting theirs leaves the first one's alone.
      stack.relay.principal = second;
      await open(page, IMPORT);
      await expect(heading(page, "Import your collection")).toBeVisible();
      await paste(page, "Synthetic Knight\n");
      await expect(
        page.getByRole("button", { name: "Review import", exact: true })
      ).toBeEnabled();
      await expect(
        page.getByRole("heading", { name: "Unfinished import" })
      ).toHaveCount(0);
      await review(page);
      await expect(page.getByText("Pasted list · 1 row")).toBeVisible();

      stack.relay.principal = first;
      await open(page, IMPORT);
      await expect(
        page.getByText(
          "You have an import you haven't added yet: 3 cards to add."
        )
      ).toBeVisible();
      // A new start asks before it replaces the open import.
      await paste(page, "Alpha Sprite\n");
      await page
        .getByRole("button", { name: "Review import", exact: true })
        .click();
      await page
        .getByRole("dialog", { name: "Replace your unfinished import?" })
        .getByRole("button", { name: "Keep unfinished import", exact: true })
        .click();
      expect(await held(first)).toEqual([]);
      expect(await held(second)).toEqual([]);
    });

    test(`a file or list larger than 16 KB is refused before it uploads at ${width}`, async ({
      page,
    }) => {
      await signIn(page);
      await openImport(page);
      const sent = starts(page);
      const rows = Array.from(
        { length: 700 },
        (_, n) => `Synthetic Unit ${(n % 25) + 1},Synthetic Set 900,,1,`
      );
      const large = ["Name,Set,Number,Quantity,Finish", ...rows].join("\n");
      expect(Buffer.byteLength(large)).toBeGreaterThan(16 * 1024);
      await chooseFile(page, "everything.csv", large);
      await page
        .getByRole("button", { name: "Review import", exact: true })
        .click();
      await expect(
        page.getByText(
          "This file is larger than 16 KB, the most PrizeCheck can import at once. Split it into smaller files and import each one."
        )
      ).toBeVisible();

      await paste(page, rows.join("\n"));
      await page
        .getByRole("button", { name: "Review import", exact: true })
        .click();
      await expect(
        page.getByText(
          "This list is larger than 16 KB, the most PrizeCheck can import at once. Split it into shorter lists and import each one."
        )
      ).toBeVisible();
      await expect(heading(page, "Import your collection")).toBeVisible();
      expect(sent).toEqual([]);
    });
  });
}
