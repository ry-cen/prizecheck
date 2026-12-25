// The real Riftbound Catalog page against a disposable migrated Riftbound database (#661): page -> generated client ->
// /api/riftbound -> the real gateway -> the Riftbound backend -> database. The file starts its own Riftbound backend, a
// gateway and vite (web/tests/support/riftbound-stack.ts), so it is not tagged @slow.
//
// What this proves: Catalog reads for signed-in collectors, whose user ids the gateway signs with Riftbound's key, and
// every page state, at the page's own address (/riftbound, which vite serves only while the gateway has Riftbound on, as
// nginx does); a gateway without that key refuses to start. The seed writes the accepted generation directly: it
// proves reading an accepted snapshot, not the ingestion acceptance workflow.
import { expect, test, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import {
  filterChoice,
  filterRow,
  filtersButton,
  listAnyFormat,
  openFilters,
} from "./support/catalog-filters";
import { drag, handle } from "./support/range-slider";
import { scrollToEnd } from "./support/riftbound-gallery";
import {
  startRiftboundStack,
  type RiftboundStack,
} from "./support/riftbound-stack";
import { expectTouchTarget } from "./support/touch-target";

test.describe.configure({ mode: "serial", timeout: 90_000 });
// A trace, screenshot or video would keep cookie headers and the OAuth callback URL (code and state) of the sign-in walk.
test.use({ trace: "off", screenshot: "off", video: "off" });
let stack: RiftboundStack;
let noSnapshot: string | undefined;
test.beforeAll(async () => {
  test.setTimeout(180_000);
  // Playwright's automatic page snapshot (error-context.md) is taken whatever the trace and screenshot settings say, and
  // the fake consent page's Continue link holds the callback URL, code and state. Off for this file's tests.
  noSnapshot = process.env.PLAYWRIGHT_NO_COPY_PROMPT;
  process.env.PLAYWRIGHT_NO_COPY_PROMPT = "1";
  stack = await startRiftboundStack();
});
test.afterAll(async () => {
  if (noSnapshot === undefined) delete process.env.PLAYWRIGHT_NO_COPY_PROMPT;
  else process.env.PLAYWRIGHT_NO_COPY_PROMPT = noSnapshot;
  await stack?.stop();
});
// No afterEach navigation: the snapshot suppression above stays on through cleanup (afterEach runs before the context
// closes and before the recorder's final snapshot), and an about:blank goto could race the OAuth redirect.
type Seen = { path: string; status: number };
/** Responses by path and status; `requests` holds the paths asked for, answered or not. */
type Observed = Seen[] & { requests: string[] };
const API = "/api/riftbound/catalog/";

/** Signs a new collector in through the stack's own gateway, then leaves the page with Pokémon sentinels stored. */
async function signIn(page: Page) {
  const user = await stack.signIn(page);
  await page.goto(`${stack.origin}/auth/session`);
  await page.evaluate(() => {
    localStorage.setItem(
      "prizecheck:workspace:preferences:v1:1",
      '{"sentinel":"local"}'
    );
    sessionStorage.setItem("prizecheck:session:sentinel", "session");
  });
  return { user, stored: await storage(page) };
}
const storage = (page: Page) =>
  page.evaluate(() => ({
    local: Object.fromEntries(Object.entries(localStorage)),
    session: Object.fromEntries(Object.entries(sessionStorage)),
  }));
/** Records /api/ requests and responses from now on. */
function observe(page: Page): Observed {
  const seen = Object.assign([] as Seen[], { requests: [] as string[] });
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.pathname.startsWith("/api/")) seen.requests.push(url.pathname);
  });
  page.on("response", (response) => {
    const url = new URL(response.url());
    if (url.pathname.startsWith("/api/"))
      seen.push({ path: url.pathname, status: response.status() });
  });
  return seen;
}
const open = async (page: Page, hash = "") => {
  await page.goto("about:blank");
  await page.goto(stack.entry + hash);
};
const results = (page: Page) =>
  page.getByRole("region", { name: "Catalog results" });
const items = (page: Page) => results(page).getByRole("listitem");
/** The Catalog lists `cards` cards, however many of them are loaded. */
const listed = (page: Page, cards: number) =>
  expect(results(page).getByText(/^Showing /)).toHaveText(
    new RegExp(`^Showing \\d+ of ${cards} ${cards === 1 ? "card" : "cards"}$`)
  );
const editionRequests = (seen: Seen[]) =>
  seen.filter((s) => s.path === API + "editions");
const asked = (seen: Observed) => seen.requests.includes(API + "editions");
/** The body of the next 401 the Edition list gets. */
const denial = (page: Page) =>
  page
    .waitForResponse(
      (response) =>
        new URL(response.url()).pathname === API + "editions" &&
        response.status() === 401
    )
    .then((response) => response.json());
/** Gives `owner` one copy of each Edition, in a Storage Leaf of their own, straight in the database. */
async function hold(owner: string, editions: string[]) {
  await stack.query(
    "INSERT INTO inventory_owner(user_id) VALUES ($1) ON CONFLICT DO NOTHING",
    [owner]
  );
  const [leaf] = await stack.query(
    `INSERT INTO location(id, owner_id, name, kind)
     VALUES (gen_random_uuid(), $1, 'Shelf', 'storage_leaf') RETURNING id`,
    [owner]
  );
  await stack.query(
    `INSERT INTO holding(owner_id, location_id, edition_id, quantity, version)
     SELECT $1, $2, edition::uuid, 1, 1 FROM unnest($3::text[]) AS edition`,
    [owner, leaf.id, editions]
  );
}

for (const width of [1280, 390]) {
  test.describe(`at ${width}`, () => {
    test.beforeEach(async ({ page }) => {
      await page.setViewportSize({ width, height: 844 });
    });

    test(`populated Catalog for a signed-in collector: browse, scrolling, search, set and detail at ${width}`, async ({
      page,
    }) => {
      const made = stack.seed("populated");
      const { stored: before } = await signIn(page);
      const seen = observe(page);
      await open(page);
      await listed(page, 29);
      await openFilters(page);
      await expect(filterChoice(page, "Set", "Any Set")).toBeVisible();
      const foil = page.getByRole("button", {
        name: "Synthetic Dragon, 001/100, Foil",
        exact: true,
      });
      await expect(foil).toBeVisible();
      await expect(
        page.getByRole("button", {
          name: "Synthetic Knight, 002/100, Unspecified Variant",
          exact: true,
        })
      ).toBeVisible();
      await expect(
        page.getByRole("button", {
          name: "Alpha Sprite, OGN P-7, Normal",
          exact: true,
        })
      ).toBeVisible();
      // Tile art sits in an aria-hidden span, so look it up by its element.
      await expect(items(page).first().locator("img")).toBeVisible();

      // 24 cards to a step: the end takes two, with no card twice.
      await scrollToEnd(page, items(page), 29);
      await expect(page.getByText("All 29 cards shown")).toBeVisible();
      const all = await items(page).evaluateAll((cards) =>
        cards.map((card) => card.getAttribute("data-edition-id"))
      );
      expect(new Set(all).size).toBe(29);
      // In-app navigation: the entry a card pushes is game-scoped, and Back finds the card where it was.
      const last = items(page).last().getByRole("button").first();
      await last.click();
      expect(await page.evaluate(() => history.state?.game)).toBe("riftbound");
      await expect(page.getByRole("dialog")).toBeVisible();
      // Measured once open: on a phone the open filters cover the tile's middle, so the click itself scrolls to it.
      const place = await last.boundingBox();
      await page.goBack();
      await expect(page.getByRole("dialog")).toHaveCount(0);
      await expect(items(page)).toHaveCount(29);
      expect((await last.boundingBox())!.y).toBeCloseTo(place!.y, 0);

      const search = page.getByRole("searchbox", { name: "Search cards" });
      await search.fill("knight");
      await expect(items(page)).toHaveCount(1);
      await search.fill("");
      await listed(page, 29);
      await filterChoice(page, "Set", "Any Set").click();
      const dialog = page.getByRole("dialog");
      await dialog
        .getByRole("button", { name: "Origins Synthetic", exact: true })
        .click();
      await expect(items(page)).toHaveCount(1);
      await filterChoice(page, "Set", "Origins Synthetic").click();
      await dialog
        .getByRole("button", { name: "Any Set", exact: true })
        .click();
      await listed(page, 29);

      await foil.click();
      await expect(
        dialog.getByText("Synthetic Set 900 · 001/100")
      ).toBeVisible();
      await expect(dialog.getByText("Foil · Epic")).toBeVisible();
      await expect(dialog.getByText("Fury, Mind")).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(dialog).not.toBeVisible();
      await expect(foil).toBeFocused();
      const foilId = made["Synthetic Dragon|001/100"][1];
      expect(seen.map((s) => s.path)).toContain(API + "editions/" + foilId);

      // A link from when the Catalog had pages opens it from its start.
      await open(page, "#riftbound:page=9&view=catalog");
      await listed(page, 29);
      await expect(foil).toBeVisible();
      await open(page, "#riftbound:domain=Fury&type=Unit&view=catalog");
      await listed(page, 2);
      await expect(items(page)).toHaveCount(2);
      await open(page, `#riftbound:edition=${randomUUID()}&view=catalog`);
      await expect(
        dialog.getByText("This Edition isn't available.")
      ).toBeVisible();

      // Game-scoped state.
      expect(seen.length).toBeGreaterThan(0);
      const own = (path: string) => path.startsWith("/api/riftbound/");
      for (const s of seen) expect(own(s.path), s.path).toBe(true);
      expect(seen.requests.length).toBeGreaterThan(0);
      for (const path of seen.requests) expect(own(path), path).toBe(true);
      const paths = seen.map((s) => s.path);
      expect(paths).toContain(API + "sets");
      expect(paths).toContain(API + "editions");
      expect(page.url().includes("#riftbound:")).toBe(true);
      await page.goto(`${stack.origin}/auth/session`);
      expect(await storage(page)).toEqual(before);
    });

    test(`card type, domain and both cost sliders narrow the Catalog and stay in the address at ${width}`, async ({
      page,
    }) => {
      stack.seed("populated");
      await signIn(page);
      await open(page);
      const finger = width === 390;
      const total = (editions: number) => listed(page, editions);
      await total(29);
      await openFilters(page);

      // The choices are what the loaded cards have.
      await expect(filterRow(page, "Domain").getByRole("radio")).toHaveText([
        "Any",
        "Body",
        "Calm",
        "Fury",
        "Mind",
        "Order",
      ]);
      await expect(filterRow(page, "Card Type").getByRole("radio")).toHaveText([
        "Any",
        "Battlefield",
        "Champion Unit",
        "Spell",
        "Unit",
      ]);
      // A card with two domains is found by its second one.
      await filterChoice(page, "Domain", "Mind").click();
      await total(2);
      await filterChoice(page, "Domain", "Any").click();
      await filterChoice(page, "Card Type", "Champion Unit").click();
      await total(1);
      const knight = results(page).getByRole("button", {
        name: /^Synthetic Knight,/,
      });
      await expect(knight).toBeVisible();
      await filterChoice(page, "Card Type", "Battlefield").click();
      await expect(knight).toHaveCount(0);
      await total(1);
      await expect(
        results(page).getByRole("button", { name: /^Synthetic Unit 01,/ })
      ).toBeVisible();
      // Unit takes in the Champion Unit.
      await filterChoice(page, "Card Type", "Unit").click();
      await total(26);
      await expect(knight).toBeVisible();
      await filterChoice(page, "Card Type", "Any").click();
      await total(29);

      const low = handle(page, "Lowest", "Energy Cost");
      const high = handle(page, "Highest", "Energy Cost");
      await expect(low).toHaveValue("0");
      await expect(high).toHaveValue("7");
      if (finger) for (const end of [low, high]) await expectTouchTarget(end);

      // The keyboard moves both handles, and each stops at the other.
      await low.press("ArrowRight");
      await low.press("ArrowRight");
      await high.press("ArrowLeft");
      await high.press("ArrowLeft");
      await expect(low).toHaveValue("2");
      await expect(high).toHaveValue("5");
      await expect(page.getByText("2–5", { exact: true })).toBeVisible();
      await total(14);
      await low.press("End");
      await expect(low).toHaveValue("5");
      await expect(high).toHaveValue("5");
      await total(5);

      // On one value, in the middle and at either end, each handle can still be taken and pulled away.
      await drag(low, 2, finger);
      await total(14);
      await low.press("End");
      await drag(high, 7, finger);
      await drag(low, 7, finger);
      await total(3);
      await drag(low, 0, finger);
      // Both ends open again: the cards with no cost are back.
      await total(29);
      await drag(high, 0, finger);
      await total(3);
      await drag(high, 7, finger);
      await total(29);

      await drag(handle(page, "Highest", "Power Cost"), 0, finger);
      await total(24);
      await drag(low, 6, finger);
      await total(6);
      const { hash } = new URL(page.url());
      expect(hash).toContain("energy=6-&");
      expect(hash).toContain("power=-0&");
      await page.reload();
      await total(6);
      await expect(
        page.getByRole("list", { name: "Filters on" }).getByRole("button")
      ).toHaveText(["Energy Cost 6+", "Power Cost up to 0"]);
      await openFilters(page);
      await expect(low).toHaveValue("6");
      await expect(handle(page, "Highest", "Power Cost")).toHaveValue("0");
      await expect(page.locator("body")).toHaveJSProperty("scrollWidth", width);

      await filtersButton(page).click();
      await page
        .getByRole("button", { name: "Remove filter: Energy Cost 6+" })
        .click();
      await total(24);
      await page
        .getByRole("searchbox", { name: "Search cards" })
        .fill("Alpha Sprite");
      await page
        .getByRole("button", { name: "Clear Filters", exact: true })
        .click();
      await total(29);
      await expect(filtersButton(page)).toHaveAccessibleName("Filters");
    });

    test(`Owned only narrows the Catalog to this collector's Editions and stays in the address at ${width}`, async ({
      page,
      browser,
    }) => {
      const made = stack.seed("populated");
      const { user: owner } = await signIn(page);
      const context = await browser.newContext({
        viewport: { width, height: 844 },
      });
      try {
        const otherPage = await context.newPage();
        const other = await stack.signIn(otherPage);
        await open(page);
        await listed(page, 29);
        await openFilters(page);
        const ownedOnly = filterChoice(page, "Show", "Owned");
        await expect(ownedOnly).toHaveAttribute("aria-checked", "false");

        // Nothing owned yet: the no-match state, not the empty-catalog one, and Clear filters turns Owned only off.
        await ownedOnly.click();
        await expect(page.getByText("No cards you own match.")).toBeVisible();
        await expect(
          page.getByText("No cards in this catalog yet.")
        ).toHaveCount(0);
        expect(new URL(page.url()).hash).toContain("owned=1");
        await page
          .getByRole("button", { name: "Clear Filters", exact: true })
          .click();
        await listed(page, 29);
        await expect(ownedOnly).toHaveAttribute("aria-checked", "false");
        expect(new URL(page.url()).hash).not.toContain("owned");

        // This collector holds the Dragon's Foil and Alpha Sprite; another collector holds Synthetic Knight.
        await hold(owner, [
          made["Synthetic Dragon|001/100"][1],
          made["Alpha Sprite|P-7"][0],
        ]);
        await hold(other, [made["Synthetic Knight|002/100"][0]]);
        await ownedOnly.click();
        await listed(page, 2);
        await expect(items(page)).toHaveCount(2);
        for (const name of [
          "Alpha Sprite, OGN P-7, Normal",
          "Synthetic Dragon, 001/100, Foil",
        ])
          await expect(
            results(page).getByRole("button", { name, exact: true })
          ).toBeVisible();
        const ownedHash = new URL(page.url()).hash;
        expect(ownedHash).toContain("owned=1");

        // Leave for the Collection, then Back, Forward and Back again: the address keeps Owned only.
        await page
          .getByRole("navigation", {
            name: width < 640 ? "Mobile navigation" : "Main navigation",
          })
          .getByRole("button", { name: "Collection", exact: true })
          .click();
        await expect(results(page)).toBeHidden();
        await page.goBack();
        await expect(page).toHaveURL((url) => url.hash === ownedHash);
        await expect(ownedOnly).toHaveAttribute("aria-checked", "true");
        await expect(items(page)).toHaveCount(2);
        await page.goForward();
        await expect(results(page)).toBeHidden();
        await page.goBack();
        await expect(page).toHaveURL((url) => url.hash === ownedHash);
        await expect(items(page)).toHaveCount(2);
        await page.reload();
        await openFilters(page);
        await expect(ownedOnly).toHaveAttribute("aria-checked", "true");
        await expect(items(page)).toHaveCount(2);

        // The same address read for the other collector lists only their copy.
        await open(otherPage, ownedHash);
        await expect(items(otherPage)).toHaveCount(1);
        await expect(
          results(otherPage).getByRole("button", {
            name: "Synthetic Knight, 002/100, Unspecified Variant",
            exact: true,
          })
        ).toBeVisible();
      } finally {
        await context.close();
      }
    });

    test(`empty and unaccepted Catalog show the empty state, not an error, at ${width}`, async ({
      page,
    }) => {
      stack.seed("empty");
      await signIn(page);
      await open(page);
      const status = page
        .getByRole("status")
        .filter({ hasText: "No cards in this catalog yet." });
      await expect(status).toBeVisible();
      await expect(page.getByRole("alert")).toHaveCount(0);
      stack.seed("unaccepted");
      await page.reload();
      await expect(status).toBeVisible();
      await expect(page.getByRole("alert")).toHaveCount(0);
      await openFilters(page);
      await filterChoice(page, "Set", "Any Set").click();
      const dialog = page.getByRole("dialog");
      await expect(
        dialog.getByRole("button", { name: "Any Set", exact: true })
      ).toBeVisible();
      await expect(
        dialog.getByRole("button", { name: /Synthetic|Origins/ })
      ).toHaveCount(0);
    });

    test(`a search with no match is not the empty-catalog state at ${width}`, async ({
      page,
    }) => {
      stack.seed("populated");
      await signIn(page);
      await open(page);
      await listed(page, 29);
      await page
        .getByRole("searchbox", { name: "Search cards" })
        .fill("zzzz absent");
      await expect(page.getByText("No cards match your search.")).toBeVisible();
      await expect(page.getByText("No cards in this catalog yet.")).toHaveCount(
        0
      );
    });

    test(`an over-long search is invalid and Clear search recovers at ${width}`, async ({
      page,
    }) => {
      stack.seed("populated");
      await signIn(page);
      await open(page, `#riftbound:search=${"x".repeat(130)}&view=catalog`);
      await expect(
        page
          .getByRole("alert")
          .getByText("That search is too long. Try a shorter one.")
      ).toBeVisible();
      await page
        .getByRole("button", { name: "Clear Search", exact: true })
        .click();
      await listed(page, 29);
    });

    test(`signed out is denied by the gateway before the backend at ${width}`, async ({
      page,
    }) => {
      stack.seed("populated");
      const seen = observe(page);
      const denied = denial(page);
      await page.goto(stack.entry);
      await expect(
        page.getByRole("alert").getByText("Sign in to see the Catalog.")
      ).toBeVisible();
      await expect(page.getByText("No cards in this catalog yet.")).toHaveCount(
        0
      );
      await expect(page.getByText("Cards couldn't be loaded.")).toHaveCount(0);
      await openFilters(page);
      await expect(filterRow(page, "Show")).toHaveCount(0);
      expect(asked(seen)).toBe(true);
      expect(editionRequests(seen).map((s) => s.status)).toContain(401);
      expect(await denied).toEqual({ error: "Authentication required" });
    });

    test(`signing in from the page comes back to the same address at ${width}`, async ({
      page,
    }) => {
      stack.seed("populated");
      const address = "/riftbound#riftbound:search=knight&view=catalog";
      await page.goto(stack.origin + address);
      await page
        .getByRole("alert")
        .getByRole("link", { name: "Sign In", exact: true })
        .click();
      await expect(
        page.getByRole("heading", { name: "Sign In to PrizeCheck" })
      ).toBeVisible();
      const provider = await page
        .getByRole("link", { name: "Continue with Google" })
        .getAttribute("href");
      const next = new URL(provider!, stack.origin).searchParams.get("next")!;
      expect(next).toBe(address);
      await stack.signIn(page, next);
      await expect(page).toHaveURL(stack.origin + address);
      await expect(items(page)).toHaveCount(1);
    });

    test(`a real backend 500 shows the failure and Retry recovers at ${width}`, async ({
      page,
    }) => {
      stack.seed("populated");
      await signIn(page);
      const seen = observe(page);
      await open(page);
      await listed(page, 29);
      let renamed = false;
      try {
        await stack.sql(
          "ALTER TABLE catalog_state RENAME TO catalog_state_unavailable"
        );
        renamed = true;
        await page.reload();
        await expect(
          page.getByRole("alert").getByText("Cards couldn't be loaded.")
        ).toBeVisible();
        expect(editionRequests(seen).map((s) => s.status)).toContain(500);
        await stack.sql(
          "ALTER TABLE catalog_state_unavailable RENAME TO catalog_state"
        );
        renamed = false;
        await page.getByRole("button", { name: "Retry", exact: true }).click();
        await listed(page, 29);
      } finally {
        if (renamed)
          await stack.sql(
            "ALTER TABLE catalog_state_unavailable RENAME TO catalog_state"
          );
      }
    });

    test(`a network failure shows the failure and Retry recovers at ${width}`, async ({
      page,
    }) => {
      stack.seed("populated");
      await signIn(page);
      const seen = observe(page);
      await open(page);
      await listed(page, 29);
      await scrollToEnd(page, items(page), 29); // no later step is still on its way
      seen.length = 0; // from here only the reload under the abort counts
      seen.requests.length = 0;
      const pattern = "**/api/riftbound/catalog/editions**";
      await page.route(pattern, (route) => route.abort("failed"));
      await page.reload();
      await expect(
        page.getByRole("alert").getByText("Cards couldn't be loaded.")
      ).toBeVisible();
      expect(asked(seen)).toBe(true); // the page asked, and the abort stopped any answer
      expect(editionRequests(seen)).toEqual([]);
      await page.unroute(pattern);
      await page.getByRole("button", { name: "Retry", exact: true }).click();
      await listed(page, 29);
    });
  });
}

test.describe("a search finds a card without its punctuation or slightly misspelled", () => {
  const SEARCHES = ["kaisa survivor", "Kai'Sa, Survivro"];
  let made: Record<string, string[]>;
  test.beforeEach(() => {
    made = stack.seed("names");
  });

  test("in the Catalog", async ({ page }) => {
    await signIn(page);
    await open(page);
    const search = page.getByRole("searchbox", { name: "Search cards" });
    for (const text of SEARCHES) {
      await search.fill("");
      await expect(items(page)).toHaveCount(5);
      await search.fill(text);
      await expect(items(page)).toHaveCount(1);
      await expect(
        results(page).getByRole("button", { name: /^Kai'Sa, Survivor,/ })
      ).toBeVisible();
    }
  });

  test("in the Collection", async ({ page }) => {
    const { user } = await signIn(page);
    await hold(user, [
      made["Kai'Sa, Survivor|001/167"][0],
      made["Mega-Mech|P-7"][0],
    ]);
    await open(page, "#riftbound:section=collection");
    const copies = page
      .getByRole("region", { name: "Collection results" })
      .getByRole("listitem");
    const search = page.getByRole("searchbox", { name: "Search your cards" });
    for (const text of SEARCHES) {
      await search.fill("");
      await expect(copies).toHaveCount(2);
      await search.fill(text);
      await expect(copies).toHaveCount(1);
      await expect(
        copies.getByRole("button", { name: /^Kai'Sa, Survivor,/ })
      ).toBeVisible();
    }
  });

  test("in the deck builder's Library", async ({ page }) => {
    await signIn(page);
    await open(page, "#riftbound:section=decks");
    const deck = await page.evaluate(async () => {
      const response = await fetch("/api/riftbound/decks", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          name: "Searched",
          idempotency_key: crypto.randomUUID(),
        }),
      });
      return (await response.json()).location.id;
    });
    await open(page, `#riftbound:section=decks&deck=${deck}&deckTab=library`);
    const library = page.getByRole("tabpanel", { name: "Library" });
    // Whether the other cards are legal in Standard is unknown.
    await listAnyFormat(library);
    const cards = library.getByRole("button", { name: /^Add / });
    const search = library.getByRole("searchbox", {
      name: "Search the library",
    });
    for (const text of SEARCHES) {
      await search.fill("");
      await expect(cards).toHaveCount(5);
      await search.fill(text);
      await expect(cards).toHaveCount(1);
      await expect(cards).toHaveAccessibleName("Add Kai'Sa, Survivor Normal");
    }
  });
});

test("with Riftbound off the page, its file name and its API all answer 404", async ({
  request,
}) => {
  // The verification stack's own gateway, which has no Riftbound upstream.
  const off = process.env.TEST_ORIGIN || "http://localhost:5173";
  for (const path of [
    "/riftbound",
    "/riftbound/",
    "/riftbound.html",
    "/api/riftbound/catalog/sets",
  ])
    expect((await request.get(off + path)).status(), path).toBe(404);
  expect((await request.get(`${stack.origin}/riftbound/`)).status()).toBe(200);
  expect((await request.get(`${stack.origin}/riftbound.html`)).status()).toBe(
    404
  );
});

test("a gateway with Riftbound on and no Riftbound key refuses to start", async () => {
  await expect(stack.withoutKey()).rejects.toThrow(
    "Riftbound stack: gateway failed (process exited before it answered)"
  );
});
