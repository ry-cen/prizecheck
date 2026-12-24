// A card's standing in Standard (#959) in the card popup, and the filter that keeps only legal cards, in the Catalog and a
// deck builder's Library, against a disposable Riftbound database through the real gateway
// (web/tests/support/riftbound-stack.ts). The cards are made up, apart from Called Shot, which the rules file bans.
import { expect, test, type Locator, type Page } from "@playwright/test";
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
  stack.seed("standings");
});
test.afterAll(async () => {
  if (noSnapshot === undefined) delete process.env.PLAYWRIGHT_NO_COPY_PROMPT;
  else process.env.PLAYWRIGHT_NO_COPY_PROMPT = noSnapshot;
  await stack?.stop();
});

/** The cards as their tiles name them, in Catalog order. */
const BANNED = "Called Shot, RAD 002/167, Normal";
const OVERNUMBERED = "Called Shot (Overnumbered), RAD 300/167, Normal";
const KEEPER = "Synthetic Keeper, RAD 001/167, Normal";
const PROMO = "Synthetic Keeper (Metal) (Prize Wall), LGC SP1/005, Metal";
const RUNE = "Synthetic Rune, RAD 004/167, Normal";
const UNRECORDED = "Unrecorded Card, RAD 003/167, Normal";
const EVERY = [BANNED, OVERNUMBERED, KEEPER, PROMO, RUNE, UNRECORDED];
const LEGAL = [KEEPER, PROMO, RUNE];

const popup = (page: Page) => page.getByRole("dialog");
const legality = (page: Page) =>
  popup(page).getByRole("list", { name: "Legality", exact: true });
const reason = (page: Page) => popup(page).getByText(/^Banned in Standard/);
const choice = (page: Page, name: string) =>
  page
    .getByRole("radiogroup", { name: "Format", exact: true })
    .getByRole("radio", { name, exact: true });
const filters = (page: Page) =>
  page.getByRole("button", { name: /^Filters(, \d+ active)?$/ });
/** Nothing in the popup is wider than it, so a phone never scrolls it sideways. */
const fits = (page: Page) =>
  popup(page).evaluate((dialog) =>
    [dialog, ...dialog.querySelectorAll("*")].every(
      (box) =>
        box.getBoundingClientRect().right <=
        dialog.getBoundingClientRect().right + 1
    )
  );
const pick = (page: Page, version: string) =>
  popup(page)
    .getByRole("group", { name: "Editions", exact: true })
    .getByRole("button", { name: version })
    .click();

for (const [width, height] of [
  [1440, 900],
  [390, 844],
]) {
  test.describe(`at ${width}`, () => {
    test.beforeEach(async ({ page }) => {
      await page.setViewportSize({ width, height });
      await stack.signIn(page);
      await page.goto(stack.entry);
    });

    /** Exactly these cards are listed, whichever page shows them. */
    async function expectListed(within: Locator, names: string[]) {
      for (const name of EVERY)
        await expect(
          within.getByRole("button", { name, exact: true })
        ).toHaveCount(names.includes(name) ? 1 : 0);
    }
    const results = (page: Page) =>
      page.getByRole("region", { name: "Catalog results", exact: true });
    const openCard = (page: Page, name: string) =>
      results(page).getByRole("button", { name, exact: true }).click();

    test(`the popup says whether a card is legal, and since when it is banned, at ${width}`, async ({
      page,
    }) => {
      await expectListed(results(page), EVERY);
      await openCard(page, KEEPER);
      await expect(legality(page)).toHaveText("Standard: Legal");
      await expect(reason(page)).toHaveCount(0);
      expect(await fits(page)).toBe(true);
      // The promo is in a set the rules don't list; its name is legal through the plain card.
      await pick(page, "Metal, Prize Wall");
      await expect(popup(page)).toHaveAccessibleName(
        "Synthetic Keeper (Metal) (Prize Wall)"
      );
      await expect(legality(page)).toHaveText("Standard: Legal");
      await page.keyboard.press("Escape");

      await openCard(page, BANNED);
      for (const version of ["Normal", "Overnumbered"]) {
        if (version === "Overnumbered") await pick(page, version);
        await expect(legality(page)).toHaveText("Standard: Not legal");
        await expect(reason(page)).toHaveText(
          "Banned in Standard since March 31, 2026"
        );
        expect(await fits(page)).toBe(true);
      }
      await page.keyboard.press("Escape");

      await openCard(page, UNRECORDED);
      await expect(
        popup(page).getByText("Standard legality unknown", { exact: true })
      ).toBeVisible();
      await expect(legality(page)).toHaveCount(0);
      expect(await fits(page)).toBe(true);
    });

    test(`Legal in Standard keeps only legal cards, with the other filters and in the address, at ${width}`, async ({
      page,
    }) => {
      await expectListed(results(page), EVERY);
      await filters(page).click();
      await expect(choice(page, "Any")).toBeChecked();
      await choice(page, "Any").focus();
      await page.keyboard.press("ArrowRight");
      await expect(choice(page, "Legal in Standard")).toBeChecked();
      await expect(choice(page, "Legal in Standard")).toBeFocused();
      await expectListed(results(page), LEGAL);
      const type = page.getByRole("radiogroup", { name: "Card Type" });
      await type.getByRole("radio", { name: "Rune", exact: true }).click();
      await expectListed(results(page), [RUNE]);
      await type.getByRole("radio", { name: "Spell", exact: true }).click();
      await expect(
        page.getByRole("button", { name: "Clear Filters" }).last()
      ).toBeVisible();
      await expectListed(results(page), []);
      await type.getByRole("radio", { name: "Any", exact: true }).click();
      await expectListed(results(page), LEGAL);

      await page.reload();
      await expectListed(results(page), LEGAL);
      await expect(filters(page)).toHaveAccessibleName("Filters, 1 active");
      await page
        .getByRole("button", { name: "Remove filter: Legal in Standard" })
        .click();
      await expectListed(results(page), EVERY);
    });

    test(`a deck builder's Library starts on Legal in Standard and has the same popup at ${width}`, async ({
      page,
    }) => {
      await page.goto("about:blank");
      await page.goto(
        `${stack.entry}#riftbound:section=decks&deck=new&deckTab=library`
      );
      const library = page.getByRole("tabpanel", { name: "Library" });
      await expectListed(library, LEGAL);
      await expect(filters(page)).toHaveAccessibleName("Filters, 1 active");
      await filters(page).click();
      await expect(choice(page, "Legal in Standard")).toBeChecked();
      await choice(page, "Any").click();
      await expectListed(library, EVERY);
      await library.getByRole("button", { name: BANNED, exact: true }).click();
      await expect(legality(page)).toHaveText("Standard: Not legal");
      await expect(reason(page)).toBeVisible();
      expect(await fits(page)).toBe(true);
    });
  });
}
