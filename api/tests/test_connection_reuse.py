"""The server reuses PostgreSQL connections, and nothing one piece of work did to a connection reaches the next (#931)."""
import os
import threading
from uuid import uuid4

import psycopg
import pytest
from fastapi.testclient import TestClient

from app import db as pokemon_db
from app import main, riftbound_main
from app.core import connection_reuse
from app.games.riftbound import db as riftbound_db
from test_game_runtime import signed
from test_riftbound_catalog_track import admin, databases, fresh  # noqa: F401  (fixtures)

GAMES = {'pokemon': (pokemon_db, main.app), 'riftbound': (riftbound_db, riftbound_main.app)}


@pytest.fixture
def url(monkeypatch):
    """The Riftbound module pointed at the test database: these tests use no table, only connections."""
    monkeypatch.setenv('RIFTBOUND_DATABASE_URL', os.environ['DATABASE_URL'])
    return os.environ['DATABASE_URL']


@pytest.fixture
def serving(url):
    """A game's connections as its running server has them, with no app work beside the test's."""
    riftbound_db.reuse.start()
    yield riftbound_db.connect
    riftbound_db.reuse.stop()


@pytest.fixture
def outside(url):
    with psycopg.connect(url, autocommit=True) as conn:
        yield conn


def pid(conn):
    return conn.info.backend_pid


def open_pids(outside, pids):
    return {row[0] for row in outside.execute('SELECT pid FROM pg_stat_activity WHERE pid=ANY(%s)', (list(pids),))}


def ended(outside, pids):
    """Wait for sessions the client has closed to leave the server."""
    outside.execute("""DO $$ BEGIN FOR i IN 1..200 LOOP
      EXIT WHEN NOT EXISTS (SELECT 1 FROM pg_stat_activity WHERE pid=ANY('{%s}'::int[]));
      PERFORM pg_sleep(0.05); PERFORM pg_stat_clear_snapshot(); END LOOP; END $$""" % ','.join(map(str, pids)))
    return not open_pids(outside, pids)


# ------------------------------------------------------------------ who reuses


@pytest.mark.parametrize('game', GAMES)
def test_requests_are_answered_on_connections_the_server_already_holds(game, fresh, monkeypatch, outside):  # noqa: F811
    monkeypatch.setenv('INTERNAL_AUTH_SECRET', 'k' * 40)
    monkeypatch.setenv('RIFTBOUND_INTERNAL_AUTH_SECRET', 'k' * 40)
    monkeypatch.setenv('RIFTBOUND_DATABASE_URL', fresh[0])
    module, app = GAMES[game]
    user = str(uuid4())

    def read():
        path = '/api/location-tree'
        assert client.get(path, headers=signed('GET', path, user=user, secret='k' * 40)).status_code == 200

    with TestClient(app) as client:
        for thread in threading.enumerate():  # the start-up work, which uses connections too
            if thread.name in ('rule-rollout', 'format-standing'):
                thread.join(60)
        read()
        with module.connect() as conn:
            held = pid(conn)
        before = outside.execute('SELECT query_start FROM pg_stat_activity WHERE pid=%s', (held,)).fetchone()
        for _ in range(3):
            read()
        after = outside.execute('SELECT query_start FROM pg_stat_activity WHERE pid=%s', (held,)).fetchone()
        assert before and after and after > before
    assert ended(outside, [held])


@pytest.mark.parametrize('game', GAMES)
def test_outside_a_server_every_connection_ends_with_its_block(game, url, outside):
    module, _ = GAMES[game]
    with module.connect() as conn:
        used = pid(conn)
        assert open_pids(outside, [used])
    assert conn.closed and ended(outside, [used])


def test_reuse_is_off_until_a_server_turns_it_on(url, outside):
    """On a stock no server has touched, as a script or an import child has it."""
    with connection_reuse.ConnectionReuse(max_idle=5).connect(url) as conn:
        used = pid(conn)
    assert conn.closed and ended(outside, [used])


def test_a_stopped_server_keeps_nothing(serving, outside):
    idle, running = serving(), serving()
    pids = [pid(idle), pid(running)]
    with idle:
        pass
    assert not idle.closed
    with running:
        riftbound_db.reuse.stop()
        assert running.execute('SELECT 1 AS one').fetchone() == {'one': 1}
    with serving() as late:
        pids.append(pid(late))
    assert idle.closed and running.closed and late.closed and ended(outside, pids)


# ------------------------------------------------------------------ what the next work finds


def raises(sql):
    def work(conn):
        with pytest.raises(psycopg.Error):
            conn.execute(sql)
    return work


def setting(**values):
    def work(conn):
        for name, value in values.items():
            setattr(conn, name, value)
    return work


def runs(*statements):
    def work(conn):
        for statement in statements:
            conn.execute(statement)
        conn.commit()
    return work


STATE = """SELECT current_setting('transaction_isolation') AS isolation, current_setting('transaction_read_only') AS read_only,
  current_setting('transaction_deferrable') AS deferrable, current_setting('lock_timeout') AS lock_timeout,
  current_setting('statement_timeout') AS statement_timeout, current_setting('search_path') AS search_path,
  current_setting('work_mem') AS work_mem, current_user AS role, to_regclass('pg_temp.left_behind') AS temp_table,
  (SELECT count(*) FROM pg_locks WHERE pid=pg_backend_pid() AND locktype='advisory') AS locks,
  (SELECT count(*) FROM pg_prepared_statements WHERE name='left_behind') AS prepared,
  (SELECT count(*) FROM pg_cursors WHERE name='left_behind') AS cursors,
  (SELECT count(*) FROM pg_listening_channels()) AS channels, now()=statement_timestamp() AS new_transaction"""


@pytest.mark.parametrize('work', [
    pytest.param(runs('SELECT pg_advisory_lock(931001)'), id='session-lock'),
    pytest.param(runs("SET lock_timeout='1s'", "SET statement_timeout='7s'", "SET work_mem='1MB'"), id='settings'),
    pytest.param(runs('SET SESSION CHARACTERISTICS AS TRANSACTION ISOLATION LEVEL SERIALIZABLE, READ ONLY'), id='characteristics'),
    pytest.param(runs('SET search_path=pg_catalog'), id='search-path'),
    pytest.param(runs('SET ROLE pg_read_all_data'), id='role'),
    pytest.param(runs('CREATE TEMP TABLE left_behind(id int)'), id='temp-table'),
    pytest.param(runs('PREPARE left_behind AS SELECT 1'), id='prepared-statement'),
    pytest.param(runs('DECLARE left_behind CURSOR WITH HOLD FOR SELECT 1'), id='cursor'),
    pytest.param(runs('LISTEN left_behind'), id='listen'),
    pytest.param(setting(isolation_level=psycopg.IsolationLevel.REPEATABLE_READ), id='isolation-level'),
    pytest.param(setting(read_only=True), id='read-only'),
    pytest.param(setting(isolation_level=psycopg.IsolationLevel.SERIALIZABLE, read_only=True, deferrable=True), id='deferrable'),
    pytest.param(raises('SELECT 1/0'), id='failed-transaction'),
])
def test_the_next_work_gets_the_same_session_as_new(serving, url, outside, work):
    with psycopg.connect(url, row_factory=psycopg.rows.dict_row) as conn:
        new = conn.execute(STATE).fetchone()
    with serving() as conn:
        used = pid(conn)
        work(conn)
    assert not outside.execute("SELECT 1 FROM pg_locks WHERE pid=%s AND locktype='advisory'", (used,)).fetchone()
    with serving() as conn:
        assert pid(conn) == used
        assert conn.execute(STATE).fetchone() == new


def test_a_query_every_request_runs_keeps_working(serving):
    """psycopg prepares a query it has seen five times on a connection, and the reset between leases drops it."""
    for number in range(12):
        with serving() as conn:
            assert conn.execute('SELECT %s::int AS n', (number,)).fetchone() == {'n': number}


def test_work_that_raises_is_rolled_back_and_work_that_ends_is_committed(serving, outside):
    outside.execute("SET lock_timeout='5s'")  # so an insert that never ended fails the test instead of hanging it
    outside.execute('DROP TABLE IF EXISTS reuse_probe')
    outside.execute('CREATE TABLE reuse_probe(name text)')
    try:
        pids = set()
        for name in ('kept', 'kept on the reused connection'):
            with serving() as conn:
                pids.add(pid(conn))
                conn.execute('INSERT INTO reuse_probe VALUES (%s)', (name,))
        assert len(pids) == 1
        with pytest.raises(LookupError), serving() as conn:
            conn.execute("INSERT INTO reuse_probe VALUES ('dropped')")
            raise LookupError
        with serving() as conn:
            assert conn.execute('SELECT name FROM reuse_probe').fetchall() == [
                {'name': 'kept'}, {'name': 'kept on the reused connection'}]
    finally:
        outside.execute('DROP TABLE reuse_probe')


def test_connections_with_different_options_or_databases_are_not_exchanged(serving, monkeypatch, url):
    with serving() as conn:
        plain = pid(conn)
    with serving(options='-c lock_timeout=5000') as conn:
        optioned = pid(conn)
        assert conn.execute('SHOW lock_timeout').fetchone() == {'lock_timeout': '5s'}
    with serving() as conn:
        assert pid(conn) == plain
    with serving(options='-c lock_timeout=5000') as conn:
        assert pid(conn) == optioned
        assert conn.execute('SHOW lock_timeout').fetchone() == {'lock_timeout': '5s'}  # still there after the reset
    monkeypatch.setenv('RIFTBOUND_DATABASE_URL', psycopg.conninfo.make_conninfo(url, dbname='postgres'))
    with serving() as conn:
        assert conn.info.dbname == 'postgres'


def test_a_maintenance_connection_ends_with_its_work(serving, outside):
    """Autocommit connections hold session locks that their holders release by closing."""
    with serving(autocommit=True) as conn:
        used = pid(conn)
    assert conn.closed and ended(outside, [used])
    conn = serving(autocommit=True)
    conn.close()
    assert conn.closed


def test_a_connection_its_work_closed_is_not_handed_out(serving):
    with serving() as conn:
        used = pid(conn)
        conn.close()
    with serving() as conn:
        assert pid(conn) != used


# ------------------------------------------------------------------ lost servers, bursts and age


def test_connections_the_server_ended_while_idle_fail_no_work(serving, outside):
    """As after a database restart: every kept connection is dead, and none may reach a request."""
    held = [serving() for _ in range(8)]
    pids = [pid(conn) for conn in held]
    for conn in held:
        with conn:
            pass
    outside.execute('SELECT pg_terminate_backend(pid) FROM unnest(%s::int[]) pid', (pids,))
    assert ended(outside, pids)
    for _ in range(12):
        with serving() as conn:
            assert conn.execute('SELECT 1 AS one').fetchone() == {'one': 1}
            assert pid(conn) not in pids


def test_work_whose_connection_dies_fails_alone(serving, outside):
    with pytest.raises(psycopg.OperationalError), serving() as conn:
        outside.execute('SELECT pg_terminate_backend(%s)', (pid(conn),))
        assert ended(outside, [pid(conn)])
        conn.execute('SELECT 1')
    with serving() as conn:
        conn.execute('SELECT 1')


def test_an_error_in_the_work_is_not_hidden_by_the_connection_dying_too(serving, outside):
    with pytest.raises(LookupError), serving() as conn:
        conn.execute('SELECT 1')
        outside.execute('SELECT pg_terminate_backend(%s)', (pid(conn),))
        assert ended(outside, [pid(conn)])
        raise LookupError


def test_unanswered_sends_fail_within_seconds(serving):
    with serving() as conn:
        assert conn.info.get_parameters()['tcp_user_timeout'] == '10000'


def test_a_transaction_opened_after_the_block_reaches_no_other_work(serving):
    with serving() as mine:
        pass
    mine.execute('SELECT 1')  # opens a transaction nobody will end
    with serving() as other:
        assert other is not mine and mine.closed


def test_a_connection_whose_block_ends_twice_is_not_shared(serving):
    with serving() as mine:
        pass
    with mine:
        pass
    with serving() as one, serving() as two:
        assert one is not two


def test_work_never_waits_for_a_connection_and_a_burst_leaves_a_bounded_number(serving, outside):
    """More at once than are kept, all held together: the nesting that would deadlock a pool work waits on."""
    held = [serving() for _ in range(riftbound_db.reuse.max_idle + 5)]
    pids = [pid(conn) for conn in held]
    assert len(set(pids)) == len(held)
    for conn in held:
        with conn:
            conn.execute('SELECT 1')
    closed = [used for conn, used in zip(held, pids) if conn.closed]
    assert len(closed) == 5 and ended(outside, closed)
    assert len(open_pids(outside, pids)) == riftbound_db.reuse.max_idle


def test_idle_connections_close_once_a_burst_is_over(serving, outside, monkeypatch):
    held = [serving() for _ in range(3)]
    for conn in held:
        with conn:
            pass
    monkeypatch.setattr(connection_reuse, 'IDLE_SECONDS', 0.0)
    with serving():
        assert all(conn.closed for conn in held)


def test_an_old_connection_is_replaced(serving, monkeypatch):
    with serving() as conn:
        monkeypatch.setattr(connection_reuse, 'MAX_AGE_SECONDS', 0.0)
    assert conn.closed
