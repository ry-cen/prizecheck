"""The local Riftbound Catalog read API against a disposable migrated Riftbound database with synthetic rows.

The entry (app.riftbound_main) is imported through a fixture that asserts the process-wide operation counter writer is
unchanged, so building it here cannot rebind Pokémon's writer. Requests count on the entry's own counter, guarded here.
"""
import ast
import hashlib
import hmac
import json
import os
import sys
import time
from contextlib import contextmanager
from pathlib import Path
from uuid import uuid4

import psycopg
import pytest
from fastapi.testclient import TestClient

from riftbound_counts import counter, process_counter, restore_counter
from riftbound_catalog_seed import FINISHES, NAMES, POPULATED, VERSIONS, seed, wipe  # noqa: F401
from test_riftbound_catalog_track import admin, databases, fresh  # noqa: F401

CONTRACT = Path(__file__).parent / 'riftbound_contract'
APP_DIR = Path(__file__).resolve().parents[1] / 'app'
RB_SECRET, POKEMON_SECRET = 'synthetic-riftbound-secret', 'synthetic-pokemon-secret'
@pytest.fixture(scope='module')
def entry():
    before = process_counter._writer
    import app.riftbound_main as module
    assert process_counter._writer is before
    assert module.app.state.game_runtime.counter is counter is not process_counter
    return module


def signed(method, path, *, user='synthetic-user', secret=RB_SECRET, stamp=None, body=b''):
    stamp = int(time.time()) if stamp is None else stamp
    message = f"{method}\n{path}\n{hashlib.sha256(body).hexdigest()}\n{user}\n{stamp}".encode()
    return {'x-internal-user': user, 'x-internal-time': str(stamp),
            'x-internal-signature': hmac.new(secret.encode(), message, hashlib.sha256).hexdigest()}


class Client:
    def __init__(self, app, url):
        self.http, self.url = TestClient(app), url

    def get(self, path, **params):
        return self.http.get(path, params=params, headers=signed('GET', path))


@pytest.fixture
def rb(fresh, entry, monkeypatch):  # noqa: F811
    url = fresh[0]
    monkeypatch.setenv('RIFTBOUND_DATABASE_URL', url)
    monkeypatch.setenv('RIFTBOUND_INTERNAL_AUTH_SECRET', RB_SECRET)
    monkeypatch.setenv('INTERNAL_AUTH_SECRET', POKEMON_SECRET)
    monkeypatch.setenv('DATABASE_URL', 'postgresql://unused.invalid/pokemon')  # must never be opened
    with writer_off(url):
        yield Client(entry.app, url)


@contextmanager
def writer_off(url):
    """Keep the shared request-count writer off around a Catalog database, and always drain and restore it afterwards,
    even when either wipe raises, so a failed wipe cannot leave the process-wide writer disabled for later tests."""
    previous = counter.set_writer(None)
    try:
        wipe(url)
        try:
            yield
        finally:
            wipe(url)
    finally:
        restore_counter(previous)


@pytest.mark.parametrize('failing_wipes', [{1}, {2}, {1, 2}])
def test_writer_off_restores_the_writer_when_a_wipe_raises(monkeypatch, failing_wipes):
    sentinel, calls = object(), []
    original = counter.set_writer(sentinel)
    try:
        def flaky(url):
            calls.append(url)
            if len(calls) in failing_wipes:
                raise RuntimeError('synthetic wipe failure')
        monkeypatch.setattr(sys.modules[__name__], 'wipe', flaky)
        with pytest.raises(RuntimeError, match='synthetic wipe failure'):
            with writer_off('synthetic-url'):
                assert counter._writer is None
        assert counter._writer is sentinel
    finally:
        counter.set_writer(original)


ABSENT_EDITION = '6f1c2d3e-4a5b-4c6d-8e7f-0a1b2c3d4e5f'  # a fixed synthetic id, so pytest ids match across xdist workers
PATHS = ['/api/catalog/sets', '/api/catalog/editions', f'/api/catalog/editions/{ABSENT_EDITION}', '/api/catalog/facets']


@pytest.mark.parametrize('path', [*PATHS, f'/api/art/{ABSENT_EDITION}/small'])
@pytest.mark.parametrize('case', ['no-secret', 'no-headers', 'no-signature', 'stale', 'future', 'bad-time', 'wrong-signature',
                                  'pokemon-key', 'other-path', 'wrong-method', 'huge-time', 'negative-time', 'float-time',
                                  'non-ascii-time', 'padded-time', 'non-ascii-signature', 'short-signature', 'long-signature',
                                  'non-hex-signature', 'uppercase-signature', 'non-ascii-user'])
def test_every_route_requires_a_riftbound_signed_user(rb, monkeypatch, path, case):
    headers = signed('GET', path)
    if case == 'no-secret':
        monkeypatch.delenv('RIFTBOUND_INTERNAL_AUTH_SECRET')
    elif case == 'no-headers':
        headers = {}
    elif case == 'no-signature':
        headers.pop('x-internal-signature')
    elif case == 'stale':
        headers = signed('GET', path, stamp=int(time.time()) - 31)
    elif case == 'future':
        headers = signed('GET', path, stamp=int(time.time()) + 31)
    elif case == 'bad-time':
        headers['x-internal-time'] = 'soon'
    elif case == 'wrong-signature':
        headers['x-internal-signature'] = '0' * 64
    elif case == 'pokemon-key':
        headers = signed('GET', path, secret=POKEMON_SECRET)
    elif case == 'other-path':
        headers = signed('GET', '/api/catalog/other')
    elif case == 'wrong-method':
        headers = signed('POST', path)
    elif case == 'huge-time':
        headers['x-internal-time'] = '9' * 400
    elif case == 'negative-time':
        headers['x-internal-time'] = '-5'
    elif case == 'float-time':
        headers['x-internal-time'] = '1.5'
    elif case == 'non-ascii-time':
        headers['x-internal-time'] = b'\xb2'  # a superscript two: str.isdigit() is true for it
    elif case == 'padded-time':
        headers['x-internal-time'] = '0' * 40 + headers['x-internal-time']
    elif case == 'non-ascii-signature':
        headers['x-internal-signature'] = b'\xe9' * 64
    elif case == 'short-signature':
        headers['x-internal-signature'] = headers['x-internal-signature'][:63]
    elif case == 'long-signature':
        headers['x-internal-signature'] += '0'
    elif case == 'non-hex-signature':
        headers['x-internal-signature'] = 'g' * 64
    elif case == 'uppercase-signature':
        headers['x-internal-signature'] = headers['x-internal-signature'].upper()
    elif case == 'non-ascii-user':
        headers['x-internal-user'] = b'caf\xe9'
    response = rb.http.get(path, headers=headers)
    assert response.status_code == 401
    assert response.json() == {'detail': 'Authentication required'}


@pytest.mark.parametrize('key', [None, '', 'short-riftbound-key-'.ljust(31, 'x')], ids=['missing', 'empty', '31-characters'])
def test_the_entry_refuses_to_start_without_a_key_of_at_least_32_characters(entry, monkeypatch, key):
    if key is None:
        monkeypatch.delenv('RIFTBOUND_INTERNAL_AUTH_SECRET', raising=False)
    else:
        monkeypatch.setenv('RIFTBOUND_INTERNAL_AUTH_SECRET', key)
    with pytest.raises(RuntimeError, match='^RIFTBOUND_INTERNAL_AUTH_SECRET must be at least 32 characters$') as refused:
        with TestClient(entry.app):
            pass
    assert not key or key not in str(refused.value)


def test_the_entry_starts_with_a_key_of_32_characters(entry, monkeypatch):
    monkeypatch.setenv('RIFTBOUND_INTERNAL_AUTH_SECRET', 'riftbound-key-of-32-characters!!')
    with TestClient(entry.app):
        pass


def test_a_riftbound_signed_request_passes_and_the_pokemon_secret_is_not_needed(rb, monkeypatch):
    monkeypatch.delenv('INTERNAL_AUTH_SECRET')
    assert rb.get('/api/catalog/sets').status_code == 200
    assert rb.get('/api/catalog/editions').status_code == 200
    assert rb.get(PATHS[2]).status_code == 404


def test_an_empty_catalog_is_not_an_error(rb):
    assert rb.get('/api/catalog/sets').json() == []
    assert rb.get('/api/catalog/editions').json() == {'editions': [], 'total': 0, 'pages': 1, 'catalog_empty': True}
    assert rb.get('/api/catalog/editions', q='x', set='y', page=3).json()['catalog_empty'] is True
    seed(rb.url, [('Synthetic Unit 01', '001/100', 'syn01', 'Synthetic Set 900', ('normal',))], activate=False)
    assert rb.get('/api/catalog/editions').json()['catalog_empty'] is True  # no accepted generation yet


def cards(count):
    return [(f'Synthetic Unit {n:02d}', f'{n:03d}/100', 'syn01', 'Synthetic Set 900', ('normal',)) for n in range(1, count + 1)]


def test_sets_search_filter_and_detail(rb):
    _, made = seed(rb.url, [
        ('Synthetic Dragon', '001/100', 'syn01', 'Synthetic Set 900', ('normal', 'foil')),
        ('Synthetic Knight', '002/100', 'syn01', 'Synthetic Set 900', ('unspecified',)),
        ('Alpha Sprite', 'P-7', '24344', 'Origins Synthetic', ('normal',)),
    ])
    assert rb.get('/api/catalog/sets').json() == [
        {'id': '24344', 'name': 'Origins Synthetic', 'code': 'OGN'},
        {'id': 'syn01', 'name': 'Synthetic Set 900', 'code': ''}]
    everything = rb.get('/api/catalog/editions').json()
    assert (everything['total'], everything['pages'], everything['catalog_empty']) == (4, 1, False)
    assert [(e['name'], e['finish']) for e in everything['editions']] == [
        ('Alpha Sprite', 'normal'), ('Synthetic Dragon', 'foil'), ('Synthetic Dragon', 'normal'), ('Synthetic Knight', 'unspecified')]
    by_name = rb.get('/api/catalog/editions', q='  KNIGHT ').json()
    assert [e['name'] for e in by_name['editions']] == ['Synthetic Knight'] and by_name['total'] == 1
    assert rb.get('/api/catalog/editions', q='p-7').json()['editions'][0]['name'] == 'Alpha Sprite'
    assert {e['name'] for e in rb.get('/api/catalog/editions', q='002').json()['editions']} == {'Synthetic Knight'}
    in_set = rb.get('/api/catalog/editions', set='24344').json()
    assert in_set['total'] == 1 and in_set['editions'][0]['set'] == {'id': '24344', 'name': 'Origins Synthetic', 'code': 'OGN'}
    assert rb.get('/api/catalog/editions', set='24344', q='dragon').json()['total'] == 0
    assert rb.get('/api/catalog/editions', set='nope').json() == {'editions': [], 'total': 0, 'pages': 1, 'catalog_empty': False}
    one = rb.get(f"/api/catalog/editions/{made[('Synthetic Knight', '002/100')]['editions'][0]}").json()
    assert one == {'id': made[('Synthetic Knight', '002/100')]['editions'][0], 'printing_id': made[('Synthetic Knight', '002/100')]['printing'],
                   'name': 'Synthetic Knight', 'set': {'id': 'syn01', 'name': 'Synthetic Set 900', 'code': ''},
                   'number': '002/100', 'finish': 'unspecified',
                   'art': f"/api/riftbound/art/{made[('Synthetic Knight', '002/100')]['printing']}/small",
                   'card_types': [], 'domains': [], 'energy_cost': None, 'power_cost': None,
                   'rarity': None, 'owned': '0', 'standing': {'standard': {'status': 'unknown', 'reasons': []}},
                   'might': None, 'rules_text': [], 'editions': one['editions']}
    assert [version['id'] for version in one['editions']] == [one['id']]
    assert rb.get('/api/catalog/editions/not-a-uuid').status_code == 404
    assert rb.get(f'/api/catalog/editions/{uuid4()}').status_code == 404


def test_one_printing_with_two_finishes_is_two_editions(rb):
    _, made = seed(rb.url, [('Synthetic Dragon', '001/100', 'syn01', 'Synthetic Set 900', ('normal', 'foil'))])
    listed = rb.get('/api/catalog/editions').json()
    assert listed['total'] == 2 and len({e['id'] for e in listed['editions']}) == 2
    assert {e['printing_id'] for e in listed['editions']} == {made[('Synthetic Dragon', '001/100')]['printing']}
    assert sorted(e['finish'] for e in listed['editions']) == ['foil', 'normal']
    for edition in listed['editions']:
        assert rb.get(f"/api/catalog/editions/{edition['id']}").json().items() >= edition.items()


def test_the_list_reads_an_odd_finish_as_the_card_popup_does(rb):
    _, made = seed(rb.url, [('Synthetic Dragon', '001/100', 'syn01', 'Synthetic Set 900', ('normal', 'foil'))])
    editions = made[('Synthetic Dragon', '001/100')]['editions']
    for odd in ({'finish': 5}, {'finish': ''}, {'finish': None}, {'finish': ['foil']}, {}, {'finish': 'zinc'}):
        with psycopg.connect(rb.url) as conn:
            conn.execute('UPDATE catalog_edition SET descriptor=%s WHERE id=%s', (json.dumps(odd), editions[1]))
        listed = rb.get('/api/catalog/editions').json()['editions']
        assert [e['finish'] for e in listed] == ['normal', 'zinc' if odd.get('finish') == 'zinc' else 'unspecified'], odd
        popup = rb.get(f"/api/catalog/editions/{listed[0]['id']}").json()['editions']
        assert [e['id'] for e in popup] == [e['id'] for e in listed], odd


def test_paging_boundaries_and_totals(rb):
    from app.games.riftbound.catalog.browse import PAGE_SIZE
    seed(rb.url, cards(PAGE_SIZE * 2 + 1))
    first = rb.get('/api/catalog/editions').json()
    assert (first['total'], first['pages'], len(first['editions'])) == (PAGE_SIZE * 2 + 1, 3, PAGE_SIZE)
    assert first['editions'][0]['number'] == '001/100'
    second = rb.get('/api/catalog/editions', page=2).json()
    third = rb.get('/api/catalog/editions', page=3).json()
    assert [len(second['editions']), len(third['editions'])] == [PAGE_SIZE, 1]
    seen = [e['id'] for page in (first, second, third) for e in page['editions']]
    assert len(set(seen)) == PAGE_SIZE * 2 + 1
    beyond = rb.get('/api/catalog/editions', page=4).json()
    assert beyond['editions'] == [] and beyond['total'] == PAGE_SIZE * 2 + 1 and beyond['pages'] == 3
    assert rb.get('/api/catalog/editions', page=0).status_code == 422
    exact = rb.get('/api/catalog/editions', q='Unit 0').json()  # Unit 01..09
    assert (exact['total'], exact['pages']) == (9, 1)


def holds(url, user, editions, *, copies=1):
    """``user`` holds ``copies`` of each Edition in each of two Storage Leaves of their own."""
    with psycopg.connect(url) as conn:
        conn.execute('INSERT INTO inventory_owner(user_id) VALUES (%s) ON CONFLICT DO NOTHING', (user,))
        for _ in range(2):
            leaf = conn.execute("INSERT INTO location(id,owner_id,name,kind) VALUES (%s,%s,%s,'storage_leaf') RETURNING id",
                                (uuid4(), user, f'Leaf {uuid4().hex[:8]}')).fetchone()[0]
            for edition in editions:
                conn.execute('INSERT INTO holding(owner_id,location_id,edition_id,quantity,version) VALUES (%s,%s,%s,%s,1)',
                             (user, leaf, edition, copies))


def owned_by(rb, user, **params):
    path = '/api/catalog/editions'
    response = rb.http.get(path, params={'owned': 'true', **params}, headers=signed('GET', path, user=user))
    assert response.status_code == 200, response.text
    return response.json()


def test_owned_lists_only_the_callers_editions(rb):
    _, made = seed(rb.url, [
        ('Synthetic Dragon', '001/100', 'syn01', 'Synthetic Set 900', ('normal', 'foil')),
        ('Synthetic Knight', '002/100', 'syn01', 'Synthetic Set 900', ('unspecified',)),
        ('Alpha Sprite', 'P-7', '24344', 'Origins Synthetic', ('normal',)),
    ])
    normal, foil = made[('Synthetic Dragon', '001/100')]['editions']
    [knight] = made[('Synthetic Knight', '002/100')]['editions']
    [sprite] = made[('Alpha Sprite', 'P-7')]['editions']
    alice, bob = str(uuid4()), str(uuid4())
    holds(rb.url, alice, [foil, sprite], copies=3)
    holds(rb.url, bob, [knight, foil])
    mine = owned_by(rb, alice)
    assert [(e['name'], e['finish']) for e in mine['editions']] == [('Alpha Sprite', 'normal'), ('Synthetic Dragon', 'foil')]
    assert (mine['total'], mine['pages'], mine['catalog_empty']) == (2, 1, False)
    assert [e['id'] for e in owned_by(rb, bob)['editions']] == [foil, knight]
    assert [e['id'] for e in owned_by(rb, alice, q='dragon')['editions']] == [foil]
    assert [e['id'] for e in owned_by(rb, alice, set='syn01')['editions']] == [foil]
    assert owned_by(rb, alice, set='syn01', q='knight')['total'] == 0
    assert rb.get('/api/catalog/editions', owned='false').json()['total'] == 4
    assert rb.get('/api/catalog/editions').json()['total'] == 4
    assert normal not in {e['id'] for e in mine['editions']}
    assert rb.get('/api/catalog/editions', owned='maybe').status_code == 422


def test_owned_with_an_empty_collection_is_empty_not_an_empty_catalog(rb):
    _, made = seed(rb.url, cards(3))
    newcomer, emptied = str(uuid4()), str(uuid4())
    holds(rb.url, emptied, [])  # an owner row and Storage Leaves, no Holdings
    holds(rb.url, str(uuid4()), [made[('Synthetic Unit 01', '001/100')]['editions'][0]])
    for user in (newcomer, emptied):
        assert owned_by(rb, user) == {'editions': [], 'total': 0, 'pages': 1, 'catalog_empty': False}
    wipe(rb.url)
    assert owned_by(rb, newcomer)['catalog_empty'] is True


def test_owned_pages_over_the_callers_editions_only(rb):
    from app.games.riftbound.catalog.browse import PAGE_SIZE
    _, made = seed(rb.url, cards(PAGE_SIZE * 2 + 1))
    every = [made[(f'Synthetic Unit {n:02d}', f'{n:03d}/100')]['editions'][0] for n in range(1, PAGE_SIZE * 2 + 2)]
    user = str(uuid4())
    holds(rb.url, user, every[1::2])  # Units 02, 04, ... 48: PAGE_SIZE Editions
    holds(rb.url, user, every[-2:])  # Unit 48 again, in two more Storage Leaves, and Unit 49
    holds(rb.url, str(uuid4()), every[::2])  # another owner holds the rest
    first, second = owned_by(rb, user), owned_by(rb, user, page=2)
    assert (first['total'], first['pages'], len(first['editions']), len(second['editions'])) == (
        PAGE_SIZE + 1, 2, PAGE_SIZE, 1)
    listed = [e['id'] for page in (first, second) for e in page['editions']]
    assert listed == sorted(set(every[1::2]) | {every[-1]}, key=every.index)
    beyond = owned_by(rb, user, page=3)
    assert (beyond['editions'], beyond['total'], beyond['pages']) == ([], PAGE_SIZE + 1, 2)


def test_owned_never_counts_a_pokemon_holding_with_the_same_ids(fresh, entry, monkeypatch):  # noqa: F811
    """One user id and one Edition id exist in both games' databases; only the Riftbound Holding counts here."""
    pk_url = os.environ['DATABASE_URL']  # read before the Riftbound environment is set, as rb would replace it
    monkeypatch.setenv('RIFTBOUND_DATABASE_URL', fresh[0])
    monkeypatch.setenv('RIFTBOUND_INTERNAL_AUTH_SECRET', RB_SECRET)
    with writer_off(fresh[0]):
        _owned_never_counts_a_pokemon_holding(Client(entry.app, fresh[0]), pk_url)


def _owned_never_counts_a_pokemon_holding(rb, pk_url):
    _, made = seed(rb.url, [('Synthetic Dragon', '001/100', 'syn01', 'Synthetic Set 900', ('normal',))])
    [edition] = made[('Synthetic Dragon', '001/100')]['editions']
    user = str(uuid4())
    with psycopg.connect(pk_url) as conn:
        identity = conn.execute("INSERT INTO catalog_identity(identity_key,display_name) VALUES (%s,'Pikachu') RETURNING id",
                                (str(uuid4()),)).fetchone()[0]
        printing = conn.execute("INSERT INTO catalog_printing(source,source_id,identity_id) VALUES ('tcgdex',%s,%s) RETURNING id",
                                (str(uuid4()), identity)).fetchone()[0]
        conn.execute("INSERT INTO catalog_edition(id,printing_id,descriptor_key,descriptor) VALUES (%s,%s,'unspecified','{}')",
                     (edition, printing))
    holds(pk_url, user, [edition])
    assert owned_by(rb, user)['total'] == 0
    holds(rb.url, user, [edition])
    assert [e['id'] for e in owned_by(rb, user)['editions']] == [edition]


def test_unaccepted_and_retired_rows_are_invisible(rb):
    seed(rb.url, [('Synthetic Old', '009/100', 'old01', 'Old Synthetic Set', ('normal',))])
    _, made = seed(rb.url, [
        ('Synthetic Shown', '001/100', 'syn01', 'Synthetic Set 900', ('normal', 'foil')),
        ('Synthetic Retired', '002/100', 'syn01', 'Synthetic Set 900', ('normal',), {'active': False}),
        ('Synthetic Tombstoned', '003/100', 'syn02', 'Synthetic Set 901', ('normal',), {'tombstoned': True}),
    ])
    seed(rb.url, [('Synthetic Pending', '004/100', 'syn03', 'Synthetic Set 902', ('normal',))], activate=False)
    with psycopg.connect(rb.url) as conn:  # a held pull: a review and a Printing with no membership in the active generation
        identity = conn.execute("INSERT INTO catalog_identity(identity_key,display_name) VALUES ('held','Synthetic Held') RETURNING id").fetchone()[0]
        printing = conn.execute("INSERT INTO catalog_printing(source,source_id,identity_id) VALUES ('tcgcsv','9100001',%s) RETURNING id", (identity,)).fetchone()[0]
        conn.execute("INSERT INTO catalog_edition(printing_id,descriptor_key,descriptor) VALUES (%s,'k','{\"finish\":\"normal\"}')", (printing,))
        conn.execute("INSERT INTO catalog_review(printing_id,source_id,kind,source_fingerprint,detail) VALUES (%s,'9100001','group_pull_held','x','held')", (printing,))
        conn.execute("INSERT INTO catalog_run(phase,outcome,error) VALUES ('failed','failed','synthetic')")
    listed = rb.get('/api/catalog/editions').json()
    assert [(e['name'], e['finish']) for e in listed['editions']] == [('Synthetic Shown', 'foil'), ('Synthetic Shown', 'normal')]
    assert listed['total'] == 2
    assert rb.get('/api/catalog/sets').json() == [{'id': 'syn01', 'name': 'Synthetic Set 900', 'code': ''}]
    for name in ('old', 'retired', 'tombstoned', 'pending', 'held'):
        assert rb.get('/api/catalog/editions', q=name).json()['total'] == 0
    for key in (('Synthetic Retired', '002/100'), ('Synthetic Tombstoned', '003/100')):
        assert rb.get(f"/api/catalog/editions/{made[key]['editions'][0]}").status_code == 404
    with psycopg.connect(rb.url) as conn:
        hidden = [str(r[0]) for r in conn.execute("SELECT e.id FROM catalog_edition e JOIN catalog_printing p ON p.id=e.printing_id WHERE p.source_id='9100001'")]
    assert rb.get(f'/api/catalog/editions/{hidden[0]}').status_code == 404


def test_a_printing_that_moved_sets_shows_the_current_sets_code(rb):
    _, made = seed(rb.url, [
        ('Synthetic Leaver', '001/100', '24344', 'Origins Synthetic', ('normal',)),
        ('Synthetic Joiner', '002/100', 'syn01', 'Synthetic Set 900', ('normal',)),
        ('Synthetic Stayer', '003/100', 'syn01', 'Synthetic Set 900', ('normal',))])
    leaver, joiner = made[('Synthetic Leaver', '001/100')], made[('Synthetic Joiner', '002/100')]
    stayer = made[('Synthetic Stayer', '003/100')]
    gen = uuid4()
    with psycopg.connect(rb.url) as conn:  # a later accepted generation moves the two Printings to each other's set
        conn.execute('INSERT INTO catalog_generation(id,source_count,raw_gzip,raw_sha256) VALUES (%s,3,%s,%s)', (gen, b'synthetic', 'synthetic'))
        for card, name, number, set_id, set_name in ((leaver, 'Synthetic Leaver', '001/100', 'syn01', 'Synthetic Set 900'),
                                                     (joiner, 'Synthetic Joiner', '002/100', '24344', 'Origins Synthetic'),
                                                     (stayer, 'Synthetic Stayer', '003/100', 'syn01', 'Synthetic Set 900')):
            source_id = conn.execute('SELECT source_id FROM catalog_printing WHERE id=%s', (card['printing'],)).fetchone()[0]
            conn.execute('''INSERT INTO catalog_generation_printing(generation_id,printing_id,source_id,set_id,set_name,
                collector_number,display_name,search_name,source_fingerprint,basic_energy,tombstoned)
                VALUES (%s,%s,%s,%s,%s,%s,%s,%s,'synthetic','not_applicable',false)''',
                         (gen, card['printing'], source_id, set_id, set_name, number, name, name.lower()))
            conn.execute('INSERT INTO catalog_generation_edition(generation_id,edition_id,printing_id,active) VALUES (%s,%s,%s,true)',
                         (gen, card['editions'][0], card['printing']))
        conn.execute('UPDATE catalog_state SET active_generation=%s,revision=revision+1 WHERE singleton', (gen,))
    codes = {e['name']: (e['set']['id'], e['set']['code']) for e in rb.get('/api/catalog/editions').json()['editions']}
    assert codes == {'Synthetic Leaver': ('syn01', ''), 'Synthetic Joiner': ('24344', 'OGN'), 'Synthetic Stayer': ('syn01', '')}
    assert rb.get(f"/api/catalog/editions/{leaver['editions'][0]}").json()['set']['code'] == ''
    assert rb.get('/api/catalog/sets').json() == [{'id': '24344', 'name': 'Origins Synthetic', 'code': 'OGN'},
                                                  {'id': 'syn01', 'name': 'Synthetic Set 900', 'code': ''}]


def test_each_read_runs_in_one_repeatable_read_snapshot(rb, monkeypatch):
    """Proves the snapshot applies: inside the connection the isolation level is repeatable read and a transaction is open."""
    from psycopg.pq import TransactionStatus
    from app.games.riftbound.catalog import browse
    seen = []

    class Spy:
        def __init__(self, conn):
            self.conn = conn

        def execute(self, sql, *args, **options):
            if not sql.startswith('SET TRANSACTION'):
                level = self.conn.execute('SHOW transaction_isolation').fetchone()['transaction_isolation']
                seen.append((level, self.conn.info.transaction_status))
            else:
                seen.append(sql)
            return self.conn.execute(sql, *args, **options)

    class Opened:
        def __enter__(self):
            self.opened = real()
            return Spy(self.opened.__enter__())

        def __exit__(self, *exc):
            return self.opened.__exit__(*exc)
    real = browse.connect
    monkeypatch.setattr(browse, 'connect', lambda: Opened())
    for path in PATHS:
        seen.clear()
        rb.get(path)
        assert seen[0] == 'SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY', path
        reads = seen[1:]
        assert len(reads) >= 1
        assert all(read == ('repeatable read', TransactionStatus.INTRANS) for read in reads), (path, reads)
    seen.clear()
    rb.get('/api/catalog/editions')
    assert len([x for x in seen if isinstance(x, tuple)]) == 2  # the list and the emptiness check share the snapshot
    seed(rb.url, NAMES)
    seen.clear()
    assert rb.get('/api/catalog/editions', q='kasia').json()['total'] == 2
    assert seen[0] == browse.SNAPSHOT and set(seen[1:]) == {('repeatable read', TransactionStatus.INTRANS)}


@pytest.mark.parametrize('params', [{'q': '\x00'}, {'q': 'a\x00b'}, {'set': '\x00'}, {'set': 'a\x00b'},
                                    {'q': 'x' * 121}, {'set': 'x' * 81}, {'page': 100001}, {'page': 0}, {'page': 'x'},
                                    *[{name: value} for name in ('type', 'domain') for value in ('a\x00b', 'x' * 81)],
                                    *[{name: value} for name in ('energy_min', 'energy_max', 'power_min', 'power_max')
                                      for value in (-1, 100, '1.5', 'x')]],
                         ids=['q-nul', 'q-nul-inside', 'set-nul', 'set-nul-inside', 'q-long', 'set-long', 'page-huge', 'page-zero', 'page-text',
                              *[f'{name}-{case}' for name in ('type', 'domain') for case in ('nul', 'long')],
                              *[f'{name}-{case}' for name in ('energy-min', 'energy-max', 'power-min', 'power-max')
                                for case in ('negative', 'huge', 'fraction', 'text')]])
def test_invalid_filters_are_422_not_500(rb, params):
    seed(rb.url, cards(1))
    assert rb.get('/api/catalog/editions', **params).status_code == 422


def test_filters_at_exactly_the_maximum_succeed(rb):
    seed(rb.url, cards(1))
    response = rb.get('/api/catalog/editions', q='x' * 120, set='y' * 80, page=100000, type='t' * 80, domain='d' * 80,
                      energy_min=99, energy_max=99, power_min=99, power_max=99)
    assert response.status_code == 200
    assert response.json() == {'editions': [], 'total': 0, 'pages': 1, 'catalog_empty': False}


def matches(rb, **params):
    """(name, finish) of every matching Edition; the total is checked against what is listed."""
    response = rb.get('/api/catalog/editions', **params)
    assert response.status_code == 200, response.text
    page = response.json()
    assert page['total'] == len(page['editions']) and page['catalog_empty'] is False
    return [(e['name'], e['finish']) for e in page['editions']]


FACT_CARDS = [
    ('Synthetic Dragon', '001/100', 'syn01', 'Synthetic Set 900', ('normal', 'foil'),
     {'types': ('Unit',), 'domains': ('Fury', 'Mind'), 'energy': 5, 'power': 2}),
    ('Synthetic Knight', '002/100', 'syn01', 'Synthetic Set 900', ('normal',),
     {'types': ('Gear', 'Unit'), 'domains': ('Order',), 'energy': 3, 'power': 0}),
    ('Alpha Sprite', 'P-7', '24344', 'Origins Synthetic', ('normal',),
     {'types': ('Spell',), 'domains': ('Mind',), 'energy': 0, 'power': 1}),
    ('Synthetic Field', '003/100', 'syn01', 'Synthetic Set 900', ('normal',), {'types': ('Battlefield',)}),
    ('Synthetic Unknown', '004/100', 'syn01', 'Synthetic Set 900', ('normal',)),
]
DRAGON, KNIGHT = [('Synthetic Dragon', 'foil'), ('Synthetic Dragon', 'normal')], [('Synthetic Knight', 'normal')]
SPRITE, FIELD, UNKNOWN = [('Alpha Sprite', 'normal')], [('Synthetic Field', 'normal')], [('Synthetic Unknown', 'normal')]


@pytest.mark.parametrize('params,expected', [
    ({}, SPRITE + DRAGON + FIELD + KNIGHT + UNKNOWN),
    ({'type': 'Unit'}, DRAGON + KNIGHT), ({'type': 'Gear'}, KNIGHT), ({'type': 'Battlefield'}, FIELD),
    ({'type': 'unit'}, []), ({'type': 'Uni'}, []), ({'type': 'Gear;Unit'}, []),
    ({'domain': 'Mind'}, SPRITE + DRAGON), ({'domain': 'Order'}, KNIGHT), ({'domain': 'Chaos'}, []),
    ({'energy_min': 0}, SPRITE + DRAGON + KNIGHT), ({'energy_min': 3}, DRAGON + KNIGHT), ({'energy_max': 3}, SPRITE + KNIGHT),
    ({'energy_max': 0}, SPRITE), ({'energy_max': 99}, SPRITE + DRAGON + KNIGHT),
    ({'energy_min': 3, 'energy_max': 3}, KNIGHT), ({'energy_min': 4, 'energy_max': 1}, []),
    ({'power_min': 1}, SPRITE + DRAGON), ({'power_max': 0}, KNIGHT), ({'power_min': 1, 'power_max': 1}, SPRITE),
    ({'type': 'Unit', 'domain': 'Mind'}, DRAGON), ({'type': 'Unit', 'energy_max': 4, 'power_max': 0}, KNIGHT),
    ({'domain': 'Mind', 'set': '24344'}, SPRITE), ({'domain': 'Mind', 'q': 'dragon'}, DRAGON),
    ({'energy_min': 1, 'power_max': 1}, KNIGHT), ({'type': 'Spell', 'q': 'knight'}, []),
], ids=lambda value: '-'.join(f'{k}={v}' for k, v in value.items()) or 'none' if isinstance(value, dict) else '')
def test_card_type_domain_and_cost_filters(rb, params, expected):
    seed(rb.url, FACT_CARDS)
    assert matches(rb, **params) == expected


def found(rb, q, **params):
    return [name for name, _ in matches(rb, q=q, **params)]


KAISA, SURVIVOR, IRELIA, REKSAI, MECH = (["Kai'Sa, Evolutionary", "Kai'Sa, Survivor"], ["Kai'Sa, Survivor"], ['Irelia, Fervent'],
                                         ["Rek'Sai, Void Burrower"], ['Mega-Mech'])


@pytest.mark.parametrize('expected,typed', [
    (KAISA, ("Kai'Sa", 'Kai’Sa', 'KAISA', 'kai sa', 'kai-sa')),
    (SURVIVOR, ("Kai'Sa, Survivor", 'kaisa survivor', 'KAI’SA SURVIVOR')),
    (IRELIA, ('Irelia, Fervent', 'irelia fervent')), (REKSAI, ("Rek'Sai", 'reksai')),
    (MECH, ('Mega-Mech', 'mega mech', 'MEGAMECH')),
    # A letter missing, then two swapped.
    (KAISA, ('kasia',)), (SURVIVOR, ('kaisa survivr', "Kai'Sa, Survivro")), (IRELIA, ('irela', 'IRELAI')),
    (REKSAI, ("Re'Sai", 'reskai')), (MECH, ('megmech', 'megamehc')),
    # Under five letters and digits, too far from every name, or no letters or digits at all.
    ([], ('kasi', 'blitzcrank', '!!!', '%', '_', '♀')),
    # A collector number holds the text as typed, punctuation too.
    (SURVIVOR, ('001', '001/167')), (MECH, ('p-7',)), (KAISA[:1], ('199*', '*')),
], ids=lambda value: value[0] if isinstance(value, tuple) else '')
def test_a_search_ignores_punctuation_and_finds_near_misses(rb, expected, typed):
    seed(rb.url, NAMES)
    assert {q: found(rb, q) for q in typed} == dict.fromkeys(typed, expected)


def test_a_visible_name_or_number_that_matches_lists_no_near_miss(rb):
    seed(rb.url, [('Irelia, Fervent', '009/100', 'old01', 'Old Synthetic Set', ('normal',))])  # not in the next generation
    near = ('Irelua, Synthetic', '001/100', 'syn01', 'Synthetic Set 900', ('normal',))
    seed(rb.url, [near])
    assert found(rb, 'irelia') == ['Irelua, Synthetic']
    seed(rb.url, [near, *NAMES])
    assert found(rb, 'irelia') == IRELIA and found(rb, 'irelka') == ['Irelia, Fervent', 'Irelua, Synthetic']
    seed(rb.url, [near, ('Synthetic Promo', 'IRELIA1', 'syn02', 'Synthetic Set 901', ('normal',))])
    assert found(rb, 'irelia') == ['Synthetic Promo'] and found(rb, 'irelia', set='syn01') == []


def test_filters_narrow_near_misses_and_never_cause_them(rb):
    _, made = seed(rb.url, [*NAMES, ('Irelua, Synthetic', '001/100', 'syn01', 'Synthetic Set 900', ('normal',))])
    assert found(rb, 'kasia', set='24344') == KAISA[:1]
    for params in ({'type': 'Unit'}, {'domain': 'Fury'}, {'legal_in': 'standard'}):
        assert found(rb, 'kasia', **params) == SURVIVOR, params
    assert found(rb, 'kasia', domain='Calm') == found(rb, 'kasia', energy_max=9) == []
    user = str(uuid4())
    holds(rb.url, user, [made[key]['editions'][0] for key in (("Kai'Sa, Evolutionary", '199*/298'), ('Irelua, Synthetic', '001/100'))])
    assert [e['name'] for e in owned_by(rb, user, q='kasia')['editions']] == KAISA[:1]
    assert owned_by(rb, user, q='kasia', legal_in='standard')['total'] == owned_by(rb, str(uuid4()), q='kasia')['total'] == 0
    # Irelia is spelled right, whatever this collector owns or filters, so it never finds Irelua.
    assert owned_by(rb, user, q='irelia')['total'] == 0 and owned_by(rb, user, q='irelka')['total'] == 1
    assert found(rb, 'irelia', set='syn01') == found(rb, 'irelia', legal_in='standard') == []


def test_near_misses_page_like_any_other_matches(rb):
    from app.games.riftbound.catalog.browse import PAGE_SIZE
    seed(rb.url, [*NAMES, *[(f'Irelia, Synthetic {n:02d}', f'{n:03d}/100', 'syn01', 'Synthetic Set 900', ('normal',))
                            for n in range(1, PAGE_SIZE + 2)]])
    near, exact = ([rb.get('/api/catalog/editions', q=q, page=page).json() for page in (1, 2, 3)] for q in ('irelai', 'irelia'))
    assert near == exact
    assert [(p['total'], p['pages'], len(p['editions'])) for p in near] == [(PAGE_SIZE + 2, 2, n) for n in (PAGE_SIZE, 2, 0)]


TYPES = ('Battlefield', 'Champion Unit', 'Gear', 'Legend', 'Rune', 'Signature Gear', 'Signature Spell', 'Signature Unit', 'Spell', 'Unit')


@pytest.mark.parametrize('chosen,found', [
    ('Unit', ('Champion Unit', 'Signature Unit', 'Unit')), ('Spell', ('Signature Spell', 'Spell')),
    ('Gear', ('Gear', 'Signature Gear')),
    *[(name, (name,)) for name in TYPES if name not in ('Unit', 'Spell', 'Gear')], ('Champion', ()), ('Signature', ())])
def test_a_broad_card_type_takes_in_its_subtypes_and_a_narrow_one_only_itself(rb, chosen, found):
    seed(rb.url, [(name, f'{n:03d}', 'syn01', 'Synthetic Set 900', ('normal',), {'types': (name,)}) for n, name in enumerate(TYPES)])
    listed = rb.get('/api/catalog/editions', type=chosen).json()['editions']
    assert [(e['name'], e['card_types']) for e in listed] == [(name, [name]) for name in found]
    assert rb.get('/api/catalog/facets').json()['card_types'] == list(TYPES)


def test_a_broad_card_type_works_with_every_other_filter_and_pages(rb):
    from app.games.riftbound.catalog.browse import PAGE_SIZE
    kinds = ('Unit', 'Champion Unit', 'Signature Unit', 'Spell')
    _, made = seed(rb.url, [
        (f'Synthetic {n:02d}', f'{n:03d}', f'syn0{n % 2}', f'Synthetic Set {n % 2}', ('normal',),
         {'types': (kinds[n % 4],), 'domains': (('Fury', 'Calm')[n // 4 % 2],), 'energy': n % 4, 'power': n // 4 % 3}) for n in range(40)])
    pages = [rb.get('/api/catalog/editions', type='Unit', page=page).json() for page in (1, 2)]
    assert [(p['total'], p['pages'], len(p['editions'])) for p in pages] == [(30, 2, PAGE_SIZE), (30, 2, 30 - PAGE_SIZE)]
    assert [e['name'] for p in pages for e in p['editions']] == [f'Synthetic {n:02d}' for n in range(40) if n % 4 != 3]
    names = lambda **params: [name for name, _ in matches(rb, type='Unit', **params)]  # noqa: E731
    assert names(domain='Fury', energy_min=1, power_max=0) == ['Synthetic 01', 'Synthetic 02', 'Synthetic 25', 'Synthetic 26']
    assert names(set='syn01', q='synthetic 1') == ['Synthetic 13', 'Synthetic 17']
    user = str(uuid4())
    holds(rb.url, user, [made[(f'Synthetic {n:02d}', f'{n:03d}')]['editions'][0] for n in (1, 2, 3)])
    assert [e['name'] for e in owned_by(rb, user, type='Unit')['editions']] == ['Synthetic 01', 'Synthetic 02']
    assert [e['name'] for e in owned_by(rb, user, type='Signature Unit')['editions']] == ['Synthetic 02']


def test_each_edition_carries_its_cards_facts_in_the_list_and_alone(rb):
    _, made = seed(rb.url, FACT_CARDS)
    facts = ('card_types', 'domains', 'energy_cost', 'power_cost')
    expected = {'Synthetic Dragon': (['Unit'], ['Fury', 'Mind'], 5, 2), 'Synthetic Knight': (['Gear', 'Unit'], ['Order'], 3, 0),
                'Alpha Sprite': (['Spell'], ['Mind'], 0, 1), 'Synthetic Field': (['Battlefield'], [], None, None),
                'Synthetic Unknown': ([], [], None, None)}
    listed = rb.get('/api/catalog/editions').json()['editions']
    assert {e['name']: tuple(e[key] for key in facts) for e in listed} == expected
    for edition in listed:
        assert rb.get(f"/api/catalog/editions/{edition['id']}").json().items() >= edition.items()


BIG = 10 ** 18  # six of these don't fit a bigint or a JavaScript number


def alone(rb, edition, user='synthetic-user'):
    path = f'/api/catalog/editions/{edition}'
    response = rb.http.get(path, headers=signed('GET', path, user=user))
    assert response.status_code == 200, response.text
    return response.json()


def test_one_edition_carries_might_rarity_and_readable_rules_text(rb):
    _, made = seed(rb.url, POPULATED)
    dragon = alone(rb, made[('Synthetic Dragon', '001/100')]['editions'][0])
    assert (dragon['might'], dragon['rarity']) == (4, 'Epic')
    assert dragon['rules_text'] == ['[TANK] (I must be assigned combat damage first.)', 'When you play me, choose one —', '• Draw 1.']


def test_one_edition_lists_every_visible_version_of_its_card_and_no_other_card(rb):
    from riftbound_catalog_seed import version
    old = version('Retired', '104/100')
    _, made = seed(rb.url, [*VERSIONS, (*old[:5], {**old[5], 'active': False}),
                            (*version('Gone', '105/100')[:5], {**old[5], 'tombstoned': True})])
    plain = made[(version('', '101/100')[0], '101/100')]['editions'][0]
    card = alone(rb, plain)
    assert len(card['editions']) == 25 and {e['name'].split(' (')[0] for e in card['editions']} == {version('', '')[0]}
    assert card['editions'][0]['id'] == plain  # the card without a label comes first
    assert not {'Retired', 'Gone'} & {e['name'].split('(')[-1].rstrip(')') for e in card['editions']}
    metal = alone(rb, made[(version('Metal) (Prize Wall', '')[0], '101/100')]['editions'][0])
    assert metal['editions'] == card['editions'] and metal['rarity'] == 'Promo'
    assert metal['rules_text'] == card['rules_text'] and 'Disclaimer' not in str(metal)
    path = f"/api/catalog/editions/{made[(old[0], '104/100')]['editions'][0]}"
    assert rb.get(path).status_code == 404


def test_copies_owned_on_one_edition_are_the_callers_own(rb):
    _, made = seed(rb.url, POPULATED)
    normal, foil = made[('Synthetic Dragon', '001/100')]['editions']
    alice, bob = str(uuid4()), str(uuid4())
    holds(rb.url, alice, [foil], copies=3 * BIG)
    holds(rb.url, bob, [normal, foil])

    def owned(user):
        card = alone(rb, normal, user)
        assert card['owned'] == {e['id']: e['owned'] for e in card['editions']}[normal]
        return {e['finish']: e['owned'] for e in card['editions']}
    assert owned(alice) == {'normal': '0', 'foil': str(6 * BIG)}
    assert owned(bob) == {'normal': '2', 'foil': '2'}
    assert owned(str(uuid4())) == {'normal': '0', 'foil': '0'}


def test_the_card_filters_narrow_the_callers_own_editions_and_page(rb):
    from app.games.riftbound.catalog.browse import PAGE_SIZE
    _, made = seed(rb.url, POPULATED)
    [knight], [third] = made[('Synthetic Knight', '002/100')]['editions'], made[('Synthetic Unit 03', '005/100')]['editions']
    user = str(uuid4())
    holds(rb.url, user, [knight, third])
    assert [e['id'] for e in owned_by(rb, user, energy_min=3, energy_max=3)['editions']] == [knight, third]
    assert [e['id'] for e in owned_by(rb, user, energy_min=3, domain='Body')['editions']] == [third]
    assert owned_by(rb, user, type='Spell') == {'editions': [], 'total': 0, 'pages': 1, 'catalog_empty': False}
    first, second = (rb.get('/api/catalog/editions', type='Unit', page=page).json() for page in (1, 2))  # 23 Units, 2 Dragons, the Champion Knight
    assert (first['total'], first['pages'], len(first['editions']), len(second['editions'])) == (26, 2, PAGE_SIZE, 2)


def test_facets_are_the_visible_cards_values_and_limits(rb):
    nothing = {'card_types': [], 'domains': [], 'energy_cost': None, 'power_cost': None}
    assert rb.get('/api/catalog/facets').json() == nothing
    hidden = {'types': ('Hidden',), 'domains': ('Hidden',), 'energy': 12, 'power': 9}
    seed(rb.url, [('Synthetic Old', '009/100', 'old01', 'Old Synthetic Set', ('normal',), hidden)])
    seed(rb.url, [*FACT_CARDS,
                  ('Synthetic Retired', '005/100', 'syn01', 'Synthetic Set 900', ('normal',), {**hidden, 'active': False}),
                  ('Synthetic Tombstoned', '006/100', 'syn01', 'Synthetic Set 900', ('normal',), {**hidden, 'tombstoned': True})])
    seed(rb.url, [('Synthetic Pending', '007/100', 'syn01', 'Synthetic Set 900', ('normal',), hidden)], activate=False)
    assert rb.get('/api/catalog/facets').json() == {
        'card_types': ['Battlefield', 'Gear', 'Spell', 'Unit'], 'domains': ['Fury', 'Mind', 'Order'],
        'energy_cost': {'min': 0, 'max': 5}, 'power_cost': {'min': 0, 'max': 2}}
    seed(rb.url, [('Synthetic Field', '003/100', 'syn01', 'Synthetic Set 900', ('normal',), {'types': ('Battlefield',)})])
    assert rb.get('/api/catalog/facets').json() == {**nothing, 'card_types': ['Battlefield']}


def test_natural_number_order_and_no_leaked_fields(rb):
    seed(rb.url, [(f'Synthetic Same', n, 'syn01', 'Synthetic Set 900', ('normal',)) for n in ('10/100', '2/100', '1/100')])
    rows = rb.get('/api/catalog/editions').json()['editions']
    assert [e['number'] for e in rows] == ['1/100', '2/100', '10/100']
    assert set(rows[0]) == {'id', 'printing_id', 'name', 'set', 'number', 'finish', 'art',
                            'card_types', 'domains', 'energy_cost', 'power_cost'}
    assert set(rows[0]['set']) == {'id', 'name', 'code'}


def test_the_entry_serves_only_health_and_the_riftbound_routes(rb, entry, monkeypatch):
    monkeypatch.delenv('DATABASE_URL')
    monkeypatch.delenv('INTERNAL_AUTH_SECRET')
    paths = sorted({row[1] for row in route_table(entry.app) if row[1].startswith('/api/')})
    assert paths == ['/api/art/{printing_id}/{size}', '/api/catalog/editions', '/api/catalog/editions/{edition_id}', '/api/catalog/facets',
                     '/api/catalog/sets',
                     '/api/collection-imports', '/api/collection-imports/current',
                     '/api/collection-imports/{import_id}/changes', '/api/collection-imports/{import_id}/left-out.csv',
                     '/api/collection-imports/{import_id}/rows', '/api/collection-imports/{import_id}/save',
                     '/api/collection-imports/{import_id}/skipped.csv',
                     '/api/collection/editions/{edition_id}', '/api/collection/holdings', '/api/collection/revision',
                     '/api/collection/sets', '/api/decks', '/api/decks/import', '/api/decks/import/review', '/api/decks/{deck_id}',
                     '/api/decks/{deck_id}/cost', '/api/decks/{deck_id}/cover', '/api/decks/{deck_id}/deck-list/changes',
                     '/api/decks/{deck_id}/exports/tcgplayer', '/api/decks/{deck_id}/exports/tcgplayer.txt',
                     '/api/decks/{deck_id}/format-checks',
                     '/api/decks/{deck_id}/pick-list',
                     '/api/decks/{deck_id}/pick-list/confirm', '/api/decks/{deck_id}/publication',
                     '/api/decks/{deck_id}/publication/visibility', '/api/decks/{deck_id}/text-export',
                     '/api/health', '/api/holdings/batch', '/api/location-tree',
                     '/api/location-tree/batch', '/api/location-tree/{location_id}', '/api/moves/manifests', '/api/moves/manifests/{manifest_id}',
                     '/api/moves/manifests/{manifest_id}/commit', '/api/moves/manifests/{manifest_id}/items',
                     '/api/moves/manifests/{manifest_id}/remove', '/api/moves/sort', '/api/moves/undo', '/api/moves/undo/{undo_id}',
                     '/api/prices/editions', '/api/public/art/{printing_ref}/{size}', '/api/public/decks/{token}',
                     '/api/public/decks/{token}/versions/{version}/cost',
                     '/api/public/decks/{token}/versions/{version}/format-checks',
                     '/api/publications', '/api/publications/{token}',
                     '/api/publications/{token}/visibility', '/api/settings', '/api/settings/preferences', '/api/settings/want-list-counting', '/api/want-list',
                     '/api/want-list/cost', '/api/want-list/exports/tcgplayer', '/api/want-list/exports/tcgplayer.txt']
    assert rb.http.get('/api/health').json() == {'status': 'ok'}
    assert rb.get('/api/catalog/sets').status_code == 200  # with no DATABASE_URL at all


def test_the_riftbound_entry_is_not_wired_into_pokemon_or_deploy_files():
    assert 'riftbound' not in (APP_DIR / 'main.py').read_text().lower()
    root = APP_DIR.parents[1]
    for name in ('docker-compose.yml', 'compose.prod.yml', 'compose.deploy.yml'):
        assert 'riftbound_main' not in (root / name).read_text()
    for path in (root / 'deploy').rglob('*'):
        if path.is_file():
            assert 'riftbound_main' not in path.read_text(errors='ignore'), path
    forbidden = ('app.games.pokemon', 'app.db', 'app.identity', 'app.main')
    for path in [*(APP_DIR / 'games' / 'riftbound').rglob('*.py'), APP_DIR / 'riftbound_main.py']:
        package = ['app', *path.relative_to(APP_DIR).parent.parts]
        for node in ast.walk(ast.parse(path.read_text())):
            if isinstance(node, ast.Import):
                names = [a.name for a in node.names]
            elif isinstance(node, ast.ImportFrom):
                base = '.'.join(package[:len(package) - (node.level - 1)]) if node.level else ''
                module = '.'.join(x for x in (base, node.module) if x)
                names = [module, *(f'{module}.{a.name}' for a in node.names)]
            else:
                continue
            assert not [n for n in names if any(n == f or n.startswith(f + '.') for f in forbidden)], (path, names)


def route_table(app):
    rows = []
    for route in app.routes:
        for item in (route.effective_route_contexts() if hasattr(route, 'effective_route_contexts') else [route]):
            rows.append([sorted(item.methods) if getattr(item, 'methods', None) else None, item.path, item.name])
    return rows


def test_riftbound_openapi_snapshot(entry):
    assert json.dumps(entry.app.openapi(), indent=1, sort_keys=True) == (CONTRACT / 'openapi.json').read_text()


def test_riftbound_route_table_snapshot(entry):
    assert route_table(entry.app) == json.loads((CONTRACT / 'routes.json').read_text())


def test_browser_scenarios_match_the_connected_spec(rb):
    from riftbound_catalog_seed import scenario
    with psycopg.connect(rb.url) as conn:
        assert conn.execute('SELECT count(*) FROM catalog_generation').fetchone()[0] == 0  # freshly wiped
    scenario(rb.url, 'populated')
    first = rb.get('/api/catalog/editions').json()
    assert (first['total'], first['pages'], first['catalog_empty']) == (29, 2, False)
    assert first['editions'][0]['name'] == 'Alpha Sprite' and len(first['editions']) == 24
    assert len(rb.get('/api/catalog/editions', page=2).json()['editions']) == 5
    assert rb.get('/api/catalog/facets').json() == {
        'card_types': ['Battlefield', 'Champion Unit', 'Spell', 'Unit'], 'domains': ['Body', 'Calm', 'Fury', 'Mind', 'Order'],
        'energy_cost': {'min': 0, 'max': 7}, 'power_cost': {'min': 0, 'max': 2}}
    versions = scenario(rb.url, 'versions')['editions']
    assert len(versions) == 18 and rb.get('/api/catalog/editions').json()['total'] == 26
    assert len(scenario(rb.url, 'names')['editions']) == rb.get('/api/catalog/editions').json()['total'] == 5
    made = scenario(rb.url, 'unaccepted')['editions']
    with psycopg.connect(rb.url) as conn:
        assert conn.execute('SELECT count(*) FROM catalog_generation').fetchone()[0] == 1
        assert conn.execute('SELECT active_generation FROM catalog_state').fetchone()[0] is None
    assert len(made) == 28
    for name in ('unaccepted', 'empty'):
        if name == 'empty':
            assert scenario(rb.url, 'empty') == {'editions': {}}
        page = rb.get('/api/catalog/editions').json()
        assert (page['catalog_empty'], page['total']) == (True, 0)
        if name == 'empty':
            assert rb.get('/api/catalog/sets').json() == []
    with pytest.raises(ValueError):
        scenario(rb.url, 'nope')


def test_the_seed_command_acts_only_on_the_exact_loopback_database_it_was_told(rb):
    from contextlib import nullcontext
    from urllib.parse import quote

    from psycopg.conninfo import conninfo_to_dict

    from riftbound_catalog_seed import checked_url
    parts = conninfo_to_dict(rb.url)  # the harness hands over a keyword string; the seed takes a URL
    name = parts['dbname']
    host = f"[{parts['host']}]" if ':' in parts['host'] else parts['host']  # an IPv6 authority needs brackets
    authority = f"{quote(parts['user'], safe='')}:{quote(parts['password'], safe='')}@{host}:{parts['port']}"
    good = f"postgresql://{authority}/{name}"
    env = {'RIFTBOUND_DATABASE_URL': good}
    checked = conninfo_to_dict(checked_url(name, env, prefix=''))  # a real connection reports the name
    assert checked['hostaddr'] in ('127.0.0.1', '::1')  # the checked connection and the writes use one numeric address
    assert {key: checked[key] for key in ('user', 'password', 'host', 'port', 'dbname')} == {
        key: parts[key] for key in ('user', 'password', 'host', 'port', 'dbname')}
    with pytest.raises(SystemExit):  # the pattern alone is not enough: the effective name must be the one given
        checked_url('tcg_rb_other', env)
    with pytest.raises(SystemExit):
        checked_url(name, env)  # the harness database is not a tcg_rb_* database
    for key in ('PGHOSTADDR', 'PGSERVICE'):  # a libpq variable that redirects the target is refused before connecting
        with pytest.raises(SystemExit):
            checked_url(name, {**env, key: 'x'}, prefix='')

    def never(_):
        raise AssertionError('connected before the URL was refused')

    def reporting(database):  # a connection whose server says it is another database
        class Result:
            fetchone = staticmethod(lambda: (database,))
        return lambda url: nullcontext(type('Conn', (), {'execute': staticmethod(lambda query: Result)}))
    base = 'postgresql://u:p@127.0.0.1:5432/tcg_rb_x'  # fixed inputs: nothing here depends on the harness host
    for url in (base + '?dbname=other', base + '?host=db.example.test', base + '?hostaddr=10.0.0.5',
                'postgresql://u:p@db.example.test:5432/tcg_rb_x', 'postgresql://u:p@10.0.0.5:5432/tcg_rb_x',
                'postgresql://u:p@127.0.0.1:5432,evil.example:5432/tcg_rb_x', base + '#options=-c%20search_path%3Devil',
                base + '#host=evil.example', 'postgresql://u:p@127.0.0.1:5432,5433/tcg_rb_x',
                'postgresql://u:p@127.0.0.1,127.0.0.1:5432/tcg_rb_x', 'postgresql://u:p@[::1]:5432,[::1]:5432/tcg_rb_x',
                'postgresql://u:p@127.0.0.1:5432/tcg_rb_y'):
        with pytest.raises(SystemExit):
            checked_url('tcg_rb_x', {'RIFTBOUND_DATABASE_URL': url}, connect=never)
    for url, address in ((base, '127.0.0.1'), ('postgresql://u:p@[::1]:5432/tcg_rb_x', '::1')):
        found = conninfo_to_dict(checked_url('tcg_rb_x', {'RIFTBOUND_DATABASE_URL': url}, reporting('tcg_rb_x')))
        assert found['hostaddr'] == address and found['dbname'] == 'tcg_rb_x'
    with pytest.raises(SystemExit):
        checked_url('tcg_rb_x', {'RIFTBOUND_DATABASE_URL': base}, reporting('postgres'))

    # localhost is looked up once and pinned: every address must be loopback, and the connection gets one numeric one.
    named = {'RIFTBOUND_DATABASE_URL': 'postgresql://u:p@localhost:5432/tcg_rb_x'}

    def resolving(*addresses):
        return lambda host, port, **kw: [(2, 1, 6, '', (address, 0)) for address in addresses]
    pinned = conninfo_to_dict(checked_url('tcg_rb_x', named, reporting('tcg_rb_x'),
                                        getaddrinfo=resolving('::1', '127.0.0.1'), probe=lambda address, port: None))
    assert pinned['host'] == 'localhost' and pinned['hostaddr'] == '127.0.0.1'
    for addresses in (('10.0.0.5',), ('127.0.0.1', '10.0.0.5'), ()):
        with pytest.raises(SystemExit):
            checked_url('tcg_rb_x', named, never, getaddrinfo=resolving(*addresses), probe=never)

    def unresolvable(*args, **kwargs):
        raise OSError('no such host')
    with pytest.raises(SystemExit):
        checked_url('tcg_rb_x', named, never, getaddrinfo=unresolvable)


# The seed's choice among several loopback addresses. None of these tests needs a database server.
def _seed_helpers():
    import errno
    import socket
    from contextlib import nullcontext

    from psycopg.conninfo import conninfo_to_dict

    import riftbound_catalog_seed as seed_module

    def resolving(*addresses):
        return lambda host, port, **kw: [(2, 1, 6, '', (address, 0)) for address in addresses]

    class Recorder:
        def __init__(self, database='tcg_rb_x', fail=None):
            self.probed, self.connected, self.database, self.fail = [], [], database, fail

        def probe(self, address, port):
            self.probed.append((address, port))
            outcome = self.fail(address) if self.fail else None
            if outcome:
                raise outcome

        def connect(self, url):
            self.connected.append(url)

            class Result:
                fetchone = staticmethod(lambda: (self.database,))
            return nullcontext(type('Conn', (), {'execute': staticmethod(lambda query: Result)}))
    return errno, socket, conninfo_to_dict, seed_module, resolving, Recorder


def _closed_loopback_port(family=None):
    import socket
    family = family or socket.AF_INET
    with socket.socket(family) as sock:
        sock.bind(('::1' if family == socket.AF_INET6 else '127.0.0.1', 0))
        return sock.getsockname()[1]  # closed again on exit: nothing listens there


NAMED = {'RIFTBOUND_DATABASE_URL': 'postgresql://u:SECRETPW@localhost:5433/tcg_rb_x'}


def test_the_seed_pins_the_first_loopback_address_that_does_not_refuse():
    errno, socket, parts, seed_module, resolving, Recorder = _seed_helpers()
    both = resolving('::1', '127.0.0.1')
    refuse = ConnectionRefusedError(errno.ECONNREFUSED, 'refused')

    rec = Recorder()  # the first (IPv4) candidate answers: no second probe, no second connection
    found = parts(seed_module.checked_url('tcg_rb_x', NAMED, rec.connect, getaddrinfo=both, probe=rec.probe))
    assert (found['hostaddr'], found['port'], rec.probed) == ('127.0.0.1', '5433', [('127.0.0.1', 5433)])
    assert len(rec.connected) == 1

    rec = Recorder(fail=lambda a: refuse if a == '127.0.0.1' else None)  # IPv4 refused, IPv6 accepted
    url = seed_module.checked_url('tcg_rb_x', NAMED, rec.connect, getaddrinfo=both, probe=rec.probe)
    assert parts(url)['hostaddr'] == '::1' and rec.probed == [('127.0.0.1', 5433), ('::1', 5433)]
    assert rec.connected == [url]  # the one check connection used exactly the returned string

    rec = Recorder(fail=lambda a: OSError(errno.ECONNREFUSED, 'refused'))  # plain OSError carrying ECONNREFUSED counts
    with pytest.raises(SystemExit) as stop:
        seed_module.checked_url('tcg_rb_x', NAMED, rec.connect, getaddrinfo=both, probe=rec.probe)
    assert rec.connected == [] and len(rec.probed) == 2  # all refused
    assert 'SECRETPW' not in str(stop.value) and 'postgresql://' not in str(stop.value)


def test_the_seed_stops_on_any_probe_or_connection_outcome_that_is_not_a_refusal():
    errno, socket, parts, seed_module, resolving, Recorder = _seed_helpers()
    both = resolving('::1', '127.0.0.1')
    for outcome in (socket.timeout('timed out'), OSError(errno.EADDRNOTAVAIL, 'x'), OSError(errno.ENETUNREACH, 'x')):
        rec = Recorder(fail=lambda a, outcome=outcome: outcome if a == '127.0.0.1' else None)
        with pytest.raises(SystemExit):
            seed_module.checked_url('tcg_rb_x', NAMED, rec.connect, getaddrinfo=both, probe=rec.probe)
        assert rec.probed == [('127.0.0.1', 5433)] and rec.connected == []  # never moves on to ::1

    for failure in (psycopg.OperationalError('password authentication failed for user "u" SECRETPW'),
                    psycopg.errors.QueryCanceled('timeout'),
                    psycopg.OperationalError('connection to server at "127.0.0.1", port 5433 failed: Connection refused')):
        rec = Recorder()

        def broken(url, failure=failure, rec=rec):
            rec.connected.append(url)
            raise failure
        with pytest.raises(SystemExit) as stop:  # includes a refusal that races in after the successful probe
            seed_module.checked_url('tcg_rb_x', NAMED, broken, getaddrinfo=both, probe=rec.probe)
        assert len(rec.connected) == 1 and rec.probed == [('127.0.0.1', 5433)]
        assert 'SECRETPW' not in str(stop.value) and 'u:' not in str(stop.value)

    rec = Recorder(database='postgres')  # answered, but as the wrong database
    with pytest.raises(SystemExit):
        seed_module.checked_url('tcg_rb_x', NAMED, rec.connect, getaddrinfo=both, probe=rec.probe)
    assert len(rec.connected) == 1 and rec.probed == [('127.0.0.1', 5433)]


def test_the_seed_probes_nothing_unless_every_address_is_loopback_and_there_are_several():
    errno, socket, parts, seed_module, resolving, Recorder = _seed_helpers()
    for addresses in (('127.0.0.1', '10.0.0.5'), ('::1', '2001:db8::1'), ('10.0.0.5',)):
        rec = Recorder()
        with pytest.raises(SystemExit):
            seed_module.checked_url('tcg_rb_x', NAMED, rec.connect, getaddrinfo=resolving(*addresses), probe=rec.probe)
        assert rec.probed == [] and rec.connected == []
    rec = Recorder()  # one candidate: connected as before, with no probe
    url = seed_module.checked_url('tcg_rb_x', NAMED, rec.connect, getaddrinfo=resolving('::1', '::1'), probe=rec.probe)
    assert parts(url)['hostaddr'] == '::1' and rec.probed == [] and rec.connected == [url]


def test_the_seed_probe_and_connection_use_the_same_default_port():
    errno, socket, parts, seed_module, resolving, Recorder = _seed_helpers()
    both = resolving('127.0.0.1', '::1')
    bare = {'RIFTBOUND_DATABASE_URL': 'postgresql://u:p@localhost/tcg_rb_x'}
    for environ, port in ((bare, '5432'), ({**bare, 'PGPORT': '6543'}, '6543')):
        rec = Recorder()
        url = seed_module.checked_url('tcg_rb_x', environ, rec.connect, getaddrinfo=both, probe=rec.probe)
        assert rec.probed == [('127.0.0.1', int(port))] and parts(url)['port'] == port  # the string names the port
    for bad in ('0', '99999', '5432,5433', 'x'):
        with pytest.raises(SystemExit):
            seed_module.checked_url('tcg_rb_x', {**bare, 'PGPORT': bad}, Recorder().connect, getaddrinfo=both,
                                    probe=Recorder().probe)


def test_the_seed_probe_sees_a_real_refusal_and_a_real_acceptance():
    errno, socket, parts, seed_module, resolving, Recorder = _seed_helpers()
    port = _closed_loopback_port()
    with pytest.raises(ConnectionRefusedError) as refused:
        seed_module.probe_address('127.0.0.1', port)
    assert refused.value.errno == errno.ECONNREFUSED
    with socket.socket() as listener:
        listener.bind(('127.0.0.1', 0))
        listener.listen()
        seed_module.probe_address('127.0.0.1', listener.getsockname()[1])  # no exception: it accepted
    # and psycopg itself reports the same refusal only as text, which is why the probe is separate
    with pytest.raises(psycopg.OperationalError) as text:
        psycopg.connect(host='localhost', hostaddr='127.0.0.1', port=port, dbname='x', user='u', connect_timeout=3)
    assert text.value.sqlstate is None and text.value.__cause__ is None

    try:  # a real IPv4 refusal with a real IPv6 listener: ::1 is chosen. Skipped where ::1 is unavailable.
        probe_socket = socket.socket(socket.AF_INET6)
        probe_socket.bind(('::1', 0))
    except OSError:
        pytest.skip('::1 is not available on this host')
    with probe_socket:
        probe_socket.listen()
        port = probe_socket.getsockname()[1]
        try:
            seed_module.probe_address('127.0.0.1', port)
            pytest.skip('something else listens on 127.0.0.1 at that port')
        except ConnectionRefusedError:
            pass
        assert seed_module.choose_address(['127.0.0.1', '::1'], port) == '::1'


# Format Standing (#959): the Deck check's own rules, which test_riftbound_format_evaluator.py holds to the check itself.

def in_standard(name, number, set_id='24819', **flags):
    return (name, number, set_id, f'Synthetic Set {set_id}', flags.pop('finishes', ('normal',)),
            {'types': ('Unit',), 'domains': ('Fury',), 'energy': 2, 'tags': (), **flags})


BANNED = {'key': 'called shot', 'identity': 'banned'}
STANDING_CARDS = [
    in_standard('Synthetic Legal', '001/167', identity='legal', finishes=('normal', 'foil')),
    in_standard('Synthetic Legal (Metal)', 'SP1/005', '24832', identity='legal'),  # a promo, in a set the rules don't list
    in_standard('Called Shot', '002/167', types=('Spell',), **BANNED),
    in_standard('Called Shot (Overnumbered)', '300/167', types=('Spell',), **BANNED),
    in_standard('Synthetic Promo', 'SP2/005', '24832'),
    ('Synthetic Unrecorded', '003/167', '24819', 'Synthetic Set 24819', ('normal',)),
    in_standard('Synthetic Held', '004/167', identity='held'), in_standard('Synthetic Held (Metal)', 'SP3/005', '24832', identity='held'),
]


@pytest.fixture
def standing_cards(rb):
    _, made = seed(rb.url, STANDING_CARDS)
    with psycopg.connect(rb.url) as conn:
        conn.execute("""INSERT INTO riftbound_held_card(source_id,group_id,card_sha256,printing_id,reasons,card)
            SELECT source_id,24819,repeat('a',64),id,'{held}','{}' FROM catalog_printing WHERE id=%s""",
                     (made[('Synthetic Held', '004/167')]['printing'],))
    yield made
    with psycopg.connect(rb.url) as conn:
        conn.execute('TRUNCATE riftbound_held_card')


def test_every_edition_of_a_card_carries_its_standing_and_a_ban_its_date(rb, standing_cards):
    def standings(name, number):
        card = alone(rb, standing_cards[(name, number)]['editions'][0])
        assert card['standing'] == next(e['standing'] for e in card['editions'] if e['id'] == card['id'])
        assert all(set(e['standing']) == {'standard'} for e in card['editions'])
        return [(e['name'], e['standing']['standard']['status'], e['standing']['standard']['reasons']) for e in card['editions']]
    since = standings('Called Shot', '002/167')[0][2]
    assert len(since) == 1 and since[0].startswith('Banned in Standard since ')
    assert standings('Called Shot', '002/167') == [('Called Shot', 'not_legal', since), ('Called Shot (Overnumbered)', 'not_legal', since)]
    assert standings('Synthetic Legal (Metal)', 'SP1/005') == [
        ('Synthetic Legal', 'legal', []), ('Synthetic Legal', 'legal', []), ('Synthetic Legal (Metal)', 'legal', [])]
    assert standings('Synthetic Promo', 'SP2/005') == [('Synthetic Promo', 'unknown', [])]
    assert standings('Synthetic Unrecorded', '003/167') == [('Synthetic Unrecorded', 'unknown', [])]


def test_legal_in_standard_lists_only_legal_cards_and_works_with_the_other_filters(rb, standing_cards):
    def names(**params):
        page = rb.get('/api/catalog/editions', legal_in='standard', **params).json()
        assert page['total'] == len(page['editions']) and not page['catalog_empty']
        return [e['name'] for e in page['editions']]
    held = alone(rb, standing_cards[('Synthetic Held', '004/167')]['editions'][0])
    assert held['standing']['standard'] == {'status': 'unknown', 'reasons': []}
    every = names()
    assert every == ['Synthetic Legal', 'Synthetic Legal', 'Synthetic Legal (Metal)']
    assert names(q='metal') == ['Synthetic Legal (Metal)'] and names(set='24819') == ['Synthetic Legal'] * 2
    assert names(type='Unit', domain='Fury', energy_min=2, energy_max=2) == every
    assert names(type='Spell') == names(domain='Mind') == names(energy_min=3) == []
    user, metal, called = str(uuid4()), *(standing_cards[key]['editions'][0] for key in (
        ('Synthetic Legal (Metal)', 'SP1/005'), ('Called Shot', '002/167')))
    holds(rb.url, user, [metal, called])
    assert [e['id'] for e in owned_by(rb, user, legal_in='standard')['editions']] == [metal]
    assert rb.get('/api/catalog/editions').json()['total'] == 9


def test_legal_in_standard_follows_a_hold_and_a_changed_fact_on_the_next_request(rb, standing_cards):
    def names():
        return [e['name'] for e in rb.get('/api/catalog/editions', legal_in='standard').json()['editions']]

    def change(sql, *params):
        with psycopg.connect(rb.url) as conn:
            assert conn.execute(sql, params).rowcount == 1
    plain, metal = (standing_cards[key]['printing'] for key in (('Synthetic Legal', '001/167'), ('Synthetic Legal (Metal)', 'SP1/005')))
    every = ['Synthetic Legal', 'Synthetic Legal', 'Synthetic Legal (Metal)']
    assert names() == every
    change("""INSERT INTO riftbound_held_card(source_id,group_id,card_sha256,printing_id,reasons,card)
        SELECT source_id,24832,repeat('b',64),id,'{held}','{}' FROM catalog_printing WHERE id=%s""", metal)
    assert names() == every[:2]
    change('DELETE FROM riftbound_held_card WHERE printing_id=%s', metal)
    assert names() == every
    change("UPDATE riftbound_card_facts SET card_types='{Spell}' WHERE printing_id=%s", plain)  # its two Printings disagree
    assert names() == []
    change("UPDATE riftbound_card_facts SET card_types='{Unit}' WHERE printing_id=%s", plain)
    assert names() == every


def test_legal_in_standard_pages_over_the_legal_cards(rb):
    from app.games.riftbound.catalog.browse import PAGE_SIZE
    seed(rb.url, [*[in_standard(f'Synthetic Unit {n:02d}', f'{n:03d}/167') for n in range(1, PAGE_SIZE + 2)],
                  ('Synthetic Aardvark', '100/167', '24819', 'Synthetic Set 24819', ('normal',))])
    first, second = (rb.get('/api/catalog/editions', legal_in='standard', page=page).json() for page in (1, 2))
    assert (first['total'], first['pages'], len(first['editions']), len(second['editions'])) == (PAGE_SIZE + 1, 2, PAGE_SIZE, 1)


@pytest.mark.parametrize('value', ['', 'expanded', 'Standard', 'true'])
def test_a_format_riftbound_does_not_have_is_refused(rb, value):
    assert rb.get('/api/catalog/editions', legal_in=value).status_code == 422
