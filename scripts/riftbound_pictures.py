"""Show Riftbound's card pictures, or stop showing them (#935, ADR 0020 amendment).

    python scripts/riftbound_pictures.py          print on or off
    python scripts/riftbound_pictures.py off      every card reads "Artwork unavailable" from its next load
    python scripts/riftbound_pictures.py on

It writes one row in the database RIFTBOUND_DATABASE_URL names, so nothing restarts. Public pages read a file instead, so a
change also writes that one when RIFTBOUND_PUBLIC_DIR is set; exit 1 means that write failed.
"""
import argparse
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'api'))
from app.games.riftbound.db import connect  # noqa: E402
from app.games.riftbound.publications.cards import follow_switch  # noqa: E402


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description='Turn the Riftbound card pictures on or off.')
    parser.add_argument('state', nargs='?', choices=('on', 'off'))
    state = parser.parse_args(argv).state
    with connect() as conn:
        if state:
            conn.execute("""INSERT INTO riftbound_picture_setting(enabled) VALUES (%s)
                ON CONFLICT (singleton) DO UPDATE SET enabled=EXCLUDED.enabled""", (state == 'on',))
        row = conn.execute('SELECT enabled FROM riftbound_picture_setting').fetchone()
    print('on' if row and row['enabled'] else 'off')
    return follow_switch() if state else 0


if __name__ == '__main__':
    sys.exit(main())
