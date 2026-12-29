// The header's game switch and Riftbound's account menu (#943), at desktop and phone widths.
//
// With Riftbound on: both games' real pages at one origin, from the Riftbound stack (support/riftbound-stack.ts), whose
// gateway also reaches the worker's Pokémon API. With Riftbound off: the worker's ordinary stack, whose gateway has no
// Riftbound, so Pokémon's header must be the one it had before the switch.
import { expect, test, type Locator, type Page } from "@playwright/test";
import {
  startRiftboundStack,
  type RiftboundStack,
} from "./support/riftbound-stack";
import { signInAsOwner } from "./support/sign-in";
import { expectTouchTarget } from "./support/touch-target";

test.describe.configure({ mode: "serial", timeout: 90_000 });
// A trace, screenshot or video would keep cookie headers and the OAuth callback URL (code and state) of the sign-in walk.
test.use({ trace: "off", screenshot: "off", video: "off" });

const ORIGIN = process.env.TEST_ORIGIN || "http://localhost:5173";
const WIDTHS = [1280, 390];
type Game = "Pokémon" | "Riftbound";

const header = (page: Page) =>
  page.getByRole("banner").filter({ visible: true });
const gameSwitch = (page: Page, game: Game) =>
  header(page).getByRole("button", { name: `Game: ${game}`, exact: true });
const account = (page: Page) =>
  header(page).getByRole("button", { name: "Account", exact: true });
const heading = (page: Page, name: string) =>
  page.getByRole("heading", { level: 1, name, exact: true });
/** The names of the header's visible buttons, in order. */
const buttons = (page: Page) =>
  header(page)
    .getByRole("button")
    .evaluateAll((all) => all.map((each) => each.getAttribute("aria-label")));

/** Opens the switch, checks that `from` is the chosen game, and chooses `to`. */
async function choose(page: Page, from: Game, to: Game) {
  await gameSwitch(page, from).click();
  const menu = page.getByRole("menu", { name: `Game: ${from}` });
  await expect(menu.getByRole("menuitemradio")).toHaveText([
    "Pokémon",
    "Riftbound",
  ]);
  await expect(menu.getByRole("menuitemradio", { checked: true })).toHaveText(
    from
  );
  await menu.getByRole("menuitemradio", { name: to }).click();
  await expect(menu).toHaveCount(0);
}

/** Doubles every font-size token, as a reader's 200% text size setting does; fixed pixel sizes stay. */
async function doubleText(page: Page) {
  await page.addStyleTag({
    content: `:root, :root * { ${[
      ["2xs", 10],
      ["xs", 11],
      ["sm", 12],
      ["control", 13],
      ["md", 14],
      ["lg", 18],
      ["xl", 24],
    ]
      .map(
        ([name, px]) => `--font-size-${name}: ${Number(px) * 2}px !important;`
      )
      .join(" ")} }`,
  });
}

/** The header keeps every control inside the screen, none over another, and adds no sideways scroll. */
async function expectHeaderFits(page: Page, what: string) {
  const width = page.viewportSize()!.width;
  const found = await header(page).evaluate((element) => ({
    overflow: element.scrollWidth - element.clientWidth,
    boxes: [...element.querySelectorAll("button, a")]
      .filter((each) => each.getClientRects().length > 0)
      .map((each) => {
        const { left, right, top, bottom } = each.getBoundingClientRect();
        const name = each.getAttribute("aria-label") ?? each.textContent;
        return { name, left, right, top, bottom };
      }),
  }));
  expect(found.overflow, what).toBeLessThanOrEqual(0);
  for (const [index, box] of found.boxes.entries()) {
    expect(box.left, `${what}: ${box.name}`).toBeGreaterThanOrEqual(0);
    expect(box.right, `${what}: ${box.name}`).toBeLessThanOrEqual(width + 0.5);
    for (const other of found.boxes.slice(index + 1))
      expect(
        box.right <= other.left + 0.5 ||
          other.right <= box.left + 0.5 ||
          box.bottom <= other.top + 0.5 ||
          other.bottom <= box.top + 0.5,
        `${what}: ${box.name} and ${other.name} overlap`
      ).toBe(true);
  }
}

/** Turns a filter on from Collection's phone header, whose button then counts it. */
async function filterByCategory(page: Page) {
  await page.setViewportSize({ width: 390, height: 844 });
  await header(page)
    .getByRole("button", { name: "Filters & Display", exact: true })
    .click();
  const drawer = page.getByRole("dialog", { name: "Filters & Display" });
  await drawer.getByLabel("Category", { exact: true }).selectOption("Trainer");
  await page.keyboard.press("Escape");
  await expect(
    header(page).getByRole("button", { name: "Filters & Display, 1 active" })
  ).toBeVisible();
}

test.describe("with Riftbound on", () => {
  let stack: RiftboundStack;
  let noSnapshot: string | undefined;
  test.beforeAll(async () => {
    test.setTimeout(180_000);
    // Playwright's automatic page snapshot would hold the fake consent page's callback URL (riftbound-connected.spec.ts).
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
  const at = (path: string) => `${stack.origin}${path}`;
  const riftboundNavigation = (page: Page): Locator =>
    page
      .getByRole("navigation", { name: /^(Main|Mobile) navigation$/ })
      .filter({ visible: true });

  for (const width of WIDTHS) {
    test(`the switch opens the other game both ways, and Back and reload stay in the game at ${width}`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 844 });
      await stack.signIn(page);
      await page.goto(at("/collection"));
      await expect(heading(page, "All Owned")).toBeVisible();
      await expect(gameSwitch(page, "Pokémon")).toBeVisible();
      await page
        .getByRole("navigation", { name: "Main views" })
        .getByRole("link", { name: "Decks", exact: true })
        .click();
      await expect(heading(page, "Decks")).toBeVisible();
      await expect(gameSwitch(page, "Pokémon")).toBeVisible();
      expect((await buttons(page)).slice(-4)).toEqual([
        "Game: Pokémon",
        "Inbox",
        "Friends",
        "Account",
      ]);
      if (width === 390) await expectTouchTarget(gameSwitch(page, "Pokémon"));

      await choose(page, "Pokémon", "Pokémon");
      await expect(page).toHaveURL(at("/decks"));
      await choose(page, "Pokémon", "Riftbound");
      await expect(page).toHaveURL((url) => url.pathname === "/riftbound");
      await expect(heading(page, "Catalog")).toBeVisible();
      if (width === 390) await expectTouchTarget(gameSwitch(page, "Riftbound"));
      await page.reload();
      await expect(gameSwitch(page, "Riftbound")).toBeVisible();
      await riftboundNavigation(page)
        .getByRole("button", { name: "Decks", exact: true })
        .click();
      await expect(heading(page, "Decks")).toBeVisible();
      await page.goBack();
      await expect(heading(page, "Catalog")).toBeVisible();
      await expect(gameSwitch(page, "Riftbound")).toBeVisible();

      await choose(page, "Riftbound", "Pokémon");
      await expect(page).toHaveURL(at("/collection"));
      await expect(heading(page, "All Owned")).toBeVisible();
      await page.reload();
      await expect(gameSwitch(page, "Pokémon")).toBeVisible();
      await page
        .getByRole("navigation", { name: "Main views" })
        .getByRole("link", { name: "Catalog", exact: true })
        .click();
      await expect(page).toHaveURL(at("/catalog"));
      await page.goBack();
      await expect(page).toHaveURL(at("/collection"));
      await expect(gameSwitch(page, "Pokémon")).toBeVisible();
    });

    test(`Riftbound's account menu signs out, without asking about queued cards, at ${width}`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 844 });
      const dialogs: string[] = [];
      page.on("dialog", (dialog) => {
        dialogs.push(dialog.type());
        void dialog.dismiss();
      });
      await stack.signIn(page);
      await page.goto(at("/riftbound"));
      await expect(
        riftboundNavigation(page).getByRole("button", { name: "Collection" })
      ).toBeVisible();
      await page
        .getByRole("region", { name: "Catalog results" })
        .getByRole("button", { name: "One more Alpha Sprite OGN P-7 Normal" })
        .click();
      await expect(
        page.getByRole("region", { name: "Add to a Location" })
      ).toBeVisible();

      await account(page).click();
      if (width === 390) {
        const sheet = page.getByRole("dialog", { name: "Account" });
        await expect(sheet.getByRole("listitem")).toHaveText([
          "Settings",
          "Sign Out",
        ]);
        await sheet.getByRole("button", { name: "Sign Out" }).click();
      } else {
        const menu = page.getByRole("menu", { name: "Account" });
        await expect(menu.getByRole("menuitem")).toHaveText([
          "Settings",
          "Sign Out",
        ]);
        await menu.getByRole("menuitem", { name: "Sign Out" }).click();
      }
      await expect(page).toHaveURL(at("/sign-in?next=/riftbound"));
      // Signing in again returns to Riftbound.
      await expect(
        page.getByRole("link", { name: "Continue with Google" })
      ).toHaveAttribute("href", /next=(\/|%2F)riftbound/);
      expect(dialogs).toEqual([]);
      const session = await page.request.get(at("/auth/session"));
      expect(await session.json()).toMatchObject({ signedIn: false });

      await page.goto(at("/riftbound"));
      await expect(gameSwitch(page, "Riftbound")).toBeVisible();
      await expect(page.getByText("Sign in to see the Catalog.")).toBeVisible();
      await expect(
        riftboundNavigation(page).getByRole("button", { name: "Collection" })
      ).toHaveCount(0);
      await expect(account(page)).toHaveCount(0);
    });
  }

  test("both games' headers fit at every width, and on a phone with text at 200%", async ({
    page,
  }) => {
    await stack.signIn(page);
    for (const [path, game] of [
      ["/collection", "Pokémon"],
      ["/decks", "Pokémon"],
      ["/riftbound", "Riftbound"],
    ] as const) {
      await page.setViewportSize({ width: 1280, height: 844 });
      await page.goto(at(path));
      if (path === "/collection") await filterByCategory(page);
      for (const width of [1280, 1101, 1100, 761, 390, 375, 320]) {
        await page.setViewportSize({ width, height: 844 });
        await expect(gameSwitch(page, game)).toBeVisible();
        await expect(account(page)).toBeVisible();
        await expectHeaderFits(page, `${path} at ${width}`);
      }
      await doubleText(page);
      for (const width of [375, 320]) {
        await page.setViewportSize({ width, height: 844 });
        await expectHeaderFits(page, `${path} at ${width}, text at 200%`);
      }
    }
  });

  test("Riftbound's phone header has the switch as an icon and the whole PrizeCheck name, signed out and with 12 Friend Requests", async ({
    page,
  }) => {
    const brand = header(page).getByRole("button", {
      name: "PrizeCheck",
      exact: true,
    });
    const expectWhole = async (what: string) => {
      for (const width of [390, 375, 360, 320]) {
        await page.setViewportSize({ width, height: 844 });
        await expect(gameSwitch(page, "Riftbound")).toHaveText("");
        await expectTouchTarget(gameSwitch(page, "Riftbound"));
        const cut = await brand.evaluate((button) =>
          Math.max(
            ...[button, ...button.querySelectorAll("*")].map(
              (each) => each.scrollWidth - each.clientWidth
            )
          )
        );
        expect.soft(cut, `${what} at ${width}`).toBeLessThanOrEqual(0);
        await expectHeaderFits(page, `${what} at ${width}`);
        expect(
          await page.evaluate(
            () =>
              document.documentElement.scrollWidth -
              document.documentElement.clientWidth
          ),
          `${what} at ${width}`
        ).toBeLessThanOrEqual(0);
      }
    };
    await page.goto(at("/riftbound"));
    await expect(page.getByRole("link", { name: "Sign In" })).toBeVisible();
    await expect(account(page)).toHaveCount(0);
    await expectWhole("signed out");

    await stack.signIn(page);
    await page.route("**/api/social/friends", (route) =>
      route.fulfill({
        json: {
          friends: [],
          sent: [],
          received: Array.from({ length: 12 }, (_, n) => ({
            collector_id: `c${n}`,
            handle: `ash_${n}`,
            display_name: `Ash ${n}`,
          })),
        },
      })
    );
    await page.goto(at("/riftbound"));
    await expect(
      header(page).getByRole("button", { name: "Friends, 12 requests" })
    ).toHaveText("12");
    await expectWhole("with 12 Friend Requests");

    await page.setViewportSize({ width: 1280, height: 844 });
    await expect(gameSwitch(page, "Riftbound")).toHaveText("Riftbound");
  });
});

test.describe("with Riftbound off", () => {
  for (const width of WIDTHS)
    test(`Pokémon's header has no switch and only the actions it had, and Riftbound's page is not there, at ${width}`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 844 });
      const answer = page.waitForResponse((response) =>
        response.url().endsWith("/auth/riftbound")
      );
      await signInAsOwner(page, "/decks");
      expect((await answer).status()).toBe(404);
      await expect(heading(page, "Decks")).toBeVisible();
      const names = await buttons(page);
      expect(names).toHaveLength(3);
      expect(names[0]).toMatch(/^Inbox/);
      expect(names[1]).toMatch(/^Friends/);
      expect(names[2]).toBe("Account");
      const page404 = await page.goto(`${ORIGIN}/riftbound`);
      expect(page404!.status()).toBe(404);
    });
});
