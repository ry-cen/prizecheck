"""What a Published Deck's public title may say (#1137, ``app.core.publications.title_rules``). Pure: no database.
``PUBLISHED`` and ``REFUSED_ONCE_EACH`` also go through each game's routes, in test_publications.py and
test_riftbound_publications.py."""
import pytest

from app.core.publications.title_rules import TitleRefused, check_title, replace_broken

ADDRESS = 'PUBLICATION_TITLE_HAS_WEB_ADDRESS'
HIDDEN = 'PUBLICATION_TITLE_HAS_HIDDEN_CHARACTERS'
MARKUP = 'PUBLICATION_TITLE_HAS_MARKUP'

ALLOWED = [
    # Punctuation, and names with a dot
    "Dr. Mario's Deck!", 'Dr.Mario', 'Lt.Surge', 'Vol.2', 'v1.5', 'S.S.Anne', 'Dr.No', 'Mew.EX', 'Kai.Sa', 'Node.js',
    'Deck.common', 'Dr.Chávez', 'Mlle.Inès', 'Sr.Toño', 'TP.Huế',
    'Awww. cute', '1.2.3.4', 'Fire//Water', 'Charizard: the best', 'Big Data:Porygon', 'C++ [Beta]', ':)', '@ryan',
    '50% off & more?', 'Deck\N{NO-BREAK SPACE}A',
    # Other languages
    'Poke\N{COMBINING ACUTE ACCENT}mon', 'ピカチュウ。強い', '最強。Pro仕様', '皮卡丘卡组', '리자몽 덱', 'колода Чаризард', 'דק', 'ไทย', 'ខ្មែរ',
    # Writing that needs an invisible character
    'می\N{ZERO WIDTH NON-JOINER}خواهم',                      # Persian
    'EX\N{ZERO WIDTH NON-JOINER}ها',                         # Persian, after a Latin word
    'ه\N{ZERO WIDTH JOINER}.ش',                              # Persian, a letter alone in its joined shape
    'क\N{DEVANAGARI SIGN VIRAMA}\N{ZERO WIDTH JOINER}ष',     # Hindi
    'ශ\N{SINHALA SIGN AL-LAKUNA}\N{ZERO WIDTH JOINER}රී',      # Sinhala
    'র\N{ZERO WIDTH JOINER}\N{BENGALI SIGN VIRAMA}যাপিড',    # Bengali
    'अ\N{ZERO WIDTH JOINER}ॅप',                              # Marathi
    'കോമൺ\N{ZERO WIDTH NON-JOINER}വെൽത്ത്',                   # Malayalam
    '葛\N{VARIATION SELECTOR-17}城',                         # a kanji's variant form
    'ᠮᠣᠩ\N{MONGOLIAN FREE VARIATION SELECTOR ONE}',         # Mongolian
    # Emoji
    '👍🏿 🇯🇵',
    '\N{HEAVY BLACK HEART}\N{VARIATION SELECTOR-16}',
    '1\N{VARIATION SELECTOR-16}\N{COMBINING ENCLOSING KEYCAP}',
    '👩\N{ZERO WIDTH JOINER}👧',
    '👩🏽\N{ZERO WIDTH JOINER}🚀',
    '🏴\N{TAG LATIN SMALL LETTER G}\N{TAG LATIN SMALL LETTER B}\N{TAG LATIN SMALL LETTER E}\N{TAG LATIN SMALL LETTER N}'
    '\N{TAG LATIN SMALL LETTER G}\N{CANCEL TAG}',            # the flag of England
]

REFUSED = {
    ADDRESS: [
        'Free cards at example.com', 'EXAMPLE.COM', 'example.com/deck', "example.com's", 'me@example.org', 'example.co.uk',
        'linktr.ee/deck', 'пример.рф', '免费example.com免费',
        'https://example.pizza', 'ftp://example', 'http:example', 'mailto:me', 'data:text/html', 'www.example.pizza',
        '免费www.example.pizza', 'xn--80ak', 'JavaScript: x', 'vbscript :x',
        'ｅｘａｍｐｌｅ．ｃｏｍ', 'example。com', 'example｡com',      # full-width letters and dots
        'x\N{COMBINING LOW LINE}.com',
        'Iono.Live',                                         # a known false alarm: the second word is a web ending
    ],
    HIDDEN: [
        'a\nb', 'a\x00b', 'a\x7fb', 'a\x85b', 'a\N{LINE SEPARATOR}b',
        'a\N{RIGHT-TO-LEFT OVERRIDE}b', '\N{RIGHT-TO-LEFT MARK}abc', 'a\N{RIGHT-TO-LEFT ISOLATE}b', 'a\N{ARABIC LETTER MARK}b',
        'exam\N{ZERO WIDTH SPACE}ple', 'a\N{WORD JOINER}b', 'a\N{SOFT HYPHEN}b', '\N{ZERO WIDTH NO-BREAK SPACE}a',
        'a\N{COMBINING GRAPHEME JOINER}b', 'a\N{KHMER VOWEL INHERENT AQ}b', 'a\N{KHMER VOWEL INHERENT AA}b', 'a\N{INTERLINEAR ANNOTATION ANCHOR}b',
        'a\N{SHORTHAND FORMAT LETTER OVERLAP}b', 'a\N{MUSICAL SYMBOL BEGIN BEAM}b', 'a\N{TAG LATIN CAPITAL LETTER A}b',
        '\N{HANGUL FILLER}', '\N{HALFWIDTH HANGUL FILLER}', '\N{HANGUL CHOSEONG FILLER}', '\N{HANGUL JUNGSEONG FILLER}', '\N{BRAILLE PATTERN BLANK}',
        'a\ufdd0b', 'a\ufffeb', 'a\uffffb', 'a\U0001fffeb', 'a\N{SYRIAC ABBREVIATION MARK}b', 'a\N{EGYPTIAN HIEROGLYPH VERTICAL JOINER}b',
        '\N{REPLACEMENT CHARACTER}',
        # Allowed inside some writing, and here outside it
        'abc\N{ZERO WIDTH JOINER}', 'a\N{ZERO WIDTH NON-JOINER}b', 'a\N{VARIATION SELECTOR-16}b', '1\N{VARIATION SELECTOR-16}',
        'a\N{VARIATION SELECTOR-17}b', 'a\N{MONGOLIAN FREE VARIATION SELECTOR ONE}b',
        'می\N{ZERO WIDTH NON-JOINER}\N{ZERO WIDTH NON-JOINER}خ',
        '\N{HEAVY BLACK HEART}\N{VARIATION SELECTOR-16}\N{VARIATION SELECTOR-16}',
        '🏴\N{TAG LATIN SMALL LETTER A}\N{CANCEL TAG}',
    ],
    MARKUP: ['<b>', 'a > b', 'a < b', '[deck](address)'],
}

PUBLISHED = ["Dr. Mario's Deck!", 'ピカチュウ。強い', 'می\N{ZERO WIDTH NON-JOINER}خواهم', '👩🏽\N{ZERO WIDTH JOINER}🚀']
BROKEN = '\ud83d'  # half an emoji, which JSON can carry as an escape
REFUSED_ONCE_EACH = [('Free cards at example.com', ADDRESS), ('exam\N{ZERO WIDTH SPACE}ple', HIDDEN), (BROKEN, HIDDEN),
                     ('<b>', MARKUP)]


@pytest.mark.parametrize('title', ALLOWED, ids=ascii)
def test_titles_that_may_be_published(title):
    check_title(title)


@pytest.mark.parametrize('title,code', [(title, code) for code, titles in REFUSED.items() for title in titles], ids=ascii)
def test_titles_that_are_refused(title, code):
    with pytest.raises(TitleRefused) as refusal:
        check_title(title)
    assert refusal.value.code == code


@pytest.mark.parametrize('half', [BROKEN, '\udc00'], ids=ascii)
def test_half_a_character_becomes_a_whole_one_that_is_refused(half):
    assert replace_broken(f'👍 Pokémon {half}') == '👍 Pokémon \N{REPLACEMENT CHARACTER}'


def test_a_title_that_is_not_text_is_left_for_the_model_to_refuse():
    assert replace_broken(7) == 7
