// What a Riftbound Deck costs and what it costs to complete (#1010), in the deck builder, the Decks list and above an open
// Deck in the Collection, from prices stored in a disposable Riftbound database: page -> generated client ->
// /api/riftbound -> the real gateway -> the Riftbound backend -> database (web/tests/support/riftbound-stack.ts). Only the
// failed, the late and the held-back read are staged. The cards are made up.
import { expect, test, type Page } from "@playwright/test";
import { expectPageChecks } from "./support/page-check";
import {
  startRiftboundStack,
  type RiftboundStack,
} from "./support/riftbound-stack";

test.describe.configure({ mode: "serial", timeout: 90_000 });
// A trace, screenshot or video would keep cookie headers and the OAuth callback URL (code and state) of the sign-in walk.
test.use({ trace: "off", screenshot: "off", video: "off" });
let stack: RiftboundStack;
let editions: Record<string, string>;
let noSnapshot: string | undefined;

const LEGEND = "Synthetic Legend";
const UNIT = "Synthetic Unit 01";
const RUNE = "Synthetic Rune";
const FIELD = "Synthetic Field 1";
const PRICES = { [LEGEND]: "5", [UNIT]: "1.25", [RUNE]: "0.1", [FIELD]: "2.5" };
const UNPRICED = "Synthetic Field 2";

test.beforeAll(async () => {
  test.setTimeout(180_000);
  // Playwright's automatic page snapshot would hold the fake consent page's callback URL (see riftbound-connected.spec.ts).
  noSnapshot = process.env.PLAYWRIGHT_NO_COPY_PROMPT;
  process.env.PLAYWRIGHT_NO_COPY_PROMPT = "1";
  stack = await startRiftboundStack();
  editions = Object.fromEntries(
    Object.entries(stack.seed("standard")).map(([card, ids]) => [
      card.split("|")[0],
      ids[0],
    ])
  );
  for (const [card, amount] of Object.entries(PRICES))
    await stack.query(
      `INSERT INTO riftbound_price(source_id, finish, market_price, seen_at, source_updated_at)
       SELECT p.source_id, 'normal', $2, now(), now() FROM catalog_edition e
       JOIN catalog_printing p ON p.id = e.printing_id WHERE e.id = $1`,
      [editions[card], amount]
    );
});
test.afterAll(async () => {
  if (noSnapshot === undefined) delete process.env.PLAYWRIGHT_NO_COPY_PROMPT;
  else process.env.PLAYWRIGHT_NO_COPY_PROMPT = noSnapshot;
  await stack?.stop();
});

type Cards = Record<string, number>;
/** One Legend, three Units, twelve Runes and a Battlefield: $5.00 + $3.75 + $1.20 + $2.50. One Unit is in the Deck and the
 * Legend is spare in a Binder, so two Units, the Runes and the Battlefield are to buy: $2.50 + $1.20 + $2.50. */
const PRICED: Cards = { [LEGEND]: 1, [UNIT]: 3, [RUNE]: 12, [FIELD]: 1 };
const PRICED_LINE =
  "$12.45 deck (17/17 priced) · $6.20 to complete (15/15 priced)";
const UNPRICED_LINE =
  "$12.45 deck (17/18 priced) · $6.20 to complete (15/16 priced)";
const CHECKING = "Checking prices…";
const UNAVAILABLE = "Deck price unavailable · Price to complete unavailable";

/** Signs a new collector in, with a Legend in a Binder, and makes their Decks: each lists `list` and holds `held`. Returns
 * the Decks' ids. */
async function signIn(
  page: Page,
  decks: { name: string; list: Cards; held?: Cards }[]
) {
  const owner = await stack.signIn(page);
  await page.goto(stack.entry);
  const ids: string[] = [];
  for (const { name, list } of decks)
    ids.push(
      await page.evaluate(
        async ([name, lines]) => {
          const response = await fetch("/api/riftbound/decks/import", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              name,
              lines,
              idempotency_key: crypto.randomUUID(),
            }),
          });
          return (await response.json()).location.id as string;
        },
        [
          name,
          Object.entries(list).map(([card, quantity]) => ({
            edition_id: editions[card],
            quantity: String(quantity),
          })),
        ] as const
      )
    );
  await stack.query(
    `WITH leaf AS (
       INSERT INTO location(id, owner_id, name, kind)
       VALUES (gen_random_uuid(), $1, 'Binder', 'storage_leaf') RETURNING id
     )
     INSERT INTO holding(owner_id, location_id, edition_id, quantity, version)
     SELECT $1, leaf.id, $2, 1, 1 FROM leaf`,
    [owner, editions[LEGEND]]
  );
  for (const [index, { held = {} }] of decks.entries())
    for (const [card, quantity] of Object.entries(held))
      await stack.query(
        "INSERT INTO holding(owner_id, location_id, edition_id, quantity, version) VALUES ($1, $2, $3, $4, 1)",
        [owner, ids[index], editions[card], quantity]
      );
  return ids;
}
const open = async (page: Page, hash: string) => {
  await page.goto("about:blank");
  await page.goto(stack.entry + hash);
};
const openBuilder = (page: Page, deck: string) =>
  open(page, `#riftbound:section=decks&deck=${deck}`);
const openDecks = (page: Page) => open(page, "#riftbound:section=decks");
const openCollection = (page: Page, deck: string) =>
  open(page, `#riftbound:section=collection&location=${deck}`);

const deckTab = (page: Page) => page.getByRole("tabpanel", { name: /^Deck/ });
/** The deck builder's two figures. */
const costLine = (page: Page) =>
  deckTab(page).getByText(/^(Checking prices…|.* · .*to complete.*)$/i);
const row = (page: Page, card: string) =>
  page.getByRole("button", { name: `Edit ${card} Normal`, exact: true });
const tile = (page: Page, name: string) =>
  page.getByRole("button", {
    name: new RegExp(`^${name} \\d+ cards in this Deck$`),
  });
const banner = (page: Page) =>
  page.getByRole("region", { name: "Deck banner" });
const isCost = (url: URL) =>
  /^\/api\/riftbound\/decks\/[^/]+\/cost$/.test(url.pathname);

/** Nothing says where a price came from, when, or why there is none. */
const saysNoMore = (page: Page) =>
  expect(page.locator("body")).not.toContainText(
    /tcgplayer|tcgcsv|no_price|no_quotes|updated|stale|\bago\b/i
  );
/** Holds the next cost answers, as the server gave them, until `release`. Later ones go through. */
async function holdCosts(page: Page, count = 1) {
  let release!: () => void;
  const released = new Promise<void>((resolve) => (release = resolve));
  const held: Promise<void>[] = [];
  let answered = 0;
  await page.route(isCost, async (route) => {
    if (held.length >= count) return route.continue();
    held.push(
      (async () => {
        const response = await route.fetch();
        answered += 1;
        await released;
        // The page may have given the read up.
        await route.fulfill({ response }).catch(() => undefined);
      })()
    );
  });
  return {
    answered: () => expect.poll(() => answered).toBe(count),
    release: async () => {
      release();
      await Promise.all(held);
    },
  };
}
/** Every text with a price in it that the page shows from now on. */
async function watchPrices(page: Page) {
  await page.evaluate(() => {
    const seen = new Set<string>();
    (window as unknown as { seen: Set<string> }).seen = seen;
    const read = () => {
      for (const text of document.body.innerText.match(/\$[\d,.]+ [^\n]*/g) ??
        [])
        seen.add(text);
    };
    read();
    new MutationObserver(read).observe(document.body, {
      subtree: true,
      childList: true,
      characterData: true,
    });
  });
  return () =>
    page.evaluate(() => [...(window as unknown as { seen: Set<string> }).seen]);
}

test.describe("on a tablet", () => {
  test.use({ viewport: { width: 900, height: 768 } });
  test("the Deck List stays put while the cost is checked", async ({
    page,
  }) => {
    const [deck] = await signIn(page, [{ name: "Ember", list: PRICED }]);
    const hold = await holdCosts(page);
    await openBuilder(page, deck);
    await hold.answered();
    await expect(costLine(page)).toHaveText(CHECKING);
    await expect(
      deckTab(page).getByRole("group", { name: "Standard result" })
    ).toContainText(/legal/i);
    const list = deckTab(page).getByRole("heading", { name: "Deck List" });
    const { y } = (await list.boundingBox())!;
    await hold.release();
    await expect(costLine(page)).toContainText("$12.45 deck");
    // On its own row under the counts, whatever the font's width.
    const counts = (await deckTab(page)
      .getByText(/^In This Deck/)
      .boundingBox())!;
    expect((await costLine(page).boundingBox())!.y).toBeGreaterThanOrEqual(
      counts.y + counts.height
    );
    expect((await list.boundingBox())!.y).toBe(y);
  });
});

for (const viewport of [
  { width: 1280, height: 800 },
  { width: 390, height: 844 },
]) {
  const at = `at ${viewport.width}`;
  test.describe(at, () => {
    test.use({ viewport });

    test(`the deck builder shows what the Deck costs, what completes it and each line's total, ${at}`, async ({
      page,
    }) => {
      const [priced, partly, none] = await signIn(page, [
        { name: "Ember", list: PRICED, held: { [UNIT]: 1 } },
        {
          name: "Frost",
          list: { ...PRICED, [UNPRICED]: 1 },
          held: { [UNIT]: 1, [LEGEND]: 1 },
        },
        { name: "Plain", list: { [UNPRICED]: 2 } },
      ]);
      await openBuilder(page, priced);
      await expect(costLine(page)).toHaveText(PRICED_LINE);
      await expect(row(page, UNIT)).toHaveAccessibleDescription(
        /^3 copies, 1 in this Deck, .* \$3\.75$/
      );
      await expect(row(page, RUNE)).toHaveAccessibleDescription(/ \$1\.20$/);
      await expectPageChecks(page, `a priced Deck ${at}`);
      await saysNoMore(page);

      // The Deck List and its lines follow an edit once it is saved.
      await row(page, UNIT).focus();
      await page.keyboard.press("Delete");
      await expect(costLine(page)).toHaveText(
        "$11.20 deck (16/16 priced) · $4.95 to complete (14/14 priced)"
      );
      await expect(row(page, UNIT)).toHaveAccessibleDescription(/ \$2\.50$/);

      await openBuilder(page, partly);
      // The Legend is in this Deck, so it is no longer to buy for it.
      await expect(costLine(page)).toHaveText(UNPRICED_LINE);
      const unpriced = row(page, UNPRICED);
      await expect(unpriced).toHaveAccessibleDescription(
        /not owned —?\s?No price$/
      );
      await expect(unpriced).toContainText("—");
      await expectPageChecks(page, `a Deck with an unpriced card ${at}`);

      await openBuilder(page, none);
      await expect(costLine(page)).toHaveText(
        "Deck: no prices yet · To complete: no prices yet"
      );
      await saysNoMore(page);
    });

    test(`each Deck of the Decks list shows its cost to complete, ${at}`, async ({
      page,
    }) => {
      await signIn(page, [
        { name: "Ember", list: PRICED, held: { [UNIT]: 1 } },
        { name: "Frost", list: { [UNIT]: 2, [UNPRICED]: 1 } },
        { name: "Plain", list: { [UNPRICED]: 2 } },
        { name: "Whole", list: { [UNIT]: 1 }, held: { [UNIT]: 1 } },
      ]);
      await page.evaluate(async () => {
        await fetch("/api/riftbound/decks", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            name: "Empty",
            idempotency_key: crypto.randomUUID(),
          }),
        });
      });
      let asked = 0;
      page.on("request", (request) => {
        if (isCost(new URL(request.url()))) asked += 1;
      });
      await openDecks(page);
      for (const [name, words] of [
        ["Ember", "$6.20 to complete (15/15 priced)"],
        ["Frost", "$2.50 to complete (2/3 priced)"],
        ["Plain", "To complete: no prices yet"],
        ["Whole", "$0.00 to complete"],
      ]) {
        await expect(tile(page, name)).toHaveAccessibleDescription(words);
        await expect(tile(page, name)).toContainText(words);
      }
      // An empty Deck has nothing to price, so nothing is said or asked about it.
      await expect(tile(page, "Empty")).toHaveText(/0 cards in this Deck$/);
      expect(asked).toBe(4);
      await expectPageChecks(page, `the Decks list with costs ${at}`);
      await saysNoMore(page);
    });

    test(`an open Deck in the Collection shows what its cards cost, its two figures and the way to the deck builder, ${at}`, async ({
      page,
    }) => {
      const [priced, partly, none] = await signIn(page, [
        { name: "Ember", list: PRICED, held: { [UNIT]: 1 } },
        {
          name: "Frost",
          list: { ...PRICED, [UNPRICED]: 1 },
          held: { [UNIT]: 1, [LEGEND]: 1, [UNPRICED]: 1 },
        },
        { name: "Plain", list: { [UNPRICED]: 2 } },
      ]);
      await openCollection(page, priced);
      const cost = banner(page).getByRole("region", {
        name: "Estimated Deck Cost",
      });
      await expect(cost).toContainText("$1.25 · 1/1 cards priced");
      await expect(cost).not.toContainText("Incomplete");
      await expect(banner(page)).toContainText(PRICED_LINE);
      await expectPageChecks(page, `an open Deck in the Collection ${at}`);
      await saysNoMore(page);

      // Copies that leave the Deck leave its cost.
      await page
        .getByRole("region", { name: "Collection results" })
        .getByRole("button", { name: new RegExp(`^${UNIT}`) })
        .click();
      if (viewport.width === 1280) {
        await page
          .getByRole("button", { name: "Actions", exact: true })
          .click();
        await page
          .getByRole("menuitem", { name: "Remove…", exact: true })
          .click();
      } else
        await page
          .getByRole("dialog")
          .getByRole("button", { name: "Remove…", exact: true })
          .click();
      await page
        .getByRole("dialog", { name: "Remove 1 Copy from Your Collection" })
        .getByRole("button", { name: "Remove 1 Copy", exact: true })
        .click();
      await expect(cost).toContainText("$0.00 · No cards");
      await expect(banner(page)).toContainText(
        "$7.45 to complete (16/16 priced)"
      );

      const link = banner(page).getByRole("link", {
        name: "Open in the Deck Builder",
      });
      await expect(link).toHaveAttribute(
        "href",
        new RegExp(`section=decks&deck=${priced}`)
      );
      await link.click();
      await expect(
        page.getByRole("heading", { level: 1, name: "Ember" })
      ).toBeVisible();
      await expect(costLine(page)).toContainText("$12.45 deck");

      await openCollection(page, partly);
      await expect(cost).toContainText(
        "$6.25 · 2/3 cards priced · Incomplete subtotal: 1 card without a price"
      );
      await openCollection(page, none);
      await expect(cost).toContainText("$0.00 · No cards");
      await expect(banner(page)).toContainText(
        "Deck: no prices yet · To complete: no prices yet"
      );
      // Only a Deck has one.
      await openCollection(page, "all");
      await expect(
        page.getByRole("region", { name: "Collection results" })
      ).toContainText("Frost");
      await expect(banner(page)).toHaveCount(0);
    });

    for (const read of ["failed", "late"])
      test(`a ${read} cost read says so and leaves the rest of each page working, ${at}`, async ({
        page,
      }) => {
        const [deck] = await signIn(page, [
          { name: "Ember", list: PRICED, held: { [UNIT]: 1 } },
          { name: "Frost", list: PRICED },
          { name: "Plain", list: PRICED },
        ]);
        await page.route(isCost, (route) =>
          // A late one is never answered: the page stops waiting by itself.
          read === "failed" ? route.abort() : undefined
        );
        await openBuilder(page, deck);
        const list = deckTab(page).getByRole("heading", { name: "Deck List" });
        if (read === "late") {
          await expect(costLine(page)).toHaveText(CHECKING);
          const { y } = (await list.boundingBox())!;
          await expect(costLine(page)).toHaveText(UNAVAILABLE);
          // The Deck List stayed where it was.
          expect((await list.boundingBox())!.y).toBe(y);
        } else await expect(costLine(page)).toHaveText(UNAVAILABLE);
        await expect(row(page, UNIT)).toHaveAccessibleDescription(/ \$3\.75$/);
        await row(page, UNIT).focus();
        await page.keyboard.press("Delete");
        await expect(row(page, UNIT)).toHaveAccessibleDescription(/ \$2\.50$/);
        await expect(page.locator("[data-save-status]")).toHaveText("Saved");
        await expect(costLine(page)).toHaveText(UNAVAILABLE);

        await openDecks(page);
        for (const name of ["Ember", "Frost", "Plain"])
          await expect(tile(page, name)).toHaveAccessibleDescription(
            "Price to complete unavailable",
            { timeout: 12_000 }
          );
        await expect(page.getByRole("alert")).toHaveCount(0);
        await tile(page, "Ember").click();
        await expect(row(page, UNIT)).toBeVisible();

        await openCollection(page, deck);
        await expect(banner(page)).toContainText("Price unavailable");
        await expect(banner(page)).toContainText(UNAVAILABLE);
        await expect(
          page
            .getByRole("region", { name: "Collection results" })
            .getByRole("button", { name: new RegExp(`^${UNIT}`) })
        ).toBeVisible();
        await expect(page.getByRole("alert")).toHaveCount(0);
      });

    test(`the cost of an earlier Deck List is never shown, ${at}`, async ({
      page,
    }) => {
      const [deck] = await signIn(page, [
        { name: "Ember", list: { [UNIT]: 1 }, held: { [UNIT]: 1 } },
      ]);
      let units = 1;
      /** Adds one Unit to the Deck List, open in the deck builder: once it is read, since an earlier one is on screen
       * until then. */
      const addOne = async () => {
        const listed = (count: number) =>
          expect(row(page, UNIT)).toHaveAccessibleDescription(
            new RegExp(`^${count} cop(y|ies),`)
          );
        await listed(units);
        await row(page, UNIT).hover();
        await page
          .getByRole("button", { name: `Add one ${UNIT} Normal`, exact: true })
          .click();
        await listed(++units);
        await expect(page.locator("[data-save-status]")).toHaveText("Saved");
      };

      // The deck builder: the read for one Unit answers after there are two.
      let hold = await holdCosts(page);
      await openBuilder(page, deck);
      await hold.answered();
      let seen = await watchPrices(page);
      await addOne();
      const two = "$2.50 deck (2/2 priced) · $1.25 to complete (1/1 priced)";
      await expect(costLine(page)).toHaveText(two);
      await hold.release();
      await expect(costLine(page)).toHaveText(two);
      expect(
        (await seen()).filter((text) => text.includes("$1.25 deck"))
      ).toEqual([]);
      await page.unroute(isCost);

      // The Decks list, left while its read was out and opened again after the edit.
      hold = await holdCosts(page);
      await openDecks(page);
      await hold.answered();
      await tile(page, "Ember").click();
      await expect(costLine(page)).toHaveText(two);
      await addOne();
      seen = await watchPrices(page);
      await page
        .getByRole("button", { name: "‹ All Decks", exact: true })
        .click();
      await expect(tile(page, "Ember")).toHaveAccessibleDescription(
        "$2.50 to complete (2/2 priced)"
      );
      await hold.release();
      // One already shown is dropped too, while the list is read again.
      await tile(page, "Ember").click();
      await addOne();
      await page
        .getByRole("button", { name: "‹ All Decks", exact: true })
        .click();
      await expect(tile(page, "Ember")).toHaveAccessibleDescription(
        "$3.75 to complete (3/3 priced)"
      );
      const shown = await seen();
      expect(
        shown.filter((text) => text.startsWith("$1.25 to complete"))
      ).toEqual([]);
      await page.unroute(isCost);

      // The Collection, left for the deck builder while its read was out.
      hold = await holdCosts(page);
      await openCollection(page, deck);
      await hold.answered();
      await banner(page)
        .getByRole("link", { name: "Open in the Deck Builder" })
        .click();
      await addOne();
      await expect(costLine(page)).toContainText("$6.25 deck");
      seen = await watchPrices(page);
      await page.goBack();
      await expect(banner(page)).toContainText(
        "$6.25 deck (5/5 priced) · $5.00 to complete (4/4 priced)"
      );
      await hold.release();
      await expect(banner(page)).toContainText("$6.25 deck (5/5 priced)");
      expect(
        (await seen()).filter((text) => text.startsWith("$5.00 deck"))
      ).toEqual([]);
    });
  });
}
