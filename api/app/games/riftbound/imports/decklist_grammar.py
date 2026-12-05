"""Riftbound's part of the decklist grammar; the shared lines are in ``app.core.decks.decklist_text``.

- **header:** a deck section's name, any case, an optional ``##`` before it, then an optional ``:`` or ``-`` and count or
  a count in brackets: ``Legend``, ``Champion`` or ``Chosen Champion``, ``Main Deck`` or ``Main``, ``Battlefields``,
  ``Runes`` or ``Rune Deck``, ``Sideboard`` or ``Side Deck`` (``Main Deck: 40``, ``Runes (12)``). Its count is never
  read.
- **set and number joined:** ``2 Fiery Blade OGN-027`` and ``2 Fiery Blade (OGN-027)`` read as set OGN, number 027, and a
  number may carry its set's size (``OGN 027/298``). The shared grammar reads ``2 Fiery Blade OGN 27`` itself.
- No Energy, no pseudo-set and no marker.
"""
import re
from typing import Literal

from app.core.decks.decklist_text import NUMBER, QUANTITY, DecklistGrammar, ExactCard

Section = Literal['legend', 'champion', 'main', 'battlefield', 'rune', 'sideboard']

_HEADER = re.compile(r'(?:##\s*)?(legend|chosen champion|champion|main deck|main|battlefields?|rune deck|runes?|'
                     r'sideboard|side deck)\s*(?:[:\-]\s*\d*|\(\d*\))?', re.IGNORECASE)
_SECTIONS: dict[str, Section] = {
    'legend': 'legend', 'chosen champion': 'champion', 'champion': 'champion', 'main deck': 'main', 'main': 'main',
    'battlefield': 'battlefield', 'battlefields': 'battlefield', 'rune deck': 'rune', 'rune': 'rune', 'runes': 'rune',
    'sideboard': 'sideboard', 'side deck': 'sideboard'}
_SET = r'[A-Z0-9]{2,4}'
_SIZE = r'(?:/[0-9]+)?'
_JOINED = re.compile(rf'({QUANTITY}) (\S.*?) (?:\(({_SET})-({NUMBER.pattern}){_SIZE}\)|({_SET})-({NUMBER.pattern}){_SIZE}'
                     rf'|({_SET}) ({NUMBER.pattern})/[0-9]+)')


def _section(line: str) -> Section | None:
    header = _HEADER.fullmatch(line)
    return _SECTIONS[header.group(1).casefold()] if header else None


def _joined(work: str) -> ExactCard | None:
    match = _JOINED.fullmatch(' '.join(work.split()))
    if not match:
        return None
    quantity, name, *parts = match.groups()
    set_code, number = next((parts[i], parts[i + 1]) for i in (0, 2, 4) if parts[i])
    return ExactCard(int(quantity), name, set_code, number)


RIFTBOUND_DECKLIST = DecklistGrammar(section=_section, exact=_joined, pseudo_set=lambda last_word, token: False,
                                     marker=None)
