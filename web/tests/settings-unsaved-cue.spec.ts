import { execFileSync } from "node:child_process";
import { randomInt, randomUUID } from "node:crypto";
import { expect, mergeTests, type Page } from "@playwright/test";
import { Pool } from "pg";
import { test as artTest, artUpstream } from "./support/art-upstream";
import { test as collectorsTest } from "./support/collectors";
import { traderIdOf } from "./support/conversations";
import { heard, since, settle, watch } from "./support/live-announcements";
import {
  api,
  befriend,
  hold,
  nameCollector,
  seedCatalog,
} from "./support/loans";
import { startAsNewOwner } from "./support/owner";
import { signInAsOwner } from "./support/sign-in";
import { forTradeLeaf } from "./support/trades";

const test = mergeTests(artTest, collectorsTest);
test.setTimeout(90_000);

// A Settings change that isn't saved is kept when the collector leaves, and a reload still warns. While Settings is
// hidden, a one-line strip under the shell's header says what is unsaved and offers the way back (m12 F1, m13 s3). It is
// no toast: its words are said once through the shell's own status line, it never takes focus, and Collection's Undo
// toast is untouched.

const NAME_UNSAVED = "Your Display Name change isn't saved.";

const cue = (page: Page) => page.getByTestId("settings-unsaved-cue");
const status = (page: Page) => page.getByTestId("settings-unsaved-status");
const notifications = (page: Page) =>
  page.getByRole("region", { name: "Notifications" });
const tab = (page: Page, name: string) =>
  page
    .getByRole("navigation", { name: "Main views" })
    .getByRole("link", { name, exact: true });
const back = (page: Page) =>
  cue(page).getByRole("button", { name: "Back to Settings", exact: true });
const nameField = (page: Page) =>
  page.getByRole("textbox", { name: "Display Name", exact: true });
/** The data-unsaved-field of the focused control, if any (Settings may be hidden, so no role query finds it). */
const focusedField = (page: Page) =>
  page.evaluate(
    () => document.activeElement?.getAttribute("data-unsaved-field") ?? null
  );
const tail = () =>
  Array.from({ length: 6 }, () => "bcdfghjklmnpqrstvwxz"[randomInt(20)]).join(
    ""
  );

async function newOwner() {
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  try {
    await startAsNewOwner(pool);
  } finally {
    await pool.end();
  }
}

async function openSettings(page: Page) {
  await newOwner();
  await signInAsOwner(page, "/settings");
  const name = nameField(page);
  await expect(name).toBeVisible();
  return { name, original: await name.inputValue() };
}

/** The account menu (desktop) or sheet (phone) to Settings. */
async function accountSettings(page: Page, phone: boolean) {
  if (phone) {
    await page
      .getByRole("banner")
      .getByRole("button", { name: "Account", exact: true })
      .click();
    await page
      .getByRole("dialog", { name: "Account" })
      .getByRole("button", { name: "Settings", exact: true })
      .click();
  } else {
    await page.getByRole("button", { name: "Account", exact: true }).click();
    await page.getByRole("menuitem", { name: "Settings", exact: true }).click();
  }
}

/** Replaces the catalog with one Printing per name, each with artwork; it also clears every Holding. */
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

/** A new owner with three copies of one card in a binder, ready on Collection. */
async function seedCollection(page: Page) {
  promoteCatalog({ "card-1": "Cue Abra" });
  (await artUpstream()).reset();
  await newOwner();
  await signInAsOwner(page, "/collection");
  const created = await api(page, "POST", "/api/location-tree", {
    name: "Cue binder",
    parent_id: null,
    parent_version: null,
    idempotency_key: randomUUID(),
  });
  await hold(page, created.location.id, await editionOf("card-1"), 3);
}

const tiles = (page: Page) =>
  page.getByRole("region", { name: "Cards" }).getByRole("button");

/** Opens the first copy and removes it, through the aside (desktop) or the card sheet (phone). */
async function removeOne(page: Page) {
  await tiles(page).first().click();
  await page.getByRole("button", { name: "Remove…", exact: true }).click();
  await page
    .getByRole("dialog", { name: "Remove 1 copy from your Collection" })
    .getByRole("button", { name: "Remove 1 copy", exact: true })
    .click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
}

for (const phone of [false, true]) {
  test.describe(phone ? "phone" : "desktop", () => {
    const options = {
      viewport: phone
        ? { width: 375, height: 812 }
        : { width: 1280, height: 800 },
      isMobile: phone,
      hasTouch: phone,
    };
    test.use(options);

    test("leaving with an unsaved Display Name shows the strip with its words and says them once", async ({
      page,
    }) => {
      const { name } = await openSettings(page);
      await name.fill("Ash K");
      await expect(cue(page)).toHaveCount(0);
      await expect(status(page)).toHaveText("");
      await tab(page, "Catalog").click();
      await expect(page).toHaveURL(/\/catalog/);
      await expect(cue(page)).toBeVisible();
      await expect(cue(page).getByRole("paragraph")).toHaveText(NAME_UNSAVED);
      await expect(cue(page).getByRole("button")).toHaveCount(1);
      await expect(status(page)).toHaveText(NAME_UNSAVED);
      // Outside the toast host, and nothing took focus.
      await expect(notifications(page)).toBeEmpty();
      await expect(cue(page).locator(":focus")).toHaveCount(0);
      // One line of words, no sideways scroll, and the button is a full tap target.
      const fit = await page.evaluate(() => {
        const strip = document.querySelector(
          '[data-testid="settings-unsaved-cue"]'
        )!;
        const words = strip.querySelector("p")!.getBoundingClientRect();
        const size = parseFloat(
          getComputedStyle(strip.querySelector("p")!).fontSize
        );
        const button = strip.querySelector("button")!.getBoundingClientRect();
        return {
          lines: words.height / size,
          buttonHeight: button.height,
          buttonRight: button.right,
          overflow:
            document.documentElement.scrollWidth -
            document.documentElement.clientWidth,
        };
      });
      // At most two lines of words (a line is about 1.5 × the font size).
      expect(fit.lines).toBeLessThanOrEqual(3.2);
      expect(fit.buttonHeight).toBeGreaterThanOrEqual(phone ? 44 : 28);
      expect(fit.buttonRight).toBeLessThanOrEqual(page.viewportSize()!.width);
      expect(fit.overflow).toBeLessThanOrEqual(0);
    });

    test("it names every unsaved field, in page order", async ({ page }) => {
      const { name } = await openSettings(page);
      await name.fill("Ash K");
      await page
        .getByRole("textbox", { name: "Handle", exact: true })
        .fill("ash_changed");
      await page
        .getByRole("textbox", { name: "Zip code", exact: true })
        .fill("10001");
      await tab(page, "Decks").click();
      await expect(cue(page).getByRole("paragraph")).toHaveText(
        "Your Display Name, Handle and Zip code changes aren't saved."
      );
    });

    test("sticky under the desktop header, in the flow under the phone header", async ({
      page,
    }) => {
      const { name } = await openSettings(page);
      await name.fill("Ash K");
      await tab(page, "Catalog").click();
      await expect(cue(page)).toBeVisible();
      // Make the page tall enough to scroll, whatever the Catalog shows.
      await page.evaluate(() => {
        (
          document.querySelector("div[data-app-shell]") as HTMLElement
        ).style.minHeight = "3000px";
        window.scrollTo(0, 600);
      });
      const top = await cue(page).evaluate(
        (element) => element.getBoundingClientRect().top
      );
      // What pages' own sticky elements clear (--layout-sticky-top): the header and the strip on desktop, nothing on a phone.
      const clearance = await page.evaluate(() => {
        const shell = document.querySelector<HTMLElement>(
          "div[data-app-shell]"
        )!;
        const probe = document.createElement("div");
        probe.style.cssText =
          "position:absolute;visibility:hidden;height:0;top:var(--layout-sticky-top)";
        shell.append(probe);
        const value = parseFloat(getComputedStyle(probe).top);
        probe.remove();
        return value;
      });
      const stripHeight = await cue(page).evaluate((el) => el.offsetHeight);
      expect(clearance).toBe(phone ? 0 : 64 + stripHeight);
      if (phone) {
        expect(top).toBeLessThan(0);
        await page.evaluate(() => window.scrollTo(0, 0));
        await expect(cue(page)).toBeInViewport();
        const header = await page
          .getByRole("banner")
          .evaluate((element) => element.getBoundingClientRect().bottom);
        const strip = await cue(page).evaluate(
          (element) => element.getBoundingClientRect().top
        );
        expect(strip).toBeGreaterThanOrEqual(header - 1);
      } else {
        // Stuck right under the 64 px header, with the page scrolled well past it.
        expect(top).toBe(64);
        await expect(cue(page)).toBeInViewport();
      }
    });

    test("Back to Settings clears the strip and puts focus on the field, with the draft intact", async ({
      page,
    }) => {
      const { name } = await openSettings(page);
      await name.fill("Ash K");
      await tab(page, "Catalog").click();
      await expect(cue(page)).toBeVisible();
      await back(page).click();
      await expect(page).toHaveURL(/\/settings$/);
      await expect(cue(page)).toHaveCount(0);
      await expect(status(page)).toHaveText("");
      await expect(name).toBeFocused();
      await expect(name).toBeInViewport();
      await expect(name).toHaveValue("Ash K");
    });

    test("focus goes to the first field still unsaved", async ({ page }) => {
      await openSettings(page);
      const zip = page.getByRole("textbox", { name: "Zip code", exact: true });
      await zip.fill("10001");
      await tab(page, "Catalog").click();
      await expect(cue(page).getByRole("paragraph")).toHaveText(
        "Your Zip code change isn't saved."
      );
      await back(page).click();
      await expect(zip).toBeFocused();
      await expect(zip).toBeInViewport();
    });

    test("saving leaves nothing to say", async ({ page }) => {
      const { name } = await openSettings(page);
      const native: string[] = [];
      page.on("dialog", (d) => {
        native.push(d.type());
        void d.dismiss();
      });
      await name.fill(`Ash ${tail()}`);
      await page
        .getByRole("button", { name: "Save name", exact: true })
        .click();
      await expect(
        page.getByRole("status").filter({ hasText: "Display Name saved." })
      ).toBeVisible();
      await tab(page, "Catalog").click();
      await expect(page).toHaveURL(/\/catalog/);
      await expect(cue(page)).toHaveCount(0);
      await expect(status(page)).toHaveText("");
      expect(native).toEqual([]);
    });

    test("restoring the saved value leaves nothing to say", async ({
      page,
    }) => {
      const { name, original } = await openSettings(page);
      const native: string[] = [];
      page.on("dialog", (d) => {
        native.push(d.type());
        void d.dismiss();
      });
      await name.fill("Ash K");
      await name.fill(original);
      await tab(page, "Catalog").click();
      await expect(page).toHaveURL(/\/catalog/);
      await expect(cue(page)).toHaveCount(0);
      await expect(status(page)).toHaveText("");
      expect(native).toEqual([]);
    });

    test("a clean Settings page leaves without a strip, a status or a prompt", async ({
      page,
    }) => {
      await openSettings(page);
      const native: string[] = [];
      page.on("dialog", (d) => {
        native.push(d.type());
        void d.dismiss();
      });
      await tab(page, "Collection").click();
      await expect(page).toHaveURL(/\/collection$/);
      await expect(cue(page)).toHaveCount(0);
      await expect(status(page)).toHaveText("");
      await page.reload();
      await expect(page).toHaveURL(/\/collection$/);
      expect(native).toEqual([]);
    });

    test("a reload while hidden and unsaved still warns, with the strip on screen to say why", async ({
      page,
    }) => {
      const { name } = await openSettings(page);
      await name.fill("Ash K");
      await tab(page, "Collection").click();
      await expect(cue(page)).toBeVisible();
      const warning = page.waitForEvent("dialog");
      void page.reload().catch(() => {});
      const prompt = await warning;
      expect(prompt.type()).toBe("beforeunload");
      await prompt.dismiss();
      await expect(cue(page).getByRole("paragraph")).toHaveText(NAME_UNSAVED);
      await back(page).click();
      await expect(name).toHaveValue("Ash K");
    });

    test("browser Back clears the strip and Forward brings it again", async ({
      page,
    }) => {
      const { name } = await openSettings(page);
      await name.fill("Ash K");
      await tab(page, "Collection").click();
      await expect(cue(page)).toBeVisible();
      await page.goBack();
      await expect(page).toHaveURL(/\/settings$/);
      await expect(cue(page)).toHaveCount(0);
      await expect(status(page)).toHaveText("");
      await expect(name).toHaveValue("Ash K");
      await page.goForward();
      await expect(page).toHaveURL(/\/collection$/);
      await expect(cue(page).getByRole("paragraph")).toHaveText(NAME_UNSAVED);
    });

    test("a save that finishes while away clears the strip and its status", async ({
      page,
    }) => {
      const { name } = await openSettings(page);
      let release!: () => void;
      const released = new Promise<void>((resolve) => {
        release = resolve;
      });
      let captured!: () => void;
      const held = new Promise<void>((resolve) => {
        captured = resolve;
      });
      const pattern = "**/api/profile/display-name";
      await page.route(pattern, async (route) => {
        if (route.request().method() !== "PUT") {
          await route.continue();
          return;
        }
        const response = await route.fetch();
        expect(response.ok()).toBe(true);
        captured();
        await released;
        await route.fulfill({ response });
      });
      try {
        await name.fill(`Ash ${tail()}`);
        await page
          .getByRole("button", { name: "Save name", exact: true })
          .click();
        await held;
        await tab(page, "Collection").click();
        await expect(page).toHaveURL(/\/collection$/);
        // A save still on its way counts as unsaved.
        await expect(cue(page)).toBeVisible();
        release();
        await expect(cue(page)).toHaveCount(0);
        await expect(status(page)).toHaveText("");
      } finally {
        release();
        await page.unroute(pattern);
      }
    });

    test("a refused return keeps the strip, and a later trip through the account menu doesn't jump to a field", async ({
      page,
      collectors,
    }) => {
      const ids = seedCatalog();
      const other = await collectors.signIn({ contextOptions: options });
      await nameCollector(other.page, "Misty W");
      await hold(
        other.page,
        await forTradeLeaf(other.page, "Misty Binder"),
        ids["PAL 185"],
        3
      );
      await newOwner();
      await signInAsOwner(page, "/collection");
      await nameCollector(page, "Ash K");
      await hold(
        page,
        await forTradeLeaf(page, "Ash Binder"),
        ids["SVI 166"],
        3
      );
      await befriend(other.page, page);
      const builder = `/trades/new/${await traderIdOf(other.page)}`;

      await page.goto(new URL("/settings", page.url()).href);
      const name = nameField(page);
      await expect(name).toHaveValue("Ash K");
      await name.fill("Ash Z");
      // Into the proposal builder without a reload, as a link in the app would go.
      await page.evaluate((address) => {
        window.history.pushState(null, "", address);
        window.dispatchEvent(new PopStateEvent("popstate"));
      }, builder);
      await expect(
        page.getByRole("heading", { name: "Trade Proposal to Misty W" })
      ).toBeVisible();
      if (phone)
        await page
          .getByRole("tablist", { name: "Proposal builder" })
          .getByRole("tab", { name: /^Proposal/ })
          .click();
      await page
        .getByRole("textbox", { name: "Message (optional)" })
        .fill("A draft that should survive");
      await expect(cue(page)).toBeVisible();
      await expect(status(page)).toHaveText(NAME_UNSAVED);

      // The builder's own leave guard asks, and the collector stays.
      const discard = page.getByRole("dialog", {
        name: "Discard this proposal to Misty W?",
      });
      await back(page).click();
      await expect(discard).toBeVisible();
      await discard.getByRole("button", { name: "Keep editing" }).click();
      await expect(discard).toHaveCount(0);
      await expect(page).toHaveURL(new RegExp(`${builder}$`));
      await expect(cue(page).getByRole("paragraph")).toHaveText(NAME_UNSAVED);
      await expect(status(page)).toHaveText(NAME_UNSAVED);
      expect(await focusedField(page)).toBeNull();

      // Settings by another path: the guard asks again, and the field is not focused on arrival.
      await accountSettings(page, phone);
      await expect(discard).toBeVisible();
      await discard
        .getByRole("button", { name: "Discard", exact: true })
        .click();
      await expect(page).toHaveURL(/\/settings$/);
      await expect(cue(page)).toHaveCount(0);
      await expect(status(page)).toHaveText("");
      await expect(name).toHaveValue("Ash Z");
      await expect(name).not.toBeFocused();
    });

    test("Collection's Undo toast is unchanged by the strip, and its Undo works", async ({
      page,
    }) => {
      await seedCollection(page);
      await page.goto(new URL("/settings", page.url()).href);
      const name = nameField(page);
      await expect(name).toBeVisible();
      await name.fill(`Ash ${tail()}`);
      await tab(page, "Collection").click();
      await expect(tiles(page)).toHaveCount(3);
      await expect(cue(page)).toBeVisible();
      await watch(page);
      const mark = (await heard(page)).length;
      await removeOne(page);
      await expect(notifications(page)).toContainText("Removed 1 copy");
      await expect(tiles(page)).toHaveCount(2);
      // The toast says what it always did, with its Undo, and none of the strip's words.
      await expect(notifications(page)).not.toContainText("isn't saved");
      await expect(
        notifications(page).getByRole("button", { name: "Undo", exact: true })
      ).toBeVisible();
      await settle(page);
      const said = await since(page, mark);
      expect(said.filter((text) => /Removed 1 copy/.test(text))).toHaveLength(
        1
      );
      expect(said.filter((text) => /isn't saved/.test(text))).toEqual([]);
      // The strip stays up and says nothing more; focus isn't in it.
      await expect(cue(page)).toBeVisible();
      await expect(status(page)).toHaveText(NAME_UNSAVED);
      await expect(cue(page).locator(":focus")).toHaveCount(0);
      await expect(page.locator("#ws-heading")).toBeFocused();
      await notifications(page)
        .getByRole("button", { name: "Undo", exact: true })
        .click();
      await expect(notifications(page)).toContainText("Undo restored 1 copy");
      await expect(tiles(page)).toHaveCount(3);
      await expect(cue(page)).toBeVisible();
    });

    test("an Undo lookup still pending when the strip appears resolves and is announced normally", async ({
      page,
    }) => {
      await seedCollection(page);
      await expect(tiles(page)).toHaveCount(3);
      await removeOne(page);
      await expect(notifications(page)).toContainText("Removed 1 copy");
      // A fresh page: Collection is not on screen, so its Undo lookup runs only once it is shown.
      await page.goto(new URL("/settings", page.url()).href);
      const name = nameField(page);
      await expect(name).toBeVisible();
      await name.fill(`Ash ${tail()}`);
      let arrived!: () => void;
      const reached = new Promise<void>((resolve) => (arrived = resolve));
      let release!: () => void;
      const gate = new Promise<void>((resolve) => (release = resolve));
      await page.route("**/api/moves/undo", async (route) => {
        if (route.request().method() !== "GET") return route.fallback();
        arrived();
        await gate;
        return route.continue();
      });
      try {
        await watch(page);
        await tab(page, "Collection").click();
        await reached;
        await expect(cue(page).getByRole("paragraph")).toHaveText(NAME_UNSAVED);
        await expect(status(page)).toHaveText(NAME_UNSAVED);
        await expect(notifications(page)).toBeEmpty();
        const mark = (await heard(page)).length;
        release();
        const undo = notifications(page).getByRole("button", {
          name: "Undo",
          exact: true,
        });
        await expect(undo).toBeVisible();
        await expect(notifications(page)).toContainText("You can still undo");
        await settle(page);
        const said = await since(page, mark);
        expect(
          said.filter((text) => /You can still undo/.test(text))
        ).toHaveLength(1);
        expect(said.filter((text) => /isn't saved/.test(text))).toEqual([]);
        await expect(cue(page)).toBeVisible();
        await expect(status(page)).toHaveText(NAME_UNSAVED);
        await undo.click();
        await expect(notifications(page)).toContainText("Undo restored 1 copy");
        await expect(cue(page)).toBeVisible();
      } finally {
        release();
        await page.unroute("**/api/moves/undo");
      }
    });
  });
}
