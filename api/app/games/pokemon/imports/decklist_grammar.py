"""Pokémon's part of the decklist grammar (Decklist Import, spec "Decklist text parsing"); the shared lines are in
``app.core.decks.decklist_text``.

- **header:** ``Pokémon``/``Pokemon``, ``Trainer``, ``Trainer Cards``, ``Energy`` or ``Energie`` (any case, an optional
  ``##`` before it), then ``:`` or ``-`` and an optional number. Its number is never read: TCG Live counts lines and
  Limitless counts cards.
- **empty-set Energy:** TCG Online's ``20 Water Energy  12`` (two spaces before the number) is read before repeated
  spaces collapse, because collapsed it would read like the ``Energy N`` pseudo-set. Its set code is ''.
- **Energy pseudo-set:** ``Energy`` is a set token after a name ending in Energy.
- **PH:** a trailing ``PH`` is dropped from the number and kept for display.
"""
import re
from typing import Literal

from app.core.decks.decklist_text import NUMBER, QUANTITY, DecklistGrammar, ExactCard

Section = Literal['pokemon', 'trainer', 'energy']

_HEADER = re.compile(r'(?:##\s*)?(pok[eé]mon|trainer cards|trainer|energy|energie)\s*[:\-]\s*\d*', re.IGNORECASE)
_SECTIONS: dict[str, Section] = {'pokémon': 'pokemon', 'pokemon': 'pokemon', 'trainer': 'trainer',
                                 'trainer cards': 'trainer', 'energy': 'energy', 'energie': 'energy'}
_EMPTY_SET_ENERGY = re.compile(rf'({QUANTITY}) (\S.*Energy) {{2}}({NUMBER.pattern})', re.IGNORECASE)


def _section(line: str) -> Section | None:
    header = _HEADER.fullmatch(line)
    return _SECTIONS[header.group(1).casefold()] if header else None


def _empty_set_energy(work: str) -> ExactCard | None:
    match = _EMPTY_SET_ENERGY.fullmatch(work)
    if not match:
        return None
    quantity, name, number = match.groups()
    return ExactCard(int(quantity), ' '.join(name.split()), '', number)


def _energy_pseudo_set(last_name_word: str, token: str) -> bool:
    return token == 'Energy' and last_name_word.casefold().endswith('energy')


POKEMON_DECKLIST = DecklistGrammar(section=_section, exact=_empty_set_energy, pseudo_set=_energy_pseudo_set,
                                   marker='PH')
