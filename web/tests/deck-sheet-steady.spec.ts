import { test, expect } from "./support/collectors";
import {
  createDeck,
  DESKTOP,
  ORIGIN,
  seedCatalog,
  setLine,
} from "./support/loans";

// The Deck card sheet's −1 and +1 stay where they are while "Swap This Copy For" loads beneath them (#917): the sheet
// holds its height, so it can't grow from the bottom of a phone or from the middle of a desktop screen.
const SIZES = [
  { name: "phone", viewport: { width: 375, height: 812 } },
  { name: "desktop", viewport: DESKTOP },
];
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
