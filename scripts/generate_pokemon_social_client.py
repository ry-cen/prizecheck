"""Generate Pokémon's reads of Friends' cards (#250 and #251) from the API OpenAPI schema; their error comes from the shared
social client."""
import client_generator as gen
from generate_social_client import HELPERS

TARGET = "web/src/games/pokemon/social_generated.ts"
NAMES = ("FriendCard", "FriendCollection", "FriendCopy", "WantedCard", "WantListMatches", "CardMatches")

BODY = """
%(helpers)s/** Which other Card Editions count for a wanted one (Decklist Import's Exact printings or Use cards I own). */
export type Printings = 'exact' | 'reprint_group';
// A Friend's Collection (#250): one page of the cards they could lend now, found by their Handle among your Friends.
export const getFriendCollection = (handle: string,
  params: { show?: 'wanted' | 'all'; q?: string; printings?: Printings; page?: number }, signal?: AbortSignal) =>
  request<FriendCollection>(`/api/social/collections/${at(handle)}${query(params)}`, 'GET', undefined, signal);
// Friends' cards for the Want List in scope (#251): its own read, apart from the Want List's.
export const getWantListMatches = (params: { deck?: string | null }, signal?: AbortSignal) =>
  request<WantListMatches>(`/api/social/want-list-matches${query(params)}`, 'GET', undefined, signal);
// Friends who have this (#251): Friends' copies of one Card Printing, for the card popup.
export const getCardMatches = (printingId: string, params: { printings?: Printings }, signal?: AbortSignal) =>
  request<CardMatches>(`/api/social/card-matches${query({ printing_id: printingId, ...params })}`, 'GET', undefined,
    signal);
"""


def render(openapi):
    schemas = openapi["components"]["schemas"]
    return gen.assemble([gen.header("generate_pokemon_social_client"),
                         gen.import_from(TARGET, "generate_social_client", "import { SocialError }"),
                         *gen.DOUBLE.aliases(schemas, NAMES), BODY % {"helpers": HELPERS}])


if __name__ == "__main__":
    gen.main(__name__)
