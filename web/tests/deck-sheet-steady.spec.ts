import type { Locator } from "@playwright/test";
import { test, expect } from "./support/collectors";
import {
  api,
  createDeck,
  DESKTOP,
  hold,
  ORIGIN,
  seedCatalog,
  setLine,
  unsorted,
} from "./support/loans";
import { randomUUID } from "node:crypto";

// The Deck card sheet's −1 and +1 stay where they are while "Swap This Copy For" loads beneath them (#917): the sheet
// holds its height, so it can't grow from the bottom of a phone or from the middle of a desktop screen.
const SIZES = [
  { name: "phone", viewport: { width: 375, height: 812 } },
  { name: "desktop", viewport: DESKTOP },
];
// The empty space between the dialog's bottom edge and the lowest thing drawn inside it.
const bandBelow = (sheet: Locator) =>
  sheet.evaluate((node) => {
    const frame = node.getBoundingClientRect();
    let lowest = frame.top;
    for (const child of node.querySelectorAll("*")) {
      const box = child.getBoundingClientRect();
      if (box.height > 0 && box.width > 0 && box.bottom <= frame.bottom)
        lowest = Math.max(lowest, box.bottom);
    }
    return frame.bottom - lowest;
  });
const OUTCOMES = ["rows", "no rows", "error"] as const;

for (const size of SIZES)
  for (const outcome of OUTCOMES)
    test(`${size.name}: the copy sheet's −1 and +1 don't move when the other Editions load (${outcome})`, async ({
      collectors,
    }) => {
      const ids = seedCatalog();
      const { page } = await collectors.signIn({
        contextOptions: { viewport: size.viewport },
      });
      const deck = await createDeck(page, "Steady sheet");
      await setLine(page, deck, ids["PAL 185"], 3);
      await page.route(/^https:\/\/assets\.tcgdex\.net\//, (route) =>
        route.abort()
      );
      let release!: () => void;
      const held = new Promise<void>((resolve) => (release = resolve));
      await page.route(
        (url) => url.searchParams.has("reprints_of"),
        async (route) => {
          await held;
          if (outcome === "error") return route.fulfill({ status: 500 });
          if (outcome === "rows") return route.continue();
          const response = await route.fetch();
          return route.fulfill({
            response,
            json: {
              ...(await response.json()),
              editions: [],
              next_cursor: null,
            },
          });
        }
      );
      await page.goto(`${ORIGIN}/decks/${deck}`);
      await page.locator("[data-edition-id]").first().click();
      const sheet = page.getByRole("dialog", { name: "Iono", exact: true });
      const buttons = [
        sheet.getByRole("button", { name: /^−1, Remove one Iono/ }),
        sheet.getByRole("button", { name: /^\+1, Add one Iono/ }),
      ];
      const loading = sheet.getByText("Loading other Editions…");
      await expect(loading).toBeVisible();
      const before = await Promise.all(
        buttons.map((button) => button.boundingBox())
      );
      const top = (await sheet.boundingBox())!.y;

      release();
      await expect(loading).toHaveCount(0);
      const swaps = sheet.getByRole("region", { name: "Swap This Copy For" });
      if (outcome === "error")
        await expect(swaps.getByRole("alert")).toBeVisible();
      else await expect(swaps.locator("li[aria-current]")).toBeVisible();
      if (outcome === "no rows")
        await expect(swaps).toContainText("This card has no other Edition.");
      const after = await Promise.all(
        buttons.map((button) => button.boundingBox())
      );
      expect(after).toEqual(before);
      // On desktop the top edge stays put and the sheet grows downward, so no band is left beneath its content.
      if (size.name === "desktop") {
        expect((await sheet.boundingBox())!.y).toBe(top);
        expect(await bandBelow(sheet)).toBeLessThan(48);
      }

      // The sheet fits the screen and has nothing sideways.
      const frame = (await sheet.boundingBox())!;
      expect(frame.y).toBeGreaterThanOrEqual(0);
      expect(frame.y + frame.height).toBeLessThanOrEqual(size.viewport.height);
      expect(
        await sheet.evaluate((node) =>
          [node, ...node.querySelectorAll(".overflow-auto")].every(
            (box) => box.scrollWidth <= box.clientWidth
          )
        )
      ).toBe(true);
    });

// Nothing the sheet learns late sits above −1 and +1: not the Location rows a Deck read adds after a change, and not
// the notice for a change that may not have been saved (#917).
for (const size of SIZES)
  for (const after of ["the Deck is read again", "a change fails"] as const)
    test(`${size.name}: the copy sheet's −1 and +1 don't move when ${after}`, async ({
      collectors,
    }) => {
      const ids = seedCatalog();
      const phone = size.name === "phone";
      const { page } = await collectors.signIn({
        contextOptions: { viewport: size.viewport, hasTouch: phone },
      });
      const deck = await createDeck(page, "Steady sheet");
      await setLine(page, deck, ids["PAL 185"], 3);
      await hold(page, deck, ids["PAL 185"], 3);
      const box = await api(page, "POST", "/api/location-tree", {
        name: "Box",
        idempotency_key: randomUUID(),
      });
      await hold(page, box.location.id, ids["PAL 185"], 2);
      await hold(page, await unsorted(page), ids["PAL 185"], 1);
      await page.route(/^https:\/\/assets\.tcgdex\.net\//, (route) =>
        route.abort()
      );
      await page.goto(`${ORIGIN}/decks/${deck}`);
      await page.locator("[data-edition-id]").first().click();
      const sheet = page.getByRole("dialog", { name: "Iono", exact: true });
      await expect(sheet.locator("li[aria-current]")).toBeVisible();
      const buttons = [
        sheet.getByRole("button", { name: /^−1, Remove one Iono/ }),
        sheet.getByRole("button", { name: /^\+1, Add one Iono/ }),
      ];
      const positions = () =>
        Promise.all(buttons.map((button) => button.boundingBox()));
      const count = sheet
        .getByRole("group", { name: "Deck List copies" })
        .locator("strong");
      await expect(count).toHaveText("3");
      const before = await positions();
      const top = (await sheet.boundingBox())!.y;
      // A tap where +1 was when the sheet opened, whatever is there now.
      const at = {
        x: before[1]!.x + before[1]!.width / 2,
        y: before[1]!.y + before[1]!.height / 2,
      };
      const tap = () =>
        phone ? page.touchscreen.tap(at.x, at.y) : page.mouse.click(at.x, at.y);

      if (after === "a change fails") {
        await page.route("**/api/decks/**", (route) =>
          route.request().method() === "GET"
            ? route.continue()
            : route.abort("failed")
        );
        await tap();
        await expect(
          sheet.getByRole("button", { name: "Try Again" })
        ).toBeVisible();
        await expect(sheet.locator("[data-edit-notice]")).toHaveText(
          /may not have been saved/
        );
        expect(await positions()).toEqual(before);
        expect((await sheet.boundingBox())!.y).toBe(top);
        return;
      }

      let release!: () => void;
      const held = new Promise<void>((resolve) => (release = resolve));
      let reading!: () => void;
      const read = new Promise<void>((resolve) => (reading = resolve));
      await page.route(`**/api/decks/${deck}`, async (route) => {
        if (route.request().method() === "GET") {
          reading();
          await held;
        }
        await route.continue();
      });
      const rows = sheet.getByText(/^\d+ in (Box|Unsorted)$/);
      await expect(rows).toHaveCount(0);
      await tap();
      await read;
      await expect(count).toHaveText("4");
      const held4 = await positions();

      release();
      await expect(rows).toHaveCount(2);
      expect(await positions()).toEqual(held4);
      expect(held4).toEqual(before);
      expect((await sheet.boundingBox())!.y).toBe(top);
      if (!phone) expect(await bandBelow(sheet)).toBeLessThan(48);
      await tap();
      await expect(count).toHaveText("5");
    });
