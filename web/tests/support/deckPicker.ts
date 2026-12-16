import { expect, type Page } from "@playwright/test";

/** The Want List's Decks picker, in Pokémon and Riftbound: its button is named "Decks: <All Decks or a Deck>". */
export const decksPicker = (page: Page) =>
  page.getByRole("button", { name: /^Decks: / });
export const deckChoice = (page: Page, name: string) =>
  page.getByRole("menuitemradio", { name, exact: true });
export async function chooseDeck(page: Page, name: string) {
  await decksPicker(page).click();
  await deckChoice(page, name).click();
}
export const expectDeckScope = (page: Page, name: string) =>
  expect(decksPicker(page)).toHaveAccessibleName(`Decks: ${name}`);
