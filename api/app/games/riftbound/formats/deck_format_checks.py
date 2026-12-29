"""``GET /api/decks/{deck_id}/format-checks``: whether a Riftbound Deck's Deck List is legal in Standard (#959).

The answer is advisory (ADR 0010): it stops no change to a Deck. It is computed on each read and never stored. Publishing makes
the same check and refuses a Deck that isn't legal (publications/publications.py, ADR 0011).
"""
import re
from dataclasses import asdict
from datetime import date, datetime, timezone
from typing import Literal
from uuid import UUID

from fastapi import APIRouter, Depends, Query
from pydantic import BaseModel

from app.core.decks.store import read_deck_list_revision
from app.core.inventory.location_tree import error
from app.games.riftbound.catalog.review import held_now
from app.games.riftbound.db import connect
from app.games.riftbound.identity import verified_user
from .catalog_facts import read_card_facts
from .format_evaluator import DeckLine, evaluate_format
from .format_rules import format_rules

router = APIRouter(prefix='/api/decks', tags=['decks'])

DISCLAIMER = 'This is a guide, not a ruling. Check with your event before you play.'
ISO_DATE = re.compile(r'[0-9]{4}-[0-9]{2}-[0-9]{2}')

LINES = """SELECT l.edition_id,l.quantity,p.id AS printing_id,i.identity_key
  FROM deck_list_line l
  JOIN catalog_edition e ON e.id=l.edition_id
  JOIN catalog_printing p ON p.id=e.printing_id
  JOIN catalog_identity i ON i.id=p.identity_id
  WHERE l.owner_id=%s AND l.deck_id=%s
  ORDER BY l.position"""


class FormatIssue(BaseModel):
    code: str
    reason: str
    kind: Literal['deck', 'card']
    # Whether this issue makes the result not legal or unknown.
    effect: Literal['not_legal', 'unknown']
    # The Edition ids of the Deck List lines it concerns; empty when it concerns no line, such as one about the date.
    lines: list[UUID]


class DeckFormatCheck(BaseModel):
    deck_list_revision: int
    format: Literal['standard']
    status: Literal['legal', 'not_legal', 'unknown']
    issues: list[FormatIssue]
    evaluated_on: date
    notes: list[str]
    disclaimer: str


def check_date(as_of: str | None) -> date:
    if as_of is None:
        return datetime.now(timezone.utc).date()
    try:
        if not ISO_DATE.fullmatch(as_of):
            raise ValueError(as_of)
        return date.fromisoformat(as_of)
    except ValueError:
        error(422, 'INVALID_AS_OF')


def check_deck(conn, user_id: str, deck_id: UUID, on: date) -> DeckFormatCheck:
    """Whether the Deck List is legal in Standard on ``on``. It makes several reads, so the caller keeps the Deck List and the
    Catalog still while it runs: with one snapshot, or with the locks that their writers take."""
    revision = read_deck_list_revision(conn, user_id, deck_id)
    rows = conn.execute(LINES, (user_id, deck_id)).fetchall()
    cards = read_card_facts(conn, {row['identity_key'] for row in rows})
    held = held_now(conn, {row['printing_id'] for row in rows})
    # A card that has left the Catalog has no facts, so it can't be checked either.
    lines = [DeckLine(row['edition_id'], row['quantity'], row['identity_key'],
                      held=row['printing_id'] in held or row['identity_key'] not in cards) for row in rows]
    result = evaluate_format(lines, cards, format_rules('standard'), on)
    return DeckFormatCheck(deck_list_revision=revision, format='standard', status=result.status,
                           issues=[FormatIssue(**asdict(issue)) for issue in result.issues],
                           evaluated_on=result.evaluated_on, notes=list(result.notes), disclaimer=DISCLAIMER)


@router.get('/{deck_id}/format-checks', response_model=DeckFormatCheck)
def deck_format_checks(deck_id: UUID, as_of: str | None = Query(default=None), user_id: str = Depends(verified_user)):
    """Whether the Deck List is legal in Standard on ``as_of`` (YYYY-MM-DD), or today in UTC."""
    on = check_date(as_of)
    with connect() as conn, conn.transaction():
        # One snapshot, so the result belongs to the Deck List revision it is answered with.
        conn.execute('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY')
        if not conn.execute("SELECT 1 FROM location WHERE owner_id=%s AND id=%s AND kind='deck'",
                            (user_id, deck_id)).fetchone():
            error(404, 'DECK_NOT_FOUND')
        return check_deck(conn, user_id, deck_id, on)
