"""The Editions a Deck List line may switch to because the collector owns them (#952): any Edition of its card, whatever
the set, finish or art, read for the lines that still need copies. How many copies each has free for the line is
``app.core.decks.swap_hints``.

A Printing held for review now (``held_now``) is left out on both sides, since which card it is isn't settled: it is never
offered, and a line naming it is offered nothing. Riftbound has no Will accept choices, so only the card itself counts."""
from collections.abc import Iterable
from dataclasses import dataclass, replace
from uuid import UUID

from app.core.connection_reuse import keep_plan, kept
from app.core.decks.swap_hints import IN_PLAY, GroupEdition, SwapCapture
from app.core.decks.want_list import WantListCapture
from app.games.riftbound.catalog.review import held_now

# The Editions in play of the given Editions' Card Identities, and whether each may start a new Deck List line, as the
# batch route checks. The cards are found first: PostgreSQL otherwise checks which Editions of the whole Catalog are in play.
VERSIONS = f"""WITH card AS MATERIALIZED (SELECT DISTINCT own.identity_id FROM catalog_edition line
    JOIN catalog_printing own ON own.id=line.printing_id WHERE line.id=ANY(%s)),
  version AS MATERIALIZED (SELECT e.id,e.printing_id,p.identity_id FROM card
    JOIN catalog_printing p ON p.identity_id=card.identity_id
    JOIN catalog_edition e ON e.printing_id=p.id WHERE {IN_PLAY})
  SELECT v.id AS edition_id,v.printing_id,v.identity_id,
  EXISTS (SELECT 1 FROM catalog_state s
    JOIN catalog_generation_edition ge ON ge.generation_id=s.active_generation AND ge.edition_id=v.id AND ge.active
    JOIN catalog_generation_printing gp ON gp.generation_id=ge.generation_id AND gp.printing_id=ge.printing_id
    WHERE s.singleton AND NOT gp.tombstoned) AS available
  FROM version v"""
VERSIONS_KEPT = kept(VERSIONS)


@dataclass(frozen=True)
class Version:
    identity_id: UUID   # Its card.
    available: bool     # May start a new Deck List line.


def read_versions(conn, user_id: str, needed: Iterable[UUID]) -> dict[UUID, Version]:
    """The Editions in play (``swap_hints.IN_PLAY``) of the ``needed`` Editions' cards, less those of a Printing held now.
    The Want List's capture counts those its Decks' lines don't already name."""
    wanted = sorted(set(needed))
    if not wanted:
        return {}
    keep = keep_plan(wanted)
    rows = conn.execute(VERSIONS_KEPT if keep else VERSIONS, (wanted, user_id, user_id), prepare=keep).fetchall()
    held = held_now(conn, {row['printing_id'] for row in rows})
    return {row['edition_id']: Version(row['identity_id'], row['available'])
            for row in rows if row['printing_id'] not in held}


def swap_capture(capture: WantListCapture, display: dict[UUID, dict]) -> SwapCapture:
    """The capture's versions and their counts, as ``swap_hints.options`` takes them. ``display`` holds each one's display
    fields (``edition_display``)."""
    counts, versions = capture.allocation, capture.beside
    editions = {edition: GroupEdition(
        edition_id=edition, group_id=version.identity_id, available=version.available, name=display[edition]['printing_name'],
        **{key: display[edition][key] for key in ('set_id', 'set_code', 'set_name', 'collector_number', 'descriptor')})
        for edition, version in versions.items()}
    return SwapCapture(editions=editions, allocation=replace(
        counts, lines={key: line for key, line in counts.lines.items() if key[1] in versions}))
