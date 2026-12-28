"""Turn Riftbound publishing on or off (#1084, ADR 0032).

    python scripts/riftbound_publishing.py          print on or off
    python scripts/riftbound_publishing.py off      no public Riftbound page answers from its next read; nothing is deleted
    python scripts/riftbound_publishing.py on       every published link works again

It writes one row in the database RIFTBOUND_DATABASE_URL names and then the public card file in RIFTBOUND_PUBLIC_DIR, which is
what public pages read, so nothing restarts. Exit 1: refused, or the public file was not written; the message says what is
still public.
"""
import argparse
import json
import sys
from pathlib import Path

import psycopg

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'api'))
from app.core.publications.public_projection import FilePublicProjection, ProjectionUnavailable  # noqa: E402
from app.games.riftbound.db import connect  # noqa: E402
from app.games.riftbound.publications import cards  # noqa: E402
from app.games.riftbound.publications.store import (  # noqa: E402
    Damaged, Refused, has_public_dir, installed, public_dir, restore_pending, set_publishing, why)


def show() -> int:
    with connect() as conn:
        row = conn.execute('SELECT enabled FROM riftbound_publishing_setting').fetchone()
    on = bool(row and row['enabled'])
    print('on' if on else 'off')
    if has_public_dir():
        try:
            public = json.loads((public_dir() / cards.FILE).read_text(encoding='utf-8'))['enabled']
        except (ProjectionUnavailable, OSError, ValueError, KeyError, TypeError):
            print("the public card file is missing or can't be read, so no public page works")
        else:
            if public != on:
                print(f"the public card file still says {'on' if public else 'off'}, and public pages follow it; "
                      'run this again with on or off')
    return 0


def turn_off() -> int:
    try:
        with connect() as conn:
            set_publishing(conn, False)
        if not has_public_dir():
            print('publishing is off in the database, but RIFTBOUND_PUBLIC_DIR is not set, so no public file could be written')
            return 1
        cards.write()
    except (ProjectionUnavailable, psycopg.Error) as error:
        print(f'failed ({why(error)}): the public card file was not written, so public pages are STILL ON. '
              'Run this again; if it fails again, turn Riftbound off on the host')
        return 1
    print('off')
    return 0


def turn_on() -> int:
    if not has_public_dir():
        print('refused: RIFTBOUND_PUBLIC_DIR is not set, so there is nowhere to publish; nothing was changed')
        return 1
    changed = False
    try:
        store = FilePublicProjection(public_dir())
        with store.locked():
            if restore_pending(store.directory):
                raise Refused('a database restore is waiting for its steps; run riftbound-apply')
            try:
                ready = installed(store) is not None
            except Damaged:
                ready = False
            if not ready:
                raise Refused("current.json is missing or can't be read; run riftbound_public_store.py rebuild first")
            with connect() as conn:
                set_publishing(conn, True)
            changed = True
            cards.write()
    except Refused as error:
        print(f'refused: {error}. Nothing was changed')
        return 1
    except (ProjectionUnavailable, psycopg.Error) as error:
        print(f'failed ({why(error)}): ' + ('publishing is on in the database, but the public card file was not written, '
                                                 'so public pages are still off; run this again' if changed
                                                 else 'nothing was changed'))
        return 1
    print('on')
    return 0


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description='Turn Riftbound publishing on or off.')
    parser.add_argument('state', nargs='?', choices=('on', 'off'))
    return {'on': turn_on, 'off': turn_off, None: show}[parser.parse_args(argv).state]()


if __name__ == '__main__':
    sys.exit(main())
