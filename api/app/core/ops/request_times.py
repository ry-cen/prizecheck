"""Request log lines and response-time histograms, by route template.

A request is only ever named by its route template (``GET /api/decks/{deck_id}``): real paths and queries can carry
capability tokens (Invite Links, Published Decks), so no URL, user id, address, header or body is logged or stored.
``GET /api/health`` is the containers' own check and is left out.
"""
import json
import logging
import re
import sys
from bisect import bisect_left
from collections.abc import Mapping
from datetime import datetime, timezone

from fastapi import Request

# The upper edge of each histogram bucket in milliseconds; one more bucket holds everything slower. Stored bucket numbers
# are indexes into this tuple: change it only together with a migration that clears request_latency_hour.
BOUNDS_MS = (5, 10, 20, 35, 50, 75, 100, 150, 200, 300, 400, 500, 750, 1000, 1500, 2000, 3000, 5000, 10000, 30000)
KEEP_DAYS = 14
NO_ROUTE = '(no route)'
METHODS = frozenset(('GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'))
ROUTE_HEADER = 'x-prizecheck-route'  # read by the gateway for its own log line, never sent to a browser
REQUEST_ID = re.compile(r'[0-9a-f]{16}')

log = logging.getLogger('app.requests')


def log_to_stdout() -> None:
    """Send request lines to stdout as they are; uvicorn configures only its own loggers. Safe to call twice."""
    if not log.handlers:
        log.addHandler(logging.StreamHandler(sys.stdout))
        log.setLevel(logging.INFO)
        log.propagate = False


def bucket(milliseconds: float) -> int:
    return bisect_left(BOUNDS_MS, milliseconds)


def percentile(buckets: Mapping[int, int], share: float) -> int | None:
    """The response time ``share`` of requests stayed within, interpolated inside its bucket; None with no requests.

    The open last bucket has no upper edge, so a percentile in it reads as its lower edge.
    """
    wanted = share * sum(buckets.values())
    if not wanted:
        return None
    passed = 0
    for index in sorted(buckets):
        count = buckets[index]
        if passed + count >= wanted:
            low = BOUNDS_MS[index - 1] if index else 0
            high = BOUNDS_MS[index] if index < len(BOUNDS_MS) else low
            return round(low + (high - low) * (wanted - passed) / count)
        passed += count
    raise AssertionError('unreachable: the last bucket reaches every share')


def route_of(request: Request) -> str:
    """The method and route template that answered; one fixed name when no route matched, so a path never leaks."""
    template = getattr(request.scope.get('route'), 'path', None)
    method = request.method if request.method in METHODS else 'OTHER'
    return f'{method} {template}' if template else NO_ROUTE


def write_line(request: Request, route: str, status: int, milliseconds: float, error: BaseException | None) -> None:
    sent = request.headers.get('x-request-id', '')
    log.info(json.dumps({
        'at': datetime.now(timezone.utc).isoformat(timespec='milliseconds'), 'service': 'api',
        **({'id': sent} if REQUEST_ID.fullmatch(sent) else {}),
        'route': route, 'status': status, 'ms': round(milliseconds, 1),
        **({'error': type(error).__name__} if error else {}),
    }, separators=(',', ':')))
