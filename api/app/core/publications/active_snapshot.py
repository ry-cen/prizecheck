"""The active Published Deck behind anonymous enrichment routes: path checks, version checks and the second read before
an answer. It names no game's snapshot: ``SnapshotReader`` is given how its game reads one stored record and what that
record parses to.

A public enrichment route's only inputs are the token and the snapshot version in its path. Everything else is derived
from the active public projection, and the projection is read again before a response, so a revoke, a republish or a
rewritten snapshot can never be answered with enrichment computed for other content. Nothing here touches PostgreSQL, a
session or private inventory. Every read is bounded by the caller's monotonic deadline; the projection adapter's own
five-second timeout never bounds it.
"""
import hashlib
import json
import re
import time
from dataclasses import dataclass
from typing import Any, Callable

from fastapi import HTTPException, Request

from app.core.inventory.bounded_work import Lane, Late
from app.core.publications.public_projection import ProjectionUnavailable
from app.core.publications.publish import PUBLIC_HEADERS, TOKEN

VERSION = re.compile(r'[1-9][0-9]{0,17}')
PROJECTION_LANE = Lane('public-projection', 4)  # a hit is microseconds and a miss is CPU-bound; caps leftover stall threads


class SnapshotGone(Exception):
    """The token is not active: never published, revoked, or removed from the projection."""


class SnapshotChanged(Exception):
    """The active snapshot is another version, or its frozen content changed since it was first read."""


class SnapshotLate(Exception):
    """The projection could not be read before the caller's deadline."""


def error(status: int, code: str) -> HTTPException:
    return HTTPException(status, {'code': code}, headers=dict(PUBLIC_HEADERS))


def public_path(request: Request, token: str, version: str, *, query: frozenset[str] = frozenset()) -> int:
    """The only accepted inputs: no body, no query string except the parameters a route names in ``query`` (each at most
    once), then token and version syntax. Returns the version; the route reads its named parameters itself."""
    if request.headers.get('content-length', '0') != '0' or 'transfer-encoding' in request.headers:
        raise error(422, 'INVALID_REQUEST')
    if request.url.query:
        names = [name for name, _ in request.query_params.multi_items()]
        if not query or not names or len(names) != len(set(names)) or not set(names) <= query:
            raise error(422, 'INVALID_REQUEST')
    if not TOKEN.fullmatch(token) or not VERSION.fullmatch(version):
        raise error(404, 'PUBLISHED_DECK_NOT_FOUND')
    return int(version)


def snapshot_digest(stored) -> str:
    raw = json.dumps(stored, sort_keys=True, separators=(',', ':'), ensure_ascii=False)
    return hashlib.sha256(raw.encode('utf-8')).hexdigest()


# --- Shared by the export routes (tickets 13 and 14): unbudgeted, so every failure is an HTTP error -----------------
EXPORT_SECONDS = 5.0  # Never slower than the snapshot route's own adapter timeout.


def export_deadline() -> float:
    return time.monotonic() + EXPORT_SECONDS


# Every way a read of the active snapshot fails.
UNREADABLE = (SnapshotGone, SnapshotChanged, SnapshotLate, ProjectionUnavailable)


def raise_for(exc: Exception):
    if isinstance(exc, SnapshotGone):
        raise error(404, 'PUBLISHED_DECK_NOT_FOUND') from None
    if isinstance(exc, SnapshotChanged):
        raise error(409, 'PUBLISHED_DECK_CHANGED') from None
    raise error(503, 'PUBLIC_PROJECTION_UNAVAILABLE') from None


@dataclass(frozen=True)
class SnapshotReader:
    """Reads one game's active snapshots. ``record(token, timeout)`` is the stored record, or None when the token is not
    active; ``parse(token, record)`` is the game's snapshot, which has at least ``token``, ``version`` and ``digest``
    (``snapshot_digest``), and raises ProjectionUnavailable when the record is malformed."""
    record: Callable[[str, float], Any]
    parse: Callable[[str, Any], Any]

    def read_current(self, token: str, *, deadline: float):
        """The token's active snapshot, whatever its version: Copy to my Decks (decklist import #216) reads it before the
        review screen knows a version. SnapshotGone, SnapshotLate or ProjectionUnavailable as ``read_active``."""
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            raise SnapshotLate()
        try:
            record = PROJECTION_LANE.run(lambda: self.record(token, max(0.001, deadline - time.monotonic())), remaining)
        except Late:
            raise SnapshotLate() from None
        if record is None:
            raise SnapshotGone()
        return self.parse(token, record)

    def read_active(self, token: str, version: int, *, deadline: float):
        active = self.read_current(token, deadline=deadline)
        if active.version != version:
            raise SnapshotChanged()
        return active

    def revalidate(self, active, *, deadline: float) -> None:
        """Raise unless the token is still active with the same version and byte-for-byte the same frozen content."""
        if self.read_active(active.token, active.version, deadline=deadline).digest != active.digest:
            raise SnapshotChanged()

    def read_current_for_export(self, token: str, *, deadline: float):
        try:
            return self.read_current(token, deadline=deadline)
        except UNREADABLE as exc:
            raise_for(exc)

    def read_for_export(self, token: str, version: int, *, deadline: float):
        try:
            return self.read_active(token, version, deadline=deadline)
        except UNREADABLE as exc:
            raise_for(exc)

    def revalidate_for_export(self, active, *, deadline: float) -> None:
        """Before any export answer, including before a .txt stream starts: same token, version and frozen content."""
        try:
            self.revalidate(active, deadline=deadline)
        except UNREADABLE as exc:
            raise_for(exc)
