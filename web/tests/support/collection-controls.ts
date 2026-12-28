import type { Page } from "@playwright/test";

/** The card tiles in Collection's gallery: a copy each, or a pile. The Cards region holds other buttons too, such as Clear
 * Search and Filters when nothing matches, so counting every button there counts those as cards. */
export const cardTiles = (page: Page) =>
  page
    .getByRole("region", { name: "Cards" })
    .getByRole("button")
    .and(page.locator("[data-gallery-tile]"));

/** Collection's folded toolbar controls (#896): Sort and the display choices under View, the rarer actions under
 * More Collection Actions. */

const viewButton = (page: Page) =>
  page.getByRole("button", { name: "View", exact: true });

/** Opens the View panel; one already open stays open. */
export async function openView(page: Page) {
  const view = viewButton(page);
  if ((await view.getAttribute("aria-expanded")) !== "true") await view.click();
}

/** Runs `use` with the View panel open, then closes it so it covers nothing. */
export async function withView<T>(page: Page, use: () => Promise<T>) {
  await openView(page);
  const result = await use();
  // A press outside may have closed it already.
  const view = viewButton(page);
  if ((await view.getAttribute("aria-expanded")) === "true") await view.click();
  return result;
}

/** Chooses an item of the More menu, by click or by tap. */
export async function moreAction(page: Page, item: string, tap = false) {
  const trigger = page.getByRole("button", {
    name: "More Collection Actions",
    exact: true,
  });
  const choice = page.getByRole("menuitem", { name: item, exact: true });
  if (tap) {
    await trigger.tap();
    await choice.tap();
  } else {
    await trigger.click();
    await choice.click();
  }
}
