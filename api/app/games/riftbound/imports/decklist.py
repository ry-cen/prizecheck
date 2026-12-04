"""Riftbound's Decklist Import rules, which the shared routes (app.core.decks.decklist_import) read through Riftbound's
runtime: a pasted list read with Riftbound's grammar (decklist_grammar) and matched as Collection Import matches a pasted
line (collection_matcher): set and number, then the name within that set, then the name alone. A line with no set code
and number is matched by its name. A card with several Editions gets its Normal one, else the first in catalog order.
"""
from uuid import UUID

from app.core.decks.decklist_rules import DecklistRules
from app.core.decks.decklist_text import CardLine
from app.core.imports.collection_file import PASTE, SourceRow

from . import collection_matcher as matcher
from .decklist_grammar import RIFTBOUND_DECKLIST


def match(conn, generation: UUID, cards: list[CardLine]) -> list:
    rows = [SourceRow(card.line, card.text, {'quantity': str(card.quantity), 'name': card.name,
                                             'set_code': card.set_code or '', 'set_name': '', 'number': card.number or '',
                                             'finish': ''}, None)
            for card in cards]
    return matcher.match(conn, generation, rows, PASTE)


def edition(editions: list[dict]) -> UUID:
    normal = [choice for choice in editions if matcher.finish_of(choice['descriptor']) == 'normal']
    return (normal or editions)[0]['edition_id']


RIFTBOUND_DECKLIST_RULES = DecklistRules(grammar=RIFTBOUND_DECKLIST, match=match, edition=edition,
                                         public_descriptor=matcher.public_descriptor)
