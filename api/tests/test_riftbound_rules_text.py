"""Rules text as a collector reads it: the source's markup and symbols, and the seller's notes that are never shown."""
import pytest

from app.games.riftbound.catalog.normalize import SELLER_NOTES
from app.games.riftbound.catalog.rules_text import OVERSIZED_NOTE, paragraphs

RULE = '[ACTION] Exhaust: Give a friendly unit [TANK] this turn.'


@pytest.mark.parametrize('source,shown', [
    (None, []), ('', []), (' \r\n<br>\r\n ', []), ('None', []),
    ('[TANK] <em>(I must be assigned combat damage first.)</em>\r\n<br>\r\nDraw 1.',
     ['[TANK] (I must be assigned combat damage first.)', 'Draw 1.']),
    ('Gain 1 XP.\r\n<bt>\r\nSpend 3 XP.', ['Gain 1 XP.', 'Spend 3 XP.']),
    ('<p>Draw 1.</p><ul><li>Gain 1 XP.</li></ul>', ['Draw 1.', 'Gain 1 XP.']),
    ('<em>(Play me.)</em\r\n<br>\r\nDraw 1.', ['(Play me.)', 'Draw 1.']),
    ('[ACCELERATE] (Pay 1.)\r\n[WEAPONMASTER]', ['[ACCELERATE] (Pay 1.)', '[WEAPONMASTER]']),
    ('Pay  to  [BUFF] it. ', ['Pay to [BUFF] it.']),
    ('[REACTION] ‚Äî choose one:<br>‚Ä¢Ready 2 runes.<br>‚Ä¢ Draw 1.', ['[REACTION] — choose one:', '• Ready 2 runes.', '• Draw 1.']),
    ('A unit with <2 Might or > 5 &amp; a buff.', ['A unit with <2 Might or > 5 & a buff.']),
    ('A garbled ‚Äx stays.', ['A garbled ‚Äx stays.']),
])
def test_paragraphs(source, shown):
    assert paragraphs(source) == shown


@pytest.mark.parametrize('note', [*SELLER_NOTES, OVERSIZED_NOTE, 'Disclaimer: This product page is for a printing nobody has listed.',
                                  'Please note: Only one side has a foil pattern.'])
def test_a_sellers_note_is_never_shown(note):
    marked = f'<span style="color: red;"><em><strong>{note}</strong></em></span>'
    for source in (f'{marked}<br>{RULE}', f'{RULE}\r\n<br>\r\n{marked}', f'{marked}\r\n\r\n{RULE}', f'{note.upper()}<br>{RULE}'):
        assert paragraphs(source) == [RULE], source
    assert paragraphs(marked) == []


@pytest.mark.parametrize('note', [*SELLER_NOTES, OVERSIZED_NOTE])
def test_a_known_note_leaves_the_rule_on_its_line(note):
    assert paragraphs(f'{note} {RULE}') == paragraphs(f'{RULE} {note}') == [RULE]
