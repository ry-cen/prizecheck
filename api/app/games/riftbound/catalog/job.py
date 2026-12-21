"""Load Riftbound's catalog from TCGCSV into the Riftbound database (#923); scripts/riftbound_catalog_job.py calls `main`.

Everything is downloaded before anything is written, so a failed or partial download changes nothing. The source
publishes once a day: a run that finds nothing newer than the last load stops after one small request.
"""
import argparse
import os
from collections import Counter

import psycopg

from app.games.riftbound import db

from . import tcgcsv, writer

ADVISORY_LOCK = 914923
OK, UNREACHABLE, FAILED, BUSY = 0, 1, 2, 3


def say(message):
    print(f'riftbound-catalog: {message}', flush=True)


def summarise(conn, pulls, report):
    planned = report.plan
    excluded = sum(len(p.result.excluded) for p in pulls if p.quality == 'acceptable')
    retired = conn.execute('SELECT count(*) AS n FROM catalog_generation_printing WHERE generation_id = %s AND tombstoned',
                           (report.generation_id,)).fetchone()['n']
    say(f'cards: {sum(o.written for o in planned.outcomes)} accepted, '
        f'{sum(o.held_review for o in planned.outcomes)} held for review, {excluded} excluded as tokens, {retired} retired, '
        f'{sum(o.held_missing for o in planned.outcomes)} missing from the source and kept')
    if kinds := Counter(kind for _, kind in {(r.source_id, r.kind) for r in planned.reviews}):
        say('review reasons (a card can have several): ' + ', '.join(f'{kind} {n}' for kind, n in kinds.most_common()))
    for pull in pulls:
        if pull.quality != 'acceptable':
            say(f'group {pull.info.group_id} held: ' + ', '.join(pull.reasons))
    say(f'Catalog revision {report.revision} ({"new" if report.promoted else "unchanged"}): {len(planned.printings)} cards, '
        f'{sum(len(p.editions) for p in planned.printings)} Editions from {planned.compared} of {len(pulls)} groups')


def load(conn, source, force):
    published = source.last_updated()
    loaded = conn.execute('SELECT last_success FROM catalog_state').fetchone()['last_success']
    if not force and loaded and published <= loaded:
        say('no change: TCGCSV has published nothing since the last load (--force downloads it again)')
        return OK
    groups = source.groups()
    accepted = {row['group_id'] for row in conn.execute('SELECT group_id FROM riftbound_group_snapshot')}
    if gone := accepted - {group.group_id for group in groups}:
        raise tcgcsv.DownloadError('the group list lacks accepted groups ' + ', '.join(map(str, sorted(gone))))
    pulls = [source.pull(group) for group in groups]
    if source.last_updated() != published:
        raise tcgcsv.DownloadError('TCGCSV published new data during the download; run the job again')
    report = writer.apply_run(conn, pulls)
    summarise(conn, pulls, report)
    return OK if report.plan.compared else FAILED


def main(argv=None):
    parser = argparse.ArgumentParser(description="Load Riftbound's catalog from TCGCSV.")
    parser.add_argument('--force', action='store_true', help='download even when TCGCSV has published nothing new')
    args = parser.parse_args(argv)
    contact = os.environ.get('SCANNER_INDEX_CONTACT')
    if not contact:
        say('SCANNER_INDEX_CONTACT is not set; the User-Agent must name a contact')
        return FAILED
    try:
        with db.connect(autocommit=True, connect_timeout=10) as conn, tcgcsv.make_client(contact) as client:
            if not conn.execute('SELECT pg_try_advisory_lock(%s) AS got', (ADVISORY_LOCK,)).fetchone()['got']:
                raise writer.WriterBusy
            return load(conn, tcgcsv.Source(client), args.force)
    except tcgcsv.DownloadError as error:
        say(f'nothing was changed: {error}')
        return FAILED
    except writer.WriterBusy:
        say('nothing was changed: another run is loading the catalog')
        return BUSY
    except (KeyError, psycopg.Error) as error:
        say(f'the database is missing, unreachable or failed ({type(error).__name__})')
        return UNREACHABLE
