"""Each Printing's Format Standing for the Catalog and the card popup (#959): the Deck check's own card rules, on the facts the
Deck check reads. Nothing is stored, so a ban or a corrected fact shows at once.
"""
from collections.abc import Collection
from datetime import date
from uuid import UUID

from psycopg.rows import tuple_row

from ..catalog.review import held_now
from .catalog_facts import read_card_facts
from .format_evaluator import FormatStanding, format_standing
from .format_rules import format_rules

_CARDS = """SELECT p.id, i.identity_key FROM catalog_printing p JOIN catalog_identity i ON i.id = p.identity_id
WHERE p.id = ANY(%s::uuid[])"""


def read_standings(conn, printing_ids: Collection[UUID], on: date) -> dict[UUID, FormatStanding]:
    """The standing in Standard of each Printing on ``on``. It makes several reads, so call it in a REPEATABLE READ
    transaction."""
    with conn.cursor(row_factory=tuple_row) as cur:
        printings = cur.execute(_CARDS, (list(printing_ids),)).fetchall()
    cards = read_card_facts(conn, {key for _, key in printings})
    held, rules = held_now(conn, printing_ids), format_rules("standard")
    versions = {(key, printing_id in held) for printing_id, key in printings}
    standings = {(key, is_held): format_standing(key, cards.get(key), is_held, rules, on) for key, is_held in versions}
    return {printing_id: standings[key, printing_id in held] for printing_id, key in printings}
