import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import type { Page } from "@playwright/test";
import { expect, mergeTests } from "@playwright/test";
import { test as artTest, artUpstream } from "./support/art-upstream";
import {
  test as collectorsTest,
  type OtherCollector,
  type OtherCollectorOptions,
} from "./support/collectors";
import { listCards } from "./support/deck-list";
import { headerAction } from "./support/deck-builder";
import {
  befriend,
  createDeck,
  hold,
  nameCollector,
  seedCatalog,
  setLine,
  unsorted,
} from "./support/loans";
import { startAsNewOwner } from "./support/owner";
import { signInAsOwner } from "./support/sign-in";

// A dialog that isn't a page of its own owns one browser history entry while it is open (hill-climb m13 P1a, audit
// A-01, A-02, A-08): Back closes it and stays on the page, Escape, ✕, Cancel and a finished action take the entry away
// again so the next Back leaves the page, and Forward never reopens it. Checked at 1280×800 and 375×812.

const test = mergeTests(artTest, collectorsTest);
const ORIGIN = process.env.TEST_ORIGIN || "http://localhost:5173";

const here = (page: Page) => page.url().replace(ORIGIN, "");
const dialogs = (page: Page) => page.locator("dialog[open]");
// Escape, ✕ or Cancel closes a dialog at once, and its history entry comes down a moment later. A Back before that
// lands is the same gesture as the close and crosses one entry (the interrupted-traversal test below), so a test that
// means a later Back waits for the entry first.
const entryGone = (page: Page) =>
  expect
    .poll(() =>
      page.evaluate(() => history.state?.prizecheckLayers?.length ?? 0)
    )
    .toBe(0);
const activeName = (page: Page) =>
  page.evaluate(() => {
    const active = document.activeElement as HTMLElement | null;
    if (!active || active === document.body) return "body";
    return `${active.tagName}:${(active.getAttribute("aria-label") || active.textContent || "").trim().slice(0, 40)}`;
  });

async function ownerPage(page: Page) {
  (await artUpstream()).reset();
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  try {
    await pool.query("DELETE FROM auth_send_event");
    await startAsNewOwner(pool);
  } finally {
    await pool.end();
  }
}

type TreeNode = { id: string; name: string; version: number };

function promoteCatalog(names: Record<string, string>) {
  execFileSync(
    ".venv/bin/python",
    [
      "-c",
      `import json, sys
import test_catalog_search as search
class Imaged(search.SearchSource):
    def fetch(self, source_id):
        record = super().fetch(source_id)
        record["image"] = "https://assets.tcgdex.net/en/fixture/" + source_id
        return record
search.SearchSource = Imaged
search.promote(json.loads(sys.argv[1]))`,
      JSON.stringify(names),
    ],
    { env: { ...process.env, PYTHONPATH: "api:api/tests" } }
  );
}

async function editionOf(sourceId: string): Promise<string> {
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  try {
    const { rows } = await pool.query(
      `SELECT e.id FROM catalog_edition e JOIN catalog_printing p ON p.id=e.printing_id
       WHERE p.source_id=$1 AND e.descriptor->>'finish'='normal'`,
      [sourceId]
    );
    return rows[0].id;
  } finally {
    await pool.end();
  }
}

async function createLocation(page: Page, name: string): Promise<string> {
  const response = await page.request.post(`${ORIGIN}/api/location-tree`, {
    headers: { origin: ORIGIN },
    data: {
      name,
      parent_id: null,
      parent_version: null,
      idempotency_key: randomUUID(),
    },
  });
  expect(response.status()).toBe(201);
  return ((await response.json()) as { location: TreeNode }).location.id;
}

for (const viewport of [
  { width: 1280, height: 800 },
  { width: 375, height: 812 },
]) {
  const phone = viewport.width < 600;
  test.describe(`${viewport.width}×${viewport.height}`, () => {
    test.use({ viewport, hasTouch: phone });

    test("Deck Export: Back closes it on the Deck with focus on Export, Escape leaves no dead Back, Forward does not reopen it", async ({
      page,
    }) => {
      await ownerPage(page);
      await signInAsOwner(page, "/decks");
      const id = await createDeck(page, "Dialog Deck");
      await page.goto(`${ORIGIN}/decks`);
      await page
        .getByRole("link", { name: /Dialog Deck/ })
        .first()
        .click();
      await expect(page).toHaveURL(`${ORIGIN}/decks/${id}`);
      // A phone's Export is in the ⋯ menu, so focus goes back to ⋯ there.
      const exportButton = phone
        ? page.getByRole("button", { name: "More Deck actions" })
        : page.getByRole("button", { name: "Export", exact: true });
      await headerAction(page, "Export");
      await expect(dialogs(page)).toHaveCount(1);
      await expect(page).toHaveURL(`${ORIGIN}/decks/${id}`);

      await page.goBack();
      await expect(dialogs(page)).toHaveCount(0);
      await expect(page).toHaveURL(`${ORIGIN}/decks/${id}`);
      await expect(exportButton).toBeFocused();
      await page.goForward();
      await expect(page).toHaveURL(`${ORIGIN}/decks/${id}`);
      await expect(dialogs(page)).toHaveCount(0);

      await headerAction(page, "Export");
      await expect(dialogs(page)).toHaveCount(1);
      await page.keyboard.press("Escape");
      await expect(dialogs(page)).toHaveCount(0);
      await expect(exportButton).toBeFocused();
      await entryGone(page);
      await page.goBack();
      await expect(page).toHaveURL(`${ORIGIN}/decks`);

      await page.goForward();
      await headerAction(page, "Export");
      await page.getByRole("button", { name: "Close export" }).click();
      await expect(dialogs(page)).toHaveCount(0);
      await entryGone(page);
      await page.goBack();
      await expect(page).toHaveURL(`${ORIGIN}/decks`);
    });

    test("a close and the collector's own Back in the same moment cross one entry, not two (interrupted traversal)", async ({
      page,
    }) => {
      await ownerPage(page);
      await signInAsOwner(page, "/decks");
      const id = await createDeck(page, "Interrupt Deck");
      await page.goto(`${ORIGIN}/decks`);
      await page
        .getByRole("link", { name: /Interrupt Deck/ })
        .first()
        .click();
      await expect(page).toHaveURL(`${ORIGIN}/decks/${id}`);
      await headerAction(page, "Export");
      await expect(dialogs(page)).toHaveCount(1);
      // ✕ asks the router to pop its entry; the collector's Back lands first, from the same task.
      await page.evaluate(() => {
        document
          .querySelector<HTMLButtonElement>(
            'dialog[open] button[aria-label="Close export"]'
          )!
          .click();
        history.back();
      });
      await expect(dialogs(page)).toHaveCount(0);
      // flake-exempt wait-for-timeout (quiet): a second traversal, if the bug returns, would come after the landing
      await page.waitForTimeout(500);
      await expect(page).toHaveURL(`${ORIGIN}/decks/${id}`);
      await page.goBack();
      await expect(page).toHaveURL(`${ORIGIN}/decks`);
    });

    test("B1 a close whose own traversal lands somewhere else is cancelled, not repeated (mismatched in-flight traversal)", async ({
      page,
    }) => {
      // Uncaught exceptions only: blocked card art logs "Failed to load resource" on its own.
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      // The router's next Back or go lands one entry further than it asked for, once.
      await page.addInitScript(() => {
        const w = window as unknown as { __mismatch: boolean };
        w.__mismatch = false;
        const back = history.back.bind(history);
        const go = history.go.bind(history);
        history.back = () => {
          if (!w.__mismatch) return back();
          w.__mismatch = false;
          go(-2);
        };
        history.go = (delta?: number) => {
          if (!w.__mismatch) return go(delta);
          w.__mismatch = false;
          go((delta ?? 0) - 1);
        };
      });
      await ownerPage(page);
      await signInAsOwner(page, "/decks");
      const id = await createDeck(page, "Mismatch Deck");
      await page.goto(`${ORIGIN}/decks`);
      await page
        .getByRole("link", { name: /Mismatch Deck/ })
        .first()
        .click();
      await expect(page).toHaveURL(`${ORIGIN}/decks/${id}`);
      await headerAction(page, "Export");
      await expect(dialogs(page)).toHaveCount(1);
      await page.evaluate(() => {
        (window as unknown as { __mismatch: boolean }).__mismatch = true;
      });
      await page.keyboard.press("Escape");
      await expect(page).toHaveURL(`${ORIGIN}/decks`);
      await expect(dialogs(page)).toHaveCount(0);
      expect(errors).toEqual([]);
      await page.goForward();
      await expect(page).toHaveURL(`${ORIGIN}/decks/${id}`);
      await expect(dialogs(page)).toHaveCount(0);
      await page.goBack();
      await expect(page).toHaveURL(`${ORIGIN}/decks`);
    });

    test("B5 Back pressed in the same task as Escape on a dialog: no dead step, no error", async ({
      page,
    }) => {
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      await ownerPage(page);
      await signInAsOwner(page, "/decks");
      const id = await createDeck(page, "Race Deck");
      await page.goto(`${ORIGIN}/decks`);
      await page
        .getByRole("link", { name: /Race Deck/ })
        .first()
        .click();
      await expect(page).toHaveURL(`${ORIGIN}/decks/${id}`);
      await headerAction(page, "Export");
      await expect(dialogs(page)).toHaveCount(1);
      await page.evaluate(() => {
        document.querySelector("dialog[open]")!.dispatchEvent(
          new KeyboardEvent("keydown", {
            key: "Escape",
            bubbles: true,
            cancelable: true,
          })
        );
        history.back();
      });
      await expect(dialogs(page)).toHaveCount(0);
      // Whichever entry the browser resolved, the history is clean from there.
      await entryGone(page);
      expect(errors).toEqual([]);
      if (page.url() === `${ORIGIN}/decks/${id}`) {
        await page.goBack();
        await expect(page).toHaveURL(`${ORIGIN}/decks`);
        await page.goForward();
        await expect(page).toHaveURL(`${ORIGIN}/decks/${id}`);
        await expect(dialogs(page)).toHaveCount(0);
        await page.goBack();
      }
      await expect(page).toHaveURL(`${ORIGIN}/decks`);
      await page.goBack();
      await expect(page).not.toHaveURL(`${ORIGIN}/decks`);
    });

    test("a guarded page: Back with a layer open asks nothing, and Keep editing then Discard replay lands once", async ({
      page,
    }) => {
      execFileSync(
        ".venv/bin/python",
        [
          "-c",
          "from deck_import_fixtures import seed_import_owned_catalog\nseed_import_owned_catalog()",
        ],
        { env: { ...process.env, PYTHONPATH: "api:api/tests" } }
      );
      await ownerPage(page);
      await signInAsOwner(page, "/decks");
      const id = await createDeck(page, "Guard Deck");
      await page.goto(`${ORIGIN}/decks/${id}`);
      await headerAction(page, "Import");
      await expect(page).toHaveURL(`${ORIGIN}/decks/${id}/replace`);
      const text = page.getByLabel("Decklist");
      await text.fill("4 Bulbasaur MEG1\n4 Ivysaur MEG2\n");
      const asking = page.getByRole("dialog", {
        name: "Discard this pasted list?",
      });
      await page.goBack();
      await expect(asking).toBeVisible();
      await asking.getByRole("button", { name: "Keep Editing" }).click();
      await expect(page).toHaveURL(`${ORIGIN}/decks/${id}/replace`);
      await expect(text).toHaveValue("4 Bulbasaur MEG1\n4 Ivysaur MEG2\n");
      await page.goBack();
      await expect(asking).toBeVisible();
      await asking.getByRole("button", { name: "Discard" }).click();
      await expect(page).toHaveURL(`${ORIGIN}/decks/${id}`);
      await expect(asking).toHaveCount(0);
    });

    test("Move: on the desktop Back closes it and the URL keeps /collection; on the phone, over the copy sheet, it takes no entry (R5)", async ({
      page,
    }) => {
      promoteCatalog({ "card-1": "Dialog Abra" });
      await ownerPage(page);
      await signInAsOwner(page, "/collection");
      const source = await createLocation(page, "Source binder");
      await createLocation(page, "Destination binder");
      await hold(page, source, await editionOf("card-1"), 3);
      await page.goto(`${ORIGIN}/catalog`);
      await page
        .getByRole("navigation", { name: "Main views" })
        .getByRole("link", { name: "Collection" })
        .first()
        .click();
      const tiles = page
        .getByRole("region", { name: "Cards" })
        .getByRole("button");
      await expect(tiles).toHaveCount(3);
      await tiles.first().click();
      const move = page.getByRole("dialog", { name: "Move 1 Copy" });
      if (phone) {
        const sheet = page.getByRole("dialog", {
          name: "Dialog Abra",
          exact: true,
        });
        const length = await page.evaluate(() => history.length);
        await sheet.getByRole("button", { name: "Move…", exact: true }).click();
        await expect(move).toBeVisible();
        expect(await page.evaluate(() => history.length)).toBe(length);
        return;
      }
      await page
        .getByRole("button", { name: /^Move…?$/ })
        .last()
        .click();
      await expect(move).toBeVisible();
      await page.goBack();
      await expect(move).toHaveCount(0);
      await expect(page).toHaveURL(/\/collection/);
    });

    test("Delete Deck and Inbox: Back closes the dialog and stays, focus returns to the opener, one more Back leaves, Forward does not reopen it", async ({
      page,
    }) => {
      await ownerPage(page);
      await signInAsOwner(page, "/decks");
      const id = await createDeck(page, "Narrow Deck");
      await page.goto(`${ORIGIN}/decks`);
      await page
        .getByRole("link", { name: /Narrow Deck/ })
        .first()
        .click();
      await expect(page).toHaveURL(`${ORIGIN}/decks/${id}`);
      const more = page.getByRole("button", { name: "More Deck actions" });
      const cases = [
        {
          // Delete Deck… is in the ⋯ menu; its dialog gives focus back to the ⋯ trigger.
          opener: more,
          open: async () => {
            await more.click();
            await page.getByRole("menuitem", { name: "Delete Deck…" }).click();
          },
          dialog: page.getByRole("dialog", { name: "Delete Deck" }),
        },
        {
          opener: page.getByRole("button", { name: "Inbox", exact: true }),
          open: () =>
            page.getByRole("button", { name: "Inbox", exact: true }).click(),
          dialog: page.getByRole("dialog", { name: "Inbox", exact: true }),
        },
      ];
      for (const { opener, open, dialog } of cases) {
        await open();
        await expect(dialog).toBeVisible();
        await page.goBack();
        await expect(dialog).toHaveCount(0);
        await expect(page).toHaveURL(`${ORIGIN}/decks/${id}`);
        await expect(opener).toBeFocused();
        await page.goForward();
        await expect(page).toHaveURL(`${ORIGIN}/decks/${id}`);
        await expect(dialog).toHaveCount(0);
      }
      await page.goBack();
      await expect(page).toHaveURL(`${ORIGIN}/decks`);
    });

    test("Want List Add a card: Back closes it and the page keeps its place", async ({
      page,
    }) => {
      await ownerPage(page);
      await signInAsOwner(page, "/decks/want-list");
      const add = page.getByRole("button", { name: "Add a Card", exact: true });
      await add.scrollIntoViewIfNeeded();
      const before = await page.evaluate(() => window.scrollY);
      await add.click();
      const dialog = page.getByRole("dialog", { name: "Add a Card" });
      await expect(dialog).toBeVisible();
      await page.goBack();
      await expect(dialog).toHaveCount(0);
      await expect(page).toHaveURL(`${ORIGIN}/decks/want-list`);
      expect(
        Math.abs((await page.evaluate(() => window.scrollY)) - before)
      ).toBeLessThanOrEqual(2);
    });

    test("a Want List Borrow Request review closes on Back and the Decks view stays Want List", async ({
      page,
      collectors,
    }) => {
      const ids = seedCatalog();
      const misty: OtherCollector = await collectors.signIn({
        next: "/decks",
      } satisfies OtherCollectorOptions);
      await nameCollector(misty.page, "Misty W");
      await hold(misty.page, await unsorted(misty.page), ids["PAL 185"], 3);
      await page.route(/^https:\/\/assets\.tcgdex\.net\//, (route) =>
        route.abort()
      );
      await signInAsOwner(page, "/decks");
      await nameCollector(page, "Ash K");
      await befriend(page, misty.page);
      const name = `Charizard ex ${randomUUID().slice(0, 6)}`;
      const deck = await createDeck(page, name);
      await setLine(page, deck, ids["PAL 185"], 3);
      await page.goto(`${ORIGIN}/decks/want-list`);
      await page
        .getByRole("list", { name: `What ${name} needs` })
        .getByRole("button", { name: /^Borrow from Misty W/ })
        .click();
      await page
        .getByRole("region", { name: "Borrow Request drafts" })
        .getByRole("button", { name: "Review Borrow Request to Misty W" })
        .click();
      const review = page.getByRole("dialog", {
        name: "Borrow Request to Misty W",
      });
      await expect(review).toBeVisible();
      await page.goBack();
      await expect(review).toHaveCount(0);
      await expect(page).toHaveURL(`${ORIGIN}/decks/want-list`);
      await expect(
        page.getByRole("heading", { level: 1 }).first()
      ).toBeVisible();
      await page.goForward();
      await expect(review).toHaveCount(0);
      expect(here(page)).toBe("/decks/want-list");
    });

    test("an Escape on a deep-linked Deck copy sheet leaves focus on the page heading, never the body (A-08)", async ({
      page,
    }) => {
      execFileSync(
        ".venv/bin/python",
        ["-c", "from test_catalog_browse import seed_popup\nseed_popup()"],
        { env: { ...process.env, PYTHONPATH: "api:api/tests" } }
      );
      await ownerPage(page);
      await signInAsOwner(page, "/decks");
      const id = await createDeck(page, "Sheet Deck");
      const pool = new Pool({ connectionString: process.env.DATABASE_URL });
      let edition: string;
      try {
        const { rows } = await pool.query(
          `SELECT e.id FROM catalog_edition e JOIN catalog_printing p ON p.id=e.printing_id WHERE p.source_id='me01-001' AND e.descriptor->>'finish'='normal'`
        );
        edition = rows[0].id;
        const owner = (
          await pool.query("SELECT owner_id FROM location WHERE id=$1", [id])
        ).rows[0].owner_id;
        await listCards(pool, owner, id, { [edition]: 2 });
      } finally {
        await pool.end();
      }
      await page.goto(`${ORIGIN}/decks/${id}?edition=${edition}&copy=1`);
      const sheet = page.getByRole("dialog", {
        name: "Bulbasaur",
        exact: true,
      });
      await expect(sheet).toBeVisible();
      const y = await page.evaluate(() => window.scrollY);
      await page.keyboard.press("Escape");
      await expect(sheet).toHaveCount(0);
      await expect.poll(() => activeName(page)).toMatch(/^H1:/);
      expect(await page.evaluate(() => window.scrollY)).toBe(y);
    });
  });
}
