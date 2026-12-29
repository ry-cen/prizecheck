"""Riftbound's private publication routes (#1085): publish, republish, list, unlist and revoke a Deck.

The commands are the shared ones (``core.publications.publish.mutate``), run on Riftbound's own database and public folder. This
file adds Riftbound's three parts: the publishing switch, the Standard check and the snapshot. Nothing here answers a visitor.
"""
from datetime import datetime, timezone
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException

from app.core.ops.api_errors import api_error
from app.core.publications.publish import (OwnedPublication, OwnedPublications, PublicationResult, PublicationStatus,
                                           PublishCommand, RevokeCommand, VisibilityCommand, mutate, owned_deck, still_public)
from app.games.riftbound.catalog.browse import finish
from app.games.riftbound.db import connect
from app.games.riftbound.formats.deck_format_checks import check_date, check_deck
from app.games.riftbound.identity import verified_user

from .models import PublicCard, PublicSnapshot, StoredSnapshot
from .store import open_store

router = APIRouter(tags=['publication'])

SWITCH = 'SELECT enabled FROM riftbound_publishing_setting'
# How long a publish waits for a card load. It holds the publication writer meanwhile, so nobody else could take a Deck down.
LOCK_TIMEOUT = '10s'

# Only the Deck List and the Catalog. It joins no Holding, Location, account or price, so the same Deck List gives the same cards
# whoever owns them. A card's name, set and number are the ones the deck builder shows (core.inventory.collection.COLUMNS).
CARDS = """SELECT coalesce(pd.display_name,ci.display_name) AS name,coalesce(pd.set_name,'') AS set_name,psc.set_code,
  coalesce(pd.collector_number,'') AS collector_number,e.descriptor,coalesce(f.card_types,'{}') AS card_types,
  coalesce(f.domains,'{}') AS domains,l.quantity,e.public_ref AS edition_ref,p.public_ref AS printing_ref
  FROM deck_list_line l
  JOIN catalog_edition e ON e.id=l.edition_id
  JOIN catalog_printing p ON p.id=e.printing_id
  JOIN catalog_identity ci ON ci.id=p.identity_id
  JOIN catalog_printing_set_code psc ON psc.printing_id=p.id
  LEFT JOIN catalog_printing_display pd ON pd.printing_id=p.id
  LEFT JOIN riftbound_card_facts f ON f.printing_id=p.id
  WHERE l.owner_id=%s AND l.deck_id=%s
  ORDER BY l.position"""

PENDING = 'EXISTS(SELECT 1 FROM publication_command c WHERE c.token=p.token AND NOT c.projected) AS projection_pending'


class DeckPublicationStatus(PublicationStatus):
    enabled: bool  # whether publishing is on; while it is off, a Deck can only be unlisted or revoked


def switched_on(row) -> bool:
    """No row reads as off, as everywhere else."""
    return row is not None and row['enabled']


def allow(conn, action, command):
    """While publishing is off, refuse whatever would show more. What takes a Deck down always works."""
    if action == 'revoke' or (action == 'visibility' and command.visibility == 'unlisted'):
        return
    # The share lock makes turning publishing off wait for this command, or this command see that it is off.
    if not switched_on(conn.execute(f'{SWITCH} FOR SHARE').fetchone()):
        api_error(409, 'PUBLISHING_OFF')


def require_legal(conn, owner, deck_id) -> str:
    """The publish gate (ADR 0011): refuse a Deck that isn't legal in Standard today in UTC, with the result.

    The caller's transaction holds the owner row, which every Deck List change takes first. The lock below is the one a card
    load and a decision about a held card take before they change anything, so the snapshot reads the cards checked here. A
    publish that can't have it in time answers 503 and can be sent again."""
    conn.execute(f"SET LOCAL lock_timeout = '{LOCK_TIMEOUT}'")
    conn.execute('SELECT 1 FROM catalog_state WHERE singleton FOR SHARE')
    check = check_deck(conn, owner, deck_id, check_date(None))
    if check.status != 'legal':
        raise HTTPException(409, {'code': 'TARGET_FORMAT_NOT_LEGAL', 'target_format': check.format,
                                  'format_checks': check.model_dump(mode='json')})
    return check.format


def snapshot(conn, owner, deck_id, title, version, target_format) -> dict:
    """The Deck List as it is made public. Every field is named here and in ``PublicSnapshot``; no row is passed through."""
    rows = conn.execute(CARDS, (owner, deck_id)).fetchall()
    cards = [PublicCard(name=row['name'], set_name=row['set_name'], set_code=row['set_code'],
                        collector_number=row['collector_number'], finish=finish(row['descriptor']), card_types=row['card_types'],
                        domains=row['domains'], quantity=str(row['quantity']), position=position,
                        edition_ref=row['edition_ref'], printing_ref=row['printing_ref']) for position, row in enumerate(rows)]
    return PublicSnapshot(game='riftbound', title=title, version=version, published_at=datetime.now(timezone.utc),
                          target_format=target_format, total=str(sum(row['quantity'] for row in rows)),
                          cards=cards).model_dump(mode='json')


def _mutate(deck_id, command, owner, action, token=None):
    return mutate(deck_id, command, owner, action, token, connect=connect, open_store=open_store, allow=allow,
                  legal=require_legal, snapshot=snapshot, snapshot_model=StoredSnapshot)


@router.get('/api/decks/{deck_id}/publication', response_model=DeckPublicationStatus)
def publication_status(deck_id: UUID, user_id: str = Depends(verified_user)):
    """What the Deck has published. No link but ``projection_pending`` means a revoke has not reached the public file yet, so
    the old link may still open; the next publication command, whichever it is, finishes it."""
    with connect() as conn:
        owned_deck(conn, user_id, deck_id)
        enabled = switched_on(conn.execute(SWITCH).fetchone())
        row = conn.execute(f'''SELECT p.token,p.version,p.title,p.visibility,{PENDING} FROM deck_publication p
          WHERE p.owner_id=%s AND p.deck_id=%s AND NOT p.revoked''', (user_id, deck_id)).fetchone()
        published = row or dict(token=None, version=None, title=None, visibility=None,
                                projection_pending=still_public(conn, user_id, deck_id))
    return DeckPublicationStatus(**published, enabled=enabled)


@router.post('/api/decks/{deck_id}/publication', response_model=PublicationResult)
def publish(deck_id: UUID, command: PublishCommand, user_id: str = Depends(verified_user)):
    return _mutate(deck_id, command, user_id, 'publish')


@router.put('/api/decks/{deck_id}/publication', response_model=PublicationResult)
def republish(deck_id: UUID, command: PublishCommand, user_id: str = Depends(verified_user)):
    return _mutate(deck_id, command, user_id, 'republish')


@router.delete('/api/decks/{deck_id}/publication', response_model=PublicationResult)
def revoke(deck_id: UUID, command: RevokeCommand, user_id: str = Depends(verified_user)):
    return _mutate(deck_id, command, user_id, 'revoke')


@router.patch('/api/decks/{deck_id}/publication/visibility', response_model=PublicationResult)
def set_visibility(deck_id: UUID, command: VisibilityCommand, user_id: str = Depends(verified_user)):
    return _mutate(deck_id, command, user_id, 'visibility')


@router.get('/api/publications', response_model=OwnedPublications)
def owned_publications(user_id: str = Depends(verified_user)):
    """The collector's Decks that anyone may still open, oldest first: the published ones, and one whose revoke has not reached
    the public file yet."""
    with connect() as conn:
        rows = conn.execute(f'''SELECT * FROM (SELECT p.token,p.version,p.title,p.visibility,p.deck_id,p.revoked,p.created_at,
          {PENDING} FROM deck_publication p WHERE p.owner_id=%s) p
          WHERE NOT revoked OR projection_pending ORDER BY created_at,token''', (user_id,)).fetchall()
    return OwnedPublications(publications=[OwnedPublication(**row) for row in rows])


@router.delete('/api/publications/{token}', response_model=PublicationResult)
def revoke_publication(token: str, command: RevokeCommand, user_id: str = Depends(verified_user)):
    return _mutate(None, command, user_id, 'revoke', token=token)


@router.patch('/api/publications/{token}/visibility', response_model=PublicationResult)
def set_publication_visibility(token: str, command: VisibilityCommand, user_id: str = Depends(verified_user)):
    return _mutate(None, command, user_id, 'visibility', token=token)
