"""Which cards are held for review now, and the owner's decision about one (#945). The next load applies a decision; see
plan.plan_run.

The owner decides with a command on the host (owner decision, 2026-12-22): scripts/riftbound_held_cards.py, whose settle.py
checks that the card is still as it was shown and calls `decide`.
"""
from collections.abc import Iterable
from uuid import UUID

from psycopg.rows import dict_row, tuple_row
from psycopg.types.json import Jsonb

DECISIONS = ('accept', 'reject')


class NotHeld(LookupError):
    """The card is not held for review as it was shown: it was settled, or a load has read it differently since."""


def held_now(conn, printing_ids: Iterable[UUID]) -> frozenset[UUID]:
    """Those of the Printings that are held for review now. Pending catalog_review rows don't say so: nothing closes them."""
    # Few Printings are held and a caller may ask about the whole Catalog, so the held ones are read, not the asked ones sent.
    with conn.cursor(row_factory=tuple_row) as cur:
        held = {printing_id for printing_id, in cur.execute(
            'SELECT DISTINCT printing_id FROM riftbound_held_card WHERE printing_id IS NOT NULL')}
    return frozenset(held.intersection(printing_ids))


def decide(conn, source_id: str, card_sha256: str, decision: str, note: str) -> None:
    """Record a decision about the card exactly as riftbound_held_card shows it, or replace the one made about that card.

    A card that a load already put in the Catalog stays there when an acceptance becomes a rejection."""
    if decision not in DECISIONS:
        raise ValueError('a decision is accept or reject')
    if not note.strip():
        raise ValueError('a decision needs a note')
    with conn.transaction(), conn.cursor(row_factory=dict_row) as cur:
        cur.execute('SELECT 1 FROM catalog_state WHERE singleton FOR UPDATE')  # a load holds this while it applies decisions
        held = None
        for table in ('riftbound_held_card', 'riftbound_card_decision'):
            held = held or cur.execute(f'SELECT group_id,reasons,card FROM {table} WHERE source_id=%s AND card_sha256=%s',
                                       (source_id, card_sha256)).fetchone()
        if held is None:
            raise NotHeld(source_id)
        cur.execute('''INSERT INTO riftbound_card_decision(source_id,group_id,decision,card_sha256,reasons,card,note)
            VALUES (%s,%s,%s,%s,%s,%s,%s) ON CONFLICT (source_id,group_id) DO UPDATE SET decision=excluded.decision,
            card_sha256=excluded.card_sha256,reasons=excluded.reasons,card=excluded.card,note=excluded.note,decided_at=clock_timestamp()''',
                    (source_id, held['group_id'], decision, card_sha256, held['reasons'], Jsonb(held['card']), note.strip()))
