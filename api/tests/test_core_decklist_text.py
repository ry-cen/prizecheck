"""The shared decklist line grammar with a game that is not Pokémon: its sections, its own whole-line form and its
marker come from its grammar, and none of Pokémon's rules apply. Pokémon's reading is proven through
POST /api/decks/import/review in test_deck_import.py."""
import re

import pytest

from app.core.decks.decklist_text import (MAX_CARD_LINES, MAX_TEXT_CHARACTERS, CardLine, DecklistGrammar, ExactCard,
                                          IgnoredLine, TooLong, TooManyLines, lines, read, read_line)

_HEADER = re.compile(r'(main deck|battlefields):?', re.IGNORECASE)
_BRACKETED = re.compile(r'([1-9][0-9]{0,2}) (.+) \(([A-Z]{3})-([0-9]{3})\)')


def _bracketed(work):
    match = _BRACKETED.fullmatch(work)
    return ExactCard(int(match.group(1)), match.group(2), match.group(3), match.group(4)) if match else None


def _section(line):
    header = _HEADER.fullmatch(line)
    return {'main deck': 'main', 'battlefields': 'battlefield'}[header.group(1).casefold()] if header else None


OTHER = DecklistGrammar(section=_section, exact=_bracketed, pseudo_set=lambda last_word, token: False, marker='FOIL')


def card(line, text, section, quantity, name, set_code, number, marked=False):
    return CardLine(line, text, section, quantity, name, set_code, number, marked)


def test_a_paste_reads_by_the_game_s_sections_and_reports_what_it_cannot_read():
    reading = read('Main Deck:\n3 Fiery Blade OGN 27\n\n4 Jinx\nBattlefields\n1 Sunken Temple OGS 12\nTotal: 8', OTHER)
    assert reading.cards == (
        card(2, '3 Fiery Blade OGN 27', 'main', 3, 'Fiery Blade', 'OGN', '27'),
        card(4, '4 Jinx', 'main', 4, 'Jinx', None, None),
        card(6, '1 Sunken Temple OGS 12', 'battlefield', 1, 'Sunken Temple', 'OGS', '12'))
    assert reading.ignored == (IgnoredLine(7, 'Total: 8'),)
    assert [c.readable for c in reading.cards] == [True, False, True]


def test_the_game_s_own_whole_line_form_and_marker_are_read():
    reading = read('2 Fiery Blade (OGN-027)\n1 Fiery Blade OGN 27 FOIL', OTHER)
    assert reading.cards == (card(1, '2 Fiery Blade (OGN-027)', None, 2, 'Fiery Blade', 'OGN', '027'),
                             card(2, '1 Fiery Blade OGN 27 FOIL', None, 1, 'Fiery Blade', 'OGN', '27', marked=True))


def test_pokemon_rules_do_not_apply_to_another_game():
    reading = read('Pokémon: 12\n1 Iono PAL 185 PH\n2 Basic Fire Energy Energy 3\n20 Water Energy  12', OTHER)
    assert reading.ignored == (IgnoredLine(1, 'Pokémon: 12'),)
    assert [(c.name, c.set_code, c.number, c.marked) for c in reading.cards] == [
        ('Iono PAL 185 PH', None, None, False),
        ('Basic Fire Energy Energy 3', None, None, False),
        ('Water Energy 12', None, None, False)]


def test_lines_are_normalised_before_reading_and_shown_as_pasted():
    reading = read('\ufeff* 2\u00a0Fiery\u200b Blade   OGN 27  \r\n1 Kai\u2019Sa OGN 5', OTHER)
    assert reading.cards == (card(1, '* 2 Fiery Blade   OGN 27', None, 2, 'Fiery Blade', 'OGN', '27'),
                             card(2, '1 Kai\u2019Sa OGN 5', None, 1, "Kai'Sa", 'OGN', '5'))
    assert lines('a\rb\r\nc\nd') == ['a', 'b', 'c', 'd']


def test_one_line_reads_outside_any_section():
    assert read_line(3, 'Main Deck:', OTHER) is None
    assert read_line(3, '   ', OTHER) is None
    assert read_line(3, '1 Fiery Blade OGN 27', OTHER) == card(3, '1 Fiery Blade OGN 27', None, 1, 'Fiery Blade',
                                                                 'OGN', '27')
    assert read_line(3, 'Good luck!', OTHER) == IgnoredLine(3, 'Good luck!')


def test_the_limits_hold_for_every_game():
    with pytest.raises(TooLong):
        read('x' * (MAX_TEXT_CHARACTERS + 1), OTHER)
    assert len(read('\n'.join(['1 Jinx'] * MAX_CARD_LINES), OTHER).cards) == MAX_CARD_LINES
    with pytest.raises(TooManyLines):
        read('\n'.join(['1 Jinx'] * (MAX_CARD_LINES + 1)), OTHER)
