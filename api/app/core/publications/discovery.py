"""Game-free discovery cursors and listed snapshot reads. The caller passes its game's cursor key, public store and answer
headers."""
import base64
import hashlib
import hmac
import json
from datetime import datetime
from functools import cache
from typing import Callable

from fastapi import HTTPException

from app.core.publications.publish import TOKEN
from app.core.publications.public_projection import ProjectionUnavailable


def invalid_cursor(headers):
    raise HTTPException(400, {'code': 'INVALID_CURSOR'}, headers=headers)


def cursor_encode(query, format_name, state, key, *, secret: Callable[[], bytes]):
    """``state`` names the list the cursor continues: when the list's own state moves, the cursor is refused."""
    payload = json.dumps({'v': 2, 'q': query, 'f': format_name, 'r': state, 'k': key}, separators=(',', ':')).encode()
    mac = hmac.new(secret(), payload, hashlib.sha256).digest()
    return base64.urlsafe_b64encode(payload + mac).decode().rstrip('=')


def cursor_decode(token, query, format_name, state, *, secret: Callable[[], bytes], headers):
    try:
        if len(token)>2048:
            raise ValueError()
        raw = base64.urlsafe_b64decode(token + '=' * (-len(token) % 4))
        payload, mac = raw[:-32], raw[-32:]
        expected = hmac.new(secret(), payload, hashlib.sha256).digest()
        if not hmac.compare_digest(mac, expected):
            raise ValueError()
        value = json.loads(payload)
        if value['v'] != 2 or value['q'] != query or value['f'] != format_name or not isinstance(value['r'], type(state)):
            raise ValueError()
        if value['r'] != state:
            raise HTTPException(409, {'code': 'DISCOVERY_CHANGED'}, headers=headers)
        key = value['k']
        if not isinstance(key, list) or len(key) != 2 or not all(isinstance(part,str) for part in key) or not TOKEN.fullmatch(key[1]):
            raise ValueError()
        datetime.fromisoformat(key[0])
        return tuple(key)
    except (ValueError, KeyError, TypeError):
        invalid_cursor(headers)


@cache
def _listed_by(parse):
    """The one function that lists a manifest's Listed snapshots with ``parse``: ``derived`` keeps its result by it."""
    def listed(decks, revision):
        found = []
        for token, record in decks.items():
            if not TOKEN.fullmatch(token) or record['visibility'] not in ('listed','unlisted'):
                raise ProjectionUnavailable()
            if record['visibility'] == 'listed':
                found.append((token, parse(token, record)))
        return tuple(found), revision
    return listed


def listed_snapshots(*, parse, open_store, headers):
    """Every Listed snapshot as ``(token, parse(token, record))``, and the manifest revision. A malformed manifest
    or Listed record is 503, never a shorter list. The snapshots are shared between requests: read them, never change
    them."""
    try:
        return open_store().derived(_listed_by(parse))
    except (ProjectionUnavailable, KeyError, TypeError):
        raise HTTPException(503, {'code': 'PUBLIC_PROJECTION_UNAVAILABLE'}, headers=headers) from None
