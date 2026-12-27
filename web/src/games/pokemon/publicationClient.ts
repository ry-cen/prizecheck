import type { PublicationClient } from "../../publications/publication";
import {
  getOwnedPublications,
  PublicationError,
  publishDeck,
  republishDeck,
  revokeDeck,
  revokePublication,
  setPublicationVisibility,
  setPublishedDeckVisibility,
} from "./publications_generated";

/** Pokémon's publication commands and addresses, for the shared Publish dialog and owner bar. */
export const publicationClient: PublicationClient = {
  publishDeck,
  republishDeck,
  revokeDeck,
  setPublicationVisibility,
  getOwnedPublications,
  revokePublication,
  setPublishedDeckVisibility,
  PublicationError,
  publishedPath: (token) => `/published/${token}`,
  deckPath: (deckId) => `/decks/${encodeURIComponent(deckId)}`,
};
