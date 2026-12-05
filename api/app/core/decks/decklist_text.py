"""Read a pasted decklist (Decklist Import, spec "Decklist text parsing"; research "decklist text formats").

One pure module: no database, no I/O. It holds the line grammar every game shares; a game passes its own section
headers and special lines as a ``DecklistGrammar`` (Pokémon's is ``games/pokemon/imports/decklist_grammar.py``). The
review route (``deck_import``) sends the pasted text here and draws what comes back. Tested through
``POST /api/decks/import/review`` on the nine research fixtures (``api/tests/test_deck_import.py``) and, with a
non-Pokémon grammar, in ``api/tests/test_core_decklist_text.py``.

Normalising, per line:

- LF, CRLF and CR all end a line; a leading byte order mark is dropped;
- zero-width characters (U+200B, U+200C, U+200D, U+2060, U+FEFF) are removed and no-break spaces (U+00A0, U+202F) read
  as spaces;
- NFC normalisation; trailing spaces are dropped;
- a curly apostrophe (U+2019, U+2018) reads as ``'``;
- ``normalise`` is the zero-width, no-break space, NFC and apostrophe steps, without stripping; Collection Import reads
  every cell of an uploaded file through it too (``collection_import_reader.normalise_cell``). A line's display text
  (``_display``) keeps curly apostrophes;
- an optional ``* `` bullet (TCG Online) is dropped;
- the grammar's ``exact`` line is tried before repeated spaces collapse.

Line kinds:

- **blank:** nothing left after normalising. Not reported.
- **header:** a line the grammar's ``section`` names. It starts a section. Not reported.
- **card:** a quantity (1 to 999, no leading zero) and a space, then, read from the right: an optional marker (the
  grammar's ``marker``), the number (up to four letters, digits, an optional letter: ``185``, ``SM62``, ``TG05``,
  ``152a``), the set token (two to eight capitals or digits, optionally ``-`` and two to four more: ``PAL``, ``PR-SV``,
  ``CRZ-GG``; or a token the grammar's ``pseudo_set`` accepts) and the name, which is everything left and never empty.
- **Can't read:** a quantity, but no set token and number after the name (``4 Iono``). ``set_code`` and ``number``
  are None.
- **ignored:** any other line (prose, ``Total Cards: 60``, ``******`` lines). Reported, so the collector can check them.

Totals are worked out from the lines by the caller, never from headers.

Collection Import's paste (``collection_import_reader.read_paste``) reads each pasted line through ``read_line``, the
same grammar outside any section and without this module's limits, which a collection paste has its own of; ``lines``
splits a paste as ``read`` does.
"""
import re
import unicodedata
from dataclasses import dataclass
from typing import Callable

# The most characters a paste may have (422 IMPORT_TOO_LONG), counted before any normalising.
MAX_TEXT_CHARACTERS = 20_000
# The most card lines (Can't read lines included) a paste may have (422 IMPORT_TOO_MANY_LINES): the Deck List batch
# limit (decks.MAX_DECK_LIST_CHANGES).
MAX_CARD_LINES = 200

QUANTITY = r'[1-9][0-9]{0,2}'
NUMBER = re.compile(r'[A-Za-z]{0,4}[0-9]+[A-Za-z]?')
_LINE_BREAK = re.compile(r'\r\n|\r|\n')
_INVISIBLE = dict.fromkeys(map(ord, '​‌‍⁠﻿'))
_SPACES = {ord(' '): ' ', ord(' '): ' '}
_APOSTROPHES = {ord('’'): "'", ord('‘'): "'"}
_SET = re.compile(r'[A-Z0-9]{2,8}(?:-[A-Z0-9]{2,4})?')
_CARD = re.compile(rf'({QUANTITY}) (.+)')


@dataclass(frozen=True)
class ExactCard:
    """A card line the grammar reads whole, before repeated spaces collapse."""
    quantity: int
    name: str
    set_code: str
    number: str


@dataclass(frozen=True)
class DecklistGrammar:
    """What one game adds to the shared line grammar."""
    section: Callable[[str], str | None]            # the section a header line starts (spaces collapsed), or None
    exact: Callable[[str], ExactCard | None]        # a whole line the game reads its own way, or None
    pseudo_set: Callable[[str, str], bool]          # (the name's last word, token): a set token _SET doesn't match
    marker: str | None                              # a trailing token kept for display and ignored when choosing


class TooLong(ValueError):
    """The text has more than MAX_TEXT_CHARACTERS characters."""


class TooManyLines(ValueError):
    """The text has more than MAX_CARD_LINES card lines."""


@dataclass(frozen=True)
class CardLine:
    line: int                  # 1-based line number in the pasted text (blank lines count)
    text: str                  # the line as pasted, normalised for display (see ``_display``)
    section: str | None        # the last header above it; None before any header
    quantity: int
    name: str                  # the pasted name; for a Can't read line, everything after the quantity
    set_code: str | None       # the pasted set token; '' for an exact line with no set; None when Can't read
    number: str | None         # the pasted number; None when Can't read
    marked: bool               # the grammar's marker was pasted (ignored when choosing; kept for display)

    @property
    def readable(self) -> bool:
        return self.set_code is not None


@dataclass(frozen=True)
class IgnoredLine:
    line: int
    text: str


@dataclass(frozen=True)
class Reading:
    cards: tuple[CardLine, ...]
    ignored: tuple[IgnoredLine, ...]


def _clean(raw: str) -> str:
    """Invisible characters removed, no-break spaces as spaces, NFC."""
    return unicodedata.normalize('NFC', raw.translate(_INVISIBLE).translate(_SPACES))


def normalise(text: str) -> str:
    """Text as decklist import reads it: zero-width characters (U+200B, U+200C, U+200D, U+2060, U+FEFF) removed,
    no-break spaces (U+00A0, U+202F) as spaces, NFC, and curly apostrophes (U+2019, U+2018) as ``'``. Nothing is
    stripped. Collection Import reads every cell through it (collection_import_reader.normalise_cell)."""
    return _clean(text).translate(_APOSTROPHES)


def _display(raw: str) -> str:
    """The line as the review shows it: invisible characters removed, no-break spaces as spaces, NFC, no trailing
    spaces. A bullet, doubled spaces, curly apostrophes and the marker are kept, as pasted."""
    return _clean(raw).rstrip()


def _work(raw: str) -> str:
    """A line as the grammar reads it: normalised, stripped, without an optional ``* `` bullet; '' for a blank line."""
    work = normalise(raw).strip()
    if work.startswith('* '):
        work = work[2:].lstrip()
    return work


def _section(work: str, grammar: DecklistGrammar) -> str | None:
    """The section a header line starts, or None for any other line."""
    return grammar.section(' '.join(work.split()))


def _card(number: int, display: str, work: str, section: str | None, grammar: DecklistGrammar) -> CardLine | None:
    """A card or Can't read line, or None when the line doesn't start with a quantity."""
    exact = grammar.exact(work)
    if exact:
        return CardLine(number, display, section, exact.quantity, exact.name, exact.set_code, exact.number, False)
    work = ' '.join(work.split())
    match = _CARD.fullmatch(work)
    if not match:
        return None
    quantity, rest = int(match.group(1)), match.group(2)
    tokens = rest.split(' ')
    marked = grammar.marker is not None and len(tokens) >= 4 and tokens[-1] == grammar.marker
    body = tokens[:-1] if marked else tokens
    if (len(body) >= 3 and NUMBER.fullmatch(body[-1])
            and (_SET.fullmatch(body[-2]) or grammar.pseudo_set(body[-3], body[-2]))):
        return CardLine(number, display, section, quantity, ' '.join(body[:-2]), body[-2], body[-1], marked)
    return CardLine(number, display, section, quantity, rest, None, None, False)


def lines(text: str) -> list[str]:
    """The text's lines, split as ``read`` splits them (LF, CRLF and CR), without their line breaks."""
    return _LINE_BREAK.split(text)


def read_line(number: int, raw: str, grammar: DecklistGrammar) -> CardLine | IgnoredLine | None:
    """One line as ``read`` reads it, outside any section and without ``read``'s limits: None for a blank or header
    line, a CardLine for a card or Can't read line, or an IgnoredLine. ``number`` is the line's number in its text."""
    work = _work(raw)
    if not work or _section(work, grammar):
        return None
    return _card(number, _display(raw), work, None, grammar) or IgnoredLine(number, _display(raw))


def read(text: str, grammar: DecklistGrammar) -> Reading:
    """Every card, Can't read and ignored line of ``text``, in paste order. Raises TooLong or TooManyLines."""
    if len(text) > MAX_TEXT_CHARACTERS:
        raise TooLong()
    if text.startswith('﻿'):
        text = text[1:]
    cards: list[CardLine] = []
    ignored: list[IgnoredLine] = []
    section: str | None = None
    for number, raw in enumerate(lines(text), 1):
        display = _display(raw)
        work = _work(raw)
        if not work:
            continue
        header = _section(work, grammar)
        if header:
            section = header
            continue
        card = _card(number, display, work, section, grammar)
        if card is None:
            ignored.append(IgnoredLine(number, display))
            continue
        cards.append(card)
        if len(cards) > MAX_CARD_LINES:
            raise TooManyLines()
    return Reading(tuple(cards), tuple(ignored))
