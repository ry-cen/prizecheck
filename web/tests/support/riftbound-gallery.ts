// Riftbound's galleries load as the collector scrolls (#949): how a spec reaches their later cards.
import { expect, type Locator, type Page } from "@playwright/test";

/** Scrolls the page to its end, as often as it grows, until all `count` tiles are loaded. */
export async function scrollToEnd(page: Page, tiles: Locator, count: number) {
  const toEnd = () =>
    page.evaluate(() =>
      window.scrollTo(0, document.documentElement.scrollHeight)
    );
  await expect(async () => {
    await toEnd();
    await expect(tiles).toHaveCount(count, { timeout: 200 });
  }).toPass({ timeout: 25_000, intervals: [0] });
  await toEnd();
}

/** Holds back or fails the fixture galleries' steps after the first. */
export const laterSteps = {
  hold: (page: Page) =>
    page.evaluate(async () => {
      const { holdLaterSteps } = await import(
        /* @vite-ignore */ "/src/games/riftbound/local/laterSteps.ts" as string
      );
      (window as unknown as { release: () => void }).release = holdLaterSteps();
    }),
  release: (page: Page) =>
    page.evaluate(() =>
      (window as unknown as { release: () => void }).release()
    ),
  fail: (page: Page) =>
    page.evaluate(async () => {
      const { failLaterStep } = await import(
        /* @vite-ignore */ "/src/games/riftbound/local/laterSteps.ts" as string
      );
      failLaterStep();
    }),
};
