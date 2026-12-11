"""Rebuild the public catalog records in the shared records store from PostgreSQL.

The name is kept for existing runbooks and CI. Run it after scripts/init_public_records.py (or
init_public_projection.py) and whenever the records store was lost, re-initialized empty or
restored from an older copy, or PostgreSQL was restored to a point older than the store. Run it once
after activating the first release with Published Deck format results (migration 036) to publish each
Printing's format facts, again after activating the first release with Basic Pokémon status (migration 038) to rewrite
the format records it left without that attribute, and again after rolling forward from a rollback below either release.

Steps: scan the store for the highest stored revision and for records PostgreSQL does not
explain, advance the revision clock past that maximum, mark every unexplained target
quarantined/suspended with reason recovery_conflict, then re-enqueue and deliver every target.
Only records that are older than PostgreSQL are written; a second run writes nothing. It never
resets, repairs or initializes the store itself, and it never touches Published Decks or discovery.

Exit codes: 0 rebuilt, 1 the store or database is unreachable or delivery could not finish, 3 another
drain held the delivery lock for the whole wait (retry later; nothing is wrong).

--strict also exits 1 when the run found a recovery conflict or left a target undelivered, printing only the
counts; the host's staging clone import uses it as its final check. Without it the behaviour is unchanged.
"""
import argparse
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'api'))
import psycopg  # noqa: E402
from app.games.pokemon.catalog.public_catalog import RebuildBusy, backfill  # noqa: E402
from app.core.publications.public_projection import ProjectionUnavailable  # noqa: E402


def main(argv=None):
    parser = argparse.ArgumentParser(description='Rebuild the public catalog records from PostgreSQL.')
    parser.add_argument('--strict', action='store_true', help='exit 1 when any recovery conflict or undelivered target remains')
    args = parser.parse_args(argv)
    try:
        result = backfill()
    except RebuildBusy:
        print('Another drain is running (for example an import or rule activation still delivering); nothing was changed. '
              'Retry when it has finished.', file=sys.stderr)
        return 3
    except (ProjectionUnavailable, psycopg.Error):
        print('Public catalog records could not be rebuilt; check the records store and database.', file=sys.stderr)
        return 1
    print(f'Public catalog records rebuilt: {result.written} written, {result.unchanged} unchanged, '
          f'{result.conflicts} recovery conflicts, highest stored revision {result.store_max}')
    if args.strict and (result.conflicts or result.pending):
        print(f'Strict: {result.conflicts} recovery conflicts and {result.pending} undelivered targets remain.', file=sys.stderr)
        return 1
    return 0


if __name__ == '__main__':
    sys.exit(main())
