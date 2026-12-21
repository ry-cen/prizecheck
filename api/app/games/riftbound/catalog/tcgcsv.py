"""Riftbound's groups, products and price rows from tcgcsv.com, whole or not at all.

A price row's subtype is the only place the source names a finish, so `/prices` is read for that; no price is served.
Requests run one at a time, 100 ms apart, as tcgcsv.com/docs asks. Pokémon's price import has a fetcher of its own: the
owner's 2026-11-09 decision extracts common parts later (docs/planning/riftbound/catalog-milestone.md).
"""
import json
import time
from datetime import datetime

import httpx

from .assess import RIFTBOUND_CATEGORY_ID, assess_pull, listed_groups
from .plan import GroupInfo, GroupPull

BASE_URL = 'https://tcgcsv.com'
SPACING_SECONDS = 0.1
TIMEOUT_SECONDS = 30
BACKOFF_SECONDS = (1, 4)
MAX_BYTES = 16 * 1024 * 1024
# A pull with one of these did not arrive whole. Any other reason is about content that did, which the writer holds.
INCOMPLETE = {'fetch_failed', 'response_not_success', 'total_items_mismatch'}
sleep = time.sleep


class DownloadError(Exception):
    """The source could not be read completely; the message names the request, never the answer."""


def make_client(contact, transport=None):
    return httpx.Client(base_url=BASE_URL, timeout=TIMEOUT_SECONDS, follow_redirects=False, trust_env=False,
                        transport=transport, headers={'User-Agent': f'PrizeCheck-riftbound/1 (+{contact})'})


class Source:
    def __init__(self, client):
        self.client = client

    def _read(self, path):
        """(status, body); status is None when the transport failed."""
        try:
            with self.client.stream('GET', path) as response:
                body = bytearray()
                for chunk in response.iter_bytes():
                    body += chunk
                    if len(body) > MAX_BYTES:
                        raise DownloadError(f'{path} is larger than {MAX_BYTES} bytes')
                return response.status_code, bytes(body)
        except httpx.HTTPError:
            return None, b''

    def _get(self, path):
        for wait in (SPACING_SECONDS, *BACKOFF_SECONDS):
            sleep(wait)
            status, body = self._read(path)
            if status == 200:
                return body
            if status is not None and status != 429 and status < 500:
                break
        raise DownloadError(f'{path} failed ({status or "no answer"})')

    def _json(self, path):
        try:
            return json.loads(self._get(path))
        except (ValueError, RecursionError):
            raise DownloadError(f'{path} is not valid JSON') from None

    def last_updated(self):
        try:
            stamp = datetime.fromisoformat(self._get('/last-updated.txt').decode('ascii').strip())
        except ValueError:
            stamp = None
        if stamp is None or stamp.tzinfo is None:
            raise DownloadError('/last-updated.txt is not a time with a zone')
        return stamp

    def groups(self) -> tuple[GroupInfo, ...]:
        path = f'/tcgplayer/{RIFTBOUND_CATEGORY_ID}/groups'
        try:
            groups = listed_groups(self._json(path))
        except ValueError as error:
            raise DownloadError(f'{path} is unusable: {error}') from None
        if not groups:
            raise DownloadError(f'{path} lists no group')
        return groups

    def pull(self, info: GroupInfo) -> GroupPull:
        path = f'/tcgplayer/{RIFTBOUND_CATEGORY_ID}/{info.group_id}'
        pull = assess_pull(info, self._json(f'{path}/products'), self._json(f'{path}/prices'))
        if incomplete := INCOMPLETE.intersection(pull.reasons):
            raise DownloadError(f'{path} is incomplete: ' + ', '.join(sorted(incomplete)))
        return pull
