// Friends in Riftbound's header (#1126) against a disposable migrated Riftbound database through the real gateway
// (web/tests/support/riftbound-stack.ts), which serves Pokémon's pages and API too: two collectors, each in a browser of
// their own, and one record of Friends, Friend Requests and Blocks that both games show and change.
// social-friends.spec.ts, social-unfriend.spec.ts and social-blocks.spec.ts cover Pokémon alone, on a gateway with
// Riftbound off, and game-switch.spec.ts how the header fits.
import { randomInt, randomUUID } from "node:crypto";
import {
  expect,
  test,
  type Browser,
  type BrowserContext,
  type Page,
} from "@playwright/test";
import { Pool } from "pg";
import { layerEntryGone } from "./support/layers";
import {
  api,
  befriend,
  hold,
  loanStep,
  seedCatalog,
  type Editions,
} from "./support/loans";
import { expectPageChecks } from "./support/page-check";
import {
  startRiftboundStack,
  type RiftboundStack,
} from "./support/riftbound-stack";
import { sectionToggle } from "./support/settings";
import { expectTouchTarget } from "./support/touch-target";
import { forTradeLeaf, propose, tradeStep } from "./support/trades";

test.describe.configure({ mode: "default", timeout: 120_000 });
// A trace, screenshot or video would keep cookie headers and the OAuth callback URL (code and state) of the sign-in walk.
test.use({
  trace: "off",
  screenshot: "off",
  video: "off",
  actionTimeout: 15_000,
});
let stack: RiftboundStack;
/** Pokémon's own database, which holds the shared record. */
let pool: Pool;
let sprite: string;
let cards: Editions;
let noSnapshot: string | undefined;
test.beforeAll(async () => {
  test.setTimeout(180_000);
  // Playwright's automatic page snapshot keeps the fake consent page's callback URL; off for this file's tests.
  noSnapshot = process.env.PLAYWRIGHT_NO_COPY_PROMPT;
  process.env.PLAYWRIGHT_NO_COPY_PROMPT = "1";
  pool = new Pool({ connectionString: process.env.DATABASE_URL });
  stack = await startRiftboundStack();
  sprite = stack.seed("populated")["Alpha Sprite|P-7"][0];
  cards = seedCatalog();
});
test.afterAll(async () => {
  if (noSnapshot === undefined) delete process.env.PLAYWRIGHT_NO_COPY_PROMPT;
  else process.env.PLAYWRIGHT_NO_COPY_PROMPT = noSnapshot;
  await pool?.end();
  await stack?.stop();
});
let others: BrowserContext[] = [];
test.afterEach(async () => {
  for (const context of others) await context.close();
  others = [];
});

type Game = "pokemon" | "riftbound";
type Collector = { page: Page; id: string; name: string; handle: string };

const phone = (page: Page) => page.viewportSize()!.width < 640;
const friendsButton = (page: Page, name = "Friends") =>
  page.getByRole("button", { name, exact: true });
const drawer = (page: Page) => page.getByRole("dialog", { name: "Friends" });
const press = (page: Page, name: string) =>
  drawer(page).getByRole("button", { name, exact: true }).click();
const status = (page: Page) => drawer(page).getByRole("status");
const problem = (page: Page) => drawer(page).getByRole("alert");
const result = (page: Page) =>
  drawer(page).getByRole("group", { name: "Search result" });
// "Your Friends" first: it shows only once the lists are read, so a list missing after it really is missing.
const LISTS = ["Your Friends", "Friend Requests", "Requests Sent"] as const;
const list = (page: Page, name: (typeof LISTS)[number]) =>
  drawer(page).getByRole("region", { name, exact: true });
const pageTitle = (page: Page) => page.getByRole("heading", { level: 1 });
/** Consonants only, which never spell a word the name filter refuses. */
const newHandle = () =>
  `ash_${Array.from({ length: 12 }, () => "bcdfghjklmnpqrstvwxz"[randomInt(20)]).join("")}`;

/** A command to either game's API as the page's collector. */
async function command(
  page: Page,
  method: "PUT" | "POST",
  path: string,
  data: object = {}
) {
  const response = await page.request.fetch(`${stack.origin}${path}`, {
    method,
    headers: { origin: stack.origin },
    data: { ...data, idempotency_key: randomUUID() },
  });
  expect(response.ok(), path).toBe(true);
  return response.json();
}

/** Signs a new collector in on `page`, with a Display Name and a Handle of their own. */
async function collector(page: Page, name: string): Promise<Collector> {
  await page
    .context()
    .route(/^https:\/\/assets\.tcgdex\.net\//, (route) => route.abort());
  const id = await stack.signIn(page, "/riftbound");
  const handle = newHandle();
  await command(page, "PUT", "/api/profile/display-name", {
    display_name: name,
  });
  await command(page, "PUT", "/api/profile/handle", { handle });
  return { page, id, name, handle };
}

/** Another new collector, in a browser of their own, `width` wide. */
async function another(browser: Browser, name: string, width: number) {
  const context = await browser.newContext({
    viewport: { width, height: 844 },
  });
  others.push(context);
  return collector(await context.newPage(), name);
}

/** Loads Riftbound at an address of its own. */
async function open(page: Page, hash = "", entry = stack.entry) {
  await page.goto("about:blank");
  await page.goto(entry + hash);
}

/** Loads a game's page, which reads Friends again. */
const load = (page: Page, game: Game) =>
  game === "riftbound" ? open(page) : page.goto(`${stack.origin}/decks`);

async function openFriends(page: Page, name = "Friends") {
  await friendsButton(page, name).click();
  await expect(drawer(page)).toBeVisible();
}

/**
 * Loads each game, whose button must be named `button`, and expects its drawer to list exactly these: one person's row
 * in each list given, and nobody in the others. Leaves Riftbound's drawer open.
 */
async function expectInBoth(
  page: Page,
  button: string,
  rows: Partial<Record<(typeof LISTS)[number], string>>
) {
  for (const game of ["pokemon", "riftbound"] as const) {
    await load(page, game);
    await openFriends(page, button);
    for (const name of LISTS) {
      const row = rows[name];
      if (row) {
        await expect(list(page, name).getByRole("listitem")).toHaveCount(1);
        await expect(list(page, name)).toContainText(row);
      } else if (name === "Your Friends")
        await expect(list(page, name)).toContainText("No Friends yet.");
      else await expect(list(page, name)).toHaveCount(0);
    }
    // Riftbound has no page for a Friend's Collection.
    await expect(
      drawer(page).getByRole("button", { name: /Collection$/ })
    ).toHaveCount(game === "pokemon" && rows["Your Friends"] ? 1 : 0);
  }
}

/** Looks a Handle up under Add in the open drawer. */
async function find(page: Page, handle: string) {
  const field = drawer(page).getByRole("textbox", { name: "Their Handle" });
  if (!(await field.isVisible())) await press(page, "Add");
  await field.fill(handle);
  await press(page, "Find");
}

/** Finds a collector by Handle in the open drawer and sends them a Friend Request. */
async function request(page: Page, to: Collector) {
  await find(page, to.handle);
  await expect(result(page)).toContainText(`${to.name} @${to.handle}`);
  await result(page)
    .getByRole("button", { name: "Send Friend Request" })
    .click();
}

/** Chooses Remove Friend or Block in someone's ⋯ and returns the question it asks. */
async function ask(
  page: Page,
  name: string,
  action: "Remove Friend" | "Block"
) {
  await press(page, `More for ${name}`);
  await page.getByRole("menuitem", { name: action, exact: true }).click();
  return drawer(page).getByText(
    action === "Block" ? /^Block .+\?/ : /^Remove .+ as a Friend\?/
  );
}

/** What the API answered the POST that `act` sends to `path`: all that a refused collector could tell apart. */
async function answerTo(page: Page, path: string, act: () => Promise<void>) {
  const answered = page.waitForResponse(
    (response) =>
      response.url().endsWith(path) && response.request().method() === "POST"
  );
  await act();
  const response = await answered;
  return { status: response.status(), body: await response.json() };
}

/** Everything the two can have open in Pokémon, made over the API: what ending the friendship cancels, and `half`, a
 * Trade `other` has confirmed, which stays. */
async function openBusiness(ash: Collector, other: Collector) {
  const iono = cards["PAL 185"];
  const arven = cards["SVI 166"];
  await hold(other.page, await forTradeLeaf(other.page, "Shelf"), iono, 4);
  await befriend(ash.page, other.page);
  const swap = () => propose(other.page, ash.id, [[iono, 1]], [[arven, 1]]);
  const proposal = await swap();
  const accepted = await swap();
  await tradeStep(ash.page, accepted, "accept");
  const half = await propose(other.page, ash.id, [[iono, 1]], []);
  await tradeStep(ash.page, half, "accept");
  await tradeStep(other.page, half, "confirm-swap");
  const loan: string = (
    await api(ash.page, "POST", "/api/loans", {
      lender_id: other.id,
      lines: [{ edition_id: iono, quantity: "1" }],
      deck_id: null,
      idempotency_key: randomUUID(),
    })
  ).thread_id;
  await loanStep(other.page, loan, "accept", {
    lines: [{ edition_id: iono, promised: "1" }],
  });
  return { proposal, accepted, half, loan };
}

const tab = (page: Page, name: string) =>
  page
    .getByRole("navigation", {
      name: phone(page) ? "Mobile navigation" : "Main navigation",
    })
    .getByRole("button", { name, exact: true });

for (const width of [1280, 390]) {
  test.describe(`at ${width}`, () => {
    test.beforeEach(async ({ page }) => {
      await page.setViewportSize({ width, height: 844 });
    });

    test(`both games show one list of Friends and Friend Requests, which either changes, at ${width}`, async ({
      page,
      browser,
    }) => {
      const misty = await another(browser, "Misty W", width);
      const ash = await collector(page, "Ash K");
      const fromAsh = `Ash K @${ash.handle} · wants to be Friends`;
      const fromMisty = `Misty W @${misty.handle} · wants to be Friends`;

      // Ash finds Misty by her Handle in Riftbound and asks.
      await load(page, "riftbound");
      await openFriends(page);
      await expect(list(page, "Your Friends")).toContainText("No Friends yet.");
      await find(page, newHandle());
      await expect(problem(page)).toHaveText("No collector has that Handle.");
      await request(page, misty);
      await expect(status(page)).toHaveText("Friend Request sent to Misty W.");
      await expect(result(page)).toContainText(
        "You've sent Misty W a Friend Request."
      );
      await expect(result(page)).toBeFocused();
      await expect(list(page, "Requests Sent")).toContainText("Misty W");
      await expectPageChecks(page, "Riftbound's Friends drawer, Add open");

      // Misty's badge and drawer show it in both games, and she declines in Riftbound.
      if (phone(misty.page)) {
        await load(misty.page, "riftbound");
        const button = friendsButton(misty.page, "Friends, 1 request");
        await expectTouchTarget(button);
        for (const narrow of [390, 320]) {
          await misty.page.setViewportSize({ width: narrow, height: 844 });
          await expect(button).toBeInViewport({ ratio: 1 });
          await expect
            .poll(() =>
              misty.page
                .getByRole("banner")
                .evaluate(
                  (header) =>
                    Math.max(
                      header.scrollWidth,
                      document.documentElement.scrollWidth
                    ) - innerWidth
                )
            )
            .toBeLessThanOrEqual(0);
        }
        await misty.page.setViewportSize({ width, height: 844 });
      }
      await expectInBoth(misty.page, "Friends, 1 request", {
        "Friend Requests": fromAsh,
      });
      await expectPageChecks(misty.page, "Riftbound's Friends, a request");
      await press(misty.page, "Decline Ash K");
      await expect(status(misty.page)).toHaveText("Friend Request declined.");
      await expect(list(misty.page, "Friend Requests")).toHaveCount(0);

      // Ash's request is gone, and he can't ask again yet.
      await expectInBoth(page, "Friends", {});
      await request(page, misty);
      await expect(problem(page)).toHaveText(
        "You can send another request later."
      );

      // Misty asks him in Pokémon, and withdraws in Riftbound.
      await load(misty.page, "pokemon");
      await openFriends(misty.page);
      await request(misty.page, ash);
      await expect(status(misty.page)).toHaveText(
        "Friend Request sent to Ash K."
      );
      await expectInBoth(page, "Friends, 1 request", {
        "Friend Requests": fromMisty,
      });
      await expectInBoth(misty.page, "Friends", {
        "Requests Sent": `Ash K @${ash.handle} · request sent`,
      });
      await press(misty.page, "Withdraw request to Ash K");
      await expect(status(misty.page)).toHaveText("Friend Request withdrawn.");
      await expectInBoth(page, "Friends", {});

      // She asks once more, and Ash accepts in Riftbound.
      await request(misty.page, ash);
      await expect(status(misty.page)).toHaveText(
        "Friend Request sent to Ash K."
      );
      await load(page, "riftbound");
      await openFriends(page, "Friends, 1 request");
      await press(page, "Accept Misty W");
      await expect(status(page)).toHaveText("You and Misty W are now Friends.");
      await expect(
        drawer(page).getByRole("heading", { name: "Your Friends" })
      ).toBeFocused();
      await press(page, "Close Friends");
      await expect(friendsButton(page)).toBeVisible();
      await expectInBoth(misty.page, "Friends", {
        "Your Friends": `Ash K @${ash.handle}`,
      });
      await expectInBoth(page, "Friends", {
        "Your Friends": `Misty W @${misty.handle}`,
      });

      // With no Loan or Trade open, Remove Friend only asks.
      for (const game of ["pokemon", "riftbound"] as const) {
        await load(page, game);
        await openFriends(page);
        const question = await ask(page, "Misty W", "Remove Friend");
        await expectPageChecks(page, `${game}'s Remove Friend question`);
        await expect(question).toHaveText("Remove Misty W as a Friend?");
        await press(page, "Cancel");
        await expect(
          drawer(page).getByRole("button", { name: "More for Misty W" })
        ).toBeFocused();
      }
      await ask(page, "Misty W", "Remove Friend");
      await press(page, "Remove");
      await expect(status(page)).toHaveText("Misty W is no longer a Friend.");
      await expectInBoth(page, "Friends", {});
      await expectInBoth(misty.page, "Friends", {});
    });

    test(`Remove Friend and Block in Riftbound list the Loans and Trades in Pokémon they cancel, and cancel them, at ${width}`, async ({
      page,
      browser,
    }) => {
      // Three collectors, everything two of them can have open, and every item read after: slow on a loaded host.
      test.slow();
      const misty = await another(browser, "Misty W", width);
      const brock = await another(browser, "Brock Stone", width);
      const ash = await collector(page, "Ash K");
      await hold(page, await forTradeLeaf(page, "Box"), cards["SVI 166"], 4);
      for (const { other, action, lead, confirm, done } of [
        {
          other: misty,
          action: "Remove Friend",
          lead: "Remove Misty W as a Friend?",
          confirm: "Remove",
          done: "Misty W is no longer a Friend.",
        },
        {
          other: brock,
          action: "Block",
          lead: "Block Brock Stone? They won't be told.",
          confirm: "Block",
          done: "Blocked Brock Stone. They aren't told.",
        },
      ] as const) {
        const { proposal, accepted, half, loan } = await openBusiness(
          ash,
          other
        );
        // Pokémon's question lists them as it always has.
        await load(page, "pokemon");
        await openFriends(page);
        await expect(await ask(page, other.name, action)).toHaveText(
          `${lead} This cancels 1 open Loan that hasn't been handed over, 1 Trade Proposal and 1 Trade that hasn't been swapped. 1 Trade that one of you has confirmed stays open so it can finish.`
        );
        await press(page, "Cancel");
        // Riftbound's says whose they are.
        await load(page, "riftbound");
        await openFriends(page);
        await expect(await ask(page, other.name, action)).toHaveText(
          `${lead} In Pokémon, this cancels 1 open Loan that hasn't been handed over, 1 Trade Proposal and 1 Trade that hasn't been swapped. 1 Trade that one of you has confirmed stays open so it can finish.`
        );
        await expectPageChecks(page, `Riftbound's ${action} question`);
        await press(page, confirm);
        await expect(status(page)).toHaveText(done);
        await expect(list(page, "Your Friends")).toContainText(
          "No Friends yet."
        );

        for (const [path, title] of [
          [`/loans/${loan}`, "You cancelled this Loan"],
          [`/trades/${proposal}`, "You cancelled this Trade"],
          [`/trades/${accepted}`, "You cancelled this Trade"],
          [`/trades/${half}`, `${other.name} confirmed the swap`],
        ]) {
          await page.goto(stack.origin + path);
          await expect(pageTitle(page)).toHaveText(title);
        }
        // The other collector reads only that Ash cancelled each.
        await expectInBoth(other.page, "Friends", {});
        await load(other.page, "pokemon");
        await other.page.getByRole("button", { name: /^Inbox/ }).click();
        const inbox = other.page.getByRole("dialog", { name: "Inbox" });
        for (const [text, count] of [
          [/Ash K cancelled this Trade/, 2],
          [/Ash K cancelled this Loan/, 1],
        ] as const)
          await expect(inbox.getByRole("link", { name: text })).toHaveCount(
            count
          );
        await expect(inbox).not.toContainText(/block/i);
      }
    });

    test(`a suspended collector can't ask from Riftbound, and nothing tells a Blocked one why nobody is there, at ${width}`, async ({
      page,
      browser,
    }) => {
      const misty = await another(browser, "Misty W", width);
      const ash = await collector(page, "Ash K");
      const requests = "/api/social/friend-requests";
      const send = () =>
        result(misty.page)
          .getByRole("button", { name: "Send Friend Request" })
          .click();
      await load(misty.page, "riftbound");
      await openFriends(misty.page);
      await find(misty.page, ash.handle);
      await expect(result(misty.page)).toContainText("Ash K");

      const suspend = (at: string) =>
        pool.query(
          `UPDATE collector_profile SET suspended_at=${at} WHERE user_id=$1`,
          [misty.id]
        );
      await suspend("now()");
      expect((await answerTo(misty.page, requests, send)).status).toBe(403);
      await expect(problem(misty.page)).toHaveText(
        "Your account can't send Friend Requests right now."
      );
      await expectInBoth(page, "Friends", {});
      await suspend("NULL");

      // Her page still shows Ash as she found him when he blocks her, from a request she sent elsewhere.
      await command(misty.page, "POST", requests, { collector_id: ash.id });
      await load(page, "riftbound");
      await openFriends(page, "Friends, 1 request");
      await expect(await ask(page, "Misty W", "Block")).toHaveText(
        "Block Misty W? They won't be told."
      );
      await press(page, "Block");
      await expect(status(page)).toHaveText(
        "Blocked Misty W. They aren't told."
      );
      await expect(list(page, "Friend Requests")).toHaveCount(0);

      // Every answer she gets is the one for a collector who doesn't exist.
      const nobody = await misty.page.request.post(stack.origin + requests, {
        headers: { origin: stack.origin },
        data: { collector_id: randomUUID(), idempotency_key: randomUUID() },
      });
      expect(nobody.status()).toBe(404);
      expect(await answerTo(misty.page, requests, send)).toEqual({
        status: 404,
        body: await nobody.json(),
      });
      await expect(problem(misty.page)).toHaveText(
        "That collector can't be found anymore."
      );
      await expectInBoth(misty.page, "Friends", {});
      const answers = [];
      for (const handle of [newHandle(), ash.handle]) {
        answers.push(
          await answerTo(misty.page, "/api/social/lookup", () =>
            find(misty.page, handle)
          )
        );
        await expect(problem(misty.page)).toHaveText(
          "No collector has that Handle."
        );
      }
      expect(answers[0].status).toBe(404);
      expect(answers[1]).toEqual(answers[0]);
      // The drawer's own "Privacy and Blocked" link is the one mention allowed.
      await expect(drawer(misty.page)).not.toContainText(
        /(?<!Privacy and )Block/
      );
    });

    test(`Back closes Friends and stays on the page, and Privacy and Blocked opens Riftbound's Settings there, at ${width}`, async ({
      page,
    }) => {
      await stack.signIn(page, "/riftbound");
      await command(page, "POST", "/api/riftbound/decks", { name: "Annie" });
      await open(page);
      const title = (name: string) =>
        page.getByRole("heading", { level: 1, name, exact: true });
      const places = [
        { go: async () => {}, there: title("Catalog") },
        {
          go: () => tab(page, "Collection").click(),
          there: title("All Owned"),
        },
        { go: () => tab(page, "Decks").click(), there: title("Decks") },
        {
          go: () => page.getByRole("button", { name: /Annie/ }).first().click(),
          there: page.getByRole("button", { name: "More Deck actions" }),
        },
        {
          go: async () => {
            await page
              .getByRole("button", { name: "Account", exact: true })
              .click();
            await page
              .getByRole(phone(page) ? "button" : "menuitem", {
                name: "Settings",
                exact: true,
              })
              .click();
          },
          there: title("Settings"),
        },
      ];
      const visited: string[] = [];
      for (const { go, there } of places) {
        await go();
        await expect(there).toBeVisible();
        await layerEntryGone(page);
        const address = page.url();
        expect(visited).not.toContain(address);
        visited.push(address);
        await openFriends(page);
        await page.goBack();
        await expect(drawer(page)).toHaveCount(0);
        await expect(page).toHaveURL(address);
        await expect(there).toBeVisible();
        await expect(friendsButton(page)).toBeFocused();
        // Closed another way, it leaves no step behind.
        await openFriends(page);
        await page.keyboard.press("Escape");
        await expect(drawer(page)).toHaveCount(0);
        await layerEntryGone(page);
      }

      const heading = page.getByRole("heading", {
        level: 2,
        name: "Privacy",
        exact: true,
      });
      const toggle = sectionToggle(page, "Privacy");
      const toPrivacy = async () => {
        await openFriends(page);
        await press(page, "Privacy and Blocked");
        await expect(drawer(page)).toHaveCount(0);
        await expect(page).toHaveURL(/section=settings&settings=privacy&/);
        await layerEntryGone(page);
        await expect(heading).toBeFocused();
        await expect(heading).toBeInViewport({ ratio: 1 });
        await expect(toggle).toHaveAttribute("aria-expanded", "true");
      };
      // From Settings itself, opened with every section folded.
      await toPrivacy();
      await page.goBack();
      // One Back for each page: no drawer left a step behind.
      for (const address of visited.slice(1).reverse()) {
        await expect(page).toHaveURL(address);
        if (address !== visited[1]) await page.goBack();
      }
      // From the Collection, then twice more at Privacy's own address with the section folded since.
      await expect(title("All Owned")).toBeVisible();
      await toPrivacy();
      const privacy = page.url();
      for (const again of ["once", "twice"]) {
        await toggle.click();
        await expect(toggle, again).toHaveAttribute("aria-expanded", "false");
        await toPrivacy();
        await expect(page).toHaveURL(privacy);
      }
      await page.goBack();
      await expect(page).toHaveURL(visited[1]);
      await page.goBack();
      await expect(page).toHaveURL(visited[0]);
    });

    test(`a page brought back after a change of account shows nothing of the last collector's Friends, at ${width}`, async ({
      page,
      browser,
    }) => {
      const misty = await another(browser, "Misty W", width);
      const ash = await collector(page, "Ash K");
      await command(misty.page, "POST", "/api/social/friend-requests", {
        collector_id: ash.id,
      });
      await load(page, "riftbound");
      await openFriends(page, "Friends, 1 request");
      await expect(list(page, "Friend Requests")).toContainText("Misty W");
      const field = drawer(page).getByRole("textbox", { name: "Their Handle" });
      await press(page, "Add");
      await field.fill(misty.handle);

      // Someone else signs in, in another tab of the same browser.
      await page.context().clearCookies();
      const gary = await page.context().newPage();
      await stack.signIn(gary, "/riftbound");
      await gary.close();
      // Playwright's Chromium keeps no page for Back to bring back, so the page is told it was.
      await page.evaluate(() => {
        for (const type of ["pagehide", "pageshow"])
          window.dispatchEvent(
            new PageTransitionEvent(type, { persisted: true })
          );
      });
      await expect(friendsButton(page)).toBeVisible();
      await expect(drawer(page)).toHaveCount(0);
      await layerEntryGone(page);
      await openFriends(page);
      await expect(list(page, "Your Friends")).toContainText("No Friends yet.");
      await expect(list(page, "Friend Requests")).toHaveCount(0);
      await press(page, "Add");
      await expect(field).toHaveValue("");
      await expect(page.locator("body")).not.toContainText("Misty W");
    });
  });
}

test("with Pokémon's API stopped, Friends says so and Riftbound's Collection still works, at 1280 and 390", async ({
  page,
}) => {
  const alone = await stack.withoutPokemon();
  await stack.signIn(page, "/riftbound");
  const tree = await page.request.get(
    `${stack.origin}/api/riftbound/location-tree`
  );
  const { locations } = (await tree.json()) as {
    locations: { id: string; name: string }[];
  };
  await command(page, "POST", "/api/riftbound/holdings/batch", {
    location_id: locations.find(({ name }) => name === "Unsorted")!.id,
    items: [{ edition_id: sprite, quantity: "2" }],
  });
  const copies = page
    .getByRole("region", { name: "Collection results" })
    .getByRole("button", { name: /Alpha Sprite/ });
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await open(page, "#riftbound:section=collection", alone.entry);
    await expect(copies).toHaveCount(2);
    await openFriends(page);
    await expect(problem(page)).toHaveText(
      "Your Friends are temporarily unavailable. Please retry."
    );
    await expect(list(page, "Your Friends")).toHaveCount(0);
    await expectPageChecks(
      page,
      `Riftbound's Friends unavailable, at ${width}`
    );
    await press(page, "Close Friends");
    await layerEntryGone(page);
    await tab(page, "Catalog").click();
    await expect(copies).toHaveCount(0);
    await tab(page, "Collection").click();
    await expect(copies).toHaveCount(2);
    await expect(page.getByRole("alert")).toHaveCount(0);
  }
  // Pokémon's API being back is a new visit's read.
  await load(page, "riftbound");
  await openFriends(page);
  await expect(list(page, "Your Friends")).toContainText("No Friends yet.");
});
