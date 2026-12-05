"""What one game supplies to the shared Decklist Import and text export routes (``app.core.decks.decklist_import``)."""
from collections.abc import Callable
from dataclasses import dataclass
from typing import Any
from uuid import UUID

from app.core.decks.decklist_text import DecklistGrammar


@dataclass(frozen=True)
class DecklistRules:
    # The game's part of the shared line grammar: its section headers and the lines it reads its own way.
    grammar: DecklistGrammar
    # match(conn, generation, cards): one ``collection_draft.RowMatch`` per ``decklist_text.CardLine``, in order, against
    # the generation. Its ``printing_id`` is the line's card, or None with ``candidates`` to pick from (``ambiguous``) or
    # none (not found); its Edition is never read.
    match: Callable[[Any, UUID, list], list]
    # The Edition a line gets from its card's active Editions (rows with edition_id and descriptor, in catalog order)
    # when the collector chose none.
    edition: Callable[[list[dict]], UUID]
    # A descriptor as a response shows it: its physical keys only, as the shared Collection Import shows it.
    public_descriptor: Callable[[Any], dict]
