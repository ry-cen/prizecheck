// Ticket #226: Collection Import (spec "Collection import from other trackers"). An empty Collection's Import from
// another tracker, or Import… in Collection's More menu, opens the upload: choose a file and where its cards go (Put
// cards in, Unsorted by default), then Review import. The review is one list with Needs you and All, opening on Needs
// you when a row doesn't match; nothing can be added while a row needs the collector. Add N cards to <Location> adds
// every copy in one step and lands on that Location with a toast and no Undo. Checked at 1280×800 and 375×812 (no
// horizontal scroll, 44 px controls). Ticket #227: How do I export from my tracker? holds each tracker's steps, the
// only place the UI names a tracker; a file PrizeCheck can't read opens it, and a Collectr export is read without the
// collector saying where it came from. The gateway follow-up to #226: a Windows-1252 file over 16 KiB arrives intact
// through the gateway, a 5 MB file reaches the API, and a larger one is refused before it uploads. The other files are
// small UTF-8 reconstructions of tracker exports (zips are covered by the API tests, which post straight to the API);
// the catalog is api/tests/test_collection_import.py seed_import_catalog.
import { test, expect, type Page } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { startAsNewOwner } from "./support/owner";
import { expectPageChecks } from "./support/page-check";
import { signInAsOwner } from "./support/sign-in";
import { expectTouchTarget } from "./support/touch-target";
import { moreAction } from "./support/collection-controls";

const ORIGIN = process.env.TEST_ORIGIN || "http://localhost:5173";
const HEADER_12 =
  "Quantity,Name,Simple Name,Set,Card Number,Set Code,Printing,Condition,Language,Rarity,Product ID,SKU";
const HEADER_14 = `${HEADER_12},Price,Price Each`;
/** Wartortle matches; Flying Pikachu's set isn't in the catalog, so that row needs the collector. */
const MIXED = [
  HEADER_12,
  "2,Wartortle,Wartortle,Base Set,042/102,BS,Normal,Near Mint,English,Uncommon,900002,800002",
  "1,Flying Pikachu,Flying Pikachu,Rising Rivals,113/111,RR,Holofoil,Near Mint,English,Secret Rare,900008,800010",
  "",
].join("\n");
/** Four rows that all match, with CRLF line endings: 9 cards. */
const CLEAN = [
  HEADER_14,
  "5,Water Energy,Water Energy,Base Set,102/102,BS,Normal,Near Mint,English,Common,900001,800001,$1.50,$0.30",
  "1,Starmie,Starmie,Base Set,064/102,BS,Normal,Moderately Played,English,Common,900003,800003,$0.25,$0.25",
  "2,Starmie,Starmie,Base Set,064/102,BS,Normal,Near Mint,English,Common,900003,800004,$1.00,$0.50",
  "1,Wigglytuff (32),Wigglytuff,Jungle,32/64,JU,Unlimited,Heavily Played,English,Rare,900004,800006,$2.00,$2.00",
  "",
].join("\r\n");
/** Collectr's 16-column export, read without naming it: Starmie matches, and a graded Wigglytuff in another
 * portfolio does too. 3 cards. */
const COLLECTR = [
  "Portfolio Name,Category,Set,Product Name,Card Number,Rarity,Variance,Grade,Card Condition,Average Cost Paid,Quantity,Market Price (As of 2026-08-26),Price Override,Watchlist,Date Added,Notes",
  "Main,Pokemon,Base Set,Starmie ,064/102,Common,Normal,Ungraded,Near Mint,0,2,0.48,0,false,2026-01-04,",
  'Trades,Pokemon,Jungle,Wigglytuff,32/64,Rare,Unlimited Holofoil,PSA 10.0,Near Mint,0,1,"1,055.48",0,false,2026-03-05,Slabbed',
  "",
].join("\n");
/** A Windows-1252 file ("é" is the single byte 0xE9, which isn't UTF-8), padded past 16 KiB with blank lines. */
const WINDOWS_1252 = Buffer.concat([
  Buffer.from(
    [
      HEADER_12,
      "2,Pok\xe9 Ball,Pok\xe9 Ball,Jungle,64/64,JU,Normal,Near Mint,English,Common,900007,800007",
      "",
    ].join("\r\n"),
    "latin1"
  ),
  Buffer.from("\r\n".repeat(10_000)),
]);
const FIVE_MIB = 5 * 1024 * 1024;
const TRACKERS = [
  "TCGplayer",
  "Collectr",
  "PriceCharting",
  "TCG Collector",
  "Dragon Shield",
  "Sorted",
];

function seedImportCatalog() {
  execFileSync(
    ".venv/bin/python",
    [
      "-c",
      "from test_collection_import import seed_import_catalog\nseed_import_catalog()",
    ],
    { env: { ...process.env, PYTHONPATH: "api:api/tests" } }
  );
}

/** Signs in as a new owner, who owns nothing and has Unsorted alone, and lands on Collection. */
async function signIn(page: Page) {
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  try {
    await startAsNewOwner(pool);
    await pool.query("DELETE FROM auth_send_event");
  } finally {
    await pool.end();
  }
  await signInAsOwner(page, "/collection");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("All Owned");
}

async function unsortedId(page: Page): Promise<string> {
  const response = await page.request.get(`${ORIGIN}/api/location-tree`);
  const { locations } = (await response.json()) as {
    locations: { id: string; name: string; parent_id: string | null }[];
  };
  return locations.find(
    (node) => node.name === "Unsorted" && node.parent_id === null
  )!.id;
}

/** Every Holding in a Location, as "<quantity> <name>" lines, sorted. */
async function held(page: Page, locationId: string): Promise<string[]> {
  const response = await page.request.get(
    `${ORIGIN}/api/holdings/${locationId}`
  );
  const { holdings } = (await response.json()) as {
    holdings: { printing_name: string; quantity: string }[];
  };
  return holdings
    .map((holding) => `${holding.quantity} ${holding.printing_name}`)
    .sort();
}

/** Makes a nested Storage Leaf with a long path, through the real API, and returns its id. */
async function longPathLeaf(page: Page): Promise<string> {
  const names = [
    "Binders kept at the back of the cupboard",
    "Trades promised to the whole local league",
    "Water and fire cards sorted by set",
  ];
  const tree = async () =>
    (
      (await (
        await page.request.get(`${ORIGIN}/api/location-tree`)
      ).json()) as {
        locations: { id: string; version: number }[];
      }
    ).locations;
  let parent: string | null = null;
  for (const name of names) {
    const version = parent
      ? (await tree()).find((node) => node.id === parent)!.version
      : null;
    const response = await page.request.post(`${ORIGIN}/api/location-tree`, {
      headers: { origin: ORIGIN },
      data: {
        name,
        parent_id: parent,
        parent_version: version,
        idempotency_key: randomUUID(),
      },
    });
    expect(response.status(), await response.text()).toBe(201);
    parent = ((await response.json()) as { location: { id: string } }).location
      .id;
  }
  return parent!;
}

const heading = (page: Page) => page.getByRole("heading", { level: 1 });
const chooseFile = (page: Page) =>
  page.getByRole("button", { name: /^Choose (Another )?File$/ });
const rowsList = (page: Page) => page.getByRole("list", { name: "Rows" });
const chip = (page: Page, name: RegExp) =>
  page.getByRole("group", { name: "Show rows" }).getByRole("button", { name });
const notifications = (page: Page) =>
  page.getByRole("region", { name: "Notifications" });
const exportHelp = (page: Page) =>
  page.getByRole("button", { name: "How do I export from my tracker?" });
const exportSteps = (page: Page) =>
  page.getByRole("list", { name: "Export steps" });
/** #233: Replace import in the question a new upload asks while another import is open. */
const replaceImport = (page: Page) =>
  page
    .getByRole("dialog", { name: "Replace your unfinished import?" })
    .getByRole("button", { name: "Replace Import" });

/** Chooses `content` as the file `name` through the file picker that Choose file opens. */
async function choose(
  page: Page,
  name: string,
  content: string | Buffer,
  tap = false
) {
  const chooser = page.waitForEvent("filechooser");
  if (tap) await chooseFile(page).tap();
  else await chooseFile(page).click();
  await (
    await chooser
  ).setFiles({
    name,
    mimeType: "text/csv",
    buffer: typeof content === "string" ? Buffer.from(content) : content,
  });
  await expect(page.getByText(name, { exact: true })).toBeVisible();
}

/** A 12-column file of exactly `size` bytes: Starmie rows, then blank lines. */
function sizedFile(size: number): Buffer {
  const head = `${HEADER_12}\n`;
  const row =
    "1,Starmie,Starmie,Base Set,064/102,BS,Normal,Near Mint,English,Common,900003,800003\n";
  const text = head + row.repeat(Math.floor((size - head.length) / row.length));
  return Buffer.concat([
    Buffer.from(text),
    Buffer.alloc(size - text.length, "\n"),
  ]);
}

test.describe("desktop", () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test("an empty Collection imports a file into Unsorted after its review", async ({
    page,
  }) => {
    seedImportCatalog();
    await signIn(page);
    const unsorted = await unsortedId(page);
    await expect(
      page.getByText("Your Collection has no cards yet.")
    ).toBeVisible();
    await page
      .getByRole("button", { name: "Import from Another Tracker" })
      .click();
    await expect(page).toHaveURL(/\/collection\/import$/);
    await expect(heading(page)).toHaveText("Import Your Collection");
    await expect(
      page.getByRole("combobox", { name: "Put Cards In" })
    ).toHaveValue(unsorted);
    const review = page.getByRole("button", { name: "Review Import" });
    await expect(review).toBeDisabled();
    await expectPageChecks(page, "Collection Import, upload");

    // A row that doesn't match waits under Needs you, and nothing can be added.
    await choose(page, "mixed.csv", MIXED);
    await review.click();
    await expect(heading(page)).toHaveText("Review Import");
    await expect(page.getByText("mixed.csv · 2 rows")).toBeVisible();
    await expect(chip(page, /^Needs You 1$/)).toHaveAttribute(
      "aria-pressed",
      "true"
    );
    await expect(rowsList(page).getByRole("listitem")).toHaveCount(1);
    await expect(rowsList(page).getByRole("listitem")).toContainText(
      "Not found"
    );
    await expect(rowsList(page).getByRole("listitem")).toContainText(
      "From your file: 1 · Flying Pikachu · Rising Rivals · 113/111 · Holofoil"
    );
    const save = page.getByRole("region", { name: "Save" });
    await expect(save.getByRole("status")).toHaveText(
      "1 row needs you. Fix or skip it to continue."
    );
    await expect(
      save.getByRole("button", { name: "Add 2 Cards to Unsorted" })
    ).toBeDisabled();
    await expectPageChecks(
      page,
      "Collection Import, review with a row that needs you"
    );
    await chip(page, /^All 2$/).click();
    await expect(rowsList(page).getByRole("listitem")).toHaveCount(2);
    await expect(rowsList(page).getByRole("listitem").first()).toContainText(
      "2 × Wartortle"
    );
    // Nothing from the source tracker reaches the screen: no name, prices or marketplace IDs.
    for (const hidden of ["TCGplayer", "$", "900002", "Near Mint"])
      await expect(page.locator("#main-content")).not.toContainText(hidden);

    // Back keeps the Location; a clean file is ready to add, once it replaces the open import (#233).
    await page.getByRole("button", { name: "Back" }).click();
    await expect(heading(page)).toHaveText("Import Your Collection");
    await choose(page, "clean.csv", CLEAN);
    await review.click();
    await replaceImport(page).click();
    await expect(heading(page)).toHaveText("Review Import");
    await expect(chip(page, /^All 4$/)).toHaveAttribute("aria-pressed", "true");
    await expect(rowsList(page).getByRole("listitem")).toHaveCount(4);
    await expect(save.getByRole("status")).toHaveText(
      "Ready: 9 cards from 4 rows."
    );
    await chip(page, /^Needs You 0$/).click();
    await expect(
      page.getByText("Nothing needs you. Every row is ready or skipped.")
    ).toBeVisible();
    await save.getByRole("button", { name: "Add 9 Cards to Unsorted" }).click();

    // It lands on Unsorted, with a toast and no Undo.
    await expect(page).toHaveURL(`${ORIGIN}/collection?location=${unsorted}`);
    await expect(heading(page)).toHaveText("Unsorted");
    await expect(notifications(page)).toContainText(
      "Added 9 cards to Unsorted."
    );
    await expect(
      notifications(page).getByRole("button", { name: "Undo" })
    ).toHaveCount(0);
    await expect
      .poll(() => held(page, unsorted))
      .toEqual(["1 Wigglytuff", "3 Starmie", "5 Water Energy"]);
  });

  test("Import… in Collection's More menu opens the upload, and Cancel goes back", async ({
    page,
  }) => {
    seedImportCatalog();
    await signIn(page);
    await moreAction(page, "Import…");
    await expect(heading(page)).toHaveText("Import Your Collection");
    await expect(
      page
        .getByRole("navigation", { name: "Main views" })
        .getByRole("link", { name: "Collection" })
    ).toHaveAttribute("aria-current", "page");
    await page.getByRole("button", { name: "Cancel" }).click();
    await expect(page).toHaveURL(/\/collection$/);
    await expect(heading(page)).toHaveText("All Owned");
  });

  test("Try Again reads the Locations again after they fail, and keeps the keyboard's place", async ({
    page,
  }) => {
    seedImportCatalog();
    await signIn(page);
    let failing = true;
    await page.route("**/api/location-tree", async (route) => {
      if (failing) await route.fulfill({ status: 503, json: {} });
      else await route.continue();
    });
    await moreAction(page, "Import…");
    await expect(page.getByText("Your Locations didn't load.")).toBeVisible();
    failing = false;
    await page.getByRole("button", { name: "Try Again" }).press("Enter");
    const picker = page.getByRole("combobox", { name: "Put Cards In" });
    await expect(picker).toBeEnabled();
    await expect(picker.locator("option:checked")).toHaveText("Unsorted");
    await page.keyboard.press("Tab");
    await expect(picker).toBeFocused();
  });

  test("How do I export from my tracker? lists each tracker's steps, a file PrizeCheck can't read opens it, and a Collectr file is read without naming it", async ({
    page,
  }) => {
    seedImportCatalog();
    await signIn(page);
    const unsorted = await unsortedId(page);
    await moreAction(page, "Import…");
    await expect(heading(page)).toHaveText("Import Your Collection");
    const main = page.locator("#main-content");

    // Collapsed, nothing on the screen names a tracker.
    await expect(exportHelp(page)).toHaveAttribute("aria-expanded", "false");
    await expect(exportSteps(page)).toHaveCount(0);
    for (const tracker of TRACKERS)
      await expect(main).not.toContainText(tracker);
    await exportHelp(page).click();
    await expect(exportHelp(page)).toHaveAttribute("aria-expanded", "true");
    await expect(exportSteps(page).getByRole("listitem")).toHaveCount(7);
    for (const tracker of TRACKERS)
      await expect(exportSteps(page)).toContainText(tracker);
    await expect(exportSteps(page)).toContainText(
      "Upload the zip file it emails you as it is."
    );
    await expectPageChecks(page, "Collection Import, export steps");
    await exportHelp(page).click();
    await expect(exportSteps(page)).toHaveCount(0);

    // A file with no card columns is refused, and the export steps open.
    await choose(page, "notes.csv", "Item,Cost\nStarmie,1\n");
    await page.getByRole("button", { name: "Review Import" }).click();
    await expect(main.getByRole("status")).toHaveText(
      "PrizeCheck can't read this file. Export it again with the steps under How do I export from my tracker?"
    );
    await expect(exportHelp(page)).toHaveAttribute("aria-expanded", "true");
    await expect(exportSteps(page)).toBeVisible();

    // A Collectr export is read as it is, and the review never names it.
    await choose(page, "collectr.csv", COLLECTR);
    await page.getByRole("button", { name: "Review Import" }).click();
    await expect(heading(page)).toHaveText("Review Import");
    await expect(chip(page, /^All 2$/)).toHaveAttribute("aria-pressed", "true");
    const save = page.getByRole("region", { name: "Save" });
    await expect(save.getByRole("status")).toHaveText(
      "Ready: 3 cards from 2 rows."
    );
    await expect(rowsList(page).getByRole("listitem").first()).toContainText(
      "2 × Starmie"
    );
    for (const hidden of [...TRACKERS, "Portfolio", "PSA", "1,055.48"])
      await expect(main).not.toContainText(hidden);
    await save.getByRole("button", { name: "Add 3 Cards to Unsorted" }).click();
    await expect(heading(page)).toHaveText("Unsorted");
    await expect(notifications(page)).toContainText(
      "Added 3 cards to Unsorted."
    );
    await expect
      .poll(() => held(page, unsorted))
      .toEqual(["1 Wigglytuff", "2 Starmie"]);
  });
});

test.describe("large files", () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test("a Windows-1252 file over 16 KiB arrives intact, a 5 MB file reaches the server, and a larger one asks to be split before it uploads", async ({
    page,
  }) => {
    seedImportCatalog();
    await signIn(page);
    await moreAction(page, "Import…");
    await expect(heading(page)).toHaveText("Import Your Collection");
    const main = page.locator("#main-content");
    const review = page.getByRole("button", { name: "Review Import" });
    const uploads: string[] = [];
    page.on("request", (request) => {
      if (
        request.method() === "POST" &&
        /^\/api(?:\/pokemon)?\/collection-imports$/.test(
          new URL(request.url()).pathname
        )
      )
        uploads.push(request.url());
    });

    // Its bytes reach the API as they are, so "é" reads as Windows-1252.
    expect(WINDOWS_1252.length).toBeGreaterThan(16_384);
    await choose(page, "windows.csv", WINDOWS_1252);
    await review.click();
    await expect(heading(page)).toHaveText("Review Import");
    await expect(chip(page, /^All 1$/)).toHaveAttribute("aria-pressed", "true");
    await expect(rowsList(page).getByRole("listitem")).toContainText(
      "From your file: 2 · Poké Ball · Jungle · 64/64 · Normal"
    );
    await expect(
      page.getByRole("region", { name: "Save" }).getByRole("status")
    ).toHaveText("Ready: 2 cards from 1 row.");
    await page.getByRole("button", { name: "Back" }).click();
    await expect(heading(page)).toHaveText("Import Your Collection");

    // Exactly 5 MB goes through to the API, which reads it and finds too many rows (after the collector agrees to
    // replace the open import, #233), so the open import stays.
    await choose(page, "five.csv", sizedFile(FIVE_MIB));
    await review.click();
    await replaceImport(page).click();
    await expect(main.getByRole("status")).toHaveText(
      "This file has more than 10,000 rows. Split it into two files and import each one."
    );
    expect(uploads).toHaveLength(2);

    // A byte more is refused on the page, before anything uploads.
    await choose(page, "larger.csv", sizedFile(FIVE_MIB + 1));
    await review.click();
    await expect(main.getByRole("status")).toHaveText(
      "This file is larger than 5 MB. Split it into two files and import each one."
    );
    expect(uploads).toHaveLength(2);
  });
});

test.describe("phone", () => {
  test.use({ viewport: { width: 375, height: 812 }, hasTouch: true });

  test("on a phone the upload, the review and the save fit the screen with 44 px controls", async ({
    page,
  }) => {
    seedImportCatalog();
    await signIn(page);
    const unsorted = await unsortedId(page);
    await page
      .getByRole("button", { name: "Import from Another Tracker" })
      .tap();
    await expect(heading(page)).toHaveText("Import Your Collection");
    await expectTouchTarget(chooseFile(page));
    await expectTouchTarget(
      page.getByRole("combobox", { name: "Put Cards In" })
    );
    await expectPageChecks(page, "phone Collection Import, upload");
    await expectTouchTarget(exportHelp(page));
    await exportHelp(page).tap();
    await expect(exportSteps(page).getByRole("listitem")).toHaveCount(7);
    await expectPageChecks(page, "phone Collection Import, export steps");
    await choose(page, "clean.csv", CLEAN, true);
    await page.getByRole("button", { name: "Review Import" }).tap();
    await expect(heading(page)).toHaveText("Review Import");
    await expect(rowsList(page).getByRole("listitem")).toHaveCount(4);
    await expectTouchTarget(chip(page, /^All 4$/));
    await expectTouchTarget(chip(page, /^Needs You 0$/));
    const add = page.getByRole("button", { name: "Add 9 Cards to Unsorted" });
    await expectTouchTarget(add);
    await expect(add).toBeInViewport();
    await expectPageChecks(page, "phone Collection Import, review");
    await add.tap();
    await expect(heading(page)).toHaveText("Unsorted");
    await expect(notifications(page)).toContainText(
      "Added 9 cards to Unsorted."
    );
    await expect
      .poll(() => held(page, unsorted))
      .toEqual(["1 Wigglytuff", "3 Starmie", "5 Water Energy"]);
  });

  test("a long Location path shortens the save button instead of scrolling the phone", async ({
    page,
  }) => {
    seedImportCatalog();
    await signIn(page);
    await expect(
      page.getByRole("button", { name: "Import from Another Tracker" })
    ).toBeVisible();
    const leaf = await longPathLeaf(page);
    await page
      .getByRole("button", { name: "Import from Another Tracker" })
      .tap();
    await page
      .getByRole("combobox", { name: "Put Cards In" })
      .selectOption(leaf);
    await choose(page, "clean.csv", CLEAN, true);
    await page.getByRole("button", { name: "Review Import" }).tap();
    await expect(heading(page)).toHaveText("Review Import");
    const add = page.getByRole("button", {
      name: /^Add 9 Cards to .*cupboard/,
    });
    await expect(add).toContainText("Water and fire cards sorted by set");
    await expect(add).toBeInViewport();
    await expectPageChecks(page, "phone Collection Import, long path review");
  });
});
