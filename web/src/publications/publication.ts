export type PublicationStatus = {
  token: string | null;
  version: number | null;
  title: string | null;
  visibility: string | null;
  projection_pending?: boolean;
};

export type OwnedPublication = {
  token: string;
  version: number;
  title: string;
  visibility: string;
  deck_id: string | null;
  projection_pending: boolean;
};

type Key = { idempotency_key: string };
type Publish = Key & { title: string };
type Visibility = Key & { visibility: "listed" | "unlisted" };

/** One game's publication commands, the error they refuse with, and where its pages live. */
export type PublicationClient = {
  publishDeck: (deckId: string, body: Publish) => Promise<unknown>;
  republishDeck: (deckId: string, body: Publish) => Promise<unknown>;
  revokeDeck: (deckId: string, body: Key) => Promise<unknown>;
  setPublicationVisibility: (
    deckId: string,
    body: Visibility
  ) => Promise<unknown>;
  getOwnedPublications: () => Promise<{ publications: OwnedPublication[] }>;
  revokePublication: (token: string, body: Key) => Promise<unknown>;
  setPublishedDeckVisibility: (
    token: string,
    body: Visibility
  ) => Promise<unknown>;
  PublicationError: new (
    status: number,
    code: string
  ) => Error & { status: number; code: string };
  publishedPath: (token: string) => string;
  deckPath: (deckId: string) => string;
};

export type PublicationRead =
  | { kind: "loading" }
  | { kind: "ready"; status: PublicationStatus }
  | { kind: "failed" };

/** "Listed" or "Unlisted". */
export function visibilityText(visibility: string | null): string {
  return visibility === "listed" ? "Listed" : "Unlisted";
}
