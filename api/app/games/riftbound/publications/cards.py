"""The public card file, ``cards.json`` (#1084, ADR 0032): what public pages know about today's cards, so they never open the
database. It holds Catalog facts and prices, which every collector can already read in the app, and the public references of
Printings and Editions in place of their ids.

``cards`` is the active Catalog as the Standard check reads it, without the owner's reviewed corrections: those ship with the
code, so the reader applies them. A null fact is unknown and an empty list means none. ``printings`` and ``editions`` also keep
cards that left the Catalog, as pictures and prices do. ``product_id`` stays while pictures are off, because a buy link needs it.
"""
import fcntl
import hashlib
import json

import psycopg

from app.core.prices import quotes
from app.core.publications.public_projection import ProjectionUnavailable
from app.games.riftbound.catalog.browse import SNAPSHOT, finish
from app.games.riftbound.catalog.review import held_now
from app.games.riftbound.db import connect
from app.games.riftbound.formats.catalog_facts import read_card_facts
from app.games.riftbound.prices import PRICE_QUERY, price_view

from .store import has_public_dir, public_dir, replace_file, restore_pending, why

FILE = 'cards.json'

SETTINGS = '''SELECT COALESCE((SELECT enabled FROM riftbound_publishing_setting), false) AS publishing,
  COALESCE((SELECT enabled FROM riftbound_picture_setting), false) AS pictures'''
PRINTINGS = '''SELECT p.id,p.public_ref,p.source,p.source_id,i.identity_key
  FROM catalog_printing p JOIN catalog_identity i ON i.id=p.identity_id ORDER BY p.public_ref'''
EDITIONS = '''SELECT e.id,e.public_ref,e.descriptor,p.public_ref AS printing_ref
  FROM catalog_edition e JOIN catalog_printing p ON p.id=e.printing_id ORDER BY e.public_ref'''


def _names(values):
    return None if values is None else sorted(values)


def _document(conn, waiting: bool) -> dict:
    settings = conn.execute(SETTINGS).fetchone()
    facts = read_card_facts(conn, reviewed={})
    printings = conn.execute(PRINTINGS).fetchall()
    held = held_now(conn, [row['id'] for row in printings])
    editions = conn.execute(EDITIONS).fetchall()
    prices, now = conn.execute(PRICE_QUERY, ([row['id'] for row in editions],)), quotes.now()
    amounts = {row['id']: price_view(row, now).amount for row in prices}
    return {
        'format': 1, 'enabled': settings['publishing'] and not waiting, 'pictures': settings['pictures'],
        'cards': {key: {'name': card.name, 'card_types': _names(card.card_types), 'domains': _names(card.domains),
                        'tags': _names(card.tags), 'unique': card.unique,
                        'printings': [[number.set_id, number.collector_number] for number in card.printings]}
                  for key, card in facts.items()},
        'printings': {row['public_ref']: {'card': row['identity_key'], 'held': row['id'] in held,
                                          'product_id': row['source_id'] if row['source'] == 'tcgcsv' else None}
                      for row in printings},
        'editions': {row['public_ref']: {'printing_ref': row['printing_ref'], 'finish': finish(row['descriptor']),
                                         'amount': amounts[row['id']]} for row in editions}}


def _text(value) -> str:
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(',', ':'))


def write() -> dict:
    """Write the file from the database as it is now, and return what it says. The lock comes before the read, so an older
    read can't replace a newer file. Raises ProjectionUnavailable or psycopg.Error, and then the old file is still whole."""
    folder = public_dir()
    try:
        folder.mkdir(parents=True, exist_ok=True, mode=0o700)
        with (folder / 'cards.lock').open('a') as lock:
            fcntl.flock(lock, fcntl.LOCK_EX)
            with connect() as conn, conn.transaction():
                conn.execute(SNAPSHOT)
                document = _document(conn, restore_pending(folder))
            document['generation'] = hashlib.sha256(_text(document).encode()).hexdigest()
            replace_file(folder / FILE, _text(document))
            return document
    except OSError as error:
        raise ProjectionUnavailable() from error


def follow_switch() -> int:
    """Bring public pages in line with a switch that has just changed the database. Returns the command's exit code."""
    if not has_public_dir():
        return 0
    try:
        write()
    except (ProjectionUnavailable, psycopg.Error) as error:
        print(f'signed-in pages changed, but the public card file was not written ({why(error)}), so public pages still show '
              'the old state; run this again')
        return 1
    return 0
