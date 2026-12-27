"""Load Riftbound's catalog from TCGCSV into the Riftbound database (#923); scripts/riftbound_catalog_job.py calls `main`.

Everything is downloaded before anything is written, so a failed or partial download changes nothing. The source
publishes once a day: a run that finds nothing newer than the last load stops after one small request.

Prices (prices.py) are stored after the Catalog, in a transaction of their own, so a price problem never costs a card. It
ends the run with PRICES_NOT_STORED, and the next run downloads again.

The public card file (publications/cards.py) is written last, from what is then stored, so its failure never costs a card or a
price. It ends the run with PUBLIC_FILE_NOT_WRITTEN. Every run that gets an answer from the source writes it, even when nothing
is new, so the next run makes up for a failed write.

TCGCSV stops listing old groups. The writer keeps such a group's cards and the summary names it. A group list without a
`totalItems` count is accepted, as product and price answers without one are: a group missing from it by mistake is
treated the same way, so it loses no card and is read again once it is listed.
"""
import argparse
import os
import traceback
from collections import Counter
from contextlib import suppress

import psycopg

from app.core.publications.public_projection import ProjectionUnavailable
from app.games.riftbound import db
from app.games.riftbound.publications import cards
from app.games.riftbound.publications.store import has_public_dir, why

from . import plan, prices, tcgcsv, writer
from .normalize import label_finish

ADVISORY_LOCK = 914923
OK, UNREACHABLE, FAILED, BUSY, BROKEN, PRICES_NOT_STORED, PUBLIC_FILE_NOT_WRITTEN = range(7)


def say(message):
    with suppress(OSError):  # a closed output pipe must not decide how a load ends
        print(f'riftbound-catalog: {message}', flush=True)


def revision(report):
    return f'Catalog revision {report.revision} ({"new" if report.promoted else "unchanged"})'


def summarise(conn, pulls, report):
    planned = report.plan
    excluded = Counter(p.scope.exclusion for pull in pulls if pull.quality == 'acceptable' for p in pull.result.excluded)
    retired = conn.execute('SELECT count(*) AS n FROM catalog_generation_printing WHERE generation_id = %s AND tombstoned',
                           (report.generation_id,)).fetchone()['n']
    say(f'cards: {sum(o.written for o in planned.outcomes)} accepted, '
        f'{sum(o.held_review for o in planned.outcomes)} held for review, '
        f'{excluded["token"]} left out as tokens, {excluded["sealed"]} left out as sealed products, {retired} retired, '
        f'{sum(o.held_missing for o in planned.outcomes)} missing from the source and kept')
    if held := Counter(card.reasons[0] for card in planned.held):
        say('held for review, by first reason: ' + ', '.join(f'{plan.HOLD_REASONS[code]} {n}' for code, n in held.most_common()))
    if planned.owner_accepted or planned.owner_rejected:
        say(f'by the owner: {len(planned.owner_accepted)} of the accepted cards accepted, '
            f'{len(planned.owner_rejected)} rejected and not held')
    if several := [p for p in planned.printings if len(p.editions) > 1 and label_finish(p.display_name)]:
        say('cards with more than one Edition although their labels name one finish; every Edition was kept: '
            + ', '.join(f'{p.display_name} (product {p.source_id})' for p in several))
    card_reviews = {(r.source_id, r.kind) for r in planned.reviews if r.kind != plan.GROUP_PULL_HELD}
    if kinds := Counter(kind for _, kind in card_reviews):
        say('review reasons (a card can have several): ' + ', '.join(f'{kind} {n}' for kind, n in kinds.most_common()))
    for pull in pulls:
        if pull.quality != 'acceptable':
            say(f'group {pull.info.group_id} held: ' + ', '.join(pull.reasons))
    for outcome in planned.outcomes:
        if outcome.status == 'not_pulled':
            kept = [p for p in planned.printings if p.group_id == outcome.group_id]
            name = f' ({kept[0].set_name})' if kept else ''
            say(f'group {outcome.group_id}{name} is no longer listed by TCGCSV; cards kept: {len(kept)}')
    say(f'{revision(report)}: {len(planned.printings)} cards, {sum(len(p.editions) for p in planned.printings)} Editions; '
        f'{planned.compared} of {len(pulls)} listed groups accepted')


def store_prices(conn, pulls, report, published, missing_ok):
    """The Catalog has committed, so nothing that goes wrong here may end as a Catalog failure."""
    try:
        decision = prices.store(conn, pulls, report.plan.snapshots, published, missing_ok)
    except Exception as error:
        hint = ''
        if not isinstance(error, psycopg.Error):
            with suppress(OSError):
                traceback.print_exc()
            hint = '; the traceback names the error'
        say(f'the cards loaded, but the prices were not stored ({type(error).__name__}{hint})')
        return PRICES_NOT_STORED
    for line in decision.lines:
        say(line)
    if decision.not_stored:
        say(f'the cards loaded, but {decision.not_stored}')
        return PRICES_NOT_STORED
    return OK


def write_public_cards(code):
    """The run's exit code once the public card file is written. The last line names every step that failed, because the host
    shows only that one."""
    if not has_public_dir():
        return code
    try:
        cards.write()
    except Exception as error:
        if not isinstance(error, (ProjectionUnavailable, psycopg.Error)):
            with suppress(OSError):
                traceback.print_exc()
        done = {OK: 'the cards and prices are in place, but', FAILED: 'no group was accepted, and',
                PRICES_NOT_STORED: 'the cards loaded, but not all prices were stored, and'}[code]
        say(f'{done} the public card file was not written ({why(error)}); the next run tries again')
        return code or PUBLIC_FILE_NOT_WRITTEN
    return code


def load(conn, source, force, missing_ok):
    published = source.last_updated()
    loaded, decided, priced = conn.execute('''SELECT last_success, EXISTS (SELECT 1 FROM riftbound_card_decision
        WHERE decided_at > last_success) AS decided, (SELECT source_updated_at FROM riftbound_price_state) AS priced
        FROM catalog_state''').fetchone().values()
    current = loaded and priced and published <= min(loaded, priced)
    if current and not force and not decided and not missing_ok:
        say('no change: TCGCSV has published nothing since the last load, and no held card was decided. '
            'After a release that changes how cards are read, run the job with --force')
        return OK
    pulls = [source.pull(group) for group in source.groups()]
    if source.last_updated() != published:
        raise tcgcsv.DownloadError('TCGCSV published new data during the download; run the job again')
    report = writer.apply_run(conn, pulls)
    try:
        summarise(conn, pulls, report)
    except Exception as error:  # the load is already committed, so its result stands
        say(f'{revision(report)} is in place, but the summary failed ({type(error).__name__})')
    if not report.plan.compared:
        return FAILED
    return store_prices(conn, pulls, report, published, missing_ok)


def main(argv=None):
    parser = argparse.ArgumentParser(description="Load Riftbound's catalog from TCGCSV.")
    parser.add_argument('--force', action='store_true',
                        help='download and read every card again even when TCGCSV has published nothing new; '
                             'use it after a release that changes how cards are read')
    parser.add_argument('--accept-missing-prices', type=int, action='append', default=[], metavar='GROUP_ID',
                        help="empty the prices the source no longer gives for this group's cards, when the job kept them "
                             'because most went missing at once; it can be repeated')
    args = parser.parse_args(argv)
    contact = os.environ.get('SCANNER_INDEX_CONTACT')
    if not contact:
        say('SCANNER_INDEX_CONTACT is not set; the User-Agent must name a contact')
        return FAILED
    if not os.environ.get('RIFTBOUND_DATABASE_URL'):
        say('RIFTBOUND_DATABASE_URL is not set')
        return UNREACHABLE
    try:
        with db.connect(autocommit=True, connect_timeout=10) as conn, tcgcsv.make_client(contact) as client:
            if not conn.execute('SELECT pg_try_advisory_lock(%s) AS got', (ADVISORY_LOCK,)).fetchone()['got']:
                say('nothing was changed: another run is loading the catalog')
                return BUSY
            return write_public_cards(load(conn, tcgcsv.Source(client), args.force, args.accept_missing_prices))
    except tcgcsv.DownloadError as error:
        say(f'nothing was changed: {error}')
        return FAILED
    except writer.WriterBusy:  # every run of this job takes the advisory lock first, so none is loading now
        say('nothing was changed: an interrupted run, or a writer other than this job, still holds the catalog. '
            'Its hold ends within 30 minutes; run the job again then')
        return BUSY
    except psycopg.Error as error:
        say(f'the database is unreachable or failed ({type(error).__name__})')
        return UNREACHABLE
    except Exception:
        traceback.print_exc()
        say('nothing was changed: the job itself failed; the traceback names the error')
        return BROKEN
