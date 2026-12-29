"""Generate the Riftbound publications client (#1085) from the Riftbound API's OpenAPI schema: a Deck's publication, the
commands that publish, republish, revoke, list and unlist it, and the collector's own publications.

It covers exactly the signed-in publication routes the Riftbound API serves. Rendering fails when one is added or gone.
"""
import client_generator as gen

TARGET = "web/src/games/riftbound/publications_generated.ts"
# Every field present in the answer: the routes serialize each one, defaults included.
ANSWERS = ("DeckPublicationStatus", "PublicationResult", "OwnedPublication", "OwnedPublications")
REQUESTS = ("PublishCommand", "RevokeCommand", "VisibilityCommand")
ROUTES = {"/api/decks/{deck_id}/publication": {"get", "post", "put", "delete"},
          "/api/decks/{deck_id}/publication/visibility": {"patch"}, "/api/publications": {"get"},
          "/api/publications/{token}": {"delete"}, "/api/publications/{token}/visibility": {"patch"}}
STYLE = gen.TypeStyle(optional_marks=False)
CLASS_DOC = """/** A failed Riftbound publication request. ``status`` is the HTTP status (401/403 denied, 404 unknown Deck or publication,
 * 409 a refused command, 422 invalid request, 503 the public store can't be used now); ``code`` is
 * RIFTBOUND_PUBLICATION_REQUEST_FAILED when the response carried none. */"""

BODY = """
%(error)s

async function publicationRequest<T>(path: string, init: { method?: string; body?: object; signal?: AbortSignal } = {}): Promise<T> {
  const { method = 'GET', body, signal } = init;
  const response = await fetch(RIFTBOUND_API_PREFIX + path, { method, credentials: 'same-origin', signal,
    headers: body ? { 'content-type': 'application/json' } : undefined, body: body ? JSON.stringify(body) : undefined });
%(failure)s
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
"""


def load_openapi():
    return gen.load_riftbound_openapi()


def render(openapi):
    assert openapi["info"]["title"] == "PrizeCheck Riftbound API"
    served = {path: set(operations) for path, operations in openapi["paths"].items()
              if path.startswith(("/api/publications", "/api/decks/{deck_id}/publication"))}
    assert served == ROUTES, served
    schemas = openapi["components"]["schemas"]
    body = BODY % {"error": gen.error_class("RiftboundPublicationError", doc=CLASS_DOC),
                   "failure": gen.failure_block("RiftboundPublicationError", "RIFTBOUND_PUBLICATION_REQUEST_FAILED")}
    return gen.assemble([gen.header("generate_riftbound_publications_client"),
                         gen.import_from(TARGET, "generate_riftbound_catalog_client", "import { RIFTBOUND_API_PREFIX }"),
                         *STYLE.aliases(schemas, ANSWERS), *gen.SINGLE.aliases(schemas, REQUESTS), body])


if __name__ == "__main__":
    gen.main(__name__)
