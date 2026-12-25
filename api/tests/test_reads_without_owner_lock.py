"""Opening Collection, Decks or a Location link never waits behind a save (#916), through signed HTTP against PostgreSQL.

For an existing collector the page-load reads run in a read-only transaction and take no row lock, so they answer while
another connection holds the collector's owner row. A first call still makes the owner row, its profile and the root
Unsorted. Both games run, each on its own database.
"""
import os
from concurrent.futures import ThreadPoolExecutor
from time import monotonic, sleep
from uuid import uuid4

import psycopg
import pytest
from psycopg.conninfo import make_conninfo
from psycopg.rows import dict_row

from app.core.game_runtime import RootUnsorted
from app.core.inventory.location_tree import lock_tree_owner
from app.db import connect
from test_riftbound_catalog_read_api import entry, rb  # noqa: F401
from test_riftbound_catalog_track import admin, databases, fresh  # noqa: F401
from test_riftbound_inventory_writes import call, create, games, ok  # noqa: F401

URL_VARIABLE = {'pokemon': 'DATABASE_URL', 'riftbound': 'RIFTBOUND_DATABASE_URL'}
PAGE_READS = [(game, path) for game in ('pokemon', 'riftbound')
              for path in ('/api/settings/preferences', '/api/location-tree', '/api/decks')] + [('pokemon', '/api/settings')]
LOCK_WAIT = '-c lock_timeout=1000'


def url_with(game, options):
    return make_conninfo(game.url, options=options)


def new_deck(game, user, name):
    ok(call(game, 'POST', '/api/decks', user, {'name': name, 'idempotency_key': str(uuid4())}), 201)


def existing_collector(game):
    user = f'reads-{uuid4()}'
    ok(create(game, user, 'Binder'), 201)
    new_deck(game, user, 'Synthetic Deck')
    return user


def count(url, sql, user):
    with psycopg.connect(url) as conn:
        return conn.execute(sql, (user,)).fetchone()[0]


ROOTS = "SELECT count(*) FROM location WHERE owner_id=%s AND parent_id IS NULL AND name='Unsorted'"


@pytest.mark.parametrize('name,path', PAGE_READS)
def test_page_reads_run_read_only(games, monkeypatch, name, path):  # noqa: F811
    game = games[name]
    user = existing_collector(game)
    normal = ok(call(game, 'GET', path, user))
    monkeypatch.setenv(URL_VARIABLE[name], url_with(game, '-c default_transaction_read_only=on ' + LOCK_WAIT))
    assert ok(call(game, 'GET', path, user)) == normal


@pytest.mark.parametrize('name,path', PAGE_READS)
def test_page_reads_answer_while_the_owner_row_is_locked(games, monkeypatch, name, path):  # noqa: F811
    game = games[name]
    user = existing_collector(game)
    holder = psycopg.connect(game.url)
    try:
        assert holder.execute('SELECT 1 FROM inventory_owner WHERE user_id=%s FOR UPDATE', (user,)).fetchone()
        monkeypatch.setenv(URL_VARIABLE[name], url_with(game, LOCK_WAIT))
        ok(call(game, 'GET', path, user))
    finally:
        holder.close()


@pytest.mark.parametrize('name', ['pokemon', 'riftbound'])
def test_a_second_decks_page_takes_no_lock(games, monkeypatch, name):  # noqa: F811
    game = games[name]
    user = f'reads-{uuid4()}'
    for number in range(31):
        new_deck(game, user, f'Deck {number:02}')
    cursor = ok(call(game, 'GET', '/api/decks', user))['next_cursor']
    assert cursor
    read_only = url_with(game, '-c default_transaction_read_only=on ' + LOCK_WAIT)
    monkeypatch.setenv(URL_VARIABLE[name], read_only)
    assert [deck['name'] for deck in ok(call(game, 'GET', '/api/decks', user, cursor=cursor))['decks']] == ['Deck 30']
    monkeypatch.setenv(URL_VARIABLE[name], game.url)
    ok(create(game, user, 'Another Binder'), 201)
    monkeypatch.setenv(URL_VARIABLE[name], read_only)
    response = call(game, 'GET', '/api/decks', user, cursor=cursor)
    assert (response.status_code, response.json()['detail']['code']) == (409, 'INVENTORY_CHANGED')


def test_a_snapshot_keeps_its_revision_and_rows_together(games):  # noqa: F811
    from app.core.inventory.location_tree import location_rows, owner_snapshot

    game = games['pokemon']
    user = existing_collector(game)
    with owner_snapshot(connect, user, RootUnsorted.MANAGEABLE) as (conn, revision):
        made = ok(create(game, user, 'Committed during the read'), 201)
        assert made['owner_revision'] == revision + 1
        assert made['location']['name'] not in {row['name'] for row in location_rows(conn, user).values()}
        assert conn.execute('SELECT revision FROM inventory_owner WHERE user_id=%s', (user,)).fetchone()['revision'] == revision
    with owner_snapshot(connect, user, RootUnsorted.MANAGEABLE) as (conn, later):
        assert later == revision + 1
        assert made['location']['name'] in {row['name'] for row in location_rows(conn, user).values()}


@pytest.mark.parametrize('name', ['pokemon', 'riftbound'])
def test_a_first_read_waits_for_another_first_call(games, name):  # noqa: F811
    game = games[name]
    user = f'reads-{uuid4()}'
    holder = psycopg.connect(game.url, row_factory=dict_row)
    pool = ThreadPoolExecutor(1)
    try:
        lock_tree_owner(holder, user, RootUnsorted.MANAGEABLE)
        read = pool.submit(call, game, 'GET', '/api/location-tree', user)
        with psycopg.connect(game.url, autocommit=True) as watch:
            deadline = monotonic() + 10
            while not watch.execute("""SELECT 1 FROM pg_stat_activity WHERE wait_event_type='Lock'
                    AND %s=ANY(pg_blocking_pids(pid))""", (holder.info.backend_pid,)).fetchone():
                assert not read.done() and monotonic() < deadline, 'the first read never waited for the first call'
                sleep(0.01)
        holder.commit()
        tree = ok(read.result(timeout=10))
    finally:
        holder.close()
        pool.shutdown()
    assert [location['name'] for location in tree['locations']] == ['Unsorted']
    assert count(game.url, ROOTS, user) == 1
    assert count(game.url, 'SELECT count(*) FROM inventory_owner WHERE user_id=%s', user) == 1
    assert count(game.url, 'SELECT count(*) FROM collector_profile WHERE user_id=%s', user) == 1


@pytest.mark.parametrize('name', ['pokemon', 'riftbound'])
def test_a_read_gives_an_owner_who_never_had_a_location_one_unsorted(games, name):  # noqa: F811
    game = games[name]
    user = f'reads-{uuid4()}'
    with psycopg.connect(game.url) as conn:
        conn.execute('INSERT INTO inventory_owner (user_id) VALUES (%s)', (user,))
    for _ in range(2):
        tree = ok(call(game, 'GET', '/api/location-tree', user))
        assert [location['name'] for location in tree['locations']] == ['Unsorted']
        assert count(game.url, ROOTS, user) == 1


@pytest.mark.parametrize('name', ['pokemon', 'riftbound'])
def test_a_read_that_waited_does_not_remake_an_unsorted_deleted_meanwhile(games, name):  # noqa: F811
    game = games[name]
    user = f'reads-{uuid4()}'
    with psycopg.connect(game.url) as conn:
        conn.execute('INSERT INTO inventory_owner (user_id) VALUES (%s)', (user,))
    holder = psycopg.connect(game.url, row_factory=dict_row)
    pool = ThreadPoolExecutor(1)
    try:
        lock_tree_owner(holder, user, RootUnsorted.MANAGEABLE)
        read = pool.submit(call, game, 'GET', '/api/location-tree', user)
        with psycopg.connect(game.url, autocommit=True) as watch:
            deadline = monotonic() + 10
            while not watch.execute("""SELECT 1 FROM pg_stat_activity WHERE wait_event_type='Lock'
                    AND %s=ANY(pg_blocking_pids(pid))""", (holder.info.backend_pid,)).fetchone():
                assert not read.done() and monotonic() < deadline, 'the read never waited for the owner lock'
                sleep(0.01)
        # As delete_location leaves it: no Location, and its command recorded.
        holder.execute('DELETE FROM location WHERE owner_id=%s', (user,))
        holder.execute("INSERT INTO location_command(owner_id,request_key,request_digest,response) VALUES (%s,%s,'deleted','{}')",
                       (user, uuid4()))
        holder.commit()
        tree = ok(read.result(timeout=10))
    finally:
        holder.close()
        pool.shutdown()
    assert tree['locations'] == []
    assert count(game.url, ROOTS, user) == 0
