import { expect, type Page } from "@playwright/test";

/** The width at and under which the app lays out for a phone (MOBILE_QUERY and Tailwind's `phone:`). */
const PHONE_WIDTH = 760;

/** The deck builder's Deck name: a field inside the page's h1. */
export const deckNameField = (page: Page) =>
  page.locator("h1").getByRole("textbox", { name: "Deck name", exact: true });

/**
 * Names the new Deck open at /decks/new (#874) and presses Enter, which creates it; its address then replaces
 * /decks/new. Returns the Deck's id.
 */
export async function nameNewDeck(page: Page, name: string) {
  await expect(page).toHaveURL(/\/decks\/new$/);
  const field = deckNameField(page);
  await expect(field).toBeFocused();
  await field.fill(name);
  await field.press("Enter");
  await expect(page).toHaveURL(/\/decks\/[0-9a-f-]{36}$/);
  await expect(page.locator("[data-save-status]")).toHaveText("Saved");
  return page.url().split("/").at(-1)!;
}

/** Creates a Deck as a collector does from the Decks index: New Deck, then a name and Enter. Returns the Deck's id. */
export async function createDeckThroughPage(page: Page, name: string) {
  await page.getByRole("button", { name: "New Deck", exact: true }).click();
  return nameNewDeck(page, name);
}

/**
 * Chooses Import or Export in the deck builder's header (#875): a button beside the ⋯ menu on a wider screen, an item in
 * the ⋯ menu on a phone. Returns the control that opened it, where focus goes back when its dialog closes.
 */
export async function headerAction(page: Page, name: "Import" | "Export") {
  if ((page.viewportSize()?.width ?? Infinity) > PHONE_WIDTH) {
    const button = page.getByRole("button", { name, exact: true });
    await button.click();
    return button;
  }
  const more = page.getByRole("button", { name: "More Deck actions" });
  await more.click();
  await page
    .getByRole("menu", { name: "More Deck actions" })
    .getByRole("menuitem", { name, exact: true })
    .click();
  return more;
}

/**
 * The deck builder's exports (#181): Export in the page header (a phone's ⋯ menu) opens one "Export" dialog on Pokémon TCG Live; its
 * "Export to" choice switches to TCGplayer Mass Entry, whose "Send to TCGplayer" choice picks the cards you don't own
 * or the whole Deck List. Buy missing (header row 1) opens it on Mass Entry with the cards you don't own.
 *
 * Opens the export of `kind` from the builder at /decks/<id> and returns its panel region: "Pokémon TCG Live export"
 * or "TCGplayer export". For Mass Entry, `scope` picks the copies (default: the whole Deck List, which the specs written
 * before #181 export).
 */
export async function openExport(
  page: Page,
  kind: "live" | "mass",
  scope: "deck_list" | "not_owned" = "deck_list"
) {
  await expect(page).toHaveURL(/\/decks\/[^/?#]+$/);
  await headerAction(page, "Export");
  const dialog = page.getByRole("dialog", { name: "Export" });
  await expect(dialog).toBeVisible();
  if (kind === "live")
    return dialog.getByRole("region", { name: "Pokémon TCG Live export" });
  await dialog.getByRole("radio", { name: "TCGplayer Mass Entry" }).click();
  await dialog
    .getByRole("radio", {
      name:
        scope === "deck_list" ? /^The whole Deck List/ : /^Cards you don't own/,
    })
    .check();
  return dialog.getByRole("region", { name: "TCGplayer export", exact: true });
}

/** The export dialog's own page region, for closing it or checking what surrounds the panel. */
export const exportDialog = (page: Page) =>
  page.getByRole("dialog", { name: "Export" });
