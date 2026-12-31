"""Collection Import reads any file or pasted list in time proportional to its size, whatever is in it. `re` holds the
GIL for a whole match, so one slow match on the import's thread would stop every other request too.

Each text is far below MAX_IMPORT_BYTES and reads in well under a second. LIMIT is loose: a reader that starts again at
each character of a long run needs much longer than it."""
import signal
from contextlib import contextmanager
from uuid import uuid4

import pytest

from app.main import connect  # first: app.main imports the routers, and they import the readers
from app.core.imports.collection_file import ImportRefused, without_tags
from app.games.pokemon.imports import collection_import_aliases as aliases
from app.games.pokemon.imports import collection_import_matcher as pokemon_matcher
from app.games.pokemon.imports import collection_import_reader as pokemon_reader
from app.games.pokemon.imports.import_name_matching import named_printings, without_marks
from app.games.riftbound.imports import collection_matcher as riftbound_matcher
from app.games.riftbound.imports import collection_reader as riftbound_reader

SIZE = 250_000
LIMIT = 10
CELL = 130_000  # csv refuses a cell past 131,072 characters
PRICECHARTING = ("id,product-name,console-name,price-in-pennies,include-string,condition-string,sku,notes,"
                 "cost-basis-in-pennies,quantity,date-entered,date-purchased,grading-company,grading-cert-id,folder\n")
PASTES = {
    "spaces": "zz a" + " " * SIZE + "b",
    "spaces after a dash": "zz -" + " " * SIZE + "b",
    "spaces before a header": " " * SIZE + "x\nName,Set,Number\na,b,1",
    "open square brackets": "zz " + "[" * SIZE,
    "open brackets with tags": "zz " + "[(a)" * (SIZE // 4),
    "open round brackets": "zz " + "(" * SIZE,
    "digits after a dash": "zz - " + "1" * SIZE + " x",
    "numbers after dashes": "zz" + " - 1" * (SIZE // 4),
    "hashes": "zz" + " #1a1" * (SIZE // 5),
    "a promo number": "1 a SM SM" + "0" * SIZE + "a",
    "prices": "zz " + "$1 - " * (SIZE // 5),
    "grades": "zz" + " PSA 8" * (SIZE // 6),
    "accents": "zz a" + "\u0301" * (SIZE // 4) + "\u0323" * (SIZE // 4),
}


@contextmanager
def within_limit():
    """Fails the test once LIMIT seconds pass, even inside one long match."""
    def late(signum, frame):
        raise AssertionError(f"not read in {LIMIT} s")
    before = signal.signal(signal.SIGALRM, late)
    signal.setitimer(signal.ITIMER_REAL, LIMIT)
    try:
        yield
    finally:
        signal.setitimer(signal.ITIMER_REAL, 0)
        signal.signal(signal.SIGALRM, before)


def read_pokemon(read, source):
    try:
        found = read(source)
    except ImportRefused:
        return
    for row in found.rows:
        pokemon_matcher.left_out_reason(row.fields, found.source, found.columns)
        pokemon_matcher.card_name(row.fields)
        for number in aliases.number_readings(row.fields["number"]):
            aliases.promo_set(number)


def read_riftbound(read, source):
    try:
        found = read(source)
    except ImportRefused:
        return
    for row in found.rows:
        riftbound_matcher.name_key(row.fields["name"])
        riftbound_matcher.number_readings(row.fields["number"])


@pytest.mark.serial(reason="asserts an upper bound on the readers' elapsed time")
@pytest.mark.parametrize("text", PASTES.values(), ids=PASTES)
def test_a_pasted_list_reads_quickly_whatever_is_in_it(text):
    with within_limit():
        read_pokemon(pokemon_reader.read_paste, text)
        read_riftbound(riftbound_reader.read_paste, text)


@pytest.mark.serial(reason="asserts an upper bound on the readers' elapsed time")
@pytest.mark.parametrize("text", [
    " " * SIZE + "x\nName,Set,Number\na,b,1\n",
    "Name,Set,Number\n" + ("[" * CELL + ",b,1\n") * 4,
    "Name,Set,Number\n" + ("a - " + "1" * (CELL - 10) + " x,b,1\n") * 2,
    "Name,Set,Number\na,b,SM" + "0" * (CELL - 10) + "x\n",
    PRICECHARTING + ("1," + "[" * CELL + ",Pokemon Base Set" + "," * 12 + "\n") * 8,
], ids=["spaces before a header", "open brackets", "digits after a dash", "a promo number", "PriceCharting brackets"])
def test_a_file_reads_quickly_whatever_is_in_it(text):
    with within_limit():
        read_pokemon(pokemon_reader.read, text.encode())
        read_riftbound(riftbound_reader.read, text.encode())


@pytest.mark.parametrize("text,expected", [
    ("Pikachu (Holo) [Stamped]", "Pikachu    "), ("a [b (c) d", "a [b   d"), ("a [b] [c (d", "a   [c (d"),
    ("a (b] c) [d", "a   [d"), ("a (b (c) d", "a (b   d"), ("[]()", "  "), ("a ] b )", "a ] b )")])
def test_tags_go_and_brackets_nothing_closes_stay(text, expected):
    assert without_tags(text) == expected


@pytest.mark.parametrize("name,expected", [
    ("Raichu GX - 20/68 (#60 Pikachu Stamped)", "Raichu GX"), ("Pikachu - 25 - 26", "Pikachu - 25"),
    ("Pikachu - Red", "Pikachu - Red"), ("Pikachu -25", "Pikachu -25"), ("(Promo) - 12", ""), ("- 12", "- 12"),
    ("Mr.  Mime\t-  a1b  ", "Mr. Mime"), ("", "")])
def test_a_card_name_drops_its_tags_and_last_number(name, expected):
    assert pokemon_matcher.card_name({"name": name}) == expected


@pytest.mark.parametrize("line,name", [
    ("Pikachu $1.65", "Pikachu"), ("Pikachu - $1.65", "Pikachu"), ("Pikachu \u2013 \u20ac 2,000.50 Foil", "Pikachu Foil"),
    ("Pikachu - - $3", "Pikachu -"), ("$1 $2 Pikachu", "Pikachu"), ("Pikachu $ x", "Pikachu $ x")])
def test_a_pasted_line_drops_its_prices(line, name):
    assert [row.fields["name"] for row in pokemon_reader.read_paste(line).rows] == [name]


@pytest.mark.parametrize("name,fields", [
    ("Charizard [1st Edition] #4", ("Charizard", "1st Edition", "4")), ("Charizard #4 [Holo] [x", ("Charizard [x", "Holo", "4")),
    ("Charizard [Holo", ("Charizard [Holo", "", ""))])
def test_a_pricecharting_name_keeps_a_bracket_nothing_closes(name, fields):
    row = pokemon_reader.read((PRICECHARTING + f"1,{name},Pokemon Base Set" + "," * 12 + "\n").encode()).rows[0]
    assert (row.fields["name"], row.fields["finish"], row.fields["number"]) == fields


def test_a_name_reaches_the_database_without_its_combining_marks():
    class Database:
        def execute(self, _query, parameters):
            self.names = parameters[1]
            return self

        def fetchall(self):
            return []

    database = Database()
    named_printings(database, uuid4(), [
        (1, "Flabe\u0301be\u0301" + "\u0323\u0301\u0f73" * 1000), (2, "Flab\u00e9b\u00e9 \u2640")])
    assert database.names == ["Flabebe", "Flab\u00e9b\u00e9 \u2640"]


def test_the_database_reads_a_name_the_same_without_its_combining_marks():
    names = ["Flabe\u0301be\u0301", "\u0301", "Farfetch\u2019d\u0323", "a\u0f73b \u212a\u0344", "Pok\u00e9 Ball"]
    with connect() as conn:
        for name in names:
            row = conn.execute("SELECT catalog_search_words(%s) AS whole,catalog_search_words(%s) AS bare",
                               (name, without_marks(name))).fetchone()
            assert row["whole"] == row["bare"]
