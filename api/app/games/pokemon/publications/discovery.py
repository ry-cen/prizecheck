"""Anonymous Listed Deck discovery reads only sanitized public objects (app redesign #182, spec "Publishing and public
routes": Discover).

Discover lists only the Listed Published Decks whose snapshot is ``legal`` in its Target Format today, newest first, 30
to a page, optionally narrowed by a search (``q``) and by Target Format (``format``). It never connects to PostgreSQL or
looks up a session: the snapshots come from the manifest, and everything else from the shared public records store.

Legality. A snapshot's result is the Published Deck format route's own evaluation (``published_format_checks.checks_for``)
over the frozen rows and the current public format facts, so Discover and the Published Deck page never disagree. Each
result is cached in this process by the snapshot digest, the Target Format, its rules file's SHA-256, the deciding code's
SHA-256 (``CODE_SHA256``), the rule-date window (``format_evaluator.next_rule_date`` of today) and the public format-fact
revision (``facts_revision``: a digest of every format fact the check reads, the rows' Printings and every printing of
their Reprint Groups), and recomputed when any of them moves. A snapshot whose facts can't be read in time (store
unavailable, deadline) is left out, never listed unchecked: a cached result never stands in for an unreadable store.

Kept tiles. What a snapshot's tile shows is worked out once and kept in this process while its content, the public records'
generation, the rules, the rule-date window and the source settings stay the same (``Tile``). Every request still reads the
Listed snapshots from the manifest first, the store's generation, and the featured card's art.

Cost. Each summary carries ``cost: {amount, priced_copies, total_copies}`` from the public ``price:`` records alone, read at the same
store generation as the facts with the Published Deck cost route's eligibility proof and price view (``published_cost._view``) and fold
(``core.prices.cost.summarize``). Discover writes nothing: no record, no manifest byte, no discovery revision. No price age is sent.

Contract: docs/public-projections.md ("Discover lists legal decks").
"""
from app.core.art.editions import selections, sidecars_enabled
from app.games.pokemon.art.selection import public_images
from app.games.pokemon.art.route import excluded_prefixes

import hashlib
import json
import os
import threading
import time
import unicodedata
from collections import OrderedDict
from dataclasses import asdict
from datetime import datetime, timezone
from functools import partial
from pathlib import Path
from typing import NamedTuple
from xml.sax.saxutils import escape

from fastapi import APIRouter, HTTPException, Query, Response

from app.games.pokemon.publications import public_deck

from app.games.pokemon.catalog import card_attributes

from app.games.pokemon.formats import deck_format_checks

from app.core.prices import quotes

from app.games.pokemon.catalog import public_catalog

from app.games.pokemon.formats import published_format_checks
from app.games.pokemon.formats import format_evaluator as evaluator
from app.core.prices.cost import summarize
from app.core.prices.price_reads import price_reads_enabled
from app.games.pokemon.formats.deck_format_checks import TargetFormat, today
from app.games.pokemon.catalog.public_catalog import marketplace_states
from app.core.publications import discovery as core_discovery
from app.core.publications.public_projection import ProjectionUnavailable
from app.core.publications.public_records import public_record_store
from app.games.pokemon.publications.published_cost import _view
from app.core.publications.publish import PUBLIC_HEADERS
from app.games.pokemon.publications.models import PublicCheckSummary, DiscoverCost, PublicDeckSummary, DiscoveryPage
from app.games.pokemon.publications.store import public_projection_store
from app.games.pokemon.runtime import POKEMON

router = APIRouter(tags=['public discovery'])
HEADERS = {**PUBLIC_HEADERS, 'X-Robots-Tag': 'index, follow'}
# Core's Discover reads with Pokémon's cursor key, public store and headers; a cursor is tied to the store's revision.
cursor_encode = partial(core_discovery.cursor_encode, secret=POKEMON.cursor_secret)
cursor_decode = partial(core_discovery.cursor_decode, secret=POKEMON.cursor_secret, headers=HEADERS)
listed_snapshots = partial(core_discovery.listed_snapshots, open_store=public_projection_store, headers=HEADERS)
PAGE = 30
# Every Discover request confirms its decks within this many seconds of store reads; decks not confirmed by then are left
# out of the answer.
DISCOVER_SECONDS = 3.0
# Decks confirmed per store read: a page of 30 plus the one that says another page exists, with room for a few that
# aren't legal.
CHUNK = 32
CACHE_ENTRIES = 4096
# A cached result is reusable only while the code that decided it is unchanged: the evaluator, the attribute reader, the
# public fact reader and the published result formatting.
CODE_SHA256 = hashlib.sha256(b''.join(Path(path).read_bytes() for path in (
    evaluator.__file__, card_attributes.__file__, public_catalog.__file__, published_format_checks.__file__,
    deck_format_checks.__file__))).hexdigest()


# --- Legality ------------------------------------------------------------------------------------------------------
_cache: OrderedDict = OrderedDict()
_cache_lock = threading.Lock()


def _fact_value(found):
    if found is None:
        return None
    value = asdict(found)
    del value['generation']
    return value


def facts_revision(active, facts) -> str:
    """The public format-fact revision of one snapshot: a digest of every format fact its check reads (each row's
    Printing and every printing of their Reprint Groups; a missing or malformed record counts as None). Any fact a
    Printing re-stamp delivers moves it, a fact on one Reprint Group member included."""
    refs = {row.printing_ref for row in active.rows if row.printing_ref is not None}
    members = {ref for printing in refs if facts.get(printing) is not None for ref in facts[printing].reprint_printings}
    parts = [[ref, _fact_value(facts.get(ref))] for ref in sorted(refs | members)]
    return hashlib.sha256(json.dumps(parts, sort_keys=True, separators=(',', ':')).encode()).hexdigest()


def target_status(token, active, facts, on):
    """The snapshot's result in its Target Format on ``on``, or None when its facts couldn't be read (``facts`` None).

    Cached by digest, Target Format, rules SHA-256, ``CODE_SHA256``, rule-date window and ``facts_revision``. ``token``
    names the snapshot for the CI-only publish gate fixture, which wraps this function to list the snapshots of tests
    written before legal-only Discover (``api/tests/catalog_process_fixture/publish_gate_fixture.py``)."""
    if facts is None:
        return None
    name = active.snapshot.target_format
    rules = evaluator.format_rules(name)
    key = (active.digest, name, rules.sha256, CODE_SHA256, evaluator.next_rule_date(rules, on),
           facts_revision(active, facts))
    with _cache_lock:
        if key in _cache:
            _cache.move_to_end(key)
            return _cache[key]
    [check] = published_format_checks.checks_for(active, facts, (name,), on, on, datetime.now(timezone.utc))
    with _cache_lock:
        _cache[key] = check.status
        while len(_cache) > CACHE_ENTRIES:
            _cache.popitem(last=False)
    return check.status


# --- Summaries -----------------------------------------------------------------------------------------------------
def cost(active, states) -> DiscoverCost:
    """The snapshot's cost from the public price records only. ``states`` is None when the store
    couldn't be read (only a fixture-listed snapshot gets this far then): every copy is unpriced."""
    quantities, frozen = {}, {}
    for index, row in enumerate(active.rows):
        key = row.edition_ref if row.edition_ref is not None else f'legacy:{index}'
        quantities[key] = quantities.get(key, 0) + row.quantity
        if row.edition_ref is not None:
            frozen[key] = row.printing_ref if frozen.get(key, row.printing_ref) == row.printing_ref else None
    views = {key: quotes.unavailable('not_found') for key in quantities if key not in frozen or states is None}
    for key, printing_ref in frozen.items():
        if states is not None:
            views[key] = _view(states[key], printing_ref)
    figures = summarize(quantities, views)
    return DiscoverCost(amount=figures['amount'] if figures['status'] == 'priced' else None,
                        priced_copies=figures.get('priced_copies', '0'), total_copies=figures['total_copies'])


def ranked(active, facts) -> tuple:
    """The indexes of the snapshot's rows in the order they are tried as the featured card: the rule-box Pokémon (ex, V and the like) with
    the most copies first, then the Pokémon with the most copies, then the other rows; ties go to the snapshot's order. A
    row's kind comes from its Printing's public format facts."""
    def rank(index):
        row = active.rows[index]
        found = (facts or {}).get(row.printing_ref) if row.printing_ref is not None else None
        attributes = found.attributes if found is not None else card_attributes.UNKNOWN
        if attributes.card_kind != 'pokemon':
            return 2, 0
        return 0 if attributes.rule_box else 1, -row.quantity

    return tuple(sorted(range(len(active.rows)), key=rank))


def featured(rows, reviewed):
    """The featured card ``(image_url, name, printing_ref)``: the first of ``rows``, in ``ranked`` order, with art. Art addresses are
    in art storage, not in the public records, so this is worked out on every request and never kept."""
    for row in rows:
        image, _ = public_images(row.edition_ref, row.printing_ref, row.variant, row.image_url, None, reviewed,
                                 excluded_prefixes=excluded_prefixes(), set_id=row.set_id, collector_number=row.collector_number)
        if image:
            return image, row.name, row.printing_ref
    return None, None, None


# --- Kept tiles ----------------------------------------------------------------------------------------------------
class Tile(NamedTuple):
    """What Discover shows of one legal snapshot, except its featured card, and what that is chosen from."""
    summary: PublicDeckSummary
    order: tuple         # ``ranked``
    reviewed: dict       # the reviewed art choices of the rows' Editions


# Worked-out tiles kept in this process, the one used longest ago dropped first; None for a snapshot that isn't legal, so it
# isn't judged again on every request. Everything in a tile is public.
#
# A tile is used only under the key it was worked out from (``_tile_keys``), and never decides what is listed: every
# request reads the manifest's Listed snapshots first, so a hidden or withdrawn Deck is gone from the next answer. The
# public records' generation moves with every write to them, and a tile's records are all read at the generation in its key,
# so a write that lands meanwhile can't leave a tile of the old records under the new generation.
KEPT_TILES = 2000
_tiles: OrderedDict = OrderedDict()
_tiles_lock = threading.Lock()


def _tile_keys(chunk, generation, on) -> dict:
    """The key of each snapshot's tile, by token: its published content, the public records' generation, its Target Format's
    rules, the deciding code, the rule-date window of ``on``, and the settings that choose art and price sources."""
    settings = excluded_prefixes(), sidecars_enabled(), price_reads_enabled()
    keys = {}
    for token, active in chunk:
        rules = evaluator.format_rules(active.snapshot.target_format)
        keys[token] = (token, active.version, active.digest, generation, rules.sha256, CODE_SHA256,
                       evaluator.next_rule_date(rules, on), settings)
    return keys


def _kept_tiles(keys) -> dict:
    with _tiles_lock:
        found = {token: _tiles[key] for token, key in keys.items() if key in _tiles}
        for token in found:
            _tiles.move_to_end(keys[token])
    return found


def _keep_tiles(keys, tiles):
    with _tiles_lock:
        for token, tile in tiles.items():
            _tiles[keys[token]] = tile
        while len(_tiles) > KEPT_TILES:
            _tiles.popitem(last=False)


def summary(token, active, states) -> PublicDeckSummary:
    """The snapshot's summary without its featured card."""
    public = active.snapshot
    checks = public.checks
    return PublicDeckSummary(url=f'/published/{token}', title=public.title, total=public.total, published_at=public.published_at,
        checks=PublicCheckSummary(size_status=checks.size_status, shortage=checks.shortage, excess=checks.excess,
             over_limit_groups=sum(item.status=='over_limit' for item in checks.identities),
             unresolved_groups=sum(item.status=='unresolved' for item in checks.identities)),
        image_url=None, featured_name=None, target_format=public.target_format, target_format_status='legal',
        cost=cost(active, states))


def _work_out(chunk, facts, states, reviewed, on) -> dict:
    tiles = {}
    for token, active in chunk:
        tiles[token] = None
        if target_status(token, active, facts, on) == 'legal':
            # A choice in Printing mode reads as no choice (``public_images``).
            chosen = {row.edition_ref: reviewed[row.edition_ref] for row in active.rows
                      if (reviewed.get(row.edition_ref) or {}).get('mode', 'printing') != 'printing'}
            tiles[token] = Tile(summary(token, active, states), ranked(active, facts), chosen)
    return tiles


def confirm(chunk, deadline, on) -> tuple[dict[str, PublicDeckSummary], bool]:
    """The summaries of the snapshots in ``chunk`` (``(token, ActiveSnapshot)`` pairs) that are legal in their Target Format
    on ``on``, and whether the store could be read in time. Kept tiles are used when the store answers with the generation
    they were read at; quotes, format facts and art choices of the others are read once for them all, at that generation."""
    keys, tiles, rest = {}, {}, chunk
    states = facts = generation = None
    editions, printings = [], []
    readable = True
    try:
        store = public_record_store()
        generation = store.read_records((), deadline=deadline).generation
        keys = _tile_keys(chunk, generation, on)
        tiles = _kept_tiles(keys)
        rest = [item for item in chunk if item[0] not in tiles]
        editions = sorted({row.edition_ref for _, active in rest for row in active.rows if row.edition_ref is not None})
        printings = sorted({row.printing_ref for _, active in rest for row in active.rows if row.printing_ref is not None})
        if rest:
            states = marketplace_states(store, editions, deadline, generation=generation)
            facts = published_format_checks.read_facts(store, printings, deadline, generation=generation)
        if time.monotonic() > deadline:
            raise ProjectionUnavailable()
    except (ProjectionUnavailable, ValueError):
        # Nothing kept stands in for a store that can't answer with its current generation.
        tiles, rest = {}, chunk
        states = facts = None
        readable = False
    if rest:
        reviewed, complete = {}, readable
        try:
            reviewed = selections(editions, deadline=deadline, generation=generation)
        except (ProjectionUnavailable, KeyError, TypeError, ValueError):
            complete = False
        worked = _work_out(rest, facts, states, reviewed, on)
        if complete:
            _keep_tiles(keys, worked)
        tiles.update(worked)
    found = {}
    for token, active in chunk:
        tile = tiles[token]
        if tile is not None:
            image_url, name, _ = featured((active.rows[index] for index in tile.order), tile.reviewed)
            found[token] = tile.summary.model_copy(update={'image_url': image_url, 'featured_name': name})
    return found, readable


def matches_query(public, query):
    """Title, Card Identity name, or any row's own Card Printing name, so a subtitled card ("Professor's Research
    (Professor Juniper)") stays findable by its subtitle after Card Identity dropped it."""
    return (query in public.title.casefold()
            or any(query in identity.name.casefold() for identity in public.identities)
            or any(edition.printing_name is not None and query in edition.printing_name.casefold()
                   for identity in public.identities for edition in identity.editions))


def _order_key(item):
    return item[1].snapshot.published_at.isoformat(), item[0]


@router.get('/api/public/discovery', response_model=DiscoveryPage)
def discover(response: Response, q: str = '', cursor: str | None = None,
             format_name: str | None = Query(default=None, alias='format')):
    # Synchronous on purpose: the HTTP record-store adapter refuses to run on an event loop.
    response.headers.update(HEADERS)
    query = ' '.join(unicodedata.normalize('NFC',q).split()).casefold()
    if len(query)>120:
        raise HTTPException(422, {'code':'INVALID_SEARCH'}, headers=HEADERS)
    if format_name is not None and format_name not in evaluator.FORMATS:
        raise HTTPException(422, {'code': 'UNKNOWN_FORMAT'}, headers=HEADERS)
    objects, revision = listed_snapshots(parse=public_deck.parse_record)
    key = cursor_decode(cursor, query, format_name, revision) if cursor else None
    matches = [(token, active) for token, active in objects
               if (format_name is None or active.snapshot.target_format == format_name)
               and (not query or matches_query(active.snapshot, query))]
    ordered = sorted(matches, key=_order_key, reverse=True)
    if key:
        ordered = [item for item in ordered if _order_key(item) < key]
    deadline, on = time.monotonic() + DISCOVER_SECONDS, today()
    page = []
    stopped = False     # the walk stopped on the deadline or an unreadable store with candidates left
    unreadable = False  # some chunk couldn't be confirmed
    for start in range(0, len(ordered), CHUNK):
        if len(page) > PAGE:
            break
        if time.monotonic() > deadline:
            stopped = True
            break
        chunk = ordered[start:start + CHUNK]
        confirmed, readable = confirm(chunk, deadline, on)
        page.extend((item, confirmed[item[0]]) for item in chunk if item[0] in confirmed)
        if not readable:
            unreadable = True
            if start + CHUNK < len(ordered):
                stopped = True
                break
    if not page and (stopped or unreadable):
        # Nothing could be confirmed: that is an outage, not an empty Discover.
        raise HTTPException(503, {'code': 'PUBLIC_CATALOG_UNAVAILABLE'}, headers=HEADERS)
    shown = page[:PAGE]
    more = len(page) > PAGE or stopped  # a stopped walk keeps the older Listed decks reachable
    return DiscoveryPage(decks=[found for _, found in shown], revision=revision,
        next_cursor=cursor_encode(query, format_name, revision, list(_order_key(shown[-1][0]))) if more else None)


def _public_origin() -> str:
    return os.environ.get('PUBLIC_ORIGIN','http://localhost:5173').rstrip('/')


@router.get('/api/public/robots.txt', response_class=Response)
def robots():
    # The site's robots.txt, served at /robots.txt by the edge (deploy/docker/nginx.conf). It reads no store and never
    # varies by deck. Nothing is disallowed: the Published Deck page's render fetches /api/public/*, and an Unlisted
    # page must stay crawlable so a crawler can see its noindex.
    body = f'User-agent: *\nAllow: /\n\nSitemap: {_public_origin()}/sitemap.xml\n'
    return Response(body, media_type='text/plain; charset=utf-8', headers=HEADERS)


@router.get('/api/public/sitemap.xml', response_class=Response)
def sitemap():
    objects, _ = listed_snapshots(parse=public_deck.parse_record)
    origin = _public_origin()
    urls = ''.join(f'<url><loc>{escape(origin + "/published/" + token)}</loc><lastmod>{active.snapshot.published_at.date().isoformat()}</lastmod></url>'
                   for token, active in sorted(objects, key=lambda item: item[0]))
    xml = '<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">' + urls + '</urlset>'
    return Response(xml, media_type='application/xml', headers=HEADERS)
