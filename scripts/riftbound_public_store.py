"""Keep Riftbound's public folder in step with its database (#1084, ADR 0032). The deploy script runs all but the first.

    python scripts/riftbound_public_store.py rebuild                   write current.json and cards.json again from the database
    python scripts/riftbound_public_store.py rebuild --after-restore   correct a restored database from the public file
    python scripts/riftbound_public_store.py finish-take-downs         before a restore: deliver what the live database saved
    python scripts/riftbound_public_store.py start                     before each start: write cards.json, check current.json

Exit codes: 0 done; 1 failed or refused, with the reason; 2 bad arguments. No message names a Deck, a link or an account.
Running any of them again is safe.
Environment: RIFTBOUND_DATABASE_URL (never DATABASE_URL); RIFTBOUND_PUBLIC_DIR names the folder.
"""
import argparse
import os
import sys
from pathlib import Path

import psycopg

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'api'))
from app.core.publications.public_projection import ProjectionUnavailable  # noqa: E402
from app.games.riftbound.publications import rebuild  # noqa: E402
from app.games.riftbound.publications.store import FOLDER_ENV, Refused, public_dir, why  # noqa: E402


def say(message):
    print(f'riftbound-public: {message}', flush=True)


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description="Keep Riftbound's public folder in step with its database.")
    commands = parser.add_subparsers(dest='command', required=True)
    commands.add_parser('rebuild').add_argument('--after-restore', action='store_true')
    commands.add_parser('finish-take-downs')
    commands.add_parser('start')
    args = parser.parse_args(argv)
    run = {'finish-take-downs': rebuild.finish_take_downs, 'start': rebuild.start}.get(
        args.command, rebuild.after_restore if getattr(args, 'after_restore', False) else rebuild.rebuild)
    try:
        public_dir()
    except ProjectionUnavailable:
        say(f'{FOLDER_ENV} is not set to an absolute path')
        return 1
    if not os.environ.get('RIFTBOUND_DATABASE_URL'):
        say('RIFTBOUND_DATABASE_URL is not set')
        return 1
    try:
        for line in run():
            say(line)
        return 0
    except Refused as error:
        say(error)
    except ProjectionUnavailable as error:
        say(f'failed: the public folder could not be read or written ({why(error)}); fix it and run this again')
    except psycopg.Error as error:
        say(f'failed: the database is unreachable or refused ({why(error)}); fix it and run this again')
    return 1


if __name__ == '__main__':
    sys.exit(main())
