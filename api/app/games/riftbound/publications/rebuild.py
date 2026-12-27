"""Bring Riftbound's public folder and its database back together (#1084, ADR 0032); scripts/riftbound_public_store.py runs
these. Each returns what to print, or raises.

Normally the database is right: it keeps every stored snapshot, so ``rebuild`` can write both files again. After a database
restore the public file is right instead. The backup may be older than a revoke, a Make Unlisted or a republish, and the file
isn't, so ``after_restore`` corrects the database from the file before anything runs on it.
"""
import time
from contextlib import contextmanager
from datetime import datetime
from uuid import uuid4

from app.core.publications.public_projection import FilePublicProjection
from app.core.publications.publish import PublicationResult, authorized_writer, command_digest, drain, record_command
from app.games.riftbound.db import connect

from . import cards
from .store import (MARKER, Damaged, Refused, installed, open_store, public_dir, replace_file, restore_pending, set_publishing,
                    sync_folder)

LOST = 'public-file-lost'  # the marker's second line, once a restore has found current.json gone
REBUILD = 'riftbound_public_store.py rebuild'

STORED = '''SELECT p.token,p.owner_id,p.version,p.title,p.visibility,c.projection FROM deck_publication p
  LEFT JOIN LATERAL (SELECT projection FROM publication_command WHERE token=p.token ORDER BY sequence DESC LIMIT 1) c ON true
  WHERE NOT p.revoked ORDER BY p.token'''


class _LockedStore(FilePublicProjection):
    """The store, opened with its lock alone: these commands also work when current.json is lost or damaged."""
    writer = FilePublicProjection.locked


@contextmanager
def _writer():
    """The locks every publication command takes, in the same order: no command runs meanwhile, and none is half done."""
    folder = public_dir()
    with authorized_writer(lambda conn: None, connect=connect, open_store=lambda: _LockedStore(folder)) as held:
        yield held


def _stored_records(conn) -> dict:
    """The newest stored record of every publication that isn't revoked, whether or not it reached current.json."""
    records = {row['token']: row['projection'] for row in conn.execute(STORED)}
    if not all(records.values()):
        raise Refused('a published Deck has no stored snapshot; nothing was changed')
    return records


def _install(store, records, found) -> None:
    """The revision starts from the clock, so it never repeats one that a lost file had."""
    store.replace(records, max(time.time_ns() // 1_000_000, found[1] + 1 if found else 0) - 1)


def rebuild() -> list[str]:
    with _writer() as (store, conn):
        if restore_pending(store.directory):
            raise Refused('a database restore is waiting for its steps, so nothing was changed; run riftbound-apply')
        try:
            found = installed(store)
        except Damaged:
            found = None
        records = _stored_records(conn)
        conn.commit()
        _install(store, records, found)
        conn.execute('UPDATE publication_command SET projected=true WHERE NOT projected')  # each record above is newer
        conn.commit()
        cards.write()
    return [f'both files are written; published Decks: {len(records)}']


def _correct(conn, records) -> tuple[int, int]:
    """Give the restored database what the public file says. Returns how many publications it revoked and updated."""
    revoked = updated = 0
    for row in conn.execute(STORED).fetchall():
        if row['token'] not in records:
            conn.execute('UPDATE deck_publication SET revoked=true WHERE token=%s', (row['token'],))
            revoked += 1
            continue
        record = records[row['token']]
        version, title, visibility = _checked(record)
        if (row['version'], row['title'], row['visibility'], row['projection']) == (version, title, visibility, record):
            continue
        conn.execute('UPDATE deck_publication SET version=%s,title=%s,visibility=%s WHERE token=%s',
                     (version, title, visibility, row['token']))
        if row['projection'] != record:  # stored as a command, so that a later rebuild finds it
            record_command(conn, row['owner_id'], uuid4(), command_digest({'token': row['token'], 'action': 'restore'}),
                           PublicationResult(token=row['token'], version=version, revoked=False).model_dump(mode='json'), record)
        updated += 1
    return revoked, updated


def _checked(record) -> tuple[int, str, str]:
    snapshot = record.get('snapshot') if isinstance(record, dict) else None
    if isinstance(snapshot, dict):
        found = snapshot.get('version'), snapshot.get('title'), record.get('visibility')
        if type(found[0]) is int and isinstance(found[1], str) and found[2] in ('listed', 'unlisted'):
            return found
    raise Refused('current.json holds a record that is not a published Deck; nothing was changed')


def after_restore() -> list[str]:
    """The steps after a database restore. The marker goes last, so a run that stopped anywhere is simply run again."""
    with _writer() as (store, conn):
        marker = store.directory / MARKER
        if not restore_pending(store.directory):
            raise Refused('no database restore is waiting, so nothing was changed')
        try:
            found = installed(store)
        except Damaged:
            raise Refused("current.json can't be read, so nothing was changed; move it away to go on without it") from None
        backup, *notes = marker.read_text(encoding='utf-8', errors='replace').splitlines() or ['']
        lost = found is None or LOST in notes
        if lost and LOST not in notes:
            replace_file(marker, f'{backup}\n{LOST}\n')
        with conn.transaction():
            set_publishing(conn, False)
            revoked, updated = (0, 0) if lost else _correct(conn, found[0])
            records = _stored_records(conn)
            conn.execute('UPDATE publication_command SET projected=true WHERE NOT projected')
        cards.write()  # off, because the marker is still here
        _install(store, records, found)
        marker.unlink()
        sync_folder(store.directory)
    removed = len(found[0].keys() - records.keys()) if found else 0
    lines = [f'published Decks: {revoked} revoked, {updated} updated, {removed} removed, '
             f'{len(records) - updated} kept; publishing is off']
    if lost and not records:
        lines.append('current.json was missing, but the backup has no published Deck, so no link is back')
    elif lost:
        lines.append(f'the public file was lost, so nothing records what changed after the backup {_taken(backup)}: a link '
                     'revoked since then may be back. Publishing stays off until the owner decides')
    return lines


def _taken(backup: str) -> str:
    """When the backup was taken, from the time its name starts with, or its name."""
    try:
        return f'of {datetime.strptime(backup[:16], "%Y%m%dT%H%M%SZ"):%Y-%m-%d %H:%M:%S} UTC'
    except ValueError:
        return f'named "{backup}"'


def finish_take_downs() -> list[str]:
    """Deliver the commands the live database has saved, before a restore replaces it: a revoke that never reached
    current.json would otherwise be lost with the database."""
    folder = public_dir()
    if restore_pending(folder):
        return ["an earlier database restore is waiting for its steps, so this database's saved commands are old; left alone"]
    if installed(FilePublicProjection(folder)) is None:
        return ['current.json is lost, so no published Deck is public; nothing to finish']
    with authorized_writer(lambda conn: None, connect=connect, open_store=open_store) as (store, conn):
        drain(conn, store)
    return ['every saved command has reached the public file']


def start() -> list[str]:
    """Before Riftbound starts: today's card file, because an earlier release's switches and card load didn't write it, and
    a look at current.json, which is never made here, because an empty one would hide a lost one."""
    folder = public_dir()
    if restore_pending(folder):
        raise Refused('a database restore is waiting for its steps, so Riftbound must not start')
    publishing = cards.write()['enabled']
    try:
        problem = 'current.json is missing' if installed(FilePublicProjection(folder)) is None else None
    except Refused as error:
        problem = str(error)
    if problem is None:
        return ['the public files are ready']
    if publishing:
        raise Refused(f'{problem} and publishing is on, so Riftbound must not start; run {REBUILD}')
    return [f'{problem}; publishing is off, so Riftbound can start. Before turning it on, run {REBUILD}']
