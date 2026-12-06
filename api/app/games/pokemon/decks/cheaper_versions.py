"""The playable versions Deck cost and Want List cost price for cheaper versions (#794).

A Card Edition's candidate versions are what the copy sheet's swap list offers (``catalog_browse``'s ``reprints_of``):
the active Editions of its own Printing and of the other Printings ``import_owned.groups`` reaches, its effective
Reprint Group or, for a Basic Energy, every Basic Energy of its type. A candidate is playable only when its stored Format
Standing (``format_standing``, the format evaluator's per-card judgement) is no worse than the named Edition's in every
Format: legal before unknown before not legal. A Pokémon printing keeps its own standing whatever its Reprint Group
(``pokemon_reprint_inheritance`` is off in every rules file), so an older reprint can be out of a Format the named one is
in. So a switch never makes the Deck's format result worse, and since copy limits count by Card Identity, it leaves the
copy-limit result as it was.

While any Format's stored standings are stale, only the Editions of the named Edition's own Printing are offered: they
share its standing. The rebuild runs after every catalog or attribute writer, so that window is short.

One REPEATABLE READ catalog read, after the inventory capture has committed and before the one price read: the asked
Editions' Printings, the groups, the active Editions of every Printing reached, their standings and their display data.
It gets at most ``CATALOG_SHARE`` of the budget left, so the cost figures keep the larger part of it whatever this read
does.
"""
import time
from dataclasses import replace
from uuid import UUID

import psycopg

from app.core.prices.cost import Playable
from app.core.prices.price_budget import Budget
from app.db import connect
from app.games.pokemon.decks.line_display import read_line_display
from app.games.pokemon.formats import format_standing
from app.games.pokemon.formats.format_evaluator import FORMATS
from app.games.pokemon.imports.import_owned import groups
from app.games.pokemon.prices import prices

ACTIVE_EDITIONS = """SELECT ge.edition_id,ge.printing_id FROM catalog_generation_edition ge
  JOIN catalog_generation_printing gp ON gp.generation_id=ge.generation_id AND gp.printing_id=ge.printing_id
  JOIN catalog_edition e ON e.id=ge.edition_id
  WHERE ge.generation_id=%s AND ge.active AND NOT gp.tombstoned AND ge.printing_id=ANY(%s)
  ORDER BY e.descriptor_key,e.id"""
# The share of the wait budget left that the catalog read may spend; the price read keeps the rest.
CATALOG_SHARE = 1 / 3
# As the price read's connection (``prices._read_rows``): an abandoned read ends on its own.
CONNECT_TIMEOUT_S = 2
RANK = {'not_legal': 0, 'unknown': 1, 'legal': 2}


def _no_worse(version: UUID, named: UUID, standings: dict) -> bool:
    """Whether ``version`` stands at least as well as ``named`` in every Format. A missing standing is unknown."""
    def rank(edition, name):
        standing = standings.get(edition, {}).get(name)
        return RANK[standing.status if standing else 'unknown']
    return all(rank(version, name) >= rank(named, name) for name in FORMATS)


def _read(edition_ids: list[UUID], timeout_ms: int) -> Playable:
    with connect(connect_timeout=CONNECT_TIMEOUT_S) as conn:
        conn.isolation_level = psycopg.IsolationLevel.REPEATABLE_READ
        conn.read_only = True
        with conn.transaction():
            conn.execute(f'SET LOCAL statement_timeout = {max(1, int(timeout_ms))}')
            conn.execute(f'SET LOCAL lock_timeout = {max(1, int(timeout_ms))}')
            generation = conn.execute('SELECT active_generation FROM catalog_state WHERE singleton').fetchone()
            generation = generation['active_generation'] if generation else None
            printing_of = {row['id']: row['printing_id'] for row in conn.execute(
                'SELECT id,printing_id FROM catalog_edition WHERE id=ANY(%s)', (edition_ids,))}
            current = generation is not None and format_standing.current_keys(conn) is not None
            reached = groups(conn, generation, printing_of.values()) if current else {}
            printings = {printing: (printing, *reached.get(printing, ())) for printing in printing_of.values()}
            active: dict[UUID, list[UUID]] = {}
            if generation:
                wanted = sorted({printing for found in printings.values() for printing in found})
                for row in conn.execute(ACTIVE_EDITIONS, (generation, wanted)):
                    active.setdefault(row['printing_id'], []).append(row['edition_id'])
            candidates = {edition: [other for printing in printings.get(printing_of.get(edition), ())
                                    for other in active.get(printing, ()) if other != edition]
                          for edition in edition_ids}
            asked = {*candidates, *(other for others in candidates.values() for other in others)}
            standings = format_standing.read_standings(conn, asked) if current else {}
            versions = {edition: (edition, *(other for other in others if _no_worse(other, edition, standings)))
                        for edition, others in candidates.items()}
            display = read_line_display(conn, {version for found in versions.values() for version in found})
    return Playable(versions=versions, display=display)


def read_playable(edition_ids, budget: Budget) -> Playable:
    """The playable versions of each of ``edition_ids``, inside ``CATALOG_SHARE`` of ``budget``. A read that runs out
    of time or fails answers ``failed`` instead, which makes only the cheaper-versions figures incomplete."""
    ids = list(dict.fromkeys(edition_ids))
    if not ids:
        return Playable()
    share = replace(budget, wait_until=time.monotonic() + budget.wait_remaining() * CATALOG_SHARE)
    if share.wait_remaining() <= 0:
        return Playable(failed='deadline')
    try:
        return prices._bounded(lambda: _read(ids, share.pg_timeout_ms()), share.wait_remaining())
    except prices._Late:
        return Playable(failed='deadline')
    except (psycopg.Error, OSError):
        return Playable(failed='deadline' if share.wait_remaining() <= 0 else 'store_unavailable')
