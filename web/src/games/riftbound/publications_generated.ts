// Generated from FastAPI OpenAPI by scripts/generate_riftbound_publications_client.py. Do not edit.
import { RIFTBOUND_API_PREFIX } from './catalog_generated';
export type DeckPublicationStatus = { token: string | null; version: number | null; title: string | null; visibility: string | null; projection_pending: boolean; enabled: boolean };
export type PublicationResult = { token: string; version: number; revoked: boolean };
export type OwnedPublication = { token: string; version: number; title: string; visibility: string; deck_id: string | null; projection_pending: boolean };
export type OwnedPublications = { publications: OwnedPublication[] };
export type PublishCommand = { title: string; idempotency_key: string };
export type RevokeCommand = { idempotency_key: string };
export type VisibilityCommand = { visibility: 'listed' | 'unlisted'; idempotency_key: string };

/** A failed Riftbound publication request. ``status`` is the HTTP status (401/403 denied, 404 unknown Deck or publication,
 * 409 a refused command, 422 invalid request, 503 the public store can't be used now); ``code`` is
 * RIFTBOUND_PUBLICATION_REQUEST_FAILED when the response carried none. */
export class RiftboundPublicationError extends Error {
  constructor(public status: number, public code: string) { super(code); }
}

async function publicationRequest<T>(path: string, init: { method?: string; body?: object; signal?: AbortSignal } = {}): Promise<T> {
  const { method = 'GET', body, signal } = init;
  const response = await fetch(RIFTBOUND_API_PREFIX + path, { method, credentials: 'same-origin', signal,
    headers: body ? { 'content-type': 'application/json' } : undefined, body: body ? JSON.stringify(body) : undefined });
  if (!response.ok) {
    const payload = await response.json().catch(() => ({}));
    throw new RiftboundPublicationError(response.status, payload?.detail?.code ?? 'RIFTBOUND_PUBLICATION_REQUEST_FAILED');
  }
  return response.json() as Promise<T>;
}

const at = (id: string) => encodeURIComponent(id);

/** What a Deck has published, and whether publishing is on. No ``token`` but ``projection_pending`` means a revoke has not
 * reached the public file yet, so the old link may still open. */
export function getRiftboundPublication(deckId: string, signal?: AbortSignal): Promise<DeckPublicationStatus> {
  return publicationRequest<DeckPublicationStatus>(`/decks/${at(deckId)}/publication`, { signal });
}

/** Publishes the Deck, Unlisted, under a new link. A retry with the same key answers the same result, as for every command. */
export function publishRiftboundDeck(deckId: string, body: PublishCommand, signal?: AbortSignal): Promise<PublicationResult> {
  return publicationRequest<PublicationResult>(`/decks/${at(deckId)}/publication`, { method: 'POST', body, signal });
}

/** Replaces what the Deck's link shows with the Deck List as it is now. */
export function republishRiftboundDeck(deckId: string, body: PublishCommand, signal?: AbortSignal): Promise<PublicationResult> {
  return publicationRequest<PublicationResult>(`/decks/${at(deckId)}/publication`, { method: 'PUT', body, signal });
}

/** Takes the Deck down for good; publishing it again makes another link. */
export function revokeRiftboundDeck(deckId: string, body: RevokeCommand, signal?: AbortSignal): Promise<PublicationResult> {
  return publicationRequest<PublicationResult>(`/decks/${at(deckId)}/publication`, { method: 'DELETE', body, signal });
}

/** Lists the published Deck or makes it Unlisted. */
export function setRiftboundPublicationVisibility(deckId: string, body: VisibilityCommand, signal?: AbortSignal): Promise<PublicationResult> {
  return publicationRequest<PublicationResult>(`/decks/${at(deckId)}/publication/visibility`, { method: 'PATCH', body, signal });
}

/** The collector's Decks that anyone may still open, oldest first. One whose revoke has not reached the public file yet stays
 * here, with ``projection_pending``, until a later command finishes it. */
export function getOwnedRiftboundPublications(signal?: AbortSignal): Promise<OwnedPublications> {
  return publicationRequest<OwnedPublications>('/publications', { signal });
}

/** ``revokeRiftboundDeck`` by link token, which also works once the Deck is gone. */
export function revokeRiftboundPublication(token: string, body: RevokeCommand, signal?: AbortSignal): Promise<PublicationResult> {
  return publicationRequest<PublicationResult>(`/publications/${at(token)}`, { method: 'DELETE', body, signal });
}

/** ``setRiftboundPublicationVisibility`` by link token, which also works once the Deck is gone. */
export function setRiftboundPublishedDeckVisibility(token: string, body: VisibilityCommand, signal?: AbortSignal): Promise<PublicationResult> {
  return publicationRequest<PublicationResult>(`/publications/${at(token)}/visibility`, { method: 'PATCH', body, signal });
}
