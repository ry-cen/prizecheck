"""A card's rules text as a collector reads it (#947), made from the source's Description each time it is shown.

The database keeps the Description as the source wrote it, so a change here needs no reload. Comparing two cards' rules text
is `normalize.rules_text`'s job, not this module's.
"""
import html
import re

from .normalize import NO_VALUE, SELLER_NOTES

# Never shown, and unlike SELLER_NOTES not ignored when cards are compared: Oversized is not an approved label (#945).
OVERSIZED_NOTE = 'This card is considered oversized - it is not the standard size for Riftbound cards.'
_NOTES = re.compile('|'.join(r'\s+'.join(map(re.escape, note.split())) for note in (*SELLER_NOTES, OVERSIZED_NOTE)), re.IGNORECASE)
# No rule starts like this, so a paragraph that does is a seller's note in a wording nobody has listed yet.
_NOTE_START = re.compile(r'(?:disclaimer|please note)\s*:', re.IGNORECASE)

# `<bt>` is the source's misspelling of `<br>`, and one `</em` runs into the `<br>` after it. A tag starts with a letter, so
# the `<` of a rule that compares two numbers is not one.
_TAG = re.compile(r'</?[a-z][^>]*>', re.IGNORECASE)
_BREAK = re.compile(r'<(?:b[rt]|/?(?:p|li|div))\b', re.IGNORECASE)
# UTF-8 punctuation the source read as Mac Roman: `‚Äî` is a dash and `‚Ä¢` a bullet.
_GARBLED = re.compile('‚Ä.')
_BULLET = re.compile(r'^•\s*')


def _ungarble(match):
    try:
        return match.group().encode('mac_roman').decode('utf-8')
    except UnicodeError:
        return match.group()


def paragraphs(description):
    """The rules text's paragraphs in order, as plain text without a seller's note; none when the source gives no rules."""
    text = _TAG.sub(lambda tag: '\n' if _BREAK.search(tag.group()) else '', _GARBLED.sub(_ungarble, description or ''))
    lines = (' '.join(line.split()) for line in _NOTES.sub('\n', html.unescape(text)).splitlines())
    return [_BULLET.sub('• ', line) for line in lines if line and line != NO_VALUE and not _NOTE_START.match(line)]
