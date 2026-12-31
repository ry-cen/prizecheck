"""Collection Import reading (#226, #227, #234; spec "Reading the input"): an uploaded file's bytes, or pasted text, to
source rows.

Pure: no database and no network. The collector never says which app a file came from; its header decides:

- **Presets** (a recognised header always wins): the TCGplayer app (12 and 14 columns), Collectr (14 and 16 columns,
  its dated "Market Price (As of …)" column matched by prefix), PriceCharting (its "Name [Variant] #N" product name
  split into name, finish words and number), TCG Collector, Dragon Shield and Sorted (Sorted's "Current Price (…)"
  column matched by prefix too).
- **The loose fallback** maps any other header by column names that look like quantity, name, set, set code, number,
  finish, product ID and the rest of FIELDS. It reads a file with a Product ID column, or with a set (name or code)
  column and a number or name column; anything less is IMPORT_UNREADABLE.

Zips, text encodings, delimiters and the row and size limits are read as app.core.imports.collection_file reads every
game's files. Each row keeps the fields matching and later tickets read; other columns (condition, SKU, prices, dates,
notes) are dropped quietly. The detected source is stored with the draft for matching only, and nothing here is shown
to the collector.

**A paste (#234, read_paste)** is text, not bytes. When its first non-blank line is a header a preset or the loose
fallback reads (comma- or tab-separated, as a spreadsheet copies rows), the paste is read exactly like a file. Otherwise
it is lines (source PASTE), split as decklist import splits a paste, one source row per line that isn't blank or a
decklist section header:

- a line decklist import's grammar reads (decklist_text.read_line: ``3 Pikachu SVI 25``, its PH dropped) gives its
  quantity, name, set code and number. A leading ``2x`` reads as ``2``, and a line with no quantity is read as one copy
  (``Klara CRE 145``);
- any other line is free text for the name fallback: an optional leading quantity (``1000 Water Energy``), and either
  ``Name #Number Set`` (PriceCharting's text importer: ``Charizard #4 Base Set``) or a name, whose trailing
  `` - <number>`` (``Pikachu - SWSH039 (General Mills)``) is also read as its number.

A trailing grade (``PSA 8``) is set aside before either is tried, and a price (``$1.65``) is never read into a field,
so the review never shows one.

Each line's raw_text is the line as it was typed, so the downloads give the lines back. A paste has a file's limits:
MAX_IMPORT_BYTES of UTF-8 and MAX_IMPORT_ROWS rows.
"""
import re
from dataclasses import dataclass

from app.core.decks import decklist_text
from app.core.imports.collection_draft import MAX_IMPORT_ROWS
from app.core.imports.collection_file import (PASTE, ImportRefused, SourceFile, SourceRow, header_first,
                                              normalise_cell, paste_text, read_file, read_table, without_tags)
from .decklist_grammar import POKEMON_DECKLIST

# The detected source, stored as collection_import.source. Never shown and never in a response.
TCGPLAYER_APP = "tcgplayer_app"
COLLECTR = "collectr"
PRICECHARTING = "pricecharting"
TCG_COLLECTOR = "tcg_collector"
DRAGON_SHIELD = "dragon_shield"
SORTED = "sorted"
LOOSE = "loose"
# PASTE (collection_file): pasted lines (#234), decklist-style or free text, not a file's columns.
SOURCES = (TCGPLAYER_APP, COLLECTR, PRICECHARTING, TCG_COLLECTOR, DRAGON_SHIELD, SORTED, LOOSE, PASTE)

# Every source row has each of these fields, "" when its file has no such column or the cell is blank:
# - quantity: as written; the matcher reads it (a blank is one copy);
# - name, simple_name: the card's name as written; simple_name is the TCGplayer app's tagless "Simple Name";
# - set_name, set_code, number: as written; PriceCharting's set_name is its console without the leading "Pokemon";
# - finish: the finish column, or PriceCharting's [bracketed] words joined by ", ";
# - language, rarity: as written; PriceCharting's language is "Japanese" or "Chinese" from its console;
# - product_id: the TCGplayer product ID only (never PriceCharting's own id);
# - category: the game column as written (Collectr Category, Sorted Collection), or PriceCharting's "Pokemon" or, for
#   another game, its whole console;
# - watchlist: "true" for a watchlist row, else "";
# - grade: the grade as written, "" when ungraded;
# - list_type: Sorted's List Type ("Folder", "Deck").
FIELDS = ("quantity", "name", "simple_name", "set_name", "set_code", "number", "finish", "language", "rarity",
          "product_id", "category", "watchlist", "grade", "list_type")


class _Prefix(str):
    """A preset column matched by how it starts, for a header that carries a date or a price source."""


@dataclass(frozen=True)
class _Preset:
    source: str
    columns: tuple
    # Preset column -> field in FIELDS.
    fields: dict
    # The column holding the row's group, or None.
    group: str | None = None
    # Source-specific clean-up of a row's fields: shape(fields, cell), where cell(column) is that column's value.
    shape: object = None


_BRACKETS = re.compile(r"\[([^\]]*)\]")


def _pricecharting(fields: dict, cell) -> None:
    """Splits "Name [Variant] #N" (in either order) and "Pokemon [Japanese|Chinese] <set>"; the grade falls back to
    the grading company."""
    text = fields["name"]
    # Up to the last "]", every "[" has one that closes it.
    end = text.rfind("]") + 1
    tags = [tag.strip() for tag in _BRACKETS.findall(text, 0, end) if tag.strip()]
    text = _BRACKETS.sub(" ", text[:end]) + text[end:]
    numbers = list(re.finditer(r"(?:^|\s)#(\S+)", text))
    if numbers:
        fields["number"] = numbers[-1].group(1)
        text = text[:numbers[-1].start()] + " " + text[numbers[-1].end():]
    fields["name"] = " ".join(text.split())
    fields["finish"] = ", ".join(tags)
    console = fields["set_name"]
    words = console.split()
    if words and words[0].casefold() in ("pokemon", "pokémon"):
        fields["category"] = words[0]
        fields["set_name"] = " ".join(words[1:])
        if len(words) > 1 and words[1].casefold() in ("japanese", "chinese"):
            fields["language"] = words[1]
    else:
        fields["category"] = console
    if fields["grade"].casefold() in ("", "ungraded"):
        fields["grade"] = cell("grading-company")


_TCGPLAYER_FIELDS = {"Quantity": "quantity", "Name": "name", "Simple Name": "simple_name", "Set": "set_name",
                     "Set Code": "set_code", "Card Number": "number", "Printing": "finish", "Language": "language",
                     "Rarity": "rarity", "Product ID": "product_id"}
_TCGPLAYER_12 = ("Quantity", "Name", "Simple Name", "Set", "Card Number", "Set Code", "Printing", "Condition",
                 "Language", "Rarity", "Product ID", "SKU")
_COLLECTR_FIELDS = {"Category": "category", "Set": "set_name", "Product Name": "name", "Card Number": "number",
                    "Rarity": "rarity", "Variance": "finish", "Grade": "grade", "Quantity": "quantity",
                    "Watchlist": "watchlist"}
_COLLECTR_14 = ("Portfolio Name", "Category", "Set", "Product Name", "Card Number", "Rarity", "Variance", "Grade",
                "Card Condition", "Average Cost Paid", "Quantity", _Prefix("Market Price"), "Watchlist", "Date Added")

PRESETS = (
    _Preset(TCGPLAYER_APP, _TCGPLAYER_12, _TCGPLAYER_FIELDS),
    _Preset(TCGPLAYER_APP, _TCGPLAYER_12 + ("Price", "Price Each"), _TCGPLAYER_FIELDS),
    _Preset(COLLECTR, _COLLECTR_14, _COLLECTR_FIELDS, "Portfolio Name"),
    _Preset(COLLECTR, _COLLECTR_14[:12] + ("Price Override", "Watchlist", "Date Added", "Notes"), _COLLECTR_FIELDS,
            "Portfolio Name"),
    _Preset(PRICECHARTING,
            ("id", "product-name", "console-name", "price-in-pennies", "include-string", "condition-string", "sku",
             "notes", "cost-basis-in-pennies", "quantity", "date-entered", "date-purchased", "grading-company",
             "grading-cert-id", "folder"),
            {"product-name": "name", "console-name": "set_name", "quantity": "quantity", "include-string": "grade"},
            "folder", _pricecharting),
    _Preset(TCG_COLLECTOR,
            ("TCG region", "Expansion", "Card number", "Card number sorting order", "Card name", "Rarity",
             "Card variant", "Card language", "Card condition", "Note", "Quantity"),
            {"Expansion": "set_name", "Card number": "number", "Card name": "name", "Rarity": "rarity",
             "Card variant": "finish", "Card language": "language", "Quantity": "quantity"}),
    _Preset(DRAGON_SHIELD,
            ("Folder Name", "Quantity", "Trade Quantity", "Card Name", "Set Code", "Set Name", "Card Number",
             "Condition", "Printing", "Language", "Price Bought", "Date Bought", "LOW", "MID", "MARKET"),
            {"Quantity": "quantity", "Card Name": "name", "Set Code": "set_code", "Set Name": "set_name",
             "Card Number": "number", "Printing": "finish", "Language": "language"},
            "Folder Name"),
    _Preset(SORTED,
            ("List Type", "List Name", "Collection", "Format", "Board", "Quantity", "Card Name", "Set Code", "Set Name",
             "Card Number", "Condition", "Printing", "Rarity", "Language", "Price Bought", "Date Bought",
             "Parent List Type", "Parent List Name", _Prefix("Current Price"), "List Cover Image",
             "Parent List Cover Image"),
            {"List Type": "list_type", "Collection": "category", "Quantity": "quantity", "Card Name": "name",
             "Set Code": "set_code", "Set Name": "set_name", "Card Number": "number", "Printing": "finish",
             "Rarity": "rarity", "Language": "language"},
            "List Name"),
)

# The loose fallback: a header cell, lower-cased with runs of anything but letters, digits and "#" as one space,
# names the field it fills. The first column naming a field wins.
_LOOSE_FIELDS = {
    "quantity": ("quantity", "qty", "count", "copies", "amount", "owned"),
    "name": ("name", "card name", "card", "product name", "product", "title"),
    "simple_name": ("simple name",),
    "set_name": ("set", "set name", "expansion", "expansion name"),
    "set_code": ("set code", "set id", "expansion code"),
    "number": ("number", "card number", "collector number", "card no", "no", "num", "nr", "#", "card #",
               "collector #"),
    "finish": ("finish", "printing", "variant", "variance", "card variant", "foil", "treatment"),
    "language": ("language", "card language", "lang"),
    "rarity": ("rarity",),
    "product_id": ("product id", "productid", "tcgplayer id", "tcgplayer product id"),
    "category": ("category", "game"),
    "watchlist": ("watchlist",),
    "grade": ("grade",),
}
_LOOSE_GROUP = ("folder", "folder name", "collection name", "list", "list name", "binder", "binder name", "portfolio",
                "portfolio name", "group")
_LOOSE_NAMES = {alias: name for name, aliases in _LOOSE_FIELDS.items() for alias in aliases}


def _key(text: str) -> str:
    """A header cell as presets compare it: normalised, whitespace collapsed, case-folded."""
    return " ".join(normalise_cell(text).split()).casefold()


def _loose_key(text: str) -> str:
    return re.sub(r"[^0-9a-z#]+", " ", _key(text)).strip()


@dataclass(frozen=True)
class _Layout:
    source: str
    # Field -> its column's index in the file.
    columns: dict
    # The group column's index, or None.
    group: int | None
    # Header key -> column index, for a preset's shape.
    positions: dict
    shape: object = None

    def read(self, record: list) -> tuple:
        cells = [normalise_cell(cell).strip() for cell in record]

        def at(index):
            return cells[index] if index is not None and index < len(cells) else ""

        fields = {name: at(self.columns.get(name)) for name in FIELDS}
        if self.shape:
            self.shape(fields, lambda column: at(self.positions.get(_key(column))))
        fields["watchlist"] = "true" if fields["watchlist"].casefold() == "true" else ""
        if fields["grade"].casefold() == "ungraded":
            fields["grade"] = ""
        return fields, (at(self.group) or None)


def _matches(cell: str, column: str) -> bool:
    if isinstance(column, _Prefix):
        return _key(cell).startswith(_key(column))
    return _key(cell) == _key(column)


def _layout(header: list) -> _Layout:
    """The header's preset, else the loose fallback; IMPORT_UNREADABLE when neither reads it."""
    positions = {}
    for index, cell in enumerate(header):
        positions.setdefault(_key(cell), index)
    for preset in PRESETS:
        if len(header) == len(preset.columns) and all(map(_matches, header, preset.columns)):
            return _Layout(preset.source, {field: positions[_key(column)] for column, field in preset.fields.items()},
                           positions[_key(preset.group)] if preset.group else None, positions, preset.shape)
    columns, group = {}, None
    for index, cell in enumerate(header):
        key = _loose_key(cell)
        if key in _LOOSE_NAMES:
            columns.setdefault(_LOOSE_NAMES[key], index)
        elif key in _LOOSE_GROUP and group is None:
            group = index
    readable = "product_id" in columns or (
        ("set_name" in columns or "set_code" in columns) and ("number" in columns or "name" in columns))
    if not readable:
        raise ImportRefused("IMPORT_UNREADABLE")
    return _Layout(LOOSE, columns, group, positions)


def read(data: bytes) -> SourceFile:
    """The file's source rows (collection_file.read_file), read by a preset or the loose fallback."""
    return read_file(data, _layout)


# A paste's lines (#234): a leading "2x" quantity, which decklist import's grammar doesn't read.
_TIMES = re.compile(r"^([0-9]+)[xX\u00d7](?=\s)")
# Free text: a leading quantity ("1000 Water Energy", "3x Pikachu"), a trailing grade, "Name #Number Set", a trailing
# " - <number>" (outside any tag), and a price anywhere.
_FREE_QUANTITY = re.compile(r"([0-9]{1,19})\s*[xX\u00d7]?\s+(?=\S)")
_GRADE = re.compile(r"(?<!\s)\s++((?:PSA|BGS|CGC|SGC|TAG|ACE)\s*[0-9]{1,2}(?:\.[0-9])?)$", re.IGNORECASE)
_HASH_NUMBER = re.compile(r"(.*\S)\s+#\s?([A-Za-z]{0,6}[0-9]+[A-Za-z]?)(?:\s+(\S.*))?")
_DASH_NUMBER = re.compile(r".*\S\s+-\s+([^\s0-9]*+[0-9]\S*+)")
_PRICE = re.compile(r"[$\u20ac\u00a3]\s?[0-9][0-9,]*(?:\.[0-9]+)?")
# A leading quantity digits, which decklist import's grammar reads only from 1 to 999.
_LEADING_DIGITS = re.compile(r"([0-9]+)\s+(?=\S)")
# The fields a pasted line can fill.
PASTE_COLUMNS = frozenset({"quantity", "name", "set_name", "set_code", "number"})


def _without_prices(text: str) -> str:
    """The line without its prices, each with the whitespace and optional dash before it."""
    kept, start = [], 0
    for price in _PRICE.finditer(text):
        before = text[start:price.start()].rstrip()
        if before.endswith(("-", "\u2013")):
            before = before[:-1].rstrip()
        kept.append(before)
        start = price.end()
    return "".join(kept) + text[start:]


def _free_text(text: str) -> dict:
    """The fields of a line decklist import's grammar can't read (module docstring), its grade set aside."""
    fields = {}
    text = " ".join(_PRICE.sub(" ", text).split())
    quantity = _FREE_QUANTITY.match(text)
    if quantity:
        fields["quantity"], text = quantity.group(1), text[quantity.end():]
    found = _HASH_NUMBER.fullmatch(text)
    if found:
        fields["name"], fields["number"], fields["set_name"] = found.group(1), found.group(2), found.group(3) or ""
        return fields
    fields["name"] = text
    dashed = _DASH_NUMBER.fullmatch(" ".join(without_tags(text).split()))
    if dashed:
        fields["number"] = dashed.group(1)
    return fields


def _pasted_line(number: int, raw: str) -> dict | None:
    """One pasted line's fields, or None for a blank or decklist section header line."""
    work = normalise_cell(raw).strip()
    if work.startswith("* "):
        work = work[2:].lstrip()
    work = _TIMES.sub(r"\1", work, count=1)
    if decklist_text.read_line(number, work, POKEMON_DECKLIST) is None:
        return None
    work = _without_prices(work).strip()
    grade = _GRADE.search(work)
    if grade:
        work = work[:grade.start()]
    fields = {"grade": grade.group(1)} if grade else {}
    line = decklist_text.read_line(number, work, POKEMON_DECKLIST)
    if isinstance(line, decklist_text.CardLine) and line.readable:
        return {**fields, "quantity": str(line.quantity), "name": line.name, "set_code": line.set_code,
                "number": line.number}
    digits = _LEADING_DIGITS.match(work)
    if digits:
        # A quantity outside 1 to 999 (or a line that doesn't read with it): read the rest as one copy, keeping the
        # digits as the quantity for the matcher to judge.
        retried = decklist_text.read_line(number, "1 " + work[digits.end():], POKEMON_DECKLIST)
        if isinstance(retried, decklist_text.CardLine) and retried.readable:
            return {**fields, "quantity": digits.group(1), "name": retried.name, "set_code": retried.set_code,
                    "number": retried.number}
    elif isinstance(line, decklist_text.IgnoredLine):
        # No quantity: one copy, when the rest reads as a card line.
        retried = decklist_text.read_line(number, "1 " + work, POKEMON_DECKLIST)
        if isinstance(retried, decklist_text.CardLine) and retried.readable:
            return {**fields, "name": retried.name, "set_code": retried.set_code, "number": retried.number}
    return {**fields, **_free_text(work)}


def read_paste(text: str) -> SourceFile:
    """The pasted text's source rows (module docstring). Refuses IMPORT_TOO_LARGE (over MAX_IMPORT_BYTES of UTF-8),
    IMPORT_UNREADABLE (a NUL character or text UTF-8 can't hold), IMPORT_EMPTY (no rows) and IMPORT_TOO_MANY_ROWS
    (stopping at row MAX_IMPORT_ROWS + 1); a header read like a file refuses as read() does."""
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
