"""What the Catalog knows about each Card Identity, as the Format check reads it (#959).

Every accepted Printing of a name speaks for it, so a labelled version such as "Teemo (Metal)" counts with the plain card.
A Printing held for review now says nothing, and one held out of the Catalog could still make its name legal, so it counts as
a Printing with no number. A fact no Printing records, or that two disagree on, is unknown. The owner's reviewed facts come
first.
"""
from collections.abc import Collection, Mapping

from psycopg.rows import dict_row

from ..catalog.review import held_now
from .format_evaluator import CardFacts, PrintingNumber
from .reviewed_facts import DOMAINS, ReviewedCard, reviewed_facts

_PRINTINGS = """
SELECT i.identity_key, i.display_name, gp.printing_id, gp.set_id, nullif(btrim(gp.collector_number), '') AS number,
  -- Null domains_recorded: neither this release's loader nor 010_format_facts.sql wrote the row, so its type isn't sure.
  CASE WHEN f.domains_recorded IS NOT NULL THEN nullif(f.card_types, '{}') END AS card_types,
  CASE WHEN f.domains_recorded AND f.domains <@ %(known_domains)s::text[] THEN f.domains END AS domains,
  f.tags, f.is_unique AS "unique"
FROM catalog_state s
JOIN catalog_generation_printing gp ON gp.generation_id = s.active_generation AND NOT gp.tombstoned
JOIN catalog_printing p ON p.id = gp.printing_id
JOIN catalog_identity i ON i.id = p.identity_id
LEFT JOIN riftbound_card_facts f ON f.printing_id = gp.printing_id
WHERE s.singleton AND (%(keys)s::text[] IS NULL OR i.identity_key = ANY(%(keys)s))
ORDER BY i.identity_key, gp.set_id, gp.source_id"""

_HELD_OUT = """
SELECT card->>'identity_key' AS identity_key, group_id::text AS set_id FROM riftbound_held_card
WHERE printing_id IS NULL AND card->>'identity_key' = ANY(%s) ORDER BY group_id, source_id"""


def _agreed(rows, fact):
    """What the Printings that record a fact say, when they all say the same."""
    values = {frozenset(row[fact]) if isinstance(row[fact], list) else row[fact] for row in rows if row[fact] is not None}
    return values.pop() if len(values) == 1 else None


def read_card_facts(conn, identity_keys: Collection[str] | None = None,
                    reviewed: Mapping[str, ReviewedCard] | None = None) -> dict[str, CardFacts]:
    """CardFacts by ``identity_key`` for the cards asked for, or for the whole Catalog. A card that isn't in the Catalog is
    left out. It makes several reads, so call it in a REPEATABLE READ transaction, or with catalog_state locked."""
    reviewed = reviewed_facts() if reviewed is None else reviewed
    with conn.cursor(row_factory=dict_row) as cur:
        rows = cur.execute(_PRINTINGS, {"keys": None if identity_keys is None else list(identity_keys),
                                        "known_domains": list(DOMAINS)}).fetchall()
        held_out = cur.execute(_HELD_OUT, ([row["identity_key"] for row in rows],)).fetchall()
    held = held_now(conn, [row["printing_id"] for row in rows])
    printings = {}
    for row in rows:
        printings.setdefault((row["identity_key"], row["display_name"]), []).append(row)
    cards = {}
    for (key, name), versions in printings.items():
        sure = [row for row in versions if row["printing_id"] not in held]
        card = CardFacts(name, **{fact: _agreed(sure, fact) for fact in ("card_types", "domains", "tags", "unique")},
                         printings=tuple(PrintingNumber(row["set_id"], None if row["printing_id"] in held else row["number"])
                                         for row in versions)
                         + tuple(PrintingNumber(row["set_id"], None) for row in held_out if row["identity_key"] == key))
        cards[key] = reviewed[key].correct(card) if key in reviewed else card
    return cards
