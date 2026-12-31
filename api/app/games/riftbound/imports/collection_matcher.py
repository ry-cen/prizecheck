"""Riftbound Collection Import matching: each source row to one Card Edition of the active Riftbound Catalog.

Nothing is left out by a filter: a Riftbound file has no watchlist, language or other-game column to read. A Printing
counts only when it isn't withdrawn and has an active Card Edition in the active generation. A row whose quantity can't
be read (collection_draft.quantity_of) is unreadable. Otherwise the first step that answers wins:

1. **Set and number.** The row's sets are the Catalog sets its set code or set column names, by code (``OGN``) or by
   name, compared without case, accents or punctuation. A number is compared without its set's size (``027/298``),
   leading zeros or case, and a number joined to a set code (``OGN-027``) looks in that set. One Printing is the row's
   card; several are ``ambiguous``, with them as candidates.
2. **Name within the row's sets.** The row's name, compared without case, accents, punctuation or (…) and […] tags,
   among the Printings of its sets: one is the row's card, ``by_name``; several are ``ambiguous``. When the row's sets
   hold none, every Printing of that name elsewhere is a candidate (``ambiguous``, even one): a card is never guessed
   from another set than the row's.
3. **Name alone.** A row that names no set the Catalog holds (blank, or one it lacks): the one Printing of that name
   is the row's card, ``by_name``; several are ``ambiguous``, with them as candidates.
4. Otherwise the row is ``not_found``, or ``unreadable`` when it has no number and no name to match by.

Once a step names the Printing, its Edition: a Printing with one Edition gets it whatever the row's finish says.
Otherwise the Edition the row's finish column names (FINISH_WORDS) is matched; when it names none, or several fit, the
Unspecified Variant is finish_unknown, and a card with no Unspecified Variant is ambiguous, with the Printing and no
Edition, until the collector picks its finish (or skips the row).

The active generation's Printings are read in one query and matched in memory: a Riftbound Catalog is a few thousand
Printings. Pure SQL reads: nothing here writes, reads prices or starts a catalog pull.
"""
import re
import unicodedata
from dataclasses import dataclass, field
from uuid import UUID

from app.core.catalog.card_facts import number_order
from app.core.imports.collection_draft import RowMatch, editions_of, quantity_of
from app.core.imports.collection_file import without_tags

# The most candidates a row keeps (Pick one).
MAX_CANDIDATES = 20
# The visible Printings of a generation, with each one's set code.
PRINTINGS = """SELECT gp.printing_id,gp.display_name,gp.set_id,gp.set_name,coalesce(sc.code,'') AS code,
    gp.collector_number
  FROM catalog_generation_printing gp LEFT JOIN catalog_set_code sc ON sc.set_id=gp.set_id
  WHERE gp.generation_id=%s AND NOT gp.tombstoned AND EXISTS (SELECT 1 FROM catalog_generation_edition ge
    WHERE ge.generation_id=gp.generation_id AND ge.printing_id=gp.printing_id AND ge.active)"""
# A finish column's words, as finish_key reads them, to the finish of an Edition's descriptor.
FINISH_WORDS = {"normal": "normal", "non foil": "normal", "nonfoil": "normal", "regular": "normal",
                "standard": "normal", "foil": "foil", "foiled": "foil", "metal": "metal"}
UNSPECIFIED = "unspecified"
# The descriptor keys that describe the physical card, and the Unspecified Variant's own keys.
PUBLIC_KEYS = ("finish", "kind", "label")
_JOINED_NUMBER = re.compile(r"([A-Za-z0-9]{2,4})-(.+)")


def plain(text: str) -> str:
    """Text as names and sets compare: accents dropped, case-folded, runs of anything but letters and digits as one
    space ("Kai'Sa" is "kai sa")."""
    letters = "".join(char for char in unicodedata.normalize("NFKD", text) if not unicodedata.combining(char))
    return " ".join(re.sub(r"[^0-9a-z]+", " ", letters.casefold()).split())


def name_key(text: str) -> str:
    return plain(without_tags(text))


def number_key(text: str) -> str:
    """A collector number as numbers compare: without its set's size, case or leading zeros ("027/298" is "27")."""
    return re.sub(r"^0+(?=[0-9])", "", text.split("/")[0].strip().casefold())


def number_readings(text: str) -> list[tuple[str | None, str]]:
    """(set code or None, number key) for each way a number reads: as written, and a number joined to a set code
    ("OGN-027") in that set."""
    text = text.strip()
    if not text:
        return []
    found = [(None, number_key(text))]
    joined = _JOINED_NUMBER.fullmatch(text)
    if joined:
        found.append((joined.group(1), number_key(joined.group(2))))
    return found


@dataclass
class CatalogIndex:
    """The generation's Printings, in card order, by what rows name them by."""
    # A set's code or name (plain) -> its set ids.
    sets: dict = field(default_factory=dict)
    # (set id, number key) -> Printings.
    numbered: dict = field(default_factory=dict)
    # Name key -> [(Printing, set id)].
    named: dict = field(default_factory=dict)

    def sets_for(self, cell: str) -> set:
        return self.sets.get(plain(cell), set())


def catalog_index(conn, generation: UUID) -> CatalogIndex:
    index = CatalogIndex()
    rows = conn.execute(PRINTINGS, (generation,)).fetchall()
    rows.sort(key=lambda row: (row["display_name"].casefold(), row["set_name"], number_order(row["collector_number"]),
                               str(row["printing_id"])))
    for row in rows:
        printing, set_id = row["printing_id"], row["set_id"]
        for cell in (row["code"], row["set_name"]):
            if plain(cell):
                index.sets.setdefault(plain(cell), set()).add(set_id)
        for _, key in number_readings(row["collector_number"]):
            index.numbered.setdefault((set_id, key), []).append(printing)
        index.named.setdefault(name_key(row["display_name"]), []).append((printing, set_id))
    return index


def _one_or_candidates(printings: list, by_name: bool) -> tuple:
    """(Printing or None, candidates, by_name): one Printing is the card; several are candidates."""
    printings = list(dict.fromkeys(printings))
    if len(printings) == 1:
        return printings[0], (), by_name
    return None, tuple(printings[:MAX_CANDIDATES]), False


def _answer(fields: dict, index: CatalogIndex) -> tuple | None:
    """Steps 1 to 3 for a row with a quantity: (Printing or None, candidates, by_name), or None (not found)."""
    sets = set().union(*(index.sets_for(cell) for cell in (fields["set_code"], fields["set_name"]) if cell.strip()))
    for code, key in number_readings(fields["number"]):
        look = index.sets_for(code) if code else sets
        hits = [printing for set_id in sorted(look) for printing in index.numbered.get((set_id, key), [])]
        if hits:
            return _one_or_candidates(hits, False)
    named = index.named.get(name_key(fields["name"]), []) if name_key(fields["name"]) else []
    within = [printing for printing, set_id in named if set_id in sets]
    if within:
        return _one_or_candidates(within, True)
    if named and sets:
        return None, tuple(dict.fromkeys(printing for printing, _ in named))[:MAX_CANDIDATES], False
    if named:
        return _one_or_candidates([printing for printing, _ in named], True)
    return None


def match(conn, generation: UUID, rows: list, source: str, columns=frozenset()) -> list[RowMatch]:
    """One RowMatch per source row (collection_file.SourceRow), in order, against `generation`."""
    index = catalog_index(conn, generation)
    quantities = [quantity_of(row.fields["quantity"]) for row in rows]
    answers = [None if quantity is None else _answer(row.fields, index) for row, quantity in zip(rows, quantities)]
    editions = editions_of(conn, generation, (answer[0] for answer in answers if answer))
    matches = []
    for row, quantity, answer in zip(rows, quantities, answers):
        if quantity is None or (answer is None and not row.fields["number"].strip()
                                and not name_key(row.fields["name"])):
            matches.append(RowMatch("unreadable", quantity, None, None))
        elif answer is None:
            matches.append(RowMatch("not_found", quantity, None, None))
        elif answer[0] is None:
            matches.append(RowMatch("ambiguous", quantity, None, None, answer[1]))
        else:
            status, edition = edition_for(source, row.fields, editions[answer[0]])
            if status == "matched" and answer[2]:
                status = "by_name"
            matches.append(RowMatch(status, quantity, answer[0], edition, answer[1], answer[2]))
    return matches


# ---------------------------------------------------------------- finishes


def unspecified(descriptor) -> bool:
    """Whether a descriptor is the Unspecified Variant ({"kind": "unspecified", "label": "Unspecified Variant"})."""
    return isinstance(descriptor, dict) and (descriptor.get("kind") == UNSPECIFIED
                                             or descriptor.get("label") == "Unspecified Variant")


def finish_of(descriptor) -> str | None:
    """An Edition's finish ("normal", "foil", "metal"), UNSPECIFIED for the Unspecified Variant, or None when it says
    none. A collector's finish reads the same way."""
    if unspecified(descriptor):
        return UNSPECIFIED
    value = descriptor.get("finish") if isinstance(descriptor, dict) else None
    return (value.strip().casefold() or None) if isinstance(value, str) else None


def public_descriptor(descriptor) -> dict:
    """The descriptor with its physical keys only, as every response shows it."""
    if not isinstance(descriptor, dict):
        return {}
    return {key: value for key, value in descriptor.items() if key in PUBLIC_KEYS}


def choose(wanted: str | None, editions: list):
    """The one Edition (a row with "descriptor") of `editions` whose finish is `wanted`, or None."""
    found = [edition for edition in editions if wanted is not None and finish_of(edition["descriptor"]) == wanted]
    return found[0] if len(found) == 1 else None


def wanted_from_row(fields: dict) -> str | None:
    """The finish a row's finish column names (FINISH_WORDS), or None for a blank or unknown word."""
    return FINISH_WORDS.get(plain(fields.get("finish", "")))


def edition_for(source: str, fields: dict, choices: list) -> tuple[str, UUID | None]:
    """(status, Edition) for a row whose Printing has these active Editions (module docstring, last paragraph)."""
    chosen = choices[0] if len(choices) == 1 else choose(wanted_from_row(fields), choices)
    if chosen is not None:
        return "matched", chosen["edition_id"]
    unknown = [choice for choice in choices if unspecified(choice["descriptor"])]
    if unknown:
        return "finish_unknown", unknown[0]["edition_id"]
    return "ambiguous", None
