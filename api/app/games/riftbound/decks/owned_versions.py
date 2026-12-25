"""The Editions a Deck List line may switch to because the collector owns them (#952): every Edition of its card, whatever
the set, finish or art, read for the lines that still need copies. How many copies each has free for the line is
``app.core.decks.swap_hints``.

A Printing held for review now (``held_now``) is left out on both sides, since which card it is isn't settled: it is never
offered, and a line naming it is offered nothing. Riftbound has no Will accept choices, so only the card itself counts."""
from collections.abc import Iterable
from uuid import UUID

from app.core.decks.swap_hints import GroupEdition, SwapCapture, capture_swaps
from app.core.inventory.allocation import WantListCounting
from app.games.riftbound.catalog.review import held_now

# Every Edition of the given Editions' Card Identities, and whether it may start a new Deck List line, as the batch route
# checks.
VERSIONS = """SELECT e.id AS edition_id,e.printing_id,p.identity_id AS group_id,
  coalesce(pd.display_name,ci.display_name) AS name,coalesce(pd.set_id,'') AS set_id,psc.set_code AS set_code,
  coalesce(pd.set_name,'') AS set_name,coalesce(pd.collector_number,'') AS collector_number,e.descriptor,
  EXISTS (SELECT 1 FROM catalog_state s
    JOIN catalog_generation_edition ge ON ge.generation_id=s.active_generation AND ge.edition_id=e.id AND ge.active
    JOIN catalog_generation_printing gp ON gp.generation_id=ge.generation_id AND gp.printing_id=ge.printing_id
    WHERE s.singleton AND NOT gp.tombstoned) AS available
  FROM catalog_printing p
  JOIN catalog_identity ci ON ci.id=p.identity_id
  JOIN catalog_printing_set_code psc ON psc.printing_id=p.id
  JOIN catalog_edition e ON e.printing_id=p.id
  LEFT JOIN catalog_printing_display pd ON pd.printing_id=p.id
  WHERE p.identity_id IN (SELECT own.identity_id FROM catalog_edition line
    JOIN catalog_printing own ON own.id=line.printing_id WHERE line.id=ANY(%s))"""


def versions(conn, needed: Iterable[UUID]) -> list[GroupEdition]:
    """Every Edition of the ``needed`` Editions' cards, grouped by Card Identity, less those of a Printing held now."""
    wanted = sorted(set(needed))
    rows = conn.execute(VERSIONS, (wanted,)).fetchall() if wanted else []
    held = held_now(conn, {row['printing_id'] for row in rows})
    return [GroupEdition(**{key: value for key, value in row.items() if key != 'printing_id'})
            for row in rows if row['printing_id'] not in held]


def read_owned_versions(conn, user_id: str, deck_id: UUID | None, needed: set[UUID],
                        counting: WantListCounting) -> SwapCapture:
    """What the versions offered to the lines in scope need, read in the Want List capture's transaction."""
    return capture_swaps(conn, user_id, needed, counting, group_editions=versions(conn, needed))
