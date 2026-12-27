"""Pokémon's active frozen Published Deck snapshot behind anonymous enrichment routes (ticket 12 cost; tickets 13 and 14
reuse it for the Live and Mass Entry exports): its rows, opaque references, frozen quantities and frozen-content digest.
The path checks, version checks and second read before an answer are core's (``active_snapshot``), named here so a route
needs this module alone. The export routes use `read_for_export` and `revalidate_for_export`, which turn every failure
into an HTTP error.
"""
import re
from dataclasses import dataclass

from pydantic import ValidationError

from app.core.catalog.card_facts import number_order
from app.core.publications.active_snapshot import (  # noqa: F401  (what the routes call through this module)
    SnapshotChanged, SnapshotGone, SnapshotLate, SnapshotReader, error, export_deadline, public_path, snapshot_digest,
)
from app.core.publications.public_projection import ProjectionUnavailable
from app.core.publications.publish import PUBLIC_HEADERS  # noqa: F401
from app.games.pokemon.publications.models import PublicSnapshot
from app.games.pokemon.publications.store import public_projection_store

QUANTITY = re.compile(r'[1-9][0-9]{0,63}')


@dataclass(frozen=True)
class FrozenRow:
    name: str
    set_id: str
    set_name: str
    collector_number: str
    variant: dict
    image_url: str | None
    quantity: int
    edition_ref: str | None
    printing_ref: str | None
    position: int | None = None


@dataclass(frozen=True)
class ActiveSnapshot:
    token: str
    version: int
    digest: str
    visibility: str
    snapshot: PublicSnapshot
    rows: tuple[FrozenRow, ...]

    @property
    def total_copies(self) -> int:
        return sum(row.quantity for row in self.rows)

    def display_order(self) -> list[int]:
        """The rows' indexes in the order the Published Deck page lists them (#880): by their frozen Deck List position,
        or, in a snapshot published before positions, most copies first, then name, set name and collector number."""
        rows = self.rows
        if all(row.position is not None for row in rows):
            return sorted(range(len(rows)), key=lambda index: rows[index].position)
        return sorted(range(len(rows)), key=lambda index: (
            -rows[index].quantity, rows[index].name.casefold(), rows[index].set_name.casefold(),
            number_order(rows[index].collector_number), index))


def _quantity(text: str) -> int:
    if not QUANTITY.fullmatch(text):
        raise ValueError('quantity')
    return int(text)


def _record(token: str, timeout: float):
    return public_projection_store().read_record(token, timeout=timeout)


def parse_record(token: str, record) -> ActiveSnapshot:
    """The snapshot one manifest record holds, with its derived rows and digest. ProjectionUnavailable when the record is
    malformed. Shared by ``read_active`` and Discover (``discovery``), which reads the whole manifest at once."""
    try:
        visibility, stored = record['visibility'], record['snapshot']
        if visibility not in ('listed', 'unlisted'):
            raise ValueError('visibility')
        snapshot = PublicSnapshot.model_validate(stored)
        # A row's name is its own Card Printing name; a snapshot published before Deck Lists 09 has only its group's
        # Card Identity name.
        rows = tuple(FrozenRow(edition.printing_name or identity.name, edition.set_id, edition.set_name,
                               edition.collector_number, edition.variant, edition.image_url, _quantity(edition.quantity),
                               edition.edition_ref, edition.printing_ref, edition.position)
                     for identity in snapshot.identities for edition in identity.editions)
    except (KeyError, TypeError, ValueError, ValidationError):
        raise ProjectionUnavailable() from None
    return ActiveSnapshot(token, snapshot.version, snapshot_digest(stored), visibility, snapshot, rows)


# _record is looked up at each read, so a test can replace it.
_reader = SnapshotReader(record=lambda token, timeout: _record(token, timeout), parse=parse_record)
read_current = _reader.read_current
read_active = _reader.read_active
revalidate = _reader.revalidate
read_for_export = _reader.read_for_export
revalidate_for_export = _reader.revalidate_for_export


def printing_matches(frozen_printing_ref, catalog_printing_ref) -> bool:
    """The one reference-proof rule: a frozen Printing reference is present and the public Edition record names it."""
    return frozen_printing_ref is not None and catalog_printing_ref == frozen_printing_ref


def same_printing(row: FrozenRow, printing_ref) -> bool:
    """The row's opaque reference resolves to the Printing frozen with it (False for legacy rows and any mismatch)."""
    return row.edition_ref is not None and printing_matches(row.printing_ref, printing_ref)
