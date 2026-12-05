import type { Locator } from "@playwright/test";

/** The phone breakpoint (tokens.css), at or under which the Catalogs' add bar is one row. */
const PHONE_WIDTH = 760;

/**
 * Opens the add bar's queued cards, Location picker and Clear queue. On a phone the bar is one row (#775), how many
 * cards go where and Add, and the rest opens from that row; it stays open while cards are queued. A wider screen
 * shows them in the bar, so there is nothing to open.
 */
export async function openQueue(bar: Locator) {
  if (bar.page().viewportSize()!.width > PHONE_WIDTH) return;
  const summary = bar.locator("button[aria-expanded]");
  if ((await summary.getAttribute("aria-expanded")) === "false")
    await summary.click();
}
