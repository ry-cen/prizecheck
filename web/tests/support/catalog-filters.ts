// The Catalog's folded filters (#895), in Pokémon and Riftbound: search, one Filters button, its panel of rows, and
// the chips of the filters that are on while the panel is closed.
import { expect, type Locator, type Page } from "@playwright/test";

export const filtersButton = (scope: Page | Locator) =>
  scope.getByRole("button", { name: /^Filters(, \d+ active)?$/ });

export async function openFilters(scope: Page | Locator) {
  const button = filtersButton(scope);
  if ((await button.getAttribute("aria-expanded")) !== "true")
    await button.click();
  await expect(button).toHaveAttribute("aria-expanded", "true");
}

/** The panel's row of that name: "Set" holds the set picker's chip; the others are one choice of several. */
export const filterRow = (scope: Page | Locator, row: string) =>
  scope.getByRole(row === "Set" ? "group" : "radiogroup", {
    name: row,
    exact: true,
  });

/** A choice in a row: a radio, or in the Set row the picker chip's button. Open the panel first. */
export const filterChoice = (
  scope: Page | Locator,
  row: string,
  name: string
) =>
  filterRow(scope, row).getByRole(row === "Set" ? "button" : "radio", {
    name,
    exact: true,
  });

/** Lists every card in a deck builder's Library, which starts on Legal in Standard, and leaves its Filters closed. */
export async function listAnyFormat(library: Locator) {
  await openFilters(library);
  await filterChoice(library, "Format", "Any").click();
  await filtersButton(library).click();
}
