"""Riftbound's public folder (#1084, ADR 0032): RIFTBOUND_PUBLIC_DIR, and never Pokémon's PUBLIC_PROJECTION_DIR.

``current.json`` holds the Published Decks and ``cards.json`` the public card file (cards.py). ``restore-pending`` is the
marker a database restore leaves, naming the backup it used. While it exists the database is older than the public files, so
no command may run and publishing stays off until ``rebuild.after_restore`` has run.
"""
import os
from pathlib import Path

from app.core.publications.public_projection import FilePublicProjection, ProjectionUnavailable

FOLDER_ENV = 'RIFTBOUND_PUBLIC_DIR'
MARKER = 'restore-pending'


class Refused(Exception):
    """A command that stopped, with the reason to print."""


class Damaged(Refused):
    """current.json is there and can't be read."""


def why(error: Exception) -> str:
    """The error's name for a message. Its text could hold a path or a connection string."""
    return type(error.__cause__ or error).__name__


def has_public_dir() -> bool:
    """Whether this stack has a public folder at all. One that is set and can't be used is a failure, not a no."""
    return bool(os.environ.get(FOLDER_ENV))


def public_dir() -> Path:
    folder = os.environ.get(FOLDER_ENV, '')
    if not os.path.isabs(folder):  # an empty path would be the current directory
        raise ProjectionUnavailable(f'{FOLDER_ENV} is not set to an absolute path')
    return Path(folder)


def restore_pending(folder: Path) -> bool:
    return os.path.lexists(folder / MARKER)


def open_store() -> FilePublicProjection:
    """The store of Published Decks, for ``core.publications``. A command first replays the outbox, and a restored
    database's outbox is old, so there is no store until the restore's steps have run."""
    folder = public_dir()
    if restore_pending(folder):
        raise ProjectionUnavailable('a database restore is waiting for its steps')
    return FilePublicProjection(folder)


def installed(store: FilePublicProjection) -> tuple[dict, int] | None:
    """The records and revision in current.json, or None when the file is gone."""
    try:
        records, revision = store.read_state()
    except ProjectionUnavailable as error:
        if isinstance(error.__cause__, FileNotFoundError):
            return None
        raise Damaged("current.json can't be read") from error
    snapshots = [record.get('snapshot') for record in records.values() if isinstance(record, dict)]
    if any(isinstance(snapshot, dict) and snapshot.get('game') != 'riftbound' for snapshot in snapshots):
        raise Refused("current.json holds another game's Decks; check the folder that RIFTBOUND_PUBLIC_DIR names")
    return records, revision


def replace_file(path: Path, text: str) -> None:
    """Install a whole file durably, or leave the old one whole. The caller holds the file's lock, so the temporary name is
    fixed and a killed writer leaves at most one behind, which the next write replaces."""
    temporary = path.with_name(f'.{path.name}.pending')
    try:
        with temporary.open('w', encoding='utf-8') as stream:
            stream.write(text)
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(temporary, path)
    finally:
        temporary.unlink(missing_ok=True)
    sync_folder(path.parent)


def sync_folder(folder: Path) -> None:
    descriptor = os.open(folder, os.O_RDONLY)
    try:
        os.fsync(descriptor)
    finally:
        os.close(descriptor)


def set_publishing(conn, on: bool) -> None:
    conn.execute('''INSERT INTO riftbound_publishing_setting(enabled) VALUES (%s)
        ON CONFLICT (singleton) DO UPDATE SET enabled=EXCLUDED.enabled''', (on,))
