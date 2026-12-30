"""What a Published Deck's public title may say (#1137): plain text, in any language, that reads as it was typed. Both
games use it.

``check_title`` refuses the first of these it finds:

- Characters nobody can see: control and text-direction characters, zero-width and other invisible ones. The invisible
  characters some writing needs stay allowed exactly where it needs them (``_NEEDED``), and so do the ones inside emoji.
- A broken character. ``replace_broken`` turns half a character into U+FFFD, which is refused here.
- ``<``, ``>`` and Markdown links.
- A web address: a link prefix, or a name, a dot and a common web ending with no space between them (``example.com``).
  Only the endings in ``_ENDINGS`` count, so "Dr.Mario", "Vol.2" and "Lt.Surge" are titles; a title that joins two words
  with a dot is refused when the second is an ending. Full-width and styled dots and letters count as the
  plain ones (NFKC).

It never changes a title, and never runs on a stored one: a Deck published before this rule keeps its title until it is
published again."""
import re
import unicodedata

# Unicode's Default_Ignorable_Code_Point, control characters, line and paragraph separators, the blank Braille cell,
# annotation, Syriac abbreviation and hieroglyph layout marks, and the replacement and never-assigned characters.
_UNSEEN = re.compile(
    '[\x00-\x1f\x7f-\x9f\u00ad\u034f\u061c\u070f\u115f\u1160\u17b4\u17b5\u180b-\u180f\u200b-\u200f\u2028-\u202e\u2060-\u206f'
    '\u2800\u3164\ufdd0-\ufdef\ufe00-\ufe0f\ufeff\uffa0\ufff0-\ufffd\ufffe\uffff\U0001bca0-\U0001bca3'
    '\U00013430-\U0001343f\U0001d173-\U0001d17a\U000e0000-\U000e0fff'
    + ''.join(chr(plane + 0xfffe) + chr(plane + 0xffff) for plane in range(0x10000, 0x110000, 0x10000)) + ']')

# Emoji that can take a colour selector or be joined into one picture (Unicode's Extended_Pictographic, whole blocks where
# the gaps between them hold no letters).
_PICTURE = ('[©®\u203c\u2049\u2122\u2139\u2190-\u21ff\u2300-\u23ff\u24c2\u25a0-\u27bf\u2900-\u297f\u2b00-\u2bff\u3030\u303d'
            '\u3297\u3299\U0001f000-\U0001f1e5\U0001f200-\U0001f3fa\U0001f400-\U0001faff]')
_TONE = '[\ufe0f\U0001f3fb-\U0001f3ff]'
_ARABIC = '[\u0620-\u065f\u066e-\u06d3\u06d5-\u077f\u07c0-\u08ff]'  # and the other joined scripts beside it
_INDIC = '[\u0900-\u0dff]'
_IDEOGRAPH = '[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\U00020000-\U0003ffff]'
# The vowel killers of the Indic and South-East Asian scripts, where a joiner chooses the letter's shape.
_VIRAMA = f"[{''.join(chr(c) for c in range(0x900, 0x12000) if unicodedata.combining(chr(c)) == 9)}]"

# Where an invisible character is part of the writing.
_NEEDED = re.compile('|'.join((
    f'(?<={_PICTURE})[\ufe0e\ufe0f]',                                     # ❤️
    '(?<=[0-9#*])\ufe0f(?=\u20e3)',                                       # 1️⃣
    f'(?:(?<={_PICTURE})|(?<={_PICTURE}{_TONE}))\u200d(?={_PICTURE})',    # 👨‍👩‍👧
    '(?<=\U0001f3f4)\U000e0067\U000e0062(?:\U000e0065\U000e006e\U000e0067|\U000e0073\U000e0063\U000e0074'
    '|\U000e0077\U000e006c\U000e0073)\U000e007f',                         # the flags of England, Scotland and Wales
    f'(?:(?<={_ARABIC})|(?<=[^\\W_]))[\u200c\u200d](?={_ARABIC})',        # Persian می‌خواهم, EX‌ها
    '(?<=\u0647)[\u200c\u200d]',                                          # Persian and Kurdish ه‍
    f'(?<={_VIRAMA})[\u200c\u200d]',                                      # Hindi क्‍ष, Sinhala ශ්‍රී
    f'(?<={_INDIC})[\u200c\u200d](?={_INDIC})',                           # Bengali র‍্যা, Marathi अ‍ॅप
    f'(?<={_IDEOGRAPH})[\ufe00-\ufe02\U000e0100-\U000e01ef]',             # a kanji's variant form
    '(?<=[\u1820-\u18aa])[\u180b-\u180f]',                                # Mongolian
)))

_MARKUP = re.compile(r'[<>]|\[[^\]]*\]\(')

_ENDINGS = '''
    com net org edu gov info biz name mobi xyz online site website shop store club live link links click top vip fun icu
    pro tech app dev cloud space blog news games cards deals bet casino win bid download stream bio lol xxx porn sex
    ac ae ai at au be br ca cc ch cl cn co cz de dk ee es eu fi fm fr gd gg gl gr gy hk hu id ie il in io it jp kr li
    ly me mx ml nl nz ph pl pt pw ro rs ru se sg sh sk su tk to tr tv tw ua uk us vc vn ws za рф'''.split()
# An ending stops at the end of a Latin or Cyrillic word ("Dr.Chávez" isn't .ch). Other letters don't lengthen it: Chinese
# and Japanese are written against an address without a space.
_ADDRESS = re.compile(
    r'://|(?<![a-z0-9])(?:https?:|mailto:|data:\w*/|www\.|xn--)|(?:java|vb)script\s*:'
    rf"|(?<=[^\s.])\.(?:{'|'.join(_ENDINGS)})(?![a-z0-9\u00df-\u024f\u1e00-\u1eff\u0400-\u04ff])")


class TitleRefused(ValueError):
    """The title breaks the rule named by ``code``."""
    def __init__(self, code: str):
        super().__init__(code)
        self.code = code


def replace_broken(value):
    """The title with each half of a broken character as U+FFFD, so a refusal can be sent back. Not text: unchanged."""
    return re.sub('[\ud800-\udfff]', '\ufffd', value) if isinstance(value, str) else value


def check_title(title: str) -> None:
    """Raise ``TitleRefused`` unless the title may be published."""
    if _UNSEEN.search(_NEEDED.sub('', title)):
        raise TitleRefused('PUBLICATION_TITLE_HAS_HIDDEN_CHARACTERS')
    if _MARKUP.search(title):
        raise TitleRefused('PUBLICATION_TITLE_HAS_MARKUP')
    plain = unicodedata.normalize('NFKC', title).casefold()
    # Browsers read the Chinese and Japanese full stop as a dot. After a Latin word here; elsewhere it ends a sentence.
    if _ADDRESS.search(re.sub('(?<=[a-z0-9])\u3002', '.', plain)):
        raise TitleRefused('PUBLICATION_TITLE_HAS_WEB_ADDRESS')
