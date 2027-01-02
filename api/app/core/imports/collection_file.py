"""Collection Import's game-free reading (#226, #227, #234): an upload's bytes, or pasted text, to source rows through a
game's header layout. Pure: no database and no network.

A game supplies a ``layout(header)`` that names the detected source, the fields its columns fill and the group column,
or raises ImportRefused("IMPORT_UNREADABLE"); everything else is shared:

A zip upload (found by its first bytes, whatever the content type) must hold exactly one file entry named .csv, .tsv or
.txt, stored or deflated, unencrypted and not itself an archive (else IMPORT_BAD_ZIP). Directory entries and Finder
metadata (__MACOSX/, ._*, .DS_Store) are ignored, though an encrypted one still refuses the archive; it is decompressed as
a stream and refused IMPORT_TOO_LARGE past MAX_IMPORT_BYTES. The text is UTF-8 (a BOM is dropped), else Windows-1252. A
leading Excel "sep=X" line (quoted or not) is skipped and names the delimiter; otherwise the first non-blank line decides
between tab and comma. Quoting and line endings (LF or CRLF) are standard CSV. Blank lines are not rows. Every cell goes
through normalise_cell. Each row keeps its cells written back as one CSV line (raw_text, for downloads) and its group (a
portfolio, folder or list).

A paste's text has a file's limits: MAX_IMPORT_BYTES of UTF-8 and MAX_IMPORT_ROWS rows; a game reads its lines itself,
or reads it as a file when its first line is a header the game's layout reads (header_first).
"""
import csv
import io
import re
import zipfile
from collections.abc import Callable
from dataclasses import dataclass
from typing import Protocol

from app.core.decks import decklist_text
from app.core.imports.collection_draft import MAX_IMPORT_ROWS

# One import holds at most 5 MiB and 10,000 source rows (ADR 0014), counted after unzipping. 5 MiB is the start
# route's limit in the gateway (auth/src/server.ts IMPORT_ROUTES) and nginx's "5m" (deploy/docker/nginx.conf).
MAX_IMPORT_BYTES = 5 * 1024 * 1024
# The detected source of a pasted list read line by line (#234), whatever the game: its downloads are its lines.
PASTE = "paste"

ZIP_EXTENSIONS = (".csv", ".tsv", ".txt")
_ZIP_MAGIC = (b"PK\x03\x04", b"PK\x05\x06", b"PK\x07\x08")
_ZIP_CHUNK = 64 * 1024
# Every pattern a file's text meets must read it in time proportional to its length: `re` holds the GIL for a whole match,
# so a pattern that starts again at each character of a long run stops every request (test_collection_import_reading_time).
_SEP_LINE = re.compile(r'\s*+(?:"\s*+)?sep=([^"\r\n])\s*+(?:"\s*+)?', re.IGNORECASE)
_ROUND_TAG = re.compile(r"\([^()]*\)")
# A (…) or […] tag. The last branch takes the rest of the text after a "[" that nothing closes, so it is looked for once.
_TAG = re.compile(_ROUND_TAG.pattern + r"|\[[^\]]*\]|\[(?s:(?P<unclosed>.*))")


class ImportRefused(Exception):
    """The file can't start an import. ``code`` is the API's error code."""

    def __init__(self, code: str):
        super().__init__(code)
        self.code = code


@dataclass(frozen=True)
class SourceRow:
    # 1 for the first row after the header.
    row_number: int
    # The row's cells, as decoded, written back as one CSV line; a pasted line as typed.
    raw_text: str
    # Every field the game reads -> its cell, normalised and stripped ("" when there is none).
    fields: dict
    # The row's portfolio, folder or list, or None.
    group: str | None


@dataclass(frozen=True)
class SourceFile:
    # The detected source; for matching only, never shown.
    source: str
    # The header's cells, normalised and stripped.
    header: list
    rows: list
    # The fields this file has a column for.
    columns: frozenset = frozenset()


class Layout(Protocol):
    """How a game reads one header's columns."""
    source: str
    # Field -> its column's index in the file.
    columns: dict

    def read(self, record: list) -> tuple[dict, str | None]:
        """A record's (fields, group)."""


def normalise_cell(text: str) -> str:
    """Every cell, header cells included, goes through here before it is compared or stored: decklist import's
    normalisation (decklist_text.normalise), so zero-width characters are removed, no-break spaces read as spaces,
    the text is NFC and curly apostrophes read as "'". Callers strip."""
    return decklist_text.normalise(text)


def without_tags(text: str) -> str:
    """The text with each (…) and […] tag as a space."""
    return _TAG.sub(lambda tag: " " if tag["unclosed"] is None else "[" + _ROUND_TAG.sub(" ", tag["unclosed"]), text)


def _finder_metadata(name: str) -> bool:
    """macOS Finder's metadata entries (under __MACOSX/, named ._*, or .DS_Store): never read, never counted."""
    parts = name.split("/")
    return parts[0] == "__MACOSX" or parts[-1].startswith("._") or parts[-1] == ".DS_Store"


def _unzip(data: bytes) -> bytes:
    """The one file in a zip upload, decompressed as a stream and stopped past MAX_IMPORT_BYTES."""
    parts, size = [], 0
    try:
        archive = zipfile.ZipFile(io.BytesIO(data))
        entries = [info for info in archive.infolist() if not info.is_dir() and not _finder_metadata(info.filename)]
        if len(entries) != 1 or any(info.flag_bits & 0x1 for info in archive.infolist()):
            raise ImportRefused("IMPORT_BAD_ZIP")
        entry = entries[0]
        if not entry.filename.lower().endswith(ZIP_EXTENSIONS):
            raise ImportRefused("IMPORT_BAD_ZIP")
        if entry.compress_type not in (zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED):
            raise ImportRefused("IMPORT_BAD_ZIP")
        if entry.file_size > MAX_IMPORT_BYTES:
            raise ImportRefused("IMPORT_TOO_LARGE")
        with archive.open(entry) as stream:
            while chunk := stream.read(_ZIP_CHUNK):
                size += len(chunk)
                if size > MAX_IMPORT_BYTES:
                    raise ImportRefused("IMPORT_TOO_LARGE")
                parts.append(chunk)
    except ImportRefused:
        raise
    except Exception:
        # A damaged, truncated or hostile archive: whatever zipfile or the decompressor raised.
        raise ImportRefused("IMPORT_BAD_ZIP") from None
    content = b"".join(parts)
    if content.startswith(_ZIP_MAGIC):
        raise ImportRefused("IMPORT_BAD_ZIP")
    return content


def _decode(data: bytes) -> str:
    try:
        return data.decode("utf-8-sig")
    except UnicodeDecodeError:
        pass
    try:
        return data.removeprefix(b"\xef\xbb\xbf").decode("cp1252")
    except UnicodeDecodeError:
        raise ImportRefused("IMPORT_UNREADABLE") from None


def _delimiter(text: str) -> tuple:
    """(delimiter, text without a leading "sep=" line)."""
    first, _, rest = text.partition("\n")
    hint = _SEP_LINE.fullmatch(first)
    if hint:
        return hint.group(1), rest
    for line in text.splitlines():
        if line.strip():
            return ("\t" if line.count("\t") > line.count(",") else ","), text
    return ",", text


def _line(cells: list) -> str:
    buffer = io.StringIO()
    csv.writer(buffer, lineterminator="").writerow(cells)
    return buffer.getvalue()


def read_file(data: bytes, layout: Callable[[list], Layout]) -> SourceFile:
    """The file's source rows. Refuses IMPORT_TOO_LARGE (over MAX_IMPORT_BYTES, raw or unzipped), IMPORT_BAD_ZIP,
    IMPORT_UNREADABLE (not text, a NUL character, not CSV, or a header `layout` doesn't read), IMPORT_EMPTY (a header
    and no rows) and IMPORT_TOO_MANY_ROWS (stopping at row MAX_IMPORT_ROWS + 1)."""
    if len(data) > MAX_IMPORT_BYTES:
        raise ImportRefused("IMPORT_TOO_LARGE")
    if data.startswith(_ZIP_MAGIC):
        data = _unzip(data)
    text = _decode(data)
    # PostgreSQL text and jsonb can't hold NUL, and no tracker writes one.
    if "\x00" in text:
        raise ImportRefused("IMPORT_UNREADABLE")
    return read_table(text, layout)


def read_table(text: str, layout: Callable[[list], Layout]) -> SourceFile:
    """read_file() for decoded text."""
    delimiter, text = _delimiter(text)
    records = csv.reader(io.StringIO(text, newline=""), delimiter=delimiter)
    rows = []
    try:
        header = next((record for record in records if any(normalise_cell(cell).strip() for cell in record)), None)
        if header is None:
            raise ImportRefused("IMPORT_UNREADABLE")
        while not normalise_cell(header[-1]).strip():
            header.pop()
        found = layout(header)
        for record in records:
            if not any(normalise_cell(cell).strip() for cell in record):
                continue
            if len(rows) == MAX_IMPORT_ROWS:
                raise ImportRefused("IMPORT_TOO_MANY_ROWS")
            fields, group = found.read(record)
            rows.append(SourceRow(len(rows) + 1, _line(record), fields, group))
    except csv.Error:
        raise ImportRefused("IMPORT_UNREADABLE") from None
    if not rows:
        raise ImportRefused("IMPORT_EMPTY")
    return SourceFile(found.source, [normalise_cell(cell).strip() for cell in header], rows, frozenset(found.columns))


def header_first(text: str, layout: Callable[[list], Layout]) -> bool:
    """Whether the paste's first non-blank line (after a "sep=" line) is a comma- or tab-separated header `layout`
    reads, so the paste is read as a file."""
    delimiter, rest = _delimiter(text)
    first = next((line for line in decklist_text.lines(rest) if line.strip()), "")
    if delimiter not in first:
        return False
    try:
        header = next(csv.reader([first], delimiter=delimiter))
    except csv.Error:
        return False
    while header and not normalise_cell(header[-1]).strip():
        header.pop()
    try:
        layout(header)
    except ImportRefused:
        return False
    return True


def paste_text(text: str) -> str:
    """The pasted text, checked against a file's limits: IMPORT_TOO_LARGE over MAX_IMPORT_BYTES of UTF-8,
    IMPORT_UNREADABLE for a NUL character or text UTF-8 can't hold. A leading BOM is dropped."""
    try:
        size = len(text.encode("utf-8"))
    except UnicodeEncodeError:
        raise ImportRefused("IMPORT_UNREADABLE") from None
    if size > MAX_IMPORT_BYTES:
        raise ImportRefused("IMPORT_TOO_LARGE")
    if "\x00" in text:
        raise ImportRefused("IMPORT_UNREADABLE")
    return text.removeprefix("\ufeff")
