// The Riftbound card popup (#947) in the Catalog and in a deck builder's Library, against a disposable Riftbound database
// through the real gateway (web/tests/support/riftbound-stack.ts, which says what the stack proves).
import { expect, test, type Page } from "@playwright/test";
import { listAnyFormat } from "./support/catalog-filters";
import {
  startRiftboundStack,
  type RiftboundStack,
} from "./support/riftbound-stack";

test.describe.configure({ mode: "serial", timeout: 90_000 });
// A trace, screenshot or video would keep cookie headers and the OAuth callback URL (code and state) of the sign-in walk.
test.use({ trace: "off", screenshot: "off", video: "off" });
let stack: RiftboundStack;
let noSnapshot: string | undefined;
test.beforeAll(async () => {
  test.setTimeout(180_000);
  // Playwright's automatic page snapshot would hold the fake consent page's callback URL (see riftbound-connected.spec.ts).
  noSnapshot = process.env.PLAYWRIGHT_NO_COPY_PROMPT;
  process.env.PLAYWRIGHT_NO_COPY_PROMPT = "1";
  stack = await startRiftboundStack();
});
test.afterAll(async () => {
  if (noSnapshot === undefined) delete process.env.PLAYWRIGHT_NO_COPY_PROMPT;
  else process.env.PLAYWRIGHT_NO_COPY_PROMPT = noSnapshot;
  await stack?.stop();
});

const LEGEND = "Synthetic Legend, Keeper of the Long Name";
const open = async (page: Page, hash = "") => {
  await page.goto("about:blank");
  await page.goto(stack.entry + hash);
};
const popup = (page: Page) => page.getByRole("dialog");
const picker = (page: Page) =>
  popup(page).getByRole("group", { name: "Editions", exact: true });
const picked = (page: Page) => picker(page).locator('[aria-pressed="true"]');
/** The popup's ‹ N / M ›. */
const steps = (page: Page) =>
  popup(page).getByRole("group", { name: "Step through the results" });
const copies = (page: Page) =>
  popup(page).getByRole("list", { name: "Copies by location" });
/** The popup's facts, as label and value. */
const facts = (page: Page) =>
  popup(page)
    .locator("dl > div")
    .evaluateAll((rows) =>
      rows.map((row) => Array.from(row.children, (cell) => cell.textContent))
    );
/** Gives `owner` copies of an Edition in a Storage Leaf inside a Location of theirs, straight in the database. */
async function hold(
  owner: string,
  leaf: string,
  edition: string,
  quantity: number
) {
  await stack.query(
    "INSERT INTO inventory_owner(user_id) VALUES ($1) ON CONFLICT DO NOTHING",
    [owner]
  );
  await stack.query(
    `WITH shelf AS (
       INSERT INTO location(id, owner_id, name, kind)
       VALUES (gen_random_uuid(), $1, 'Shelf of ' || $2, 'organization') RETURNING id
     ), leaf AS (
       INSERT INTO location(id, owner_id, name, kind, parent_id)
       SELECT gen_random_uuid(), $1, $2, 'storage_leaf', id FROM shelf RETURNING id
     )
     INSERT INTO holding(owner_id, location_id, edition_id, quantity, version)
     SELECT $1, id, $3::uuid, $4, 1 FROM leaf`,
    [owner, leaf, edition, quantity]
  );
}
/** Nothing in the popup is wider than it, so a phone never scrolls it sideways. */
const fits = (page: Page) =>
  popup(page).evaluate((dialog) =>
    [dialog, ...dialog.querySelectorAll("*")].every(
      (element) =>
        element.classList.contains("sr-only") ||
        element.getBoundingClientRect().right <=
          dialog.getBoundingClientRect().right + 1
    )
  );

for (const width of [1280, 390]) {
  test.describe(`at ${width}`, () => {
    test.beforeEach(async ({ page }) => {
      await page.setViewportSize({ width, height: 844 });
    });

    test(`the popup shows what is known about a card and leaves the rest out at ${width}`, async ({
      page,
    }) => {
      stack.seed("populated");
      await stack.signIn(page);
      await open(page);
      await page
        .getByRole("button", { name: "Synthetic Dragon, 001/100, Foil" })
        .click();
      await expect(popup(page)).toHaveAccessibleName("Synthetic Dragon");
      await expect(popup(page).getByText("Foil · Epic")).toBeVisible();
      await expect
        .poll(() => facts(page))
        .toEqual([
          ["Domain", "Fury, Mind"],
          ["Card Type", "Unit"],
          ["Energy Cost", "5"],
          ["Power Cost", "2"],
          ["Might", "4"],
        ]);
      await expect(
        popup(page).getByText("TANK (I must be assigned combat damage first.)")
      ).toBeVisible();
      await expect(popup(page).getByText("• Draw 1.")).toBeVisible();

      // Foil and Normal are neighbours in the results. Stepping still moves on when the next one is already picked.
      await expect(steps(page)).toContainText(/2 \/ \d+/);
      await picker(page)
        .getByRole("button", { name: /^Normal/ })
        .click();
      await expect(picked(page)).toContainText("Normal");
      await expect(steps(page)).toContainText(/2 \/ \d+/);
      await page.keyboard.press("ArrowRight");
      await expect(steps(page)).toContainText(/3 \/ \d+/);
      await expect(picked(page)).toContainText("Normal");
      await page.keyboard.press("Escape");
      await expect(
        page.getByRole("button", { name: "Synthetic Dragon, 001/100, Normal" })
      ).toBeFocused();

      // A card the source says nothing about has no facts and no rules, and no word about them.
      await open(page, "#riftbound:search=Synthetic+Unit+02&view=catalog");
      await page
        .getByRole("button", { name: "Synthetic Unit 02, 004/100, Normal" })
        .click();
      await expect(picker(page)).toBeVisible();
      await expect.poll(() => facts(page)).toEqual([]);
      await expect(popup(page).getByText("Rules Text")).toHaveCount(0);
      // Legality is the one thing it says it doesn't know (#959).
      const legality = "Standard legality unknown";
      await expect(popup(page)).toContainText(legality);
      expect((await popup(page).innerText()).replace(legality, "")).not.toMatch(
        /unknown|null|none/i
      );
    });

    test(`a card with many versions stays short, and picking one shows it at ${width}`, async ({
      page,
    }) => {
      const made = stack.seed("versions");
      await stack.signIn(page);
      await open(page, "#riftbound:search=101%2F100&view=catalog");
      const metal = page.getByRole("button", {
        name: `${LEGEND} (Metal) (Prize Wall), 101/100, Normal`,
      });
      await metal.focus();
      await page.keyboard.press("Enter");
      await expect(popup(page)).toHaveAccessibleName(
        `${LEGEND} (Metal) (Prize Wall)`
      );
      // The seller's note is in this version's stored text.
      await expect(
        popup(page).getByText("When you play a HIDDEN card, draw 1.")
      ).toBeVisible();
      await expect(popup(page)).not.toContainText("Disclaimer");
      await expect(picked(page)).toContainText("Metal, Prize Wall · Normal");
      await expect(picker(page).getByRole("button")).toHaveCount(5);
      await expect.poll(() => fits(page)).toBe(true);

      const all = popup(page).getByRole("button", {
        name: "Show All 25 Editions",
      });
      await all.focus();
      await page.keyboard.press("Enter");
      await expect(picker(page).getByRole("button")).toHaveCount(25);
      const fewer = popup(page).getByRole("button", {
        name: "Show Fewer Editions",
      });
      await expect(fewer).toBeFocused();
      await expect.poll(() => fits(page)).toBe(true);

      const signature = picker(page).getByRole("button", {
        name: /^Signature · Foil/,
      });
      await signature.focus();
      await page.keyboard.press("Enter");
      await expect(popup(page)).toHaveAccessibleName(`${LEGEND} (Signature)`);
      await expect(signature).toHaveAttribute("aria-pressed", "true");
      await expect(signature).toBeFocused();
      const signed = made[`${LEGEND} (Signature)|199*/100`][0];
      await expect(page).toHaveURL((url) =>
        url.hash.includes(`edition=${signed}`)
      );
      // The popup's place in the results stays the card that was opened, and closing goes back to it.
      await page.keyboard.press("Escape");
      await expect(popup(page)).toBeHidden();
      await expect(metal).toBeFocused();
      await expect(page).toHaveURL((url) => !url.hash.includes(signed));

      // The address opens the Edition that was picked.
      await open(page, `#riftbound:edition=${signed}&view=catalog`);
      await expect(popup(page)).toHaveAccessibleName(`${LEGEND} (Signature)`);
      await expect(picked(page)).toContainText("Signature · Foil");
    });

    test(`copies and Locations are the signed-in collector's own at ${width}`, async ({
      page,
      browser,
    }) => {
      const made = stack.seed("populated");
      const [normal, foil] = made["Synthetic Dragon|001/100"];
      const other = await browser.newContext();
      try {
        const stranger = await stack.signIn(await other.newPage());
        await hold(stranger, "Stranger Binder", normal, 9);
        await hold(stranger, "Stranger Box", foil, 8);
        const me = await stack.signIn(page);
        await hold(me, "Binder 10", foil, 2);
        await hold(me, "Binder 2", foil, 1);
        await open(page, `#riftbound:edition=${normal}&view=catalog`);
        await expect(picked(page)).toHaveText(/^Normal.*Not owned$/);
        await expect(
          popup(page).getByText("You don't own this Edition yet.")
        ).toBeVisible();
        await picker(page).getByRole("button", { name: /^Foil/ }).click();
        await expect(picked(page)).toHaveText(/^Foil.*3 owned$/);
        await expect(popup(page).getByText("3 copies owned")).toBeVisible();
        await expect(copies(page).getByRole("listitem")).toHaveText(
          [
            "2 in Shelf of Binder 10 / Binder 10",
            "1 in Shelf of Binder 2 / Binder 2",
          ].reverse()
        );
        await expect(popup(page)).not.toContainText("Stranger");
      } finally {
        await other.close();
      }
    });

    test(`a card in the deck builder's Library opens the same popup at ${width}`, async ({
      page,
    }) => {
      const made = stack.seed("versions");
      const me = await stack.signIn(page);
      const plain = made[`${LEGEND}|101/100`][0];
      await hold(me, "Binder", plain, 2);
      await open(page, "#riftbound:section=decks&deck=new&deckTab=library");
      const library = page.getByRole("tabpanel", { name: "Library" });
      // These cards are in no set the Standard rules have.
      await listAnyFormat(library);
      await library
        .getByRole("searchbox", { name: "Search the library" })
        .fill("101/100");
      const tile = library.getByRole("button", {
        name: `${LEGEND}, 101/100, Foil`,
        exact: true,
      });
      await tile.focus();
      await page.keyboard.press("Enter");
      await expect(popup(page)).toHaveAccessibleName(LEGEND);
      await expect
        .poll(() => facts(page))
        .toEqual([
          ["Domain", "Calm, Order"],
          ["Card Type", "Legend"],
        ]);
      await expect(copies(page)).toHaveText("2 in Shelf of Binder / Binder");
      await expect.poll(() => fits(page)).toBe(true);

      // The Deck List steps change the Edition that is picked.
      const list = popup(page).getByRole("group", { name: "Deck List copies" });
      await expect(list).toContainText("0 on Deck List");
      // The new Deck can't be created at first: the popup says so and tries again.
      let refused = false;
      await page.route("**/api/riftbound/decks", (route) => {
        if (route.request().method() !== "POST" || refused)
          return route.fallback();
        refused = true;
        return route.abort();
      });
      await list.getByRole("button", { name: /^\+1/ }).click();
      const failure = popup(page).getByRole("alert");
      await expect(failure).toContainText("The Deck couldn't be created.");
      await expect(page.getByRole("alert")).toHaveCount(1);
      await failure.getByRole("button", { name: "Retry" }).click();
      await expect(failure).toHaveCount(0);
      await expect(list).toContainText("1 on Deck List");
      await picker(page)
        .getByRole("button", { name: /^Alternate Art/ })
        .click();
      await expect(list).toContainText("0 on Deck List");
      await list.getByRole("button", { name: /^\+1/ }).click();
      await expect(list).toContainText("1 on Deck List");
      await expect
        .poll(() =>
          stack.query(
            "SELECT edition_id::text AS edition, quantity::text AS quantity FROM deck_list_line WHERE owner_id = $1",
            [me]
          )
        )
        .toHaveLength(2);
      await page.keyboard.press("Escape");
      await expect(popup(page)).toBeHidden();
      await expect(tile).toBeFocused();

      // After a step, closing goes back to the card it moved to.
      await page.keyboard.press("Enter");
      await page.keyboard.press("ArrowRight");
      await expect(popup(page)).toHaveAccessibleName(`${LEGEND} (Champion)`);
      await page.keyboard.press("Escape");
      await expect(
        library.getByRole("button", {
          name: `${LEGEND} (Champion), 101/100, Foil`,
          exact: true,
        })
      ).toBeFocused();
    });
  });
}
