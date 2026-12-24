"""What Riftbound's Catalog knows about a Deck's cards, which the shared Decks routes read through Riftbound's runtime.

A card's types are the ones the Catalog shows (``catalog/browse.py``): its Printing's stored types, exact, with no reviewed
fact applied. They don't depend on the active generation, so a card that left the Catalog keeps its types."""
from uuid import UUID

from app.core.decks.deck_rules import DeckRules


def card_types(conn, edition_ids) -> dict[UUID, list[str]]:
    return {row['id']: row['card_types'] for row in conn.execute(
        """SELECT e.id, f.card_types FROM catalog_edition e JOIN riftbound_card_facts f ON f.printing_id = e.printing_id
           WHERE e.id = ANY(%s)""", (list(edition_ids),))}


RIFTBOUND_DECK_RULES = DeckRules(card_types=card_types, cover_type='Legend')
