// What the Riftbound Want List would cost (#1011), against a disposable migrated Riftbound database through the real
// gateway and backend (web/tests/support/riftbound-stack.ts), from prices stored as the daily card load stores them.
// Only failed and late reads are staged; a Want List that changes under the page really does.
//
// Dragons (older) needs 3 Synthetic Dragon and 1 in Foil; Sprites needs 2 Synthetic Dragon and 1 Alpha Sprite, which has
// no price. One Synthetic Dragon is spare. A Synthetic Dragon is $1,234.50, and a Foil one $0.25.
//   Every Deck Built at Once: the spare goes to Dragons. Dragons needs 2 + 1 Foil, $2,469.25; Sprites 2 + the Sprite,
//     $2,469.00; together 4 + 1 Foil + the Sprite, $4,938.25 for 5 of 6 cards.
//   One Deck at a Time: each Deck counts it. Dragons needs the same; Sprites 1 + the Sprite, $1,234.50; together the
//     largest need, 2 + 1 Foil + the Sprite, $2,469.25 for 3 of 4 cards.
import { expect, test, type Locator, type Page } from "@playwright/test";
import {
  buyMissingButton,
  completeDeckPanel,
  openCompleteDeck,
} from "./support/deck-builder";
import { expectPageChecks } from "./support/page-check";
import {
  startRiftboundStack,
  type RiftboundStack,
} from "./support/riftbound-stack";
import { expectNothingCutOff, useWideFont } from "./support/wide-font";

test.describe.configure({ mode: "serial", timeout: 90_000 });
// A trace, screenshot or video would keep cookie headers and the OAuth callback URL (code and state) of the sign-in walk.
test.use({ trace: "off", screenshot: "off", video: "off" });
let stack: RiftboundStack;
let editions: Record<string, string[]>;
let noSnapshot: string | undefined;

const COST = "**/api/riftbound/want-list/cost*";
/** The page gives a cost up after 3.5 seconds. */
const WAIT = { timeout: 12_000 };
const dragon = () => editions["Synthetic Dragon|001/100"][0];
const foilDragon = () => editions["Synthetic Dragon|001/100"][1];
const sprite = () => editions["Alpha Sprite|P-7"][0];

test.beforeAll(async () => {
  test.setTimeout(180_000);
  // Playwright's automatic page snapshot keeps the fake consent page's callback URL; off for this file's tests.
  noSnapshot = process.env.PLAYWRIGHT_NO_COPY_PROMPT;
  process.env.PLAYWRIGHT_NO_COPY_PROMPT = "1";
  stack = await startRiftboundStack();
  editions = stack.seed("populated");
  for (const [finish, amount] of [
    ["normal", "1234.5"],
    ["foil", "0.25"],
  ])
    await stack.query(
      `INSERT INTO riftbound_price(source_id, finish, market_price, seen_at, source_updated_at)
       SELECT p.source_id, $2, $3, now(), now() FROM catalog_edition e
       JOIN catalog_printing p ON p.id = e.printing_id WHERE e.id = $1`,
      [dragon(), finish, amount]
    );
});
test.afterAll(async () => {
  if (noSnapshot === undefined) delete process.env.PLAYWRIGHT_NO_COPY_PROMPT;
  else process.env.PLAYWRIGHT_NO_COPY_PROMPT = noSnapshot;
  await stack?.stop();
});

/** Calls the Riftbound API from the page, as another device would, and returns the answer's body. */
async function api(
  page: Page,
  method: "GET" | "POST" | "PUT",
  path: string,
  body?: object
) {
  const answer = await page.evaluate(
    async ({ method, path, body }) => {
      const response = await fetch(`/api/riftbound${path}`, {
        method,
        ...(body && {
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            ...body,
            idempotency_key: crypto.randomUUID(),
          }),
        }),
      });
      return { status: response.status, body: await response.json() };
    },
    { method, path, body }
  );
  expect(answer.status, JSON.stringify(answer.body)).toBeLessThan(300);
  return answer.body;
}
/** Sets lines of the Deck's Deck List, as another device would. */
async function list(page: Page, deck: string, lines: [string, number][]) {
  const [{ revision }] = await stack.query(
    "SELECT revision::int AS revision FROM deck_list WHERE deck_id = $1",
    [deck]
  );
  await api(page, "POST", `/decks/${deck}/deck-list/changes`, {
    revision,
    changes: lines.map(([edition_id, quantity]) => ({
      edition_id,
      quantity: String(quantity),
    })),
  });
}
type Ids = { dragons: string; sprites: string };
/** Signs a new collector in with the two Decks and the spare copy, and opens nothing yet. */
async function world(page: Page): Promise<Ids> {
  await page
    .context()
    .route("https://www.tcgplayer.com/**", (route) => route.abort());
  const owner = await stack.signIn(page);
  await page.goto("about:blank");
  await page.goto(stack.entry);
  const deck = async (name: string, lines: [string, number][]) => {
    const id = (await api(page, "POST", "/decks", { name })).location
      .id as string;
    await list(page, id, lines);
    return id;
  };
  const dragons = await deck("Dragons", [
    [dragon(), 3],
    [foilDragon(), 1],
  ]);
  const sprites = await deck("Sprites", [
    [dragon(), 2],
    [sprite(), 1],
  ]);
  await stack.query(
    `WITH leaf AS (
       INSERT INTO location(id, owner_id, name, kind)
       VALUES (gen_random_uuid(), $1, 'Binder', 'storage_leaf') RETURNING id
     )
     INSERT INTO holding(owner_id, location_id, edition_id, quantity, version)
     SELECT $1, leaf.id, $2, 1, 1 FROM leaf`,
    [owner, dragon()]
  );
  return { dragons, sprites };
}
const open = async (page: Page, hash: string) => {
  await page.goto("about:blank");
  await page.goto(stack.entry + hash);
};
const openWantList = (page: Page, deck = "") =>
  open(page, `#riftbound:section=decks&deck=&want=${deck}`);
const openBuilder = (page: Page, deck: string) =>
  open(page, `#riftbound:section=decks&deck=${deck}`);

const wantListPage = (page: Page) =>
  page.getByRole("tabpanel", { name: "Want List", exact: true });
const phone = (page: Page) => page.viewportSize()!.width < 640;
const summary = (page: Page, name = "Want List") =>
  page.getByRole("region", { name, exact: true });
const section = (page: Page, name: string) =>
  page.getByRole("region", { name, exact: true });
const needs = (page: Page, deck: string, card: string | RegExp) =>
  page
    .getByRole("list", { name: `What ${deck} needs` })
    .getByRole("listitem")
    .filter({ hasText: card });
/** The combined total, unfolded on a phone. */
async function combined(page: Page, title: string) {
  if (phone(page)) {
    const fold = page.getByText(title, { exact: true });
    await fold.click();
    return page.getByRole("group").filter({ has: fold });
  }
  return page.getByRole("complementary", { name: title, exact: true });
}
const buy = (page: Page) =>
  page.getByRole("button", { name: "Buy on TCGplayer" });
const toBuy = (page: Page) =>
  completeDeckPanel(page)
    .getByRole("list", { name: "Cards to buy" })
    .getByRole("listitem");
const NORMAL = "001/100 · Normal";
const FOIL = "001/100 · Foil";

/** How often the page has read the Want List and its cost since. */
function reads(page: Page) {
  const seen = { lists: 0, costs: 0 };
  page.on("request", (request) => {
    const { pathname } = new URL(request.url());
    if (pathname === "/api/riftbound/want-list") seen.lists += 1;
    if (pathname === "/api/riftbound/want-list/cost") seen.costs += 1;
  });
  return seen;
}
/** No amount or word of a cost is wider than the page or its box, down to the narrowest phone and in a wide font. */
async function fits(page: Page, boxes: Locator[], state: string) {
  const size = page.viewportSize()!;
  const check = async (at: string) => {
    for (const box of boxes) await expectNothingCutOff(box);
    await expectPageChecks(page, `${state} at ${at}`);
  };
  await check(`${size.width}`);
  if (!phone(page)) return;
  await page.setViewportSize({ ...size, width: 320 });
  await useWideFont(page);
  await check("320 in a wide font");
}

test("a Deck's and a card's names keep their room beside long costs on a tablet", async ({
  page,
}) => {
  await page.setViewportSize({ width: 800, height: 844 });
  await world(page);
  await openWantList(page);
  const line = needs(page, "Dragons", NORMAL);
  await expect(line).toContainText("$2,469.00 · $1,234.50 each");
  for (const name of [
    section(page, "Sprites").getByRole("heading", { name: "Sprites" }),
    line.getByText("Synthetic Dragon", { exact: true }),
  ])
    expect((await name.boundingBox())!.width).toBeGreaterThan(150);
  await expectPageChecks(page, "the Want List's costs on a tablet");
});

for (const width of [1280, 390]) {
  test.describe(`at ${width}`, () => {
    test.beforeEach(async ({ page }) => {
      await page.setViewportSize({ width, height: 844 });
    });

    test(`the Want List shows what every Deck, one Deck, each line and each card would cost, as it counts, at ${width}`, async ({
      page,
    }) => {
      const { sprites } = await world(page);
      await openWantList(page);
      await expect(summary(page)).toContainText("To Get6 cards");
      await expect(summary(page)).toContainText(
        "Estimated Cost$4,938.255/6 cards priced1 card without a price, not counted"
      );
      await expect(section(page, "Dragons")).toContainText(
        "3 cards to get$2,469.25"
      );
      await expect(section(page, "Sprites")).toContainText(
        "3 cards to get$2,469.00 + 1 unpriced"
      );
      await expect(needs(page, "Dragons", NORMAL)).toContainText(
        "Need 2 of 3$2,469.00 · $1,234.50 each"
      );
      await expect(needs(page, "Dragons", FOIL)).toContainText(
        "Need 1 of 1$0.25 · $0.25 each"
      );
      await expect(needs(page, "Sprites", NORMAL)).toContainText(
        "Need 2 of 2$2,469.00 · $1,234.50 each"
      );
      await expect(needs(page, "Sprites", "Alpha Sprite")).toContainText(
        "Need 1 of 1No price"
      );
      const all = await combined(
        page,
        "Combined Total (Decks Only) · 6 cards · $4,938.25 + 1 unpriced"
      );
      const row = (card: string) =>
        all.getByRole("listitem").filter({ hasText: card });
      await expect(row(NORMAL)).toContainText("Dragons 2 · Sprites 2$4,938.00");
      await expect(row(FOIL)).toContainText("Dragons 1$0.25");
      await expect(row("Alpha Sprite")).toContainText("Sprites 1No price");
      await fits(
        page,
        [
          summary(page),
          section(page, "Dragons"),
          section(page, "Sprites"),
          all,
        ],
        "the Want List's costs"
      );
      await page.setViewportSize({ width, height: 844 });

      const settings = await api(page, "GET", "/settings");
      await api(page, "PUT", "/settings/want-list-counting", {
        want_list_counting: "one_at_a_time",
        revision: settings.revision,
      });
      await openWantList(page);
      await expect(summary(page)).toContainText("To Get4 cards");
      await expect(summary(page)).toContainText(
        "Estimated Cost$2,469.253/4 cards priced1 card without a price, not counted"
      );
      await expect(section(page, "Dragons")).toContainText(
        "3 cards to get$2,469.25"
      );
      await expect(section(page, "Sprites")).toContainText(
        "2 cards to get$1,234.50 + 1 unpriced"
      );
      const largest = await combined(
        page,
        "Combined Total (Decks Only) · 4 cards · $2,469.25 + 1 unpriced"
      );
      await expect(
        largest.getByRole("listitem").filter({ hasText: NORMAL })
      ).toContainText("Dragons 2 · Sprites 1$2,469.00");

      await openWantList(page, sprites);
      const one = summary(page, "Want List · Sprites");
      await expect(one).toContainText("Needs2 cards");
      await expect(one).toContainText(
        "Estimated Cost$1,234.501/2 cards priced1 card without a price, not counted"
      );
      await expect(needs(page, "Sprites", NORMAL)).toContainText(
        "Need 1 of 2$1,234.50 · $1,234.50 each"
      );
      await fits(
        page,
        [one, section(page, "Sprites")],
        "one Deck's Want List cost"
      );

      await buy(page).click();
      const dialog = page.getByRole("dialog", {
        name: "Buy What Sprites Needs",
      });
      await expect(dialog).toContainText(
        "Estimated costs on the Want List are market prices in USD and exclude shipping and taxes."
      );
    });

    for (const { read, stage } of [
      {
        read: "failed",
        stage: (page: Page) => page.route(COST, (route) => route.abort()),
      },
      {
        read: "late",
        // Never answered: the page stops waiting by itself.
        stage: (page: Page) => page.route(COST, () => {}),
      },
    ])
      test(`a ${read} cost leaves the Want List and Buy the Rest working at ${width}`, async ({
        page,
      }) => {
        const { dragons, sprites } = await world(page);
        await stage(page);
        const seen = reads(page);
        await openWantList(page);
        await expect(summary(page)).toContainText("6 cards");
        if (read === "late")
          await expect(summary(page)).toContainText(
            "Estimated CostChecking prices…"
          );
        // Every Deck's needs and Buy are there without waiting.
        await expect(needs(page, "Dragons", NORMAL)).toContainText(
          "Need 2 of 3"
        );
        await buy(page).click();
        const dialog = page.getByRole("dialog", {
          name: "Buy the Want List Total",
        });
        await expect(dialog).toContainText("Ready to open in TCGplayer");
        await dialog
          .getByRole("button", { name: "Close TCGplayer Export" })
          .click();
        await expect(summary(page)).toContainText(
          "Estimated CostPrice unavailable",
          WAIT
        );
        await expect(wantListPage(page)).not.toContainText("$");
        await expect(page.getByRole("alert")).toHaveCount(0);
        await expect(
          page.getByText("Combined Total (Decks Only) · 6 cards", {
            exact: true,
          })
        ).toBeVisible();
        await expectPageChecks(page, `a ${read} cost at ${width}`);

        await openWantList(page, sprites);
        await expect(summary(page, "Want List · Sprites")).toContainText(
          "Estimated CostPrice unavailable",
          WAIT
        );
        await expect(needs(page, "Sprites", "Alpha Sprite")).toBeVisible();
        expect(seen).toEqual({ lists: 2, costs: 2 });

        await openBuilder(page, dragons);
        await openCompleteDeck(page, "Buy the Rest");
        await expect(toBuy(page)).toHaveCount(2);
        await expect(completeDeckPanel(page)).not.toContainText("$");
        await (await buyMissingButton(page)).click();
        await expect(
          page.getByRole("radio", { name: "Cards You Don't Own (3)" })
        ).toBeChecked();
      });

    test(`a cost of a Want List that has changed is dropped, and the page reads again once, at ${width}`, async ({
      page,
    }) => {
      const { sprites } = await world(page);
      const seen = reads(page);
      // Another device takes the 2 Synthetic Dragons off Sprites after the page's Want List, before its cost.
      await page.route(
        COST,
        async (route) => {
          await list(page, sprites, [[dragon(), 0]]);
          await route.continue();
        },
        { times: 1 }
      );
      // The second read of the Want List waits, so what the page says between the two can be seen.
      let release!: () => void;
      const held = new Promise<void>((resolve) => (release = resolve));
      const waiting = new Promise<void>((resolve) =>
        page.route(/\/api\/riftbound\/want-list$/, async (route) => {
          if (seen.lists > 1) {
            resolve();
            await held;
          }
          await route.continue();
        })
      );
      await openWantList(page);
      await waiting;
      await expect(summary(page)).toContainText("6 cards");
      await expect(summary(page)).toContainText("Checking prices…");
      await expect(wantListPage(page)).not.toContainText("$");
      release();
      await expect(summary(page)).toContainText("4 cards");
      await expect(summary(page)).toContainText(
        "Estimated Cost$2,469.253/4 cards priced"
      );
      await expect(section(page, "Sprites")).toContainText(
        "1 card to getNo price"
      );
      expect(seen).toEqual({ lists: 2, costs: 2 });
    });

    test(`a Want List that keeps changing is read again only once at ${width}`, async ({
      page,
    }) => {
      const { sprites } = await world(page);
      const seen = reads(page);
      let copies = 2;
      await page.route(COST, async (route) => {
        copies += 1;
        await list(page, sprites, [[dragon(), copies]]);
        await route.continue();
      });
      await openWantList(page);
      await expect(summary(page)).toContainText(
        "Estimated CostPrice unavailable"
      );
      // The list the page read last, without a figure that isn't its own.
      await expect(summary(page)).toContainText("7 cards");
      await expect(wantListPage(page)).not.toContainText("$");
      expect(seen).toEqual({ lists: 2, costs: 2 });
    });

    test(`Buy the Rest shows what each card would cost, for the Deck as it is, at ${width}`, async ({
      page,
    }) => {
      const { sprites } = await world(page);
      const seen = reads(page);
      await openBuilder(page, sprites);
      await openCompleteDeck(page, "Buy the Rest");
      const line = (card: string) => toBuy(page).filter({ hasText: card });
      await expect(line(NORMAL)).toContainText("$2,469.00 · $1,234.50 each");
      await expect(line("Alpha Sprite")).toContainText("No price");
      expect(seen).toEqual({ lists: 1, costs: 1 });
      await fits(page, [completeDeckPanel(page)], "Buy the Rest's costs");
      await page.setViewportSize({ width, height: 844 });

      // The older Deck stops counting the spare copy after the panel's Want List, before its cost.
      const [{ id }] = await stack.query(
        "SELECT l.id FROM location l JOIN location s ON s.owner_id = l.owner_id WHERE s.id = $1 AND l.name = 'Dragons'",
        [sprites]
      );
      await page.route(
        COST,
        async (route) => {
          await list(page, id as string, [[dragon(), 0]]);
          await route.continue();
        },
        { times: 1 }
      );
      await openBuilder(page, sprites);
      await openCompleteDeck(page, "Buy the Rest");
      await expect(line(NORMAL)).toContainText("1× Synthetic Dragon");
      await expect(line(NORMAL)).toContainText("$1,234.50 · $1,234.50 each");
      expect(seen).toEqual({ lists: 3, costs: 3 });
    });
  });
}
