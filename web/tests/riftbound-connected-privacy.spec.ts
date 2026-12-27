// Privacy in the connected Riftbound Settings page (#1093) against a disposable migrated Riftbound database through the
// real gateway (web/tests/support/riftbound-stack.ts), which serves Pokémon's pages and API too: the Handle, Display
// Name, Invite Link and Blocked Collectors are one record, shown and changed in either game. A Handle changes once in
// 30 days, so every test signs in new collectors. social-profile.spec.ts and social-blocks.spec.ts cover Pokémon alone,
// on a gateway with Riftbound off.
import { randomInt, randomUUID } from "node:crypto";
import {
  expect,
  test,
  type Browser,
  type Locator,
  type Page,
} from "@playwright/test";
import { expectPageChecks } from "./support/page-check";
import {
  startRiftboundStack,
  type RiftboundStack,
} from "./support/riftbound-stack";
import { openSettingsSection, sectionToggle } from "./support/settings";
import { expectTouchTarget } from "./support/touch-target";

test.describe.configure({ mode: "serial", timeout: 120_000 });
// A trace, screenshot or video would keep cookie headers and the OAuth callback URL (code and state) of the sign-in walk.
test.use({ trace: "off", screenshot: "off", video: "off" });
let stack: RiftboundStack;
let sprite: string;
let noSnapshot: string | undefined;
test.beforeAll(async () => {
  test.setTimeout(180_000);
  // Playwright's automatic page snapshot keeps the fake consent page's callback URL; off for this file's tests.
  noSnapshot = process.env.PLAYWRIGHT_NO_COPY_PROMPT;
  process.env.PLAYWRIGHT_NO_COPY_PROMPT = "1";
  stack = await startRiftboundStack();
  sprite = stack.seed("populated")["Alpha Sprite|P-7"][0];
});
test.afterAll(async () => {
  if (noSnapshot === undefined) delete process.env.PLAYWRIGHT_NO_COPY_PROMPT;
  else process.env.PLAYWRIGHT_NO_COPY_PROMPT = noSnapshot;
  await stack?.stop();
});

type Game = "riftbound" | "pokemon";
const HANDLE_TRIES_PER_HOUR = 10; // api/app/core/social/profile.py

const phone = (page: Page) => page.viewportSize()!.width < 640;
const privacy = (page: Page) => page.getByRole("region", { name: "Privacy" });
const blocked = (page: Page) =>
  page.getByRole("region", { name: "Blocked Collectors" });
const field = (page: Page, name: string) =>
  privacy(page).getByRole("textbox", { name, exact: true });
const button = (page: Page, name: string) =>
  privacy(page).getByRole("button", { name, exact: true });
const title = (page: Page) =>
  page.getByRole("heading", { level: 1, name: "Settings", exact: true });
/** Consonants only, which never spell a word the name filter refuses. */
const newHandle = () =>
  `ash_${Array.from({ length: 12 }, () => "bcdfghjklmnpqrstvwxz"[randomInt(20)]).join("")}`;

/** Loads Riftbound at an address of its own. */
async function open(page: Page, hash = "", entry = stack.entry) {
  await page.goto("about:blank");
  await page.goto(entry + hash);
}
const settingsAt = (section: string) =>
  `#riftbound:section=settings&settings=${section}`;

/** Loads a game's Settings, which reads again, with Privacy open and its fields there. */
async function openPrivacy(page: Page, game: Game) {
  if (game === "riftbound") await open(page, "#riftbound:section=settings");
  else await page.goto(`${stack.origin}/settings`);
  await openSettingsSection(page, "Privacy");
  await expect(field(page, "Handle")).toBeVisible();
}

async function save(
  page: Page,
  name: "Display Name" | "Handle",
  value: string
) {
  await field(page, name).fill(value);
  await button(page, name === "Handle" ? "Save Handle" : "Save Name").click();
  await expect(
    privacy(page)
      .getByRole("status")
      .filter({ hasText: `${name} saved.` })
  ).toBeVisible();
}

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

/** Another new collector, in a browser of their own, with a name and a Handle. */
async function another(browser: Browser, name: string) {
  const context = await browser.newContext();
  const page = await context.newPage();
  const id = await stack.signIn(page, "/riftbound");
  const handle = newHandle();
  await command(page, "PUT", "/api/profile/display-name", {
    display_name: name,
  });
  await command(page, "PUT", "/api/profile/handle", { handle });
  return { context, page, id, handle };
}

const tab = (page: Page, name: string) =>
  page
    .getByRole("navigation", {
      name: phone(page) ? "Mobile navigation" : "Main navigation",
    })
    .getByRole("button", { name, exact: true });

/** Presses an item of the account menu, or on a phone the account sheet. */
async function chooseAccount(page: Page, name: string) {
  await page.getByRole("button", { name: "Account", exact: true }).click();
  await (
    phone(page)
      ? page
          .getByRole("dialog", { name: "Account" })
          .getByRole("button", { name, exact: true })
      : page.getByRole("menuitem", { name, exact: true })
  ).click();
}

/** Reloads the page, which must ask first, and stays. */
async function expectReloadAsks(page: Page) {
  const asked = page.waitForEvent("dialog");
  void page.reload().catch(() => {});
  const prompt = await asked;
  expect(prompt.type()).toBe("beforeunload");
  await prompt.dismiss();
}

/** What a region shows, a line for each part. */
const lines = async (region: Locator) =>
  (await region.innerText()).split("\n").filter((line) => line.trim());

for (const width of [1280, 390]) {
  test.describe(`at ${width}`, () => {
    test.beforeEach(async ({ page }) => {
      await page.setViewportSize({ width, height: 844 });
    });

    test(`both games show one Display Name, Handle and Invite Link, and a change in either shows in the other, at ${width}`, async ({
      page,
      browser,
    }) => {
      await stack.signIn(page, "/riftbound");
      await open(page, "#riftbound:section=settings");
      const summary = sectionToggle(page, "Privacy");
      await expect(summary).toHaveAttribute("aria-expanded", "false");
      await expect(summary).toHaveAccessibleDescription(
        /^Shown as Collector \(@collector_[a-z0-9]{8}\)$/
      );
      await expect(page.getByRole("main").getByRole("heading")).toHaveText([
        /^Settings/,
        /^Decks/,
        /^Privacy/,
        /^Sign-Ins/,
      ]);
      await expectPageChecks(page, "Riftbound Settings with Privacy, folded");
      await openSettingsSection(page, "Privacy");
      await expect(blocked(page)).toContainText("You haven't blocked anyone.");
      await expect(blocked(page)).not.toContainText(/Friends|Near You/);
      await expect(privacy(page)).not.toContainText(
        /Hidden Locations|For Trade/i
      );
      await expectPageChecks(page, "Riftbound Settings with Privacy, open");
      if (phone(page)) {
        await expectTouchTarget(summary);
        for (const name of ["Copy Link", "Make a New Link"])
          await expectTouchTarget(button(page, name));
      }
      const values = async () => [
        await field(page, "Display Name").inputValue(),
        await field(page, "Handle").inputValue(),
        await field(page, "Your Invite Link").inputValue(),
      ];
      const first = await values();
      await openPrivacy(page, "pokemon");
      expect(await values()).toEqual(first);

      await openPrivacy(page, "riftbound");
      await save(page, "Display Name", "Ash K");
      await openPrivacy(page, "pokemon");
      await expect(field(page, "Display Name")).toHaveValue("Ash K");
      await save(page, "Display Name", "Ash Ketch");
      await openPrivacy(page, "riftbound");
      await expect(field(page, "Display Name")).toHaveValue("Ash Ketch");

      // A new Invite Link made in either game is the other's too, and the one before it stops working.
      const visitor = await browser.newContext();
      try {
        const guest = await visitor.newPage();
        const shows = async (link: string, heading: string) => {
          await guest.goto(link);
          await expect(guest.getByRole("heading", { level: 1 })).toHaveText(
            heading
          );
        };
        let link = first[2];
        await shows(link, "Ash Ketch invited you to PrizeCheck");
        for (const [game, other] of [
          ["riftbound", "pokemon"],
          ["pokemon", "riftbound"],
        ] as const) {
          await openPrivacy(page, game);
          await button(page, "Make a New Link").click();
          await page
            .getByRole("dialog", { name: "Make a new Invite Link?" })
            .getByRole("button", { name: "Make a New Link" })
            .click();
          await expect(field(page, "Your Invite Link")).not.toHaveValue(link);
          const fresh = await field(page, "Your Invite Link").inputValue();
          await openPrivacy(page, other);
          await expect(field(page, "Your Invite Link")).toHaveValue(fresh);
          await shows(link, "This link no longer works");
          await shows(fresh, "Ash Ketch invited you to PrizeCheck");
          link = fresh;
        }
      } finally {
        await visitor.close();
      }
    });

    for (const [game, other] of [
      ["riftbound", "pokemon"],
      ["pokemon", "riftbound"],
    ] as const)
      test(`a Handle changed in ${game} waits 30 days in ${other} too, at ${width}`, async ({
        page,
      }) => {
        await stack.signIn(page, "/riftbound");
        await openPrivacy(page, game);
        const chosen = newHandle();
        await save(page, "Handle", chosen);
        await openPrivacy(page, other);
        await expect(field(page, "Handle")).toHaveValue(chosen);
        const again = /You can change your Handle again on (.+?)\./;
        await expect(field(page, "Handle")).toHaveAccessibleDescription(again);
        await field(page, "Handle").fill(newHandle());
        await button(page, "Save Handle").click();
        await expect(privacy(page).getByRole("alert")).toHaveText(again);
        await openPrivacy(page, game);
        await expect(field(page, "Handle")).toHaveValue(chosen);
      });

    test(`a taken Handle is refused in both games, and its tries count together, at ${width}`, async ({
      page,
      browser,
    }) => {
      const misty = await another(browser, "Misty W");
      try {
        await stack.signIn(page, "/riftbound");
        const attempt = async () => {
          const answered = page.waitForResponse(
            (response) =>
              response.url().endsWith("/api/profile/handle") &&
              response.request().method() === "PUT"
          );
          await button(page, "Save Handle").click();
          return (await answered).status();
        };
        for (const game of ["riftbound", "pokemon"] as const) {
          await openPrivacy(page, game);
          const own = await field(page, "Handle").inputValue();
          await field(page, "Handle").fill(misty.handle);
          for (let tries = 0; tries < HANDLE_TRIES_PER_HOUR / 2; tries++) {
            expect(await attempt()).toBe(409);
            await expect(privacy(page).getByRole("alert")).toHaveText(
              "That Handle is taken. Try another."
            );
            await expect(button(page, "Save Handle")).toBeEnabled();
          }
          // Put back, so the next page load has nothing to ask about.
          await field(page, "Handle").fill(own);
        }
        for (const game of ["riftbound", "pokemon"] as const) {
          await openPrivacy(page, game);
          const own = await field(page, "Handle").inputValue();
          await field(page, "Handle").fill(newHandle());
          expect(await attempt()).toBe(429);
          await expect(privacy(page).getByRole("alert")).toHaveText(
            /^Too many tries\. Try again in \d+ minutes?\.$/
          );
          await field(page, "Handle").fill(own);
        }
      } finally {
        await misty.context.close();
      }
    });

    test(`a Blocked collector shows in Riftbound as in Pokémon, and Unblock there lifts it in both, at ${width}`, async ({
      page,
      browser,
    }) => {
      const misty = await another(browser, "Misty W");
      const brock = await another(browser, "Brock Stone");
      try {
        const ash = await stack.signIn(page, "/riftbound");
        // Misty asked to be Friends, so her Handle is known; Brock's isn't.
        await command(misty.page, "POST", "/api/social/friend-requests", {
          collector_id: ash,
        });
        for (const { id } of [misty, brock])
          await command(page, "POST", "/api/social/blocks", {
            collector_id: id,
          });
        await openPrivacy(page, "pokemon");
        await expect(blocked(page).getByRole("listitem")).toHaveCount(2);
        const pokemon = await lines(blocked(page));
        await openPrivacy(page, "riftbound");
        const rows = blocked(page).getByRole("listitem");
        await expect(rows).toHaveCount(2);
        expect(await lines(blocked(page))).toEqual(pokemon);
        expect((await rows.allInnerTexts()).join(" ")).toContain(
          `@${misty.handle}`
        );
        await expect(privacy(page)).not.toContainText(brock.handle);
        await expectPageChecks(page, "Riftbound Settings, Blocked Collectors");
        const unblock = (name: string) =>
          blocked(page).getByRole("button", { name: `Unblock ${name}` });
        if (phone(page)) await expectTouchTarget(unblock("Misty W"));

        await unblock("Misty W").click();
        await expect(blocked(page).getByRole("status")).toHaveText(
          "Unblocked Misty W."
        );
        await expect(rows).toHaveCount(1);
        await openPrivacy(page, "pokemon");
        await expect(rows).toHaveCount(1);
        await expect(rows).toContainText("Brock Stone");
        await openPrivacy(page, "riftbound");
        await unblock("Brock Stone").click();
        await expect(blocked(page)).toContainText(
          "You haven't blocked anyone."
        );
        await expect(
          blocked(page).getByRole("heading", { name: "Blocked Collectors" })
        ).toBeFocused();
        await openPrivacy(page, "pokemon");
        await expect(blocked(page)).toContainText(
          "You haven't blocked anyone. To block someone,"
        );
      } finally {
        await misty.context.close();
        await brock.context.close();
      }
    });

    test(`a half-typed Handle or Display Name survives leaving Settings, and closing the page asks first, at ${width}`, async ({
      page,
    }) => {
      await stack.signIn(page, "/riftbound");
      await openPrivacy(page, "riftbound");
      for (const [name, typed] of [
        ["Display Name", "Ash Ket"],
        ["Handle", "ash_ket"],
      ] as const) {
        const saved = await field(page, name).inputValue();
        await field(page, name).fill(typed);
        await tab(page, "Collection").click();
        await expect(title(page)).toHaveCount(0);
        await expect(tab(page, "Collection")).toBeFocused();
        await expectReloadAsks(page);
        await page.goBack();
        await expect(title(page)).toBeFocused();
        await expect(field(page, name)).toHaveValue(typed);
        await tab(page, "Catalog").click();
        await expect(title(page)).toHaveCount(0);
        await chooseAccount(page, "Settings");
        await expect(title(page)).toBeVisible();
        await expect(sectionToggle(page, "Privacy")).toHaveAttribute(
          "aria-expanded",
          "true"
        );
        await expect(field(page, name)).toHaveValue(typed);
        await expectReloadAsks(page);
        await field(page, name).fill(saved);
      }

      // Back with the Invite Link's question open leaves a page that still answers.
      await tab(page, "Collection").click();
      await chooseAccount(page, "Settings");
      await openSettingsSection(page, "Privacy");
      await field(page, "Display Name").fill("Ash Ket");
      await button(page, "Make a New Link").click();
      await expect(
        page.getByRole("dialog", { name: "Make a new Invite Link?" })
      ).toBeVisible();
      await page.goBack();
      await expect(page.getByRole("dialog")).toHaveCount(0);
      await tab(page, "Catalog").click();
      await expect(tab(page, "Catalog")).toHaveAttribute(
        "aria-current",
        "page"
      );

      // Sign Out never asks.
      const asked: string[] = [];
      page.on("dialog", (dialog) => {
        asked.push(dialog.type());
        void dialog.accept();
      });
      await chooseAccount(page, "Sign Out");
      await expect(
        page.getByRole("link", { name: "Continue with Google" })
      ).toBeVisible();
      expect(asked).toEqual([]);
    });

    test(`a link opens Settings at Privacy or at Blocked Collectors, at ${width}`, async ({
      page,
    }) => {
      await stack.signIn(page, "/riftbound");
      for (const [section, level, name] of [
        ["privacy", 2, "Privacy"],
        ["blocked", 3, "Blocked Collectors"],
      ] as const) {
        await open(page, settingsAt(section));
        const heading = page.getByRole("heading", { level, name, exact: true });
        await expect(heading).toBeFocused();
        await expect(sectionToggle(page, "Privacy")).toHaveAttribute(
          "aria-expanded",
          "true"
        );
        // Its reads arriving neither move the focus nor push the heading out of view.
        await expect(field(page, "Handle")).toBeVisible();
        await expect(blocked(page)).toContainText(
          "You haven't blocked anyone."
        );
        await expect(heading).toBeFocused();
        await expect(heading).toBeInViewport({ ratio: 1 });
      }
    });

    test(`with Pokémon's API stopped, Privacy says so and Riftbound's Collection still works, at ${width}`, async ({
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
      await open(page, settingsAt("privacy"), alone.entry);
      await expect(sectionToggle(page, "Privacy")).toHaveAccessibleDescription(
        /^Couldn't load/
      );
      await expect(privacy(page).getByRole("alert")).toHaveText([
        "Your Privacy settings are temporarily unavailable. Please retry.",
        "Your Blocked collectors are temporarily unavailable. Please retry.",
      ]);
      await expect(privacy(page).getByRole("textbox")).toHaveCount(0);
      await expectPageChecks(page, "Riftbound Settings, Privacy unavailable");
      // Riftbound's own setting on the same page still reads.
      await expect(sectionToggle(page, "Decks")).toHaveAccessibleDescription(
        "Want List counting: Every Deck Built at Once"
      );
      await tab(page, "Collection").click();
      await expect(
        page
          .getByRole("region", { name: "Collection results" })
          .getByRole("button", { name: /Alpha Sprite/ })
      ).toHaveCount(2);
      await expect(page.getByRole("alert")).toHaveCount(0);
      // Pokémon's API being back is a new visit's read.
      await openPrivacy(page, "riftbound");
      await expect(field(page, "Display Name")).toHaveValue("Collector");
    });
  });
}
