"""Game-free publication commands and durable projection writes.

The caller passes its game's database (``connect``) and a function that opens its public store (``open_store``), so no
command can reach another game's."""
import hashlib
import json
import re
import secrets
from contextlib import contextmanager
from typing import Literal
from uuid import UUID, uuid4

import psycopg
from pydantic import BaseModel, ConfigDict, Field, field_validator, ValidationError

from app.core.ops.api_errors import api_error
from app.core.publications.public_projection import ProjectionUnavailable
from app.core.publications.title_rules import TitleRefused, check_title, replace_broken

TOKEN = re.compile(r'[A-Za-z0-9_-]{32}')
PUBLIC_HEADERS = {'Cache-Control': 'no-store', 'Pragma': 'no-cache', 'X-Robots-Tag': 'noindex, nofollow'}


class PublicModel(BaseModel):
    model_config = ConfigDict(extra='forbid')


class PublishCommand(BaseModel):
    title: str = Field(min_length=1, max_length=120)
    idempotency_key: UUID

    @field_validator('title', mode='before')
    @classmethod
    def sendable_title(cls, value):
        return replace_broken(value)

    @field_validator('title')
    @classmethod
    def stripped_title(cls, value):
        value = value.strip()
        if not value:
            raise ValueError('Use a title')
        return value


class RevokeCommand(BaseModel):
    idempotency_key: UUID


class VisibilityCommand(BaseModel):
    visibility: Literal['listed', 'unlisted']
    idempotency_key: UUID


class PublicationStatus(BaseModel):
    token: str | None
    version: int | None
    title: str | None
    visibility: str | None
    projection_pending: bool = False


class PublicationResult(BaseModel):
    token: str
    version: int
    revoked: bool


class OwnedPublication(BaseModel):
    token: str
    version: int
    title: str
    visibility: str
    # The Deck it was published from; null for one whose Deck was deleted before deleting a Deck unpublished it (#1040).
    deck_id: UUID | None
    projection_pending: bool


class OwnedPublications(BaseModel):
    publications: list[OwnedPublication]


def owned_deck(conn, owner, deck_id):
    if not conn.execute("SELECT 1 FROM location WHERE id=%s AND owner_id=%s AND kind='deck'", (deck_id, owner)).fetchone():
        api_error(404, 'DECK_NOT_FOUND')


def owned_publication(conn, owner, token):
    """A malformed token, an unknown one and another owner's are the same 404. Revoked publications stay found, so a
    command on one can replay or report PUBLICATION_REVOKED."""
    if not TOKEN.fullmatch(token) or not conn.execute('SELECT 1 FROM deck_publication WHERE token=%s AND owner_id=%s',
                                                      (token, owner)).fetchone():
        api_error(404, 'PUBLICATION_NOT_FOUND')


def drain(conn, store):
    # A failed object write is durably retried before any later command. A crash
    # after object replacement can safely repeat exactly the same replacement.
    pending = conn.execute('SELECT sequence,token,projection FROM publication_command WHERE NOT projected ORDER BY sequence').fetchall()
    conn.commit()
    for row in pending:
        store.apply(row['token'], row['projection'])
        conn.execute('UPDATE publication_command SET projected=true WHERE sequence=%s', (row['sequence'],))
        conn.commit()


def still_public(conn, owner, deck_id):
    """Whether the public store may still show this Deck: it is published, or a command on it, such as a revoke whose
    store write failed, has not reached the store yet. A caller holding the owner row gets an answer no publish can
    change until it commits."""
    return conn.execute('''SELECT 1 FROM deck_publication p WHERE p.owner_id=%s AND p.deck_id=%s AND (NOT p.revoked
      OR EXISTS (SELECT 1 FROM publication_command c WHERE c.token=p.token AND NOT c.projected)) LIMIT 1''',
                        (owner, deck_id)).fetchone() is not None


# An owner's publications that the public store may still show: the published ones, and one whose revoke hasn't reached it.
SHOWN = '''SELECT * FROM (SELECT p.token,p.version,p.title,p.visibility,p.deck_id,p.revoked,p.created_at,
  EXISTS(SELECT 1 FROM publication_command c WHERE c.token=p.token AND NOT c.projected) AS projection_pending
  FROM deck_publication p WHERE p.owner_id=%s) p WHERE (NOT revoked OR projection_pending)'''


def deck_publication_status(conn, owner, deck_id) -> dict:
    """The fields of ``PublicationStatus``. No token but ``projection_pending`` means a revoke has not reached the public
    store yet, so the old link may still open; the next publication command, whichever it is, finishes it. One statement,
    so a publish that commits meanwhile is never read as an unfinished revoke."""
    row = conn.execute(f'{SHOWN} AND deck_id=%s ORDER BY revoked LIMIT 1', (owner, deck_id)).fetchone()
    live = row if row and not row['revoked'] else dict.fromkeys(('token', 'version', 'title', 'visibility'))
    return {**{field: live[field] for field in ('token', 'version', 'title', 'visibility')},
            'projection_pending': bool(row and row['projection_pending'])}


def owned_publication_list(conn, owner) -> OwnedPublications:
    """Everything of the owner's that anyone may still open, oldest first, whether or not its Deck still exists."""
    rows = conn.execute(f'{SHOWN} ORDER BY created_at,token', (owner,)).fetchall()
    return OwnedPublications(publications=[OwnedPublication(**row) for row in rows])


def withdraw(conn, owner, deck_id):
    """Revoke the Deck's active publication, if it has one, as part of a larger command: the caller is inside
    ``authorized_writer`` and a transaction that holds the owner row, and drains once it commits. The outbox row has its
    own key, so a retried command never meets it."""
    active = conn.execute('UPDATE deck_publication SET revoked=true WHERE owner_id=%s AND deck_id=%s AND NOT revoked '
                          'RETURNING token,version', (owner, deck_id)).fetchone()
    if active:
        record_command(conn, owner, uuid4(), command_digest({'deck_id': str(deck_id), 'action': 'withdraw'}),
                       PublicationResult(**active, revoked=True).model_dump(mode='json'), None)


def command_digest(payload):
    return hashlib.sha256(json.dumps(payload, sort_keys=True).encode()).hexdigest()


def record_command(conn, owner, key, digest, result, projection):
    """Store a command's result and the public object ``drain`` writes for it (None removes the object)."""
    conn.execute('INSERT INTO publication_command(owner_id,request_key,request_digest,token,projection,result) VALUES (%s,%s,%s,%s,%s,%s)',
                 (owner, key, digest, result['token'], json.dumps(projection), json.dumps(result)))


@contextmanager
def authorized_writer(authorize, *, connect, open_store):
    """The public store, held for one writer, and a connection, once ``authorize(conn)`` allows it. A caller that changes
    publications inside a larger command, such as a Deck deletion, takes this before any row lock."""
    with connect() as conn:
        authorize(conn)
        conn.commit()
        # Session lock spans transaction commits and serializes durable outbox
        # replay for every adapter. CAS alone cannot prevent old PUT replay after DELETE.
        conn.execute('SELECT pg_advisory_lock(914705)')
        conn.commit()
        try:
            with open_store().writer() as store:
                yield store, conn
        finally:
            conn.rollback()
            conn.execute('SELECT pg_advisory_unlock(914705)')
            conn.commit()


def mutate(deck_id, command, owner, action, token=None, *, connect, open_store, allow, legal, snapshot,
           snapshot_model):
    """One publication command, addressed by its Deck, or by its public ``token`` for revoke and visibility, which work
    whether or not the Deck still exists. Publishing and republishing need the Deck: a publication whose Deck was deleted
    has no Deck List left to snapshot.

    ``allow(conn, action, command)`` runs for every new command, after a stored one has replayed and before any row is
    written, and raises to refuse it; ``legal`` and ``snapshot`` run only to publish and republish.

    Lock order: the session advisory lock (authorized_writer), then the inventory-owner row, then the Deck's row and its
    publications. Deck deletion and every inventory command take the owner row first too, and every publication command
    inserts rows whose foreign keys key-share lock the owner row, so taking it any later could deadlock with a Deck
    deletion that is unlinking this Deck's publications."""
    # Deck-keyed digests stay exactly as before, so stored commands keep replaying.
    scope = {'deck_id': str(deck_id)} if token is None else {'token': token}
    payload = {**scope, 'action': action, **command.model_dump(mode='json')}
    digest = command_digest(payload)

    def authorize(conn, deck_id=deck_id, token=token):
        """Ownership of the Deck or the publication, unless this exact command already ran: a stored command replays its
        result whatever has happened to its Deck since, such as a lost response retried after the Deck was deleted."""
        previous = conn.execute('SELECT request_digest FROM publication_command WHERE owner_id=%s AND request_key=%s',
                                (owner, command.idempotency_key)).fetchone()
        if previous:
            if previous['request_digest'] != digest:
                api_error(409, 'IDEMPOTENCY_KEY_REUSED')
            return
        if token is None:
            owned_deck(conn, owner, deck_id)
        else:
            owned_publication(conn, owner, token)
    try:
        with authorized_writer(authorize, connect=connect, open_store=open_store) as (store, conn):
            # Session writer ownership spans commits and serialized outbox recovery.
            drain(conn, store)
            read_token, frozen = None, None
            if action == 'visibility':
                # Read and validate the public object before the transaction, so no row lock (the owner's included) is
                # held across store I/O. The advisory lock is held and the outbox drained, so no publication command
                # can change this token's object before the transaction re-checks the token.
                current = conn.execute(
                    'SELECT token FROM deck_publication WHERE deck_id=%s AND NOT revoked' if token is None
                    else 'SELECT token FROM deck_publication WHERE token=%s AND NOT revoked',
                    (deck_id if token is None else token,)).fetchone()
                conn.commit()
                if current:
                    read_token = current['token']
                    record = store.read().get(read_token)
                    # Validate only: visibility never reinterprets frozen contents, so legacy
                    # objects keep their exact stored bytes (no inferred or null references).
                    try:
                        snapshot_model.model_validate(record['snapshot'])
                        frozen = record['snapshot']
                    except (KeyError, TypeError, ValueError, ValidationError):
                        frozen = None
            with conn.transaction():
                conn.execute('SELECT 1 FROM inventory_owner WHERE user_id=%s FOR UPDATE', (owner,))
                authorize(conn)
                previous = conn.execute('SELECT request_digest,result FROM publication_command WHERE owner_id=%s AND request_key=%s', (owner, command.idempotency_key)).fetchone()
                if previous:
                    if previous['request_digest'] != digest:
                        api_error(409, 'IDEMPOTENCY_KEY_REUSED')
                    return previous['result']
                allow(conn, action, command)
                if token is None:
                    active = conn.execute('SELECT * FROM deck_publication WHERE deck_id=%s AND NOT revoked FOR UPDATE', (deck_id,)).fetchone()
                else:
                    active = conn.execute('SELECT * FROM deck_publication WHERE token=%s AND NOT revoked FOR UPDATE', (token,)).fetchone()
                    if not active:
                        api_error(409, 'PUBLICATION_REVOKED')
                if action == 'publish' and active:
                    api_error(409, 'DECK_ALREADY_PUBLISHED')
                if action != 'publish' and not active:
                    api_error(409, 'DECK_NOT_PUBLISHED')
                target_format = None
                if action in ('publish', 'republish'):
                    # The title rule and a legal result in the Target Format (ADR 0011), checked before any row is
                    # written. A replayed command answered above, so a stored publish replays whatever its title, the
                    # rule or the Deck is now.
                    try:
                        check_title(command.title)
                    except TitleRefused as refusal:
                        api_error(422, refusal.code)
                    target_format = legal(conn, owner, deck_id)
                if action == 'publish':
                    target, version = secrets.token_urlsafe(24), 1
                    conn.execute('INSERT INTO deck_publication(token,owner_id,deck_id,title) VALUES (%s,%s,%s,%s)', (target, owner, deck_id, command.title))
                else:
                    target = active['token']
                    version = active['version'] + (1 if action == 'republish' else 0)
                if action == 'visibility':
                    # A missing or invalid object, or a token that changed since it was read, is retried, never guessed.
                    if frozen is None or target != read_token:
                        raise ProjectionUnavailable()
                    projection = {'visibility': command.visibility, 'snapshot': frozen}
                    conn.execute('UPDATE deck_publication SET visibility=%s WHERE token=%s', (command.visibility, target))
                elif action == 'revoke':
                    projection = None
                    conn.execute('UPDATE deck_publication SET revoked=true WHERE token=%s', (target,))
                else:
                    projection = {'visibility': active['visibility'] if active else 'unlisted', 'snapshot': snapshot(conn, owner, deck_id, command.title, version, target_format)}
                    conn.execute('UPDATE deck_publication SET version=%s,title=%s WHERE token=%s', (version, command.title, target))
                result = PublicationResult(token=target, version=version, revoked=action == 'revoke').model_dump(mode='json')
                record_command(conn, owner, command.idempotency_key, digest, result, projection)
            drain(conn, store)
            return result
    except (ProjectionUnavailable, psycopg.Error):
        api_error(503, 'PUBLICATION_UNAVAILABLE')
