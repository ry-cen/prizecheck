"""What `load_test.py routes` sends: every read a collector's screens make and every write that can be put back.

A flow is a list of steps one collector takes in order. Each named step is measured as a route of its own; a step without a
name only prepares or tidies up. A step's `call` turns the collector's turn (routes.Turn) into a path, or (path, body), or
for SQL a statement. `to` keeps the JSON answer on the turn for later steps. A write flow leaves the data as it found it, so
every round and both sides measure the same thing.
"""
from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass
from uuid import uuid4

MODEL = 'dinov2s-int8-c179f8f7-p1'
UNKNOWN = '00000000-0000-4000-8000-000000000000'
TERMS = ['pikachu', 'char', 'ex', 'boss', 'energy', 'mew', 'ultra ball', 'eevee', 'trainer', 'gard']  # journeys.js
CARDS = ['kaisa', 'jinx', 'kasia', 'boss', 'undaunted', 'lux', 'volibear', 'champion', 'ahri', '12']

@dataclass(frozen=True)
class Step:
    name: str | None  # the route, with any variant that is measured apart; None is not measured
    method: str  # or 'SQL'
    call: Callable
    to: str | None = None
    who: str | None = 'me'  # or 'friend' or 'stranger', or None for a visitor who is not signed in
    status: int = 200
    check: tuple = ()  # --check also sends the path with each of these in place of its query string
    follow: bool = False  # --check follows this list's pages to the end
    goes: str = ''  # how the address of a redirect must start


@dataclass(frozen=True)
class Flow:
    steps: list
    game: str
    reads: bool


def keyed(**body):
    return {**body, 'idempotency_key': str(uuid4())}


def get(name, call, **options):
    return Step(name, 'GET', call if callable(call) else lambda t: call, **options)


def post(name, call, **options):
    return Step(name, 'POST', call, **options)


def put(name, call, **options):
    return Step(name, 'PUT', call, **options)


def patch(name, call, **options):
    return Step(name, 'PATCH', call, **options)


def delete(name, call, **options):
    return Step(name, 'DELETE', call, **options)


def sql(call):
    return Step(None, 'SQL', call)


def read(name, call=None, **options):
    """A read on its own. The name is the path when nothing in it varies."""
    return [get(f'GET {name}', call or name, **options)]


def import_path(api):
    return '/api/pokemon/collection-imports' if api == '/api' else f'{api}/collection-imports'


SORTS = ['?sort=name-desc', '?sort=set-asc', '?sort=set-desc', '?sort=quantity-asc', '?sort=quantity-desc', '?sort=wrong']


# Riftbound's Collection filters. Commits before ecdfa030 ignore them, so --check sends these only when both sides know them.
CARD_FILTERS = [
    '?type=Unit', '?type=Champion%20Unit', '?type=Legend', '?domain=Fury', '?energy_min=3', '?energy_max=2', '?power_min=2', '?power_max=1',
    '?type=Unit&domain=Calm', '?energy_min=2&energy_max=5&power_min=1&power_max=2', '?type=Spell&sort=quantity-desc', '?domain=Mind&sort=set-desc',
    '?type=Unit&name=lux', '?domain=Chaos&set_id=24344', '?set_id=24344&type=Gear&energy_max=4&sort=name-desc',
    lambda t: f'?type=Unit&location_id={t.place["Binder 1"]}', lambda t: f'?domain=Fury&power_min=1&sort=set-asc&location_id={t.place["Binder 2"]}',
    '?type=Wrong', '?domain=Wrong', '?energy_min=5&energy_max=2', '?energy_min=-1', '?energy_max=100', '?power_min=wrong', '?power_max=1.5', '?type=%00', '?domain=%00',
    f'?type={"x" * 81}', '?type=&domain=&energy_min=', '?type=Unit&cursor=wrong',
]


# ---------------------------------------------------------------- reads

def shared_reads(api):
    """Reads both games serve, under the prefix `api`."""
    pokemon = api == '/api'
    imports = import_path(api)
    wants = '/api/pokemon/want-list' if pokemon else f'{api}/want-list'
    first = lambda t: f'?location_id={t.place["Binder 1"]}'
    return [
        read(f'{api}/collection/holdings', lambda t: f'{api}/collection/holdings?sort=name-asc', follow=True,
             check=(*SORTS, first, '?name=char', '?name=lux', '?cursor=wrong', f'?location_id={UNKNOWN}',
                    *(['?category=Trainer', '?category=Pokemon&elemental_type=Fire', '?category=Trainer&trainer_type=item', '?set_id=ls3'] if pokemon else ['?set_id=24344', *CARD_FILTERS]))),
        read(f'{api}/collection/holdings, one Location', lambda t: f'{api}/collection/holdings?sort=name-asc&location_id={t.place["Binder 2"]}', follow=True),
        read(f'{api}/collection/holdings, by name', lambda t: f'{api}/collection/holdings?sort=name-asc&name={t.term}'),
        read(f'{api}/collection/editions/{{id}}', lambda t: f'{api}/collection/editions/{t.edition}'),
        read(f'{api}/collection/revision'),
        read(f'{api}/location-tree'),
        read(f'{api}/moves/undo'),
        read(f'{api}/settings/preferences'),
        read(f'{api}/settings'),
        read(f'{api}/decks', follow=True, check=('?cursor=wrong',)),
        read(f'{api}/decks/{{id}}', lambda t: f'{api}/decks/{t.deck}'),
        read(f'{api}/decks/{{id}}/format-checks', lambda t: f'{api}/decks/{t.deck}/format-checks',
             check=('?as_of=2026-12-01', '?as_of=wrong', *(['?format=expanded', '?format=glc', '?format=wrong'] if pokemon else []))),
        read(f'{api}/decks/{{id}}/pick-list', lambda t: f'{api}/decks/{t.deck}/pick-list'),
        read(wants),
        read(f'{wants}, one Deck', lambda t: f'{wants}?deck={t.deck}'),
        [get(f'GET {imports}/current', f'{imports}/current', to='draft'),
         get(f'GET {imports}/{{id}}/rows', lambda t: f'{imports}/{t.draft["id"]}/rows?filter=needs', follow=True,
             check=('?filter=finish', '?filter=name', '?filter=all', '?filter=skipped', '?cursor=wrong')),
         get(f'GET {imports}/{{id}}/skipped.csv', lambda t: f'{imports}/{t.draft["id"]}/skipped.csv'),
         *([get(f'GET {imports}/{{id}}/left-out.csv', lambda t: f'{imports}/{t.draft["id"]}/left-out.csv')] if pokemon else [])],
    ]


POKEMON_READS = [
    read('/auth/session'),
    read('/auth/methods', who=None),
    read('/auth/sign-ins'),
    read('/auth/riftbound', who=None, status=204),
    read('/api/pokemon/admin/catalog-runs', status=403),
    *shared_reads('/api'),
    read('/api/collection/borrowed', lambda t: '/api/collection/borrowed?sort=name-asc', check=(*SORTS, '?name=char', '?category=Trainer')),
    read('/api/collection/sets', check=(lambda t: f'?location_id={t.place["Binder 1"]}',)),
    read('/api/pokemon/catalog/edition-replacements'),
    read('/api/loans/lent-out'),
    read('/api/loans/borrowed'),
    read('/api/pokemon/catalog/editions', follow=True,
         check=('?kind=pokemon', '?kind=supporter', '?kind=energy', '?format=standard', '?format=expanded', '?format=glc', '?set_id=me02', '?set_id=wrong',
                '?q=charzard', '?q=ls3%2012', '?q=zzzzzz', '?q=pikachu&kind=pokemon&format=standard', '?cursor=wrong', '?kind=wrong', '?owned=true&q=mew',
                lambda t: f'?reprints_of={t.printing}', lambda t: f'?deck_id={t.deck}')),
    read('/api/pokemon/catalog/editions, by name', lambda t: f'/api/pokemon/catalog/editions?q={t.term}'),
    read('/api/pokemon/catalog/editions, close spelling', lambda t: '/api/pokemon/catalog/editions?q=charzard'),
    read('/api/pokemon/catalog/editions, one set', lambda t: f'/api/pokemon/catalog/editions?set_id=ls{100 + t.i % 80}'),
    read('/api/pokemon/catalog/editions, filtered', lambda t: '/api/pokemon/catalog/editions?kind=pokemon&format=standard'),
    read('/api/pokemon/catalog/editions, owned', lambda t: '/api/pokemon/catalog/editions?owned=true', follow=True),
    read('/api/pokemon/catalog/editions, one Printing', lambda t: f'/api/pokemon/catalog/editions?printing_id={t.printing}'),
    read('/api/pokemon/catalog/sets'),
    read('/api/pokemon/catalog/printings/{id}', lambda t: f'/api/pokemon/catalog/printings/{t.printing}'),
    read('/api/pokemon/catalog/status'),
    read('/api/pokemon/catalog/search', lambda t: f'/api/pokemon/catalog/search?name={t.term}', follow=True, check=('?set_id=ls3', '?set_id=ls3&number=12', '?cursor=wrong')),
    [post('POST /api/pokemon/prices/editions', lambda t: ('/api/pokemon/prices/editions', {'edition_ids': t.editions[:50]}))],
    read('/api/pokemon/missing-card-reports'),
    read('/api/pokemon/catalog/metadata-reports'),
    read('/api/social/card-matches', lambda t: f'/api/social/card-matches?printing_id={t.friend.printing}'),
    read('/api/social/trade-card-matches', lambda t: f'/api/social/trade-card-matches?printing_id={t.friend.listed[0][1]}'),
    read('/api/decks/{id}/cost', lambda t: f'/api/decks/{t.deck}/cost', check=('?cheaper=true',)),
    read('/api/decks/{id}/publication', lambda t: f'/api/decks/{t.deck}/publication'),
    read('/api/publications'),
    [get('GET /api/decks/{id}/exports/live', lambda t: f'/api/decks/{t.deck}/exports/live', to='live'),
     get('GET /api/decks/{id}/exports/live.txt', lambda t: f'/api/decks/{t.deck}/exports/live.txt?owner_revision={t.live["owner_revision"]}'),
     get('GET /api/decks/{id}/exports/tcgplayer', lambda t: f'/api/decks/{t.deck}/exports/tcgplayer', to='buy', check=('?scope=deck_list', '?scope=wrong')),
     get('GET /api/decks/{id}/exports/tcgplayer.txt', lambda t: f'/api/decks/{t.deck}/exports/tcgplayer.txt?owner_revision={t.buy["owner_revision"]}')],
    read('/api/pokemon/want-list/cost', check=('?cheaper=true', lambda t: f'?deck={t.deck}')),
    [get('GET /api/pokemon/want-list/exports/tcgplayer', '/api/pokemon/want-list/exports/tcgplayer', to='buy', check=(lambda t: f'?deck={t.deck}',)),
     get('GET /api/pokemon/want-list/exports/tcgplayer.txt', lambda t: '/api/pokemon/want-list/exports/tcgplayer.txt?owner_revision='
         f'{t.buy["owner_revision"]}&settings_revision={t.buy["settings_revision"]}&deck_lists={t.buy["deck_lists_digest"]}')],
    read('/api/social/want-list-matches', check=(lambda t: f'?deck={t.deck}',)),
    read('/api/loans/pending', lambda t: f'/api/loans/pending?deck={t.deck}'),
    read('/api/loans/waiting'),
    read('/api/trade-wants'),
    [post('POST /api/decks/import/review', lambda t: ('/api/decks/import/review', {'source': {'text': '\n'.join(f'{1 + i % 4} {name}' for i, name in enumerate(t.names[:20]))}}))],
    *[read(f'/api/loans, {group}', lambda t, group=group: f'/api/loans?group={group}', follow=True) for group in ('needs_you', 'open', 'out_now', 'pending', 'done')],
    [get('GET /api/loans/resolve/{id}', lambda t: f'/api/loans/resolve/{t.loan}', to='found'),
     get('GET /api/loans/{id}', lambda t: f'/api/loans/{t.found["thread_id"]}', to='detail'),
     get('GET /api/loans/{id}/side', lambda t: f'/api/loans/{t.found["thread_id"]}/side'),
     get('GET /api/loans/{id}/timeline', lambda t: f'/api/loans/{t.found["thread_id"]}/timeline', follow=True)],
    *[read(f'/api/trades, {group}', lambda t, group=group: f'/api/trades?group={group}', follow=True) for group in ('needs_you', 'open', 'done')],
    [get('GET /api/trades/resolve/{id}', lambda t: f'/api/trades/resolve/{t.trade}', to='found'),
     get('GET /api/trades/{id}', lambda t: f'/api/trades/{t.found["thread_id"]}'),
     get('GET /api/trades/{id}/side', lambda t: f'/api/trades/{t.found["thread_id"]}/side'),
     get('GET /api/trades/{id}/timeline', lambda t: f'/api/trades/{t.found["thread_id"]}/timeline', follow=True)],
    read('/api/trades/list'),
    [post('POST /api/pokemon/trades/value', lambda t: ('/api/pokemon/trades/value', {'lines': [
        {'side': ('you_give', 'you_get')[i % 2], 'edition_id': edition, 'quantity': '1'} for i, edition in enumerate(t.editions[:8])]}))],
    read('/api/social/trade-matches'),
    read('/api/social/trade-matches/{id}', lambda t: f'/api/social/trade-matches/{t.friend.id}'),
    read('/api/social/trade-matches/near'),
    read('/api/social/trade-matches/needs', lambda t: '/api/social/trade-matches/needs?' + '&'.join(f'edition_id={row[0]}' for row in t.friend.listed[:5])),
    *[read(f'/api/social/trade-card-search, {scope}', lambda t, scope=scope: f'/api/social/trade-card-search?printing_id={t.friend.listed[0][1]}&scope={scope}')
      for scope in ('name', 'set', 'printing')],
    read('/api/social/traders/{id}', lambda t: f'/api/social/traders/{t.friend.trader}', check=(lambda t: f'!/api/social/traders/{t.stranger.trader}',)),
    read('/api/social/traders/{id}/trade-list', lambda t: f'/api/social/traders/{t.friend.trader}/trade-list', follow=True, check=('?q=char',)),
    read('/api/social/traders/{id}/matches', lambda t: f'/api/social/traders/{t.friend.trader}/matches', check=(lambda t: f'!/api/social/traders/{t.stranger.trader}/matches',)),
    read('/api/social/trade-lists/{handle}', lambda t: f'/api/social/trade-lists/{t.friend.handle}', follow=True, check=('?q=char',)),
    read('/api/social/collections/{handle}', lambda t: f'/api/social/collections/{t.friend.handle}', follow=True,
         check=('?show=all', '?show=all&q=char', '?printings=reprint_group')),
    read('/api/social/friends'),
    read('/api/social/inbox'),
    read('/api/threads/pulse'),
    read('/api/profile'),
    read('/api/social/discovery'),
    read('/api/social/trade-settings'),
    read('/api/social/blocks'),
    read('/api/social/invites/{token}', lambda t: f'/api/social/invites/{t.friend.invite}'),
    [get('GET /api/scanner/manifest', f'/api/scanner/manifest?model={MODEL}', to='manifest'),
     get('GET /api/scanner/cards/{key}', lambda t: t.manifest['cards']['url'])],
    [post('POST /api/scanner/printings', lambda t: ('/api/scanner/printings', {'printing_ids': t.printings[:10], 'with_standing': True}))],
    [post('POST /api/sorting/standing', lambda t: ('/api/sorting/standing', {'location_id': t.place['Binder 2']}))],
    read('/api/art/{id}/small, kept by nginx', lambda t: f'/api/art/{t.held[t.i % 30][1]}/small?v={t.held[t.i % 30][2]}'),
    read('/api/art/{id}/small, from the API', lambda t: f'/api/art/{t.held[t.i % 30][1]}/small'),
    read('/api/art/{id}/large', lambda t: f'/api/art/{t.held[t.i % 30][1]}/large'),
    # Signed out. Every request comes from another address.
    read('/api/public/decks/{token}', lambda t: f'/api/public/decks/{t.publication}', who=None),
    *[read(f'/api/public/decks/{{token}}/versions/{{v}}/{part}', lambda t, part=part: f'/api/public/decks/{t.publication}/versions/{t.version}/{part}', who=None)
      for part in ('cost', 'format-checks', 'exports/live', 'exports/live.txt', 'exports/tcgplayer', 'exports/tcgplayer.txt')],
    read('/api/public/discovery', who=None, follow=True, check=('?q=deck', '?format=standard', '?format=wrong', '?cursor=wrong')),
    read('/api/public/invites/{token}', lambda t: f'/api/public/invites/{t.invite}', who=None),
    read('/api/public/art/{ref}/small', lambda t: f'/api/public/art/{t.lines[t.i % 15][2]}/small', who=None),
    read('/api/public/edition-art/{ref}/small, none linked', lambda t: f'/api/public/edition-art/{t.held[0][4]}/small', who=None, status=404),
    read('/robots.txt', who=None),
    read('/sitemap.xml', who=None),
]

RIFTBOUND = '/api/riftbound'
RIFTBOUND_READS = [
    *shared_reads(RIFTBOUND),
    read(f'{RIFTBOUND}/catalog/sets'),
    read(f'{RIFTBOUND}/catalog/facets'),
    read(f'{RIFTBOUND}/catalog/editions', check=(
        '?page=2', '?page=100', '?set=24344', '?type=Unit', '?domain=Fury', '?energy_min=2&energy_max=5', '?power_min=1&power_max=2', '?owned=true&q=lux',
        '?legal_in=standard&type=Spell', '?q=zzzzzz', '?q=12', '?page=0', '?legal_in=wrong')),
    read(f'{RIFTBOUND}/catalog/editions, by name', lambda t: f'{RIFTBOUND}/catalog/editions?page=1&q={t.term}'),
    read(f'{RIFTBOUND}/catalog/editions, legal', lambda t: f'{RIFTBOUND}/catalog/editions?page=1&legal_in=standard'),
    read(f'{RIFTBOUND}/catalog/editions, owned', lambda t: f'{RIFTBOUND}/catalog/editions?page=1&owned=true'),
    read(f'{RIFTBOUND}/catalog/editions/{{id}}', lambda t: f'{RIFTBOUND}/catalog/editions/{t.edition}'),
    read(f'{RIFTBOUND}/art/{{id}}/small', lambda t: f'{RIFTBOUND}/art/{t.printing}/small', status=302),
    read(f'{RIFTBOUND}/art/{{id}}/large', lambda t: f'{RIFTBOUND}/art/{t.printing}/large', status=302),
    read(f'{RIFTBOUND}/decks/{{id}}/text-export', lambda t: f'{RIFTBOUND}/decks/{t.deck}/text-export'),
    read(f'{RIFTBOUND}/decks/{{id}}/cost', lambda t: f'{RIFTBOUND}/decks/{t.deck}/cost'),
    [get(f'GET {RIFTBOUND}/decks/{{id}}/exports/tcgplayer', lambda t: f'{RIFTBOUND}/decks/{t.deck}/exports/tcgplayer', to='buy', check=('?scope=deck_list', '?scope=wrong')),
     get(f'GET {RIFTBOUND}/decks/{{id}}/exports/tcgplayer.txt', lambda t: f'{RIFTBOUND}/decks/{t.deck}/exports/tcgplayer.txt?owner_revision={t.buy["owner_revision"]}',
         check=(lambda t: f'?scope=deck_list&list=foil&owner_revision={t.buy["owner_revision"]}',))],
    read(f'{RIFTBOUND}/want-list/cost', check=(lambda t: f'?deck={t.deck}',)),
    [get(f'GET {RIFTBOUND}/want-list/exports/tcgplayer', f'{RIFTBOUND}/want-list/exports/tcgplayer', to='buy', check=(lambda t: f'?deck={t.deck}',)),
     get(f'GET {RIFTBOUND}/want-list/exports/tcgplayer.txt', lambda t: f'{RIFTBOUND}/want-list/exports/tcgplayer.txt?owner_revision='
         f'{t.buy["owner_revision"]}&settings_revision={t.buy["settings_revision"]}&deck_lists={t.buy["deck_lists_digest"]}')],
    [post(f'POST {RIFTBOUND}/prices/editions', lambda t: (f'{RIFTBOUND}/prices/editions', {'edition_ids': t.editions[:50]}))],
    [post(f'POST {RIFTBOUND}/decks/import/review', lambda t: (f'{RIFTBOUND}/decks/import/review', {
        'text': '\n'.join(f'{1 + i % 3} {name}' for i, name in enumerate(t.names[:20]))}))],
]

# Requests that must be refused the same way on both sides, sent by --check: (method, path, body, collector, Origin sent).
REFUSED = [
    ('GET', '/api/collection/holdings', None, None, True),
    ('GET', '/api/riftbound/collection/holdings', None, None, True),
    ('GET', '/auth/session', None, None, True),
    ('GET', '/api/nothing', None, 1, True),
    ('GET', '/api/riftbound', None, 1, True),
    ('GET', '/api/riftbound/nothing', None, 1, True),
    ('POST', '/api/public/discovery', {}, 1, True),
    ('POST', '/api/decks', {'name': 'x'}, 1, False),
    ('POST', '/api/decks', {'name': 'x'}, 1, True),
    ('POST', '/api/riftbound/decks', {'name': 'x'}, 1, True),
    ('POST', '/api/pokemon/prices/editions', {'edition_ids': []}, 1, True),
    ('POST', '/api/pokemon/prices/editions', {'edition_ids': [UNKNOWN]}, 1, True),
    *[('GET', path, None, 1, True) for path in (
        f'/api/decks/{UNKNOWN}', f'/api/decks/{UNKNOWN}/cost', '/api/decks/wrong', f'/api/decks/{UNKNOWN}/format-checks', f'/api/loans/{UNKNOWN}', f'/api/trades/{UNKNOWN}',
        f'/api/pokemon/catalog/printings/{UNKNOWN}', f'/api/art/{UNKNOWN}/small', '/api/art/wrong/small', '/api/loans?group=wrong', '/api/social/invites/wrong',
        f'/api/social/traders/{UNKNOWN}', '/api/social/collections/nobody', '/api/pokemon/collection-imports/' + UNKNOWN + '/rows', '/api/scanner/cards/wrong',
        f'{RIFTBOUND}/decks/{UNKNOWN}', f'{RIFTBOUND}/decks/{UNKNOWN}/cost', f'{RIFTBOUND}/catalog/editions/{UNKNOWN}', f'{RIFTBOUND}/catalog/editions/wrong', f'{RIFTBOUND}/art/{UNKNOWN}/small')],
    *[('GET', f'/api/public/{path}', None, None, True) for path in ('decks/wrong', 'decks/' + 'a' * 43, 'invites/wrong', 'art/wrong/small', 'nothing')],
]


# ---------------------------------------------------------------- writes

def holding_items(t, count, at=0):
    """Copies in Binder 2 to move or lend, at the version they have now (step 'held' reads it)."""
    version = {row['edition_id']: row['version'] for row in t.held_now['holdings'] if row['location_id'] == t.place['Binder 2']}
    return [{'edition_id': row[0], 'source_id': t.place['Binder 2'], 'quantity': '1', 'expected_version': version[row[0]]} for row in t.held[at:at + count] if row[0] in version]


def open_import(api, name=None):
    """Upload a small CSV file; its last row and its close names stay to be looked at."""
    def call(t):
        rows = [f'{1 + i % 3},"{name}",{row[5]},{row[6]},{("Normal", "Foil")[i % 9 == 0]}' for i, (name, row) in enumerate(zip(t.names * 3, t.held * 3))]
        return f'{import_path(api)}?location_id={t.place["Binder 6"]}', '\n'.join(['Quantity,Name,Set,Card Number,Printing', *rows, '1,No Such Card,Nowhere,1,Normal', '']).encode()
    return post(name, call, to='draft', status=201)


def shared_writes(api):
    """Writes both games serve."""
    pokemon = api == '/api'
    imports = import_path(api)
    held = lambda who='me': get(None, lambda t: f'{api}/collection/editions/{t.held[0][0]}', to='held_now')
    undo = lambda name=None: post(name, lambda t: (f'{api}/moves/undo/{t.done["undo_id"]}', keyed()))
    add = lambda name=None: post(name, lambda t: (f'{api}/holdings/batch', keyed(location_id=t.place['Binder 3'], items=[
        {'edition_id': row[0], 'quantity': '1'} for row in t.held[3:6]])), to='done')
    stage = lambda name=None: [post(name and f'POST {api}/moves/manifests', lambda t: (f'{api}/moves/manifests', {}), to='manifest', status=201),
                               put(name and f'PUT {api}/moves/manifests/{{id}}/items', lambda t: (f'{api}/moves/manifests/{t.manifest["id"]}/items', {'items': holding_items(t, 1)}))]
    tree = f'{api}/location-tree'
    start = lambda name=None: open_import(api, name)
    flows = [
        [add(f'POST {api}/holdings/batch'), get(f'GET {api}/moves/undo, after an add', f'{api}/moves/undo'), undo(f'POST {api}/moves/undo/{{id}}')],
        [held(), *stage(True),
         post(f'POST {api}/moves/manifests/{{id}}/commit', lambda t: (f'{api}/moves/manifests/{t.manifest["id"]}/commit', keyed(destination_id=t.place['Binder 4'])), to='done'), undo()],
        [held(), *stage(), post(f'POST {api}/moves/manifests/{{id}}/remove', lambda t: (f'{api}/moves/manifests/{t.manifest["id"]}/remove', keyed()), to='done'), undo()],
        [add(), delete(f'DELETE {api}/moves/undo/{{id}}', lambda t: f'{api}/moves/undo/{t.done["undo_id"]}', status=204),
         sql(lambda t: ('UPDATE holding SET quantity=quantity-1 WHERE location_id=%s AND edition_id=ANY(%s::uuid[]) AND quantity>1', [t.place['Binder 3'], [r[0] for r in t.held[3:6]]])),
         sql(lambda t: ('DELETE FROM holding WHERE location_id=%s AND edition_id=ANY(%s::uuid[]) AND quantity=1 AND version>1', [t.place['Binder 3'], [r[0] for r in t.held[3:6]]]))],
        [post(f'POST {tree}', lambda t: (tree, keyed(name='Bench')), to='made', status=201),
         patch(f'PATCH {tree}/{{id}}', lambda t: (f'{tree}/{t.made["location"]["id"]}', keyed(name='Bench 2', version=1)), to='made'),
         *([put(f'PUT {tree}/{{id}}/hidden', lambda t: (f'{tree}/{t.made["location"]["id"]}/hidden', keyed(hidden=True, version=t.made['location']['version'])), to='made'),
            put(f'PUT {tree}/{{id}}/for-trade', lambda t: (f'{tree}/{t.made["location"]["id"]}/for-trade', keyed(for_trade=True, version=t.made['location']['version'])), to='made')] if pokemon else []),
         delete(f'DELETE {tree}/{{id}}', lambda t: (f'{tree}/{t.made["location"]["id"]}', keyed(name='Bench 2', version=t.made['location']['version'])))],
        [get(None, f'{api}/settings/preferences', to='was'),
         put(f'PUT {api}/settings/preferences', lambda t: (f'{api}/settings/preferences', keyed(revision=t.was['revision'], changes={'card_size': 'medium'})), to='was'),
         put(None, lambda t: (f'{api}/settings/preferences', keyed(revision=t.was['revision'], changes={'card_size': 'small'})))],
        [get(None, f'{api}/settings', to='was'),
         put(f'PUT {api}/settings/want-list-counting', lambda t: (f'{api}/settings/want-list-counting', keyed(revision=t.was['revision'], want_list_counting='one_at_a_time')), to='was'),
         put(None, lambda t: (f'{api}/settings/want-list-counting', keyed(revision=t.was['revision'], want_list_counting='all_at_once')))],
        [post(f'POST {api}/decks', lambda t: (f'{api}/decks', keyed(name='Bench')), to='made', status=201),
         patch(f'PATCH {api}/decks/{{id}}', lambda t: (f'{api}/decks/{t.made["location"]["id"]}', keyed(name='Bench 2', version=1)), to='made'),
         post(f'POST {api}/decks/{{id}}/deck-list/changes', lambda t: (f'{api}/decks/{t.made["location"]["id"]}/deck-list/changes', keyed(
             revision=1, changes=[{'edition_id': edition, 'quantity': quantity} for edition, quantity, _ in t.lines])), to='list'),
         put(f'PUT {api}/decks/{{id}}/cover', lambda t: (f'{api}/decks/{t.made["location"]["id"]}/cover', keyed(edition_id=t.lines[1][0], expected_edition_id=None))),
         *([put('PUT /api/decks/{id}/deck-list/target-format', lambda t: (f'/api/decks/{t.made["location"]["id"]}/deck-list/target-format', keyed(
             target_format='expanded', revision=t.list['deck_list']['revision']))),
            *publish(lambda t: t.made['location']['id'])] if pokemon else []),
         delete(f'DELETE {api}/decks/{{id}}', lambda t: (f'{api}/decks/{t.made["location"]["id"]}', keyed(name='Bench 2', version=t.made['location']['version'])))],
        [post(f'POST {api}/decks/import', lambda t: (f'{api}/decks/import', keyed(name='Bench', lines=[{'edition_id': edition, 'quantity': quantity} for edition, quantity, _ in t.lines],
                                                                                 **({'target_format': 'standard'} if pokemon else {}))), to='made', status=201),
         get(None, lambda t: f'{api}/decks/{t.made["location"]["id"]}/pick-list', to='picks'),
         post(f'POST {api}/decks/{{id}}/pick-list/confirm', lambda t: (f'{api}/decks/{t.made["location"]["id"]}/pick-list/confirm', keyed(
             deck_list_revision=t.picks['deck_list_revision'], items=[
                 {'edition_id': row['edition_id'], 'source_id': row['sources'][0]['location_id'], 'quantity': '1', 'expected_version': row['sources'][0]['version']}
                 for row in t.picks['rows'] if row['sources']])), to='done'),
         undo(),
         *([post(None, lambda t: (f'/api/decks/{t.made["location"]["id"]}/publication', keyed(title='Bench')), to='published'),
            patch('PATCH /api/publications/{token}/visibility', lambda t: (f'/api/publications/{t.published["token"]}/visibility', keyed(visibility='listed'))),
            delete('DELETE /api/publications/{token}', lambda t: (f'/api/publications/{t.published["token"]}', keyed())), *unpublished] if pokemon else []),
         delete(None, lambda t: (f'{api}/decks/{t.made["location"]["id"]}', keyed(name='Bench', version=t.made['location']['version'])))],
        [start(f'POST {imports}'),
         post(f'POST {imports}/{{id}}/changes', lambda t: (f'{imports}/{t.draft["id"]}/changes', {'draft_revision': t.draft['draft_revision'], 'changes': [{'filter': 'needs', 'skip': True}]}), to='changed'),
         post(None, lambda t: (tree, keyed(name='Bench import')), to='made', status=201),
         sql(lambda t: ('UPDATE collection_import SET location_id=%s WHERE id=%s', [t.made['location']['id'], t.draft['id']])),
         post(f'POST {imports}/{{id}}/save', lambda t: (f'{imports}/{t.draft["id"]}/save', keyed(draft_revision=t.changed['summary']['draft_revision']))),
         sql(lambda t: ('DELETE FROM collection_import WHERE id=%s', [t.draft['id']])),
         sql(lambda t: ('DELETE FROM holding WHERE location_id=%s', [t.made['location']['id']])),
         sql(lambda t: ('DELETE FROM location WHERE id=%s', [t.made['location']['id']])),
         start()],
    ]
    return flows


# A revoked publication keeps its row.
unpublished = [sql(lambda t, table=table: (f'DELETE FROM {table} WHERE token=%s', [t.published['token']])) for table in ('publication_command', 'deck_publication')]


def publish(deck):
    path = lambda t: f'/api/decks/{deck(t)}/publication'
    return [post('POST /api/decks/{id}/publication', lambda t: (path(t), keyed(title='Bench')), to='published'),
            put('PUT /api/decks/{id}/publication', lambda t: (path(t), keyed(title='Bench 2'))),
            patch('PATCH /api/decks/{id}/publication/visibility', lambda t: (f'{path(t)}/visibility', keyed(visibility='listed'))),
            delete('DELETE /api/decks/{id}/publication', lambda t: (path(t), keyed())), *unpublished]


def loan(action, name=None, who='me', **body):
    """One step on the turn's Loan, at the revision its last answer gave."""
    def call(t):
        extra = {key: value(t) if callable(value) else value for key, value in body.items()}
        return f'/api/loans/{t.loan_now["thread_id"]}/{action}', keyed(loan_id=t.loan_now['loan_id'], revision=t.loan_now['revision'], **extra)
    variant = name if isinstance(name, str) else ''
    return post(name and f'POST /api/loans/{{id}}/{action}{variant}', call, to='loan_now', who=who)


def trade(action, name=None, who='me', **body):
    def call(t):
        extra = {key: value(t) if callable(value) else value for key, value in body.items()}
        return f'/api/trades/{t.trade_now["thread_id"]}/{action}', keyed(offer_id=t.trade_now['offer_id'], revision=t.trade_now['revision'], **extra)
    return post(name and f'POST /api/trades/{{id}}/{action}', call, to='trade_now', who=who)


def borrow(name=None, at=0, **extra):
    """`me` asks a Friend for a card in the Friend's Binder 2."""
    return post(name, lambda t: ('/api/loans', keyed(lender_id=t.friend.id, lines=[{'edition_id': t.friend.held[at][0], 'quantity': '1'}], **extra)), to='loan_now', status=201)


def propose(name=None, at=0, to='friend'):
    return post(name, lambda t: ('/api/trades', keyed(recipient_trader_id=getattr(t, to).trader, you_give=[{'edition_id': t.listed[at][0], 'quantity': '1'}],
                                                      you_get=[{'edition_id': getattr(t, to).listed[at][0], 'quantity': '1'}])), to='trade_now', status=201)


def forget(kind):
    """Remove a Loan or Trade made by a flow, with its thread, so the lists stay as long as they were."""
    thread = lambda t: getattr(t, f'{kind}_now')['thread_id']
    steps = [sql(lambda t: ('DELETE FROM borrowed_holding WHERE loan_id IN (SELECT id FROM loan WHERE thread_id=%s)', [thread(t)]))] if kind == 'loan' else []
    return steps + [sql(lambda t, table=table, key=key: (f'DELETE FROM {table} WHERE {key}=%s', [thread(t)])) for table, key in (
        (kind, 'thread_id'), ('thread_event', 'thread_id'), ('thread_message', 'thread_id'), ('thread_member', 'thread_id'), ('thread_round_source', 'thread_id'), ('thread', 'id'))]


def take_one(where):
    """Take back one copy that a flow added: SQL, because the app's own way would be another measured write."""
    def call(t):
        location, edition = where(t)
        return ('WITH gone AS (DELETE FROM holding WHERE location_id=%s AND edition_id=%s AND quantity=1 RETURNING 1) '
                'UPDATE holding SET quantity=quantity-1 WHERE location_id=%s AND edition_id=%s AND quantity>1', [location, edition] * 2)
    return sql(call)


updates = lambda t: [row['id'] for row in t.inbox['updates'] + t.inbox['trade_updates']] or [UNKNOWN]
old_handle = sql(lambda t: ('WITH a AS (DELETE FROM released_handle WHERE handle_key=ANY(%s)) UPDATE collector_profile SET handle_changed_at=NULL WHERE user_id=%s',
                            [[f'bench_{t.n}', t.handle.lower()], t.id]))
accept_lines = lambda t: [{'edition_id': line['edition_id'], 'promised': '1'} for line in t.loan_now['lines']]
one_each = lambda t: [{'edition_id': line['edition_id'], 'quantity': '1'} for line in t.loan_now['lines']]
borrowed_place = get(None, '/api/loans/borrowed', to='borrowed')
mine = lambda t: next(card for card in t.borrowed['cards'] if card['loan_id'] == t.loan_now['loan_id'])
kept_or_gone = lambda t: [{key: place[key] for key in ('location_id', 'edition_id', 'copies')} for place in t.side['awaiting_choice']]
handed_over = [loan('accept', who='friend', lines=accept_lines), loan('handover', who='friend'), loan('handover')]


def messages(kind):
    thread = lambda t: getattr(t, f'{kind}_now')['thread_id']
    return [post(f'POST /api/{kind}s/{{id}}/messages', lambda t: (f'/api/{kind}s/{thread(t)}/messages', keyed(body='Hello')), status=201),
            get(None, lambda t: f'/api/{kind}s/{thread(t)}/timeline', to='timeline', who='friend'),
            post(f'POST /api/{kind}s/{{id}}/read', lambda t: (f'/api/{kind}s/{thread(t)}/read', {'through': t.timeline['items'][0]['cursor']}), who='friend')]


friendly = lambda path, name, who='me', other='stranger': post(name and f'POST /api/social/{name}', lambda t: (f'/api/social/{path.format(id=getattr(t, other).id)}', keyed()), who=who)
ask = lambda name=None: post(name, lambda t: ('/api/social/friend-requests', keyed(collector_id=t.stranger.id)))

POKEMON_WRITES = [
    *shared_writes('/api'),
    [get(None, lambda t: f'/api/collection/editions/{t.held[0][0]}', to='held_now'),
     post('POST /api/moves/sort', lambda t: ('/api/moves/sort', keyed(source_id=t.place['Binder 2'], items=[
         {key: value for key, value in {**item, 'destination_id': t.place['Binder 4']}.items() if key != 'source_id'} for item in holding_items(t, 1)])), to='done'),
     post(None, lambda t: (f'/api/moves/undo/{t.done["undo_id"]}', keyed()))],
    [post(None, lambda t: ('/api/location-tree', keyed(name='Bench move')), to='made', status=201),
     sql(lambda t: ('INSERT INTO holding(owner_id,location_id,edition_id,quantity,version) VALUES(%s,%s,%s,1,1)', [t.id, t.made['location']['id'], t.held[7][0]])),
     post(None, lambda t: ('/api/moves/manifests', {}), to='manifest', status=201),
     put(None, lambda t: (f'/api/moves/manifests/{t.manifest["id"]}/items', {'items': [
         {'edition_id': t.held[7][0], 'source_id': t.made['location']['id'], 'quantity': '1', 'expected_version': 1}]})),
     post('POST /api/moves/manifests/{id}/commit-without-undo', lambda t: (f'/api/moves/manifests/{t.manifest["id"]}/commit-without-undo', keyed(destination_id=t.place['Binder 2']))),
     take_one(lambda t: (t.place['Binder 2'], t.held[7][0])),
     sql(lambda t: ('DELETE FROM location WHERE id=%s', [t.made['location']['id']]))],
    [post('POST /api/location-tree/batch', lambda t: ('/api/location-tree/batch', keyed(locations=[{'key': 'a', 'name': 'Bench'}, {'key': 'b', 'name': 'Bench two'}])), to='made', status=201),
     sql(lambda t: ('DELETE FROM location WHERE id=ANY(%s::uuid[])', [[row['location']['id'] for row in t.made['locations']]]))],
    [post('POST /api/scanner/save', lambda t: ('/api/scanner/save', keyed(location_id=t.place['Binder 5'], items=[{'edition_id': t.held[8][0], 'quantity': '1'}]))),
     take_one(lambda t: (t.place['Binder 5'], t.held[8][0]))],
    [get(None, lambda t: f'/api/collection/editions/{t.replaced[0]}', to='held_now'),
     post('POST /api/pokemon/holdings/reassign', lambda t: ('/api/pokemon/holdings/reassign', keyed(
         edition_id=t.replaced[0], replacement_edition_id=t.replaced[1], location_id=t.place['Binder 3'], quantity='1',
         expected_version=next(row['version'] for row in t.held_now['holdings'] if row['location_id'] == t.place['Binder 3'])))),
     take_one(lambda t: (t.place['Binder 3'], t.replaced[1])),
     sql(lambda t: ('INSERT INTO holding(owner_id,location_id,edition_id,quantity,version) VALUES(%s,%s,%s,1,1) ON CONFLICT(owner_id,location_id,edition_id) '
                    'DO UPDATE SET quantity=holding.quantity+1', [t.id, t.place['Binder 3'], t.replaced[0]]))],
    [put('PUT /api/trade-wants/{id}', lambda t: (f'/api/trade-wants/{t.friend.held[9][0]}', {'quantity': '1'})),
     put('PUT /api/trade-wants/will-accept/{id}', lambda t: (f'/api/trade-wants/will-accept/{t.friend.held[9][0]}', {'rule': 'printing'})),
     put(None, lambda t: (f'/api/trade-wants/will-accept/{t.friend.held[9][0]}', {'rule': 'edition'})),
     put(None, lambda t: (f'/api/trade-wants/{t.friend.held[9][0]}', {'quantity': '0'}))],
    [post('POST /api/pokemon/missing-card-reports', lambda t: ('/api/pokemon/missing-card-reports', {
        'kind': 'printing', 'set_name': 'Bench', 'collector_number': '1', 'english_name': 'Pikachu'}), to='report', status=201),
     sql(lambda t: ("UPDATE missing_card_report SET status='needs_info' WHERE id=%s", [t.report['id']])),
     patch('PATCH /api/pokemon/missing-card-reports/{id}', lambda t: (f'/api/pokemon/missing-card-reports/{t.report["id"]}', {'note': 'x'})),
     sql(lambda t: ('DELETE FROM missing_card_report WHERE id=%s', [t.report['id']]))],
    [post('POST /api/pokemon/catalog/metadata-reports', lambda t: ('/api/pokemon/catalog/metadata-reports', {
        'printing_id': t.printing, 'target': 'live', 'issue': 'missing'}), to='report', status=201),
     sql(lambda t: ("UPDATE catalog_metadata_report SET status='needs_info' WHERE id=%s", [t.report['id']])),
     patch('PATCH /api/pokemon/catalog/metadata-reports/{id}', lambda t: (f'/api/pokemon/catalog/metadata-reports/{t.report["id"]}', {'note': 'x'})),
     sql(lambda t: ('DELETE FROM catalog_metadata_report WHERE id=%s', [t.report['id']]))],
    # Trades
    [propose('POST /api/trades'), trade('withdraw', True), *forget('trade')],
    [propose(), *messages('trade'),
     trade('offer', True, who='friend', you_give=lambda t: [{'edition_id': t.friend.listed[1][0], 'quantity': '1'}], you_get=lambda t: [{'edition_id': t.listed[1][0], 'quantity': '1'}]),
     trade('decline', True), *forget('trade')],
    [propose(at=2), trade('accept', True, who='friend'), sql(lambda t: ('UPDATE trade_pick SET source_location_id=%s WHERE trade_id=%s AND owner_id=%s', [t.place['Binder 6'], t.trade_now['id'], t.id])),
     trade('picks/use-suggested', True), trade('cancel', True), *forget('trade')],
    # A swap with someone near, who then becomes a Friend request. The second swap gives the cards back.
    [propose(at=3, to='stranger'), trade('accept', who='stranger'),
     trade('confirm-swap', True, destination_id=lambda t: t.place['Binder 1']), trade('confirm-swap', who='stranger', destination_id=lambda t: t.stranger.place['Binder 1']),
     post('POST /api/social/trades/{id}/add-friend', lambda t: (f'/api/social/trades/{t.trade_now["id"]}/add-friend', keyed())),
     post('POST /api/social/trades/{id}/add-friend/withdraw', lambda t: (f'/api/social/trades/{t.trade_now["id"]}/add-friend/withdraw', keyed())),
     *forget('trade'),
     post(None, lambda t: ('/api/trades', keyed(recipient_trader_id=t.stranger.trader, you_give=[{'edition_id': t.stranger.listed[3][0], 'quantity': '1'}],
                                                you_get=[{'edition_id': t.listed[3][0], 'quantity': '1'}])), to='trade_now', status=201),
     trade('accept', who='stranger'), trade('confirm-swap', destination_id=lambda t: t.place['Binder 1']),
     trade('confirm-swap', who='stranger', destination_id=lambda t: t.stranger.place['Binder 1']), *forget('trade'),
     sql(lambda t: ('UPDATE trade_want SET quantity=2 WHERE (owner_id=%s AND edition_id=%s) OR (owner_id=%s AND edition_id=%s)',
                    [t.id, t.stranger.listed[3][0], t.stranger.id, t.listed[3][0]]))],
    # Loans
    [borrow('POST /api/loans'), loan('terms', True, lines=lambda t: [{'edition_id': t.friend.held[10][0], 'quantity': '1'}]), loan('withdraw', True), *forget('loan')],
    [borrow(at=10), *messages('loan'), loan('decline', True, who='friend'), *forget('loan')],
    [borrow(at=11, return_by='2027-05-01'), loan('accept', True, who='friend', lines=accept_lines), sql(lambda t: ('UPDATE loan_pick SET source_location_id=%s WHERE loan_id=%s', [t.friend.place['Binder 6'], t.loan_now['loan_id']])),
     loan('picks/use-suggested', True, who='friend'),
     loan('handover', True, who='friend'), loan('handover'),
     loan('return-by', True, who='friend', return_by='2027-06-01'), loan('extension', True, return_by='2027-07-01'), loan('extension/approve', True, who='friend'),
     loan('extension', return_by='2027-08-01'), loan('extension/decline', True, who='friend'),
     post('POST /api/loans/{id}/notices/seen', lambda t: (f'/api/loans/{t.loan_now["thread_id"]}/notices/seen', {'kinds': ['overdue']})),
     borrowed_place,
     post('POST /api/collection/borrowed/moves', lambda t: ('/api/collection/borrowed/moves', keyed(to_location_id=t.place['Binder 5'], items=[{
         'loan_id': t.loan_now['loan_id'], 'edition_id': mine(t)['edition_id'], 'from_location_id': mine(t)['location_id'], 'quantity': '1'}]))),
     post('POST /api/loans/borrowed/move', lambda t: ('/api/loans/borrowed/move', keyed(
         loan_id=t.loan_now['loan_id'], edition_id=mine(t)['edition_id'], from_location_id=t.place['Binder 5'], to_location_id=t.place['Binder 4'], quantity='1'))),
     loan('returns', True, all=True),
     loan('returns/confirm', True, who='friend', return_id=lambda t: t.loan_now['pending_return']['return_id']),
     *forget('loan')],
    [post('POST /api/loans/offers', lambda t: ('/api/loans/offers', keyed(borrower_id=t.friend.id, copies=[
        {'edition_id': t.held[12][0], 'location_id': t.place['Binder 2'], 'quantity': '1'}])), to='loan_now', status=201),
     loan('accept-offer', True, who='friend', lines=accept_lines), loan('cancel', True), *forget('loan')],
    [borrow(at=13), loan('accept', who='friend', lines=accept_lines), loan('handover', who='friend'), loan('take-back', True, who='friend'), *forget('loan')],
    [borrow(at=14), *handed_over, loan('write-off', True, who='friend', lines=one_each), *forget('loan'),
     sql(lambda t: ('UPDATE holding SET quantity=quantity+1 WHERE location_id=%s AND edition_id=%s', [t.friend.place['Binder 2'], t.friend.held[14][0]]))],
    *[[borrow(at=15), *handed_over, loan('write-off', who='friend', lines=one_each),
       get(None, lambda t: f'/api/loans/{t.loan_now["thread_id"]}/side', to='side'),
       loan('written-off', f', {choice}', choice=choice, places=kept_or_gone), *forget('loan'),
       *([take_one(lambda t: (t.side['awaiting_choice'][0]['location_id'], t.friend.held[15][0]))] if choice == 'keep' else []),
       sql(lambda t: ('UPDATE holding SET quantity=quantity+1 WHERE location_id=%s AND edition_id=%s', [t.friend.place['Binder 2'], t.friend.held[15][0]]))]
      for choice in ('keep', 'remove')],
    [post('POST /api/loans/command-keys/void', lambda t: ('/api/loans/command-keys/void', keyed(account_id=t.id)))],
    # Sign-ins
    [post('POST /auth/sign-out', lambda t: ('/auth/sign-out', {})),
     sql(lambda t: ("""INSERT INTO session(id,"expiresAt",token,"updatedAt","userId") SELECT 'load-'||n,now()+interval '30 days','load-token-'||n,now(),'load-'||n
       FROM (SELECT %s::int AS n) one ON CONFLICT DO NOTHING""", [t.n]))],
    [sql(lambda t: ("DELETE FROM auth_rate_event WHERE kind='start'", [])),
     get('GET /auth/link/{provider}', '/auth/link/google', status=302, goes='https://accounts.google.com/'), sql(lambda t: ('DELETE FROM verification', []))],
    [sql(lambda t: ("""INSERT INTO account(id,"accountId","providerId","userId","updatedAt") SELECT %s||p,%s||p,p,%s,now() FROM unnest(ARRAY['google','discord']) p""", [t.id] * 3)),
     post('POST /auth/unlink/{provider}', lambda t: ('/auth/unlink/google', {})), sql(lambda t: ('DELETE FROM account WHERE "userId"=%s', [t.id]))],
    # People
    [post('POST /api/social/lookup', lambda t: ('/api/social/lookup', {'handle': t.friend.handle}))],
    [ask('POST /api/social/friend-requests'), friendly('friend-requests/{id}/withdraw', 'friend-requests/{id}/withdraw')],
    [ask(), friendly('friend-requests/{id}/decline', 'friend-requests/{id}/decline', who='stranger', other='me'),
     sql(lambda t: ('DELETE FROM friend_request_declined WHERE %s IN (recipient_id,sender_id)', [t.id]))],
    [ask(), friendly('friend-requests/{id}/accept', 'friend-requests/{id}/accept', who='stranger', other='me'), friendly('friends/{id}/remove', 'friends/{id}/remove')],
    [post('POST /api/social/blocks', lambda t: ('/api/social/blocks', keyed(collector_id=t.stranger.id))), friendly('blocks/{id}/unblock', 'blocks/{id}/unblock')],
    [post('POST /api/social/traders/{id}/block', lambda t: (f'/api/social/traders/{t.stranger.trader}/block', keyed())),
     get('GET /api/social/blocks, with one', '/api/social/blocks', to='blocks'),
     post('POST /api/social/blocked/{id}/unblock', lambda t: (f'/api/social/blocked/{t.blocks["blocked"][0]["block_id"]}/unblock', keyed()))],
    [post('POST /api/social/reports', lambda t: ('/api/social/reports', keyed(trader_id=t.stranger.trader, reason='other', source='discovery')), status=201),
     sql(lambda t: ('WITH a AS (DELETE FROM trade_report WHERE reporter_id=%s) DELETE FROM block WHERE blocker_id=%s', [t.id, t.id]))],
    [get(None, '/api/social/inbox', to='inbox'),
     post('POST /api/social/inbox/read', lambda t: ('/api/social/inbox/read', {'ids': updates(t)})), post('POST /api/social/inbox/clear', lambda t: ('/api/social/inbox/clear', {'ids': updates(t)})),
     sql(lambda t: ('UPDATE inbox_update SET read_at=NULL,dismissed_at=NULL WHERE recipient_id=%s', [t.id]))],
    [put('PUT /api/social/discovery', lambda t: ('/api/social/discovery', {'radius_mi': 50})), put(None, lambda t: ('/api/social/discovery', {'radius_mi': 25}))],
    [put('PUT /api/social/trade-settings', lambda t: ('/api/social/trade-settings', {'open_to_cash_offers': False})), put(None, lambda t: ('/api/social/trade-settings', {'open_to_cash_offers': True}))],
    [put('PUT /api/profile/display-name', lambda t: ('/api/profile/display-name', keyed(display_name='Bench'))), put(None, lambda t: ('/api/profile/display-name', keyed(display_name=t.display_name)))],
    [put('PUT /api/profile/handle', lambda t: ('/api/profile/handle', keyed(handle=f'bench_{t.n}'))), old_handle, put(None, lambda t: ('/api/profile/handle', keyed(handle=t.handle))), old_handle],
    [post('POST /api/profile/invite-link', lambda t: ('/api/profile/invite-link', keyed()))],
]

FLOWS = [Flow(steps, game, reads) for game, reads, table in (
    ('pokemon', True, POKEMON_READS), ('riftbound', True, RIFTBOUND_READS),
    ('pokemon', False, POKEMON_WRITES), ('riftbound', False, shared_writes(RIFTBOUND))) for steps in table]

# Made once through the API for each collector the routes use, so every list holds something of every kind.
SEED = {
    'pokemon': [
        [get(None, '/api/profile')],  # makes the invite link
        [publish(lambda t: t.deck)[0], publish(lambda t: t.deck)[2]],
        [borrow(at=20)],
        [borrow(at=21), loan('accept', who='friend', lines=accept_lines)],
        [borrow(at=22, return_by='2027-06-01'), *handed_over, *messages('loan')],
        [borrow(at=23), *handed_over, loan('returns', all=True), loan('returns/confirm', who='friend', return_id=lambda t: t.loan_now['pending_return']['return_id'])],
        [borrow(at=24), loan('decline', who='friend')],
        [propose(at=5), *messages('trade')],
        [propose(at=6), trade('accept', who='friend')],
        [propose(at=7), trade('decline', who='friend')],
        [propose(at=8), trade('accept', who='friend'), trade('confirm-swap', destination_id=lambda t: t.place['Binder 1']),
         trade('confirm-swap', who='friend', destination_id=lambda t: t.friend.place['Binder 1'])],
        [open_import('/api')],
    ],
    'riftbound': [[open_import(RIFTBOUND)]],
}
