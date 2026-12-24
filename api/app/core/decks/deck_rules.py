"""What one game supplies to the shared Decks routes (``app.core.decks.routes``): what its Catalog knows about a card."""
from collections.abc import Callable, Collection, Mapping
from dataclasses import dataclass
from typing import Any
from uuid import UUID


@dataclass(frozen=True)
class DeckRules:
    # card_types(conn, edition_ids): each Edition's Card Types, as the game's Catalog shows them. An Edition whose type
    # isn't known has none or is left out; one that left the Catalog still has its types.
    card_types: Callable[[Any, Collection[UUID]], Mapping[UUID, list[str]]]
    # The Card Type whose lines lead a Deck's tile when the collector picked no cover, however few their copies. None when
    # no type does: the line with the most copies leads.
    cover_type: str | None
