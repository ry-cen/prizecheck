/** /decks/new: the deck builder on a new Deck, which doesn't exist until it gets a name or a card (#874). Deck ids are
 * UUIDs, so no Deck has this address. */
export const NEW_DECK_SEGMENT = "new";
export const NEW_DECK_PATH = `/decks/${NEW_DECK_SEGMENT}`;
