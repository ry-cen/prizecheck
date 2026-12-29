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

/** The Deck's link was revoked, but the public page hasn't caught up, so people may still open it. */
export function revokeUnfinished(status: PublicationStatus | null): boolean {
  return !!status && status.token === null && !!status.projection_pending;
}

/** The server refused a command because the link is revoked. It only says so once the public page is gone. */
export function alreadyRevoked(
  client: PublicationClient,
  cause: unknown
): boolean {
  return (
    cause instanceof client.PublicationError &&
    cause.code === "PUBLICATION_REVOKED"
  );
}

/**
 * Finishes the last change to a publication that hasn't reached its public page, whichever change it was. Any command
 * on the link delivers it first, so this sends the visibility the publication already has: a revoked link answers that
 * it is revoked, and any other stays as it is. It never sends a revoke, which could end a link published since. It
 * reads the publications again first, so an old page can't put an old visibility back.
 */
export async function finishLastChange(
  client: PublicationClient,
  mine: (publication: OwnedPublication) => boolean
): Promise<"revoked" | "current"> {
  const { publications } = await client.getOwnedPublications();
  const waiting = publications.find(
    (publication) => publication.projection_pending && mine(publication)
  );
  // Finished already, here or in another tab. A link that isn't listed any more is revoked.
  if (!waiting) return publications.some(mine) ? "current" : "revoked";
  try {
    await client.setPublishedDeckVisibility(waiting.token, {
      visibility: waiting.visibility === "listed" ? "listed" : "unlisted",
      idempotency_key: crypto.randomUUID(),
    });
    return "current";
  } catch (cause) {
    if (alreadyRevoked(client, cause)) return "revoked";
    throw cause;
  }
}

/** "Listed" or "Unlisted". */
export function visibilityText(visibility: string | null): string {
  return visibility === "listed" ? "Listed" : "Unlisted";
}
