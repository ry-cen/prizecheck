// Riftbound Collection Import (M6 item 8 in #683) on the connected entry against a disposable migrated Riftbound
// database: page -> generated client -> /api/riftbound -> the real gateway -> the Riftbound backend -> database. The file
// starts its own stack (web/tests/support/riftbound-stack.ts), so it is not tagged @slow.
//
// Each test signs a new collector in; the two-owner test signs a second one in, in its own browser context. A file past
// 16 KiB, and one of exactly 5 MiB, go through the gateway's Riftbound start route (#787); the skipped rows download as
// an attachment, byte for byte. What this does NOT prove: nginx's 5m location, which this stack doesn't run
// (tests/tooling/test_proxy_config.py checks it).
import { expect as baseExpect, test, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import {
  startRiftboundStack,
  type RiftboundStack,
} from "./support/riftbound-stack";
import { moreAction } from "./support/collection-controls";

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
/** The collector the test's page signed in as. */
let owner: string;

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
const HEADER = "Name,Set,Number,Quantity,Finish";
/** Row `n` (from 0) of a large file: one of the 25 Synthetic Units by set and number, each with one Edition. */
const unit = (n: number) => {
  const number = (n % 25) + 1;
  return `Synthetic Unit ${String(number).padStart(2, "0")},Synthetic Set 900,${String(number + 2).padStart(3, "0")}/100,1,`;
};
const FIVE_MIB = 5 * 1024 * 1024;
/** A file of exactly `size` bytes: the header, then Synthetic Unit rows, then newlines to fill it. */
function sizedFile(size: number): Buffer {
  const head = `${HEADER}\n`;
  const row = `${unit(0)}\n`;
  const text = head + row.repeat(Math.floor((size - head.length) / row.length));
  return Buffer.concat([
    Buffer.from(text),
    Buffer.alloc(size - text.length, "\n"),
  ]);
}

async function signIn(page: Page) {
  owner = await stack.signIn(page);
}
const open = async (page: Page, hash = "") => {
  await page.goto("about:blank");
  await page.goto(stack.entry + hash);
};
/** This test's Holdings in the database, as "<Location name>: <quantity>", exact quantities, sorted. */
const held = async (collector = owner) =>
  (
    await stack.query(
      `SELECT l.name || ': ' || h.quantity::text AS line FROM holding h
       JOIN location l ON l.owner_id = h.owner_id AND l.id = h.location_id
       WHERE h.owner_id = $1 ORDER BY 1`,
      [collector]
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

/** Opens Collection Import from the Collection's More menu. */
async function openImport(page: Page) {
  await open(page, COLLECTION);
  await moreAction(page, "Import…");
  await expect(heading(page, "Import Your Collection")).toBeVisible();
}
async function chooseFile(page: Page, name: string, text: string | Buffer) {
  const chooser = page.waitForEvent("filechooser");
  // "Choose another file" once a file is chosen.
  await page
    .getByRole("button", { name: /^Choose (?:Another )?File$/ })
    .click();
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
    .getByRole("textbox", { name: "Your List", exact: true })
    .fill(text);
}
async function review(page: Page) {
  await page
    .getByRole("button", { name: "Review Import", exact: true })
    .click();
  await expect(heading(page, "Review Import")).toBeVisible();
}
async function createLocation(page: Page, name: string) {
  await open(page, COLLECTION);
  if (phone(page))
    await page.getByRole("button", { name: "Locations", exact: true }).click();
  await page
    .getByRole("button", { name: "Create Location", exact: true })
    .first()
    .click();
  const dialog = page.getByRole("dialog", {
    name: "Create Location",
    exact: true,
  });
  await dialog.getByRole("textbox", { name: "Name", exact: true }).fill(name);
  await dialog
    .getByRole("button", { name: "Create Location", exact: true })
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
        .getByRole("combobox", { name: "Put Cards In", exact: true })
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
          name: "Finish of row 2: Pick a Finish",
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
      const answered: number[] = [];
      let lose = true;
      await page.route(
        "**/api/riftbound/collection-imports/*/save",
        async (route) => {
          saves.push(route.request().postDataJSON());
          const answer = await route.fetch();
          answered.push(answer.status());
          if (!lose) return route.fulfill({ response: answer });
          lose = false;
          await route.abort("connectionreset");
        }
      );
      const add = saveBar(page).getByRole("button", {
        name: "Add 6 Cards to Binder",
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
      expect(answered).toEqual([200, 200]);
    });

    test(`a pasted list is added to Unsorted at ${width}`, async ({ page }) => {
      await signIn(page);
      await openImport(page);
      await paste(page, "2 Alpha Sprite\nSynthetic Knight\n");
      await expect(
        page.getByRole("combobox", { name: "Put Cards In", exact: true })
      ).toHaveValue(/.+/);
      await review(page);
      await expect(page.getByText("Pasted list · 2 rows")).toBeVisible();
      await expect(
        page.getByText("You pasted: 2 · Alpha Sprite")
      ).toBeVisible();
      await saveBar(page)
        .getByRole("button", { name: "Add 3 Cards to Unsorted", exact: true })
        .click();
      await expect(notifications(page)).toContainText(
        "Added 3 cards to Unsorted."
      );
      await expect(heading(page, "Unsorted")).toBeVisible();
      expect(await held()).toEqual(["Unsorted: 1", "Unsorted: 2"]);
    });

    test(`one open import is kept for its collector through a reload, and only for them at ${width}`, async ({
      page,
      browser,
    }) => {
      await signIn(page);
      await openImport(page);
      await paste(page, "2 Alpha Sprite\nSynthetic Knight\n");
      await review(page);

      await page.reload();
      await expect(heading(page, "Import Your Collection")).toBeVisible();
      await expect(
        page.getByText(
          "You have an import you haven't added yet: 3 cards to add."
        )
      ).toBeVisible();
      await page
        .getByRole("button", { name: "Continue Import", exact: true })
        .click();
      await expect(heading(page, "Review Import")).toBeVisible();
      await expect(page.getByText("2 rows", { exact: true })).toBeVisible();

      // Another collector has no open import, and starting theirs leaves the first one's alone.
      const context = await browser.newContext({
        viewport: { width, height: 844 },
      });
      let second: string;
      try {
        const other = await context.newPage();
        second = await stack.signIn(other);
        await open(other, IMPORT);
        await expect(heading(other, "Import Your Collection")).toBeVisible();
        await paste(other, "Synthetic Knight\n");
        await expect(
          other.getByRole("button", { name: "Review Import", exact: true })
        ).toBeEnabled();
        await expect(
          other.getByRole("heading", { name: "Unfinished Import" })
        ).toHaveCount(0);
        await review(other);
        await expect(other.getByText("Pasted list · 1 row")).toBeVisible();
      } finally {
        await context.close();
      }

      await open(page, IMPORT);
      await expect(
        page.getByText(
          "You have an import you haven't added yet: 3 cards to add."
        )
      ).toBeVisible();
      // A new start asks before it replaces the open import.
      await paste(page, "Alpha Sprite\n");
      await page
        .getByRole("button", { name: "Review Import", exact: true })
        .click();
      await page
        .getByRole("dialog", { name: "Replace your unfinished import?" })
        .getByRole("button", { name: "Keep Unfinished Import", exact: true })
        .click();
      expect(await held()).toEqual([]);
      expect(await held(second)).toEqual([]);
    });

    test(`a file larger than 16 KB is reviewed, its skipped row downloads as the file held it, and it is added at ${width}`, async ({
      page,
    }) => {
      await signIn(page);
      await openImport(page);
      const missing = "Nothing Real,Synthetic Set 900,999/100,1,";
      const large = [
        HEADER,
        missing,
        ...Array.from({ length: 700 }, (_, n) => unit(n)),
      ].join("\n");
      expect(Buffer.byteLength(large)).toBeGreaterThan(16 * 1024);
      await chooseFile(page, "everything.csv", large);
      await expect(
        page.getByRole("combobox", { name: "Put Cards In", exact: true })
      ).toHaveValue(/.+/);
      await review(page);
      await expect(page.getByText("everything.csv · 701 rows")).toBeVisible();

      // The one row that names no card is skipped, and downloads in the file's own columns, as an attachment.
      await page
        .getByRole("button", { name: "Skip All 1", exact: true })
        .click();
      await expect(page.getByText("Skipped 1 row.")).toBeVisible();
      const downloading = page.waitForEvent("download");
      await saveBar(page)
        .getByRole("link", { name: "Download Skipped Rows", exact: true })
        .click();
      const download = await downloading;
      expect(download.suggestedFilename()).toBe("skipped-rows.csv");
      // The API's bytes as it sent them, its BOM included, which a text relay would drop.
      expect(readFileSync(await download.path())).toEqual(
        Buffer.from(`﻿${HEADER}\r\n${missing}\r\n`, "utf8")
      );

      await saveBar(page)
        .getByRole("button", { name: "Add 700 Cards to Unsorted", exact: true })
        .click();
      await expect(notifications(page)).toContainText(
        "Added 700 cards to Unsorted."
      );
      expect(await held()).toEqual(Array(25).fill("Unsorted: 28"));
    });

    test(`a 5 MB file reaches the server, and a larger file is refused before it uploads at ${width}`, async ({
      page,
    }) => {
      await signIn(page);
      await openImport(page);
      const sent = starts(page);
      await expect(
        page.getByRole("combobox", { name: "Put Cards In", exact: true })
      ).toHaveValue(/.+/);
      const reviewImport = page.getByRole("button", {
        name: "Review Import",
        exact: true,
      });

      // Exactly 5 MB goes through the gateway to the server, which reads it and finds too many rows.
      await chooseFile(page, "five.csv", sizedFile(FIVE_MIB));
      await reviewImport.click();
      await expect(
        page.getByText(
          "This file has more than 10,000 rows. Split it into two files and import each one."
        )
      ).toBeVisible();
      expect(sent).toHaveLength(1);

      // A byte more is refused on the page, before anything uploads.
      await chooseFile(page, "larger.csv", sizedFile(FIVE_MIB + 1));
      await reviewImport.click();
      await expect(
        page.getByText(
          "This file is larger than 5 MB. Split it into two files and import each one."
        )
      ).toBeVisible();
      await expect(heading(page, "Import Your Collection")).toBeVisible();
      expect(sent).toHaveLength(1);
    });
  });
}
