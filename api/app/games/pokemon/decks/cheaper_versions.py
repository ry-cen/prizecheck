"""The playable versions Deck cost and Want List cost price for cheaper versions (#794).

A Card Edition's playable versions are what the copy sheet's swap list offers (``catalog_browse``'s ``reprints_of``):
the active Editions of its own Printing and of the other Printings ``import_owned.groups`` reaches, its effective
Reprint Group or, for a Basic Energy, every Basic Energy of its type. Format legality follows the Reprint Group and copy
limits count by Card Identity, so switching to one changes neither the Deck's format result nor its copy-limit result.

One read, after the inventory capture has committed and before the one price read, bounded by the request's budget like
both: the asked Editions' Printings, the groups, the active Editions of every Printing reached, and their display data.
"""
from uuid import UUID

import psycopg

from app.core.prices.cost import Playable
from app.core.prices.price_budget import Budget
from app.db import connect
from app.games.pokemon.decks.line_display import read_line_display
from app.games.pokemon.imports.import_owned import groups
from app.games.pokemon.prices import prices

ACTIVE_EDITIONS = """SELECT ge.edition_id,ge.printing_id FROM catalog_generation_edition ge
  JOIN catalog_generation_printing gp ON gp.generation_id=ge.generation_id AND gp.printing_id=ge.printing_id
  JOIN catalog_edition e ON e.id=ge.edition_id
  WHERE ge.generation_id=%s AND ge.active AND NOT gp.tombstoned AND ge.printing_id=ANY(%s)
  ORDER BY e.descriptor_key,e.id"""


def _read(edition_ids: list[UUID], timeout_ms: int) -> Playable:
    with connect() as conn, conn.transaction():
        conn.execute(f'SET LOCAL statement_timeout = {max(1, int(timeout_ms))}')
        conn.execute(f'SET LOCAL lock_timeout = {max(1, int(timeout_ms))}')
        generation = conn.execute('SELECT active_generation FROM catalog_state WHERE singleton').fetchone()
        printing_of = {row['id']: row['printing_id'] for row in conn.execute(
            'SELECT id,printing_id FROM catalog_edition WHERE id=ANY(%s)', (edition_ids,))}
        generation = generation['active_generation'] if generation else None
        reached = groups(conn, generation, printing_of.values()) if generation else {}
        printings = {printing: (printing, *reached.get(printing, ())) for printing in printing_of.values()}
        active: dict[UUID, list[UUID]] = {}
        if generation:
            wanted = sorted({printing for found in printings.values() for printing in found})
            for row in conn.execute(ACTIVE_EDITIONS, (generation, wanted)):
                active.setdefault(row['printing_id'], []).append(row['edition_id'])
        versions = {}
        for edition in edition_ids:
            others = [other for printing in printings.get(printing_of.get(edition), ())
                      for other in active.get(printing, ()) if other != edition]
            versions[edition] = (edition, *others)
        display = read_line_display(conn, {version for found in versions.values() for version in found})
    return Playable(versions=versions, display=display)


def read_playable(edition_ids, budget: Budget) -> Playable:
    """The playable versions of each of ``edition_ids``, inside ``budget``. A read that runs out of time or fails
    answers ``failed`` instead, which makes only the cheaper-versions figures incomplete."""
    ids = list(dict.fromkeys(edition_ids))
    if not ids:
        return Playable()
    try:
        return prices._bounded(lambda: _read(ids, budget.pg_timeout_ms()), budget.wait_remaining())
    except prices._Late:
        return Playable(failed='deadline')
    except (psycopg.Error, OSError):
        return Playable(failed='deadline' if budget.wait_remaining() <= 0 else 'store_unavailable')
