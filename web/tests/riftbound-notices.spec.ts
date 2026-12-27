// Riot's two required notices on every Riftbound page (#1094), signed in and signed out, against a disposable migrated
// Riftbound database through the real gateway (web/tests/support/riftbound-stack.ts).
import { expect, test, type Page } from "@playwright/test";
import { expectPageChecks } from "./support/page-check";
import {
  startRiftboundStack,
  type RiftboundStack,
} from "./support/riftbound-stack";

test.describe.configure({ mode: "serial", timeout: 120_000 });
// A trace, screenshot or video would keep the OAuth callback URL and the session of the sign-in walk.
test.use({ trace: "off", screenshot: "off", video: "off" });
let stack: RiftboundStack;
let noSnapshot: string | undefined;
test.beforeAll(async () => {
  test.setTimeout(180_000);
  noSnapshot = process.env.PLAYWRIGHT_NO_COPY_PROMPT;
  process.env.PLAYWRIGHT_NO_COPY_PROMPT = "1";
  stack = await startRiftboundStack();
  // More cards than one step of the Catalog holds.
  stack.seed("many");
});
test.afterAll(async () => {
  if (noSnapshot === undefined) delete process.env.PLAYWRIGHT_NO_COPY_PROMPT;
  else process.env.PLAYWRIGHT_NO_COPY_PROMPT = noSnapshot;
  await stack?.stop();
});

// Riot's wording. Change it only when Riot's own pages change: https://www.riotgames.com/en/legal, section 6, and
// https://developer.riotgames.com/policies/general.
const NOTICES = [
  `PrizeCheck was created under Riot Games' "Legal Jibber Jabber" policy using assets owned by Riot Games. Riot Games does not endorse or sponsor this project.`,
  "PrizeCheck isn't endorsed by Riot Games and doesn't reflect the views or opinions of Riot Games or anyone officially involved in producing or managing Riot Games properties. Riot Games, and all associated properties are trademarks or registered trademarks of Riot Games, Inc.",
];
const notices = (page: Page) =>
  page.getByRole("region", { name: "Riot Games notices" });
const heading = (page: Page, name: string) =>
  page.getByRole("heading", { level: 1, name, exact: true });
const open = async (page: Page, hash = "") => {
  await page.goto("about:blank");
  await page.goto(stack.entry + hash);
};

/** Both notices are on screen, in full and in the open: no bar, header or list is over any of their lines. `reveal`
 * brings them there, again if the page has grown since. */
async function expectReadable(page: Page, reveal = async () => {}) {
  await expect(notices(page).getByRole("paragraph")).toHaveText(NOTICES);
  await expect(async () => {
    await reveal();
    const covered = await notices(page).evaluate((element) =>
      [...element.querySelectorAll("p")].flatMap((notice) => {
        const range = document.createRange();
        range.selectNodeContents(notice);
        return [...range.getClientRects()]
          .filter((line) => {
            const at = document.elementFromPoint(
              line.left + line.width / 2,
              line.top + line.height / 2
            );
            return at !== notice;
          })
          .map((line) => `${line.top}: ${notice.textContent}`);
      })
    );
    expect(covered).toEqual([]);
  }).toPass({ timeout: 15_000 });
}
/** On screen as the page opens, above the cards, where a list that grows can't push it away. */
async function expectAtTop(page: Page) {
  await expectReadable(page);
  expect(await page.evaluate(() => window.scrollY)).toBe(0);
}
/** After everything else on the page, and clear of the phone's tab bar once scrolled to. */
async function expectAtEnd(page: Page) {
  await expectReadable(page, () =>
    page.evaluate(() =>
      window.scrollTo(0, document.documentElement.scrollHeight)
    )
  );
  const content = (await page.getByRole("main").boundingBox())!;
  const notice = (await notices(page).boundingBox())!;
  expect(notice.y).toBeGreaterThanOrEqual(content.y + content.height);
}

for (const width of [1280, 390]) {
  test.describe(`at ${width}`, () => {
    test.use({ viewport: { width, height: 844 } });

    test(`every page shows Riot's notices signed in at ${width}`, async ({
      page,
    }) => {
      await stack.signIn(page);

      await open(page);
      await expect(
        page
          .getByRole("region", { name: "Catalog results" })
          .getByRole("listitem")
          .first()
      ).toBeVisible();
      await expectAtTop(page);
      await expectPageChecks(page, `Catalog with Riot's notices at ${width}`);

      await open(page, "#riftbound:section=collection");
      await expect(heading(page, "All Owned")).toBeVisible();
      await expectAtTop(page);

      // On a wide window the notices keep to the Catalog's column.
      if (width === 1280) {
        await page.setViewportSize({ width: 1600, height: 844 });
        await open(page);
        const title = await heading(page, "Catalog").boundingBox();
        const text = await notices(page).locator("p").first().boundingBox();
        expect(Math.abs(text!.x - title!.x)).toBeLessThanOrEqual(1);
        await page.setViewportSize({ width, height: 844 });
      }

      await open(page, "#riftbound:section=decks&deck=new&deckTab=library");
      await expect(
        page.getByRole("searchbox", { name: "Search the library" })
      ).toBeVisible();
      await expectAtTop(page);
      // The Library and the Deck are tabs of one page, so the notices keep their place between them.
      await page.getByRole("tab", { name: /^Deck/ }).click();
      await expect(
        page.getByText("This Deck is empty. Add cards from the Library.")
      ).toBeVisible();
      await expectAtTop(page);

      for (const [hash, name] of [
        ["#riftbound:section=decks", "Decks"],
        ["#riftbound:section=decks&deck=&want=", "Decks"],
        ["#riftbound:section=settings", "Settings"],
        ["#riftbound:view=home", "Riftbound"],
        ["#riftbound:section=import", "Import Your Collection"],
      ]) {
        await open(page, hash);
        await expect(heading(page, name)).toBeVisible();
        await expect(
          page.locator("[data-page-loading]").filter({ visible: true })
        ).toHaveCount(0);
        await expectAtEnd(page);
      }

      // The import's review has a bar of its own at the bottom, which the notices follow.
      await page.getByRole("tab", { name: "Paste", exact: true }).click();
      await page
        .getByRole("textbox", { name: "Your List", exact: true })
        .fill(
          Array.from({ length: 40 }, (_, n) => `1 No Such Card ${n}`).join("\n")
        );
      await page
        .getByRole("button", { name: "Review Import", exact: true })
        .click();
      await expect(heading(page, "Review Import")).toBeVisible();
      await expectAtEnd(page);
    });

    test(`the page shows Riot's notices signed out at ${width}`, async ({
      page,
    }) => {
      await open(page);
      await expect(page.getByText("Sign in to see the Catalog.")).toBeVisible();
      await expectAtTop(page);
      await open(page, "#riftbound:view=home");
      await expect(heading(page, "Riftbound")).toBeVisible();
      await expectAtEnd(page);
    });
  });
}
