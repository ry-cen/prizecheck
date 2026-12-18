"""TEST STACK ONLY (scripts/ci.sh): the API app with a timed line when each request arrives and ends, and every
PostgreSQL connection it opens named after that request, so the server log says which route holds a lock (#916). That
includes connections made on a bounded_work.Lane thread (Deck and Want List costs); other threads, such as card-art
requests (their own pool) and background workers, stay `api`. Paths are logged without their query strings and with
tokens redacted; no header, cookie or body is read."""
import contextvars
from datetime import datetime, timezone
import itertools
import re
import time

import psycopg

from app.main import app as inner
from app.core.inventory.bounded_work import Lane

_request = contextvars.ContextVar('request_log_name', default=None)
_ids = itertools.count(1)
_connect = psycopg.connect


def connect(*args, **kwargs):
    name = _request.get()
    if name:
        kwargs.setdefault('application_name', name[:63])  # PostgreSQL keeps 63 characters
    return _connect(*args, **kwargs)


psycopg.connect = connect

_run = Lane.run


def run(self, call, timeout):
    context = contextvars.copy_context()  # a Lane's thread doesn't inherit the request's name by itself
    return _run(self, lambda: context.run(call), timeout)


Lane.run = run

# The CI logs are public artifacts and some paths carry a token (Invite Links, Published Decks). So a path segment is
# kept only when it can't be one: a route word, a number of up to four digits or a UUID; anything else is redacted, as
# is whatever follows the segments that are known to precede a token. auth/testing/request-log/core.ts has the same rule.
PLAIN = re.compile(r'[a-z]+(?:[._-][a-z]+)*')
ID = re.compile(r'[0-9]{1,4}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}')


def redact(path):
    kept, before = [], ('', '')
    for segment in path.split('/'):
        secret = before[1] in ('invites', 'publications') or before == ('public', 'decks')
        safe = not segment or (not secret and (ID.fullmatch(segment) or (len(segment) < 32 and PLAIN.fullmatch(segment))))
        kept.append(segment if safe else '{redacted}')
        before = (before[1], segment)
    return '/'.join(kept)


def log(line):
    print(f'{datetime.now(timezone.utc).isoformat(timespec="milliseconds")} api {line}', flush=True)


async def app(scope, receive, send):
    if scope['type'] != 'http':
        return await inner(scope, receive, send)
    number = next(_ids)
    request = f'{scope["method"]} {redact(scope["path"])}'
    status = '-'

    async def record(message):
        nonlocal status
        if message['type'] == 'http.response.start':
            status = message['status']
        await send(message)

    started = time.monotonic()
    token = _request.set(f'r{number} {request}')
    log(f'r{number} start {request}')
    try:
        await inner(scope, receive, record)
    except BaseException as error:
        status = type(error).__name__
        raise
    finally:
        _request.reset(token)
        log(f'r{number} end {request} {status} {(time.monotonic() - started) * 1000:.0f}ms')
