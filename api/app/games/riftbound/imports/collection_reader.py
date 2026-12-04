"""Riftbound Collection Import reading: an uploaded file's bytes, or pasted text, to source rows. Pure: no database and no
network.

No tracker's export is read by name: until a Riftbound export is chosen to support, a file is read by its header alone.
A header cell, lower-cased with runs of anything but letters, digits and "#" as one space, names the field it fills
(COLUMNS); the first column naming a field wins and other columns are dropped quietly. A file with a name column, or
with a set (name or code) column and a number column, is read; anything less is IMPORT_UNREADABLE. Zips, encodings,
delimiters and the size and row limits are collection_file's.

A paste (read_paste) whose first non-blank line is such a header is read as a file. Otherwise it is lines (source
PASTE), one source row per line that isn't blank or a deck section header (decklist_grammar):

- a line the shared decklist grammar reads with Riftbound's (``3 Fiery Blade OGN 27``, ``1 Fiery Blade (OGN-027)``)
  gives its quantity, name, set code and number; a leading ``2x`` reads as ``2``, a line with no quantity is one copy,
  and a quantity past 999 is kept as written for the matcher to judge;
- any other line is a name, with its leading quantity when it has one (``4 Jinx``).

Each row has every field in FIELDS, "" when there is none.
"""
import re
from dataclasses import dataclass

from app.core.decks import decklist_text
from app.core.imports.collection_draft import MAX_IMPORT_ROWS
from app.core.imports.collection_file import (PASTE, ImportRefused, SourceFile, SourceRow, header_first,
                                              normalise_cell, paste_text, read_file, read_table)
from .decklist_grammar import RIFTBOUND_DECKLIST

# A file read by its header (the only source besides PASTE). Stored for matching only, never shown.
CSV = "csv"
# - quantity: as written; the matcher reads it (a blank is one copy);
# - name, set_name, set_code, number: as written; a set column may hold a set's name or its code;
# - finish: the finish column as written ("Foil", "Normal").
FIELDS = ("quantity", "name", "set_name", "set_code", "number", "finish")
COLUMNS = {
    "quantity": ("quantity", "qty", "count", "copies", "amount", "owned"),
    "name": ("name", "card name", "card", "product name", "product", "title"),
    "set_name": ("set", "set name", "expansion", "expansion name"),
    "set_code": ("set code", "set id", "expansion code"),
    "number": ("number", "card number", "collector number", "card no", "no", "num", "nr", "#", "card #",
               "collector #"),
    "finish": ("finish", "printing", "variant", "foil", "treatment"),
}
GROUP_COLUMNS = ("folder", "folder name", "collection name", "list", "list name", "binder", "binder name", "portfolio",
                 "portfolio name", "group")
_NAMES = {alias: name for name, aliases in COLUMNS.items() for alias in aliases}
# The fields a pasted line can fill.
PASTE_COLUMNS = frozenset({"quantity", "name", "set_code", "number"})
# A leading "2x" quantity, which the decklist grammar doesn't read.
_TIMES = re.compile(r"^([0-9]+)[xX×](?=\s)")
# A leading quantity's digits, which the decklist grammar reads only from 1 to 999.
_LEADING_DIGITS = re.compile(r"([0-9]+)\s+(?=\S)")


def _column_key(text: str) -> str:
    return re.sub(r"[^0-9a-z#]+", " ", " ".join(normalise_cell(text).split()).casefold()).strip()


@dataclass(frozen=True)
class _Layout:
    columns: dict
    group: int | None
    source: str = CSV

    def read(self, record: list) -> tuple:
        cells = [normalise_cell(cell).strip() for cell in record]

        def at(index):
            return cells[index] if index is not None and index < len(cells) else ""

        return {name: at(self.columns.get(name)) for name in FIELDS}, (at(self.group) or None)


def _layout(header: list) -> _Layout:
    columns, group = {}, None
    for index, cell in enumerate(header):
        key = _column_key(cell)
        if key in _NAMES:
            columns.setdefault(_NAMES[key], index)
        elif key in GROUP_COLUMNS and group is None:
            group = index
    if "name" not in columns and not (("set_name" in columns or "set_code" in columns) and "number" in columns):
        raise ImportRefused("IMPORT_UNREADABLE")
    return _Layout(columns, group)


def read(data: bytes) -> SourceFile:
    """The file's source rows (collection_file.read_file)."""
    return read_file(data, _layout)


def _card(line, quantity: str) -> dict | None:
    if isinstance(line, decklist_text.CardLine) and line.readable:
        return {"quantity": quantity, "name": line.name, "set_code": line.set_code, "number": line.number}
    return None


def _pasted_line(number: int, raw: str) -> dict | None:
    """One pasted line's fields, or None for a blank or deck section header line."""
    work = normalise_cell(raw).strip()
    if work.startswith("* "):
        work = work[2:].lstrip()
    work = _TIMES.sub(r"\1", work, count=1)
    line = decklist_text.read_line(number, work, RIFTBOUND_DECKLIST)
    if line is None:
        return None
    if isinstance(line, decklist_text.CardLine) and line.readable:
        return _card(line, str(line.quantity))
    digits = _LEADING_DIGITS.match(work)
    if digits:
        # A quantity outside 1 to 999, or a line that doesn't read with it: the rest as one copy, with the digits kept.
        rest = work[digits.end():]
        return (_card(decklist_text.read_line(number, "1 " + rest, RIFTBOUND_DECKLIST), digits.group(1))
                or {"quantity": digits.group(1), "name": rest})
    return _card(decklist_text.read_line(number, "1 " + work, RIFTBOUND_DECKLIST), "") or {"name": work}


def read_paste(text: str) -> SourceFile:
    """The pasted text's source rows (module docstring). Refuses as collection_file.paste_text does, IMPORT_EMPTY (no
    rows) and IMPORT_TOO_MANY_ROWS (stopping at row MAX_IMPORT_ROWS + 1); a header read like a file refuses as read()
    does."""
    text = paste_text(text)
    if header_first(text, _layout):
        return read_table(text, _layout)
    rows = []
    for number, raw in enumerate(decklist_text.lines(text), 1):
        found = _pasted_line(number, raw)
        if found is None:
            continue
        if len(rows) == MAX_IMPORT_ROWS:
            raise ImportRefused("IMPORT_TOO_MANY_ROWS")
        rows.append(SourceRow(len(rows) + 1, raw, {name: found.get(name, "") for name in FIELDS}, None))
    if not rows:
        raise ImportRefused("IMPORT_EMPTY")
    return SourceFile(PASTE, [], rows, PASTE_COLUMNS)
