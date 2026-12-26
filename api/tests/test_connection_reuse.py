"""The server reuses PostgreSQL connections, and nothing one piece of work did to a connection reaches the next (#931)."""
import os
import re
import threading
from pathlib import Path
from uuid import UUID, uuid4

import psycopg
import pytest
from psycopg.adapt import PyFormat, Transformer
from fastapi.testclient import TestClient

from app import db as pokemon_db
from app import main, riftbound_main
from app.core import connection_reuse
from app.core.catalog.card_facts import CARD_FACTS, CARD_FACTS_KEPT, SORT_FACTS, SORT_FACTS_KEPT, card_facts, sort_facts
from app.games.pokemon.decks.line_display import DISPLAY_KEPT, DISPLAY_QUERY, read_line_display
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


SETTINGS = 'SELECT name, setting, source FROM pg_settings ORDER BY name'
STATE = """SELECT current_user AS role, session_user AS login, coalesce(current_setting('tcg.left_behind', true), '') AS own_setting,
  now()=statement_timestamp() AS new_transaction,
  (SELECT count(*) FROM pg_locks WHERE pid=pg_backend_pid() AND locktype='advisory') AS locks,
  (SELECT count(*) FROM pg_prepared_statements WHERE name NOT LIKE '\\_pg3\\_%%') AS prepared_by_hand,
  (SELECT count(*) FROM pg_cursors WHERE name<>'') AS cursors,
  (SELECT count(*) FROM pg_listening_channels()) AS channels,
  (SELECT count(*) FROM pg_class WHERE relnamespace=pg_my_temp_schema()) AS temp_relations,
  (SELECT count(*) FROM pg_proc WHERE pronamespace=pg_my_temp_schema()) AS temp_functions,
  (SELECT count(*) FROM pg_type WHERE typnamespace=pg_my_temp_schema()) AS temp_types"""


def state(conn):
    """Everything the server can tell about a session that a new one would not have."""
    found = conn.execute(STATE, prepare=False).fetchone()
    found['settings'] = conn.execute(SETTINGS, prepare=False).fetchall()
    found['client'] = (conn.isolation_level, conn.read_only, conn.deferrable, conn.autocommit)
    try:
        found['last_sequence_value'] = conn.execute('SELECT lastval() AS value', prepare=False).fetchone()['value']
    except psycopg.errors.ObjectNotInPrerequisiteState:
        found['last_sequence_value'] = None
    conn.rollback()
    return found


def new_state(url):
    with psycopg.connect(url, row_factory=psycopg.rows.dict_row) as conn:
        return state(conn)


# What work can leave behind, and the step of the reset that takes it away. None: psycopg's own settings, or a rollback.
LEFT_BEHIND = {
    'cursor': ('CLOSE ALL', runs('DECLARE left_behind CURSOR WITH HOLD FOR SELECT 1')),
    'session-authorization': ('SET SESSION AUTHORIZATION DEFAULT', runs('SET SESSION AUTHORIZATION pg_read_all_data')),
    'role': ('SET SESSION AUTHORIZATION DEFAULT', runs('SET ROLE pg_read_all_data')),
    'settings': ('RESET ALL', runs("SET lock_timeout='1s'", "SET statement_timeout='7s'", "SET work_mem='1MB'")),
    'own-setting': ('RESET ALL', runs("SELECT set_config('tcg.left_behind', 'on', false)")),
    'characteristics': ('RESET ALL', runs('SET SESSION CHARACTERISTICS AS TRANSACTION ISOLATION LEVEL SERIALIZABLE, READ ONLY')),
    'search-path': ('RESET ALL', runs('SET search_path=pg_catalog')),
    'listen': ('UNLISTEN *', runs('LISTEN left_behind')),
    'session-lock': ('SELECT pg_advisory_unlock_all()', runs('SELECT pg_advisory_lock(931001)')),
    'shared-session-lock': ('SELECT pg_advisory_unlock_all()', runs('SELECT pg_advisory_lock_shared(931002, 1)')),
    'temp-table': ('DISCARD TEMP', runs('CREATE TEMP TABLE left_behind(id int)')),
    'temp-function': ('DISCARD TEMP', runs('CREATE FUNCTION pg_temp.left_behind() RETURNS int LANGUAGE sql AS $$SELECT 1$$')),
    'temp-type': ('DISCARD TEMP', runs("CREATE TYPE pg_temp.left_behind_kind AS ENUM ('a')")),
    'sequence': ('DISCARD SEQUENCES', runs('CREATE SEQUENCE IF NOT EXISTS reuse_numbers', "SELECT nextval('reuse_numbers')")),
    'isolation-level': (None, setting(isolation_level=psycopg.IsolationLevel.REPEATABLE_READ)),
    'read-only': (None, setting(read_only=True)),
    'deferrable': (None, setting(isolation_level=psycopg.IsolationLevel.SERIALIZABLE, read_only=True, deferrable=True)),
    'failed-transaction': (None, raises('SELECT 1/0')),
    'nothing': (None, runs('SELECT 1')),
}


@pytest.fixture
def numbers(outside):
    yield
    outside.execute('DROP SEQUENCE IF EXISTS reuse_numbers')


def everything(conn):
    for name, (step, work) in LEFT_BEHIND.items():
        if step and name not in ('session-authorization', 'role', 'search-path', 'characteristics'):
            work(conn)
    runs('SET search_path=pg_catalog', 'SET ROLE pg_read_all_data')(conn)


@pytest.mark.parametrize('work', [*(work for _, work in LEFT_BEHIND.values()), everything], ids=[*LEFT_BEHIND, 'everything'])
def test_the_next_work_gets_the_same_session_as_new(serving, url, outside, numbers, work):
    with serving() as conn:
        used = pid(conn)
        work(conn)
    assert not outside.execute("SELECT 1 FROM pg_locks WHERE pid=%s AND locktype='advisory'", (used,)).fetchone()
    with serving() as conn:
        assert pid(conn) == used
        assert state(conn) == new_state(url)


@pytest.mark.parametrize('name', [name for name, (step, _) in LEFT_BEHIND.items() if step])
def test_the_comparison_notices_each_thing_the_reset_takes_away(serving, url, numbers, monkeypatch, name):
    """Without the step that clears it, the state differs: the test above can't pass by not looking."""
    step, work = LEFT_BEHIND[name]
    monkeypatch.setattr(connection_reuse, 'RESET', tuple(other for other in connection_reuse.RESET if other != step))
    with serving() as conn:
        work(conn)
    with serving() as conn:
        assert state(conn) != new_state(url)
        conn.close()


def test_the_reset_leaves_what_discard_all_leaves(serving, url, numbers):
    """Anything PostgreSQL itself clears and this reset does not shows up here, whichever of the session's views it is in."""
    with psycopg.connect(url, row_factory=psycopg.rows.dict_row) as conn:
        everything(conn)
        conn.autocommit = True
        conn.execute('DISCARD ALL')
        conn.autocommit = False
        discarded = state(conn)
    with serving() as conn:
        everything(conn)
    with serving() as conn:
        assert state(conn) == discarded


def test_the_reset_was_written_for_this_postgresql(outside):
    """DISCARD ALL grows with PostgreSQL: it learned about sequences in 9.4. On a new major version, compare RESET with the steps
    its documentation lists for DISCARD ALL, then change the number here."""
    assert outside.info.server_version // 10000 == 16


def test_no_code_prepares_statements_by_hand():
    """The reset keeps prepared statements, so only psycopg's own, which hold no values, may exist."""
    found = [str(path) for path in Path(main.__file__).parent.rglob('*.py')
             if re.search(r"""['"]\s*(PREPARE|EXECUTE)\s+\w+\s*(\(|AS\b|['"])""", path.read_text())]
    assert found == []


@pytest.mark.parametrize('broken', ['SELECT 1/0', 'SELECT pg_terminate_backend(pg_backend_pid())', "SET LOCAL statement_timeout='1ms'; SELECT pg_sleep(1)"],
                         ids=['error', 'dropped', 'timeout'])
@pytest.mark.parametrize('at', [0, 4, 7], ids=['first', 'middle', 'last'])
def test_a_connection_whose_reset_fails_is_closed(serving, url, outside, monkeypatch, broken, at):
    steps = list(connection_reuse.RESET)
    with monkeypatch.context() as patch:
        patch.setattr(connection_reuse, 'RESET', (*steps[:at], broken, *steps[at:]))
        with serving() as conn:
            used = pid(conn)
            runs('SET ROLE pg_read_all_data', 'SELECT pg_advisory_lock(931001)')(conn)
        assert conn.closed and ended(outside, [used])
    with serving() as conn:
        assert pid(conn) != used and state(conn) == new_state(url)


def test_a_reset_that_fails_outside_postgresql_closes_the_connection_too(serving, monkeypatch):
    with monkeypatch.context() as patch:
        patch.setattr(connection_reuse, 'RESET', (None,))
        with serving() as conn:
            pass
    assert conn.closed


def cancelled(conn):
    timer = threading.Timer(0.2, conn.cancel_safe)
    timer.start()
    try:
        conn.execute('SELECT pg_sleep(20)')
    finally:
        timer.join()


def timed_out(conn):
    conn.execute("SET LOCAL statement_timeout='50ms'")
    conn.execute('SELECT pg_sleep(20)')


@pytest.mark.parametrize('fails', [cancelled, timed_out, lambda conn: conn.execute('SELECT 1/0')], ids=['cancelled', 'timed-out', 'error'])
def test_work_that_fails_leaves_nothing_to_the_next(serving, url, numbers, fails):
    with pytest.raises(psycopg.Error), serving() as conn:
        used = pid(conn)
        everything(conn)
        conn.execute('CREATE TEMP TABLE secrets AS SELECT 1 AS id')
        fails(conn)
    with serving() as conn:
        assert pid(conn) == used and state(conn) == new_state(url)


def prepared(conn):
    return {row['statement'] for row in conn.execute('SELECT statement FROM pg_prepared_statements', prepare=False)}


def test_only_a_query_that_asks_for_it_keeps_its_plan(serving):
    for number in range(12):
        with serving() as conn:
            assert conn.execute('SELECT %s::int AS n', (number,)).fetchone() == {'n': number}
            assert conn.execute('SELECT %s::int AS kept', (number,), prepare=True).fetchone() == {'kept': number}
    with serving() as conn:
        assert prepared(conn) == {'SELECT $1::int AS kept'}


def test_a_long_list_of_ids_is_planned_each_time():
    limit = connection_reuse.KEPT_IDS
    assert [connection_reuse.keep_plan(ids) for ids in (None, [1], [1] * limit, [1] * (limit + 1))] == [False, True, True, False]


def test_a_kept_plan_is_used_for_a_single_card(serving, outside):
    """PostgreSQL tries five new plans first. It goes on planning for one card if it can tell how short the list is."""
    outside.execute('DROP TABLE IF EXISTS reuse_cards')
    outside.execute("""CREATE TABLE reuse_cards(id uuid PRIMARY KEY);
        INSERT INTO reuse_cards SELECT gen_random_uuid() FROM generate_series(1,5000); ANALYZE reuse_cards""")
    query = 'SELECT a.id FROM reuse_cards a JOIN reuse_cards b ON b.id=a.id JOIN reuse_cards c ON c.id=b.id WHERE a.id=ANY(%s)'
    try:
        card = outside.execute('SELECT id FROM reuse_cards LIMIT 1').fetchone()[0]
        for text, shared in ((query, 0), (connection_reuse.kept(query), 3)):
            for _ in range(8):
                with serving() as conn:
                    assert conn.execute(text, ([card],), prepare=True).fetchall() == [{'id': card}]
            with serving() as conn:
                plans = conn.execute('SELECT generic_plans FROM pg_prepared_statements ORDER BY prepare_time DESC LIMIT 1', prepare=False).fetchone()
                assert plans == {'generic_plans': shared}
    finally:
        outside.execute('DROP TABLE reuse_cards')


@pytest.mark.parametrize('read,long,short', [(card_facts, CARD_FACTS, CARD_FACTS_KEPT), (sort_facts, SORT_FACTS, SORT_FACTS_KEPT),
                                             (read_line_display, DISPLAY_QUERY, DISPLAY_KEPT)], ids=['card', 'card order', 'deck line'])
def test_only_a_short_list_of_cards_hides_its_length(read, long, short):
    asked = []

    class Conn:
        def execute(self, query, params, prepare):
            asked.append((query, prepare))
            return self

        def fetchall(self):
            return []

        def __iter__(self):
            return iter(())

    for cards in (1, connection_reuse.KEPT_IDS, connection_reuse.KEPT_IDS + 1):
        assert read(Conn(), [uuid4() for _ in range(cards)]) == {}
    assert asked == [(short, True), (short, True), (long, False)] and short != long


def test_a_temporary_table_made_again_is_read_afresh(serving):
    for number in range(8):
        with serving() as conn:
            conn.execute('CREATE TEMP TABLE some_work ON COMMIT DROP AS SELECT %s::int AS n', (number,))
            assert conn.execute('SELECT n FROM some_work WHERE n>=%s', (0,), prepare=True).fetchall() == [{'n': number}]


@pytest.fixture
def table(outside):
    outside.execute('DROP TABLE IF EXISTS reuse_probe')
    outside.execute("CREATE TABLE reuse_probe(name text); INSERT INTO reuse_probe VALUES ('a')")
    yield 'reuse_probe'
    outside.execute('DROP TABLE reuse_probe')


def test_a_migration_reaches_a_kept_plan(serving, outside, table):
    """A new column and a new index change nothing for a query that names its columns."""
    query = 'SELECT name FROM reuse_probe WHERE name=%s'
    for change in ('ALTER TABLE reuse_probe ADD COLUMN more int', 'CREATE INDEX reuse_probe_name ON reuse_probe(name)', 'DROP INDEX reuse_probe_name',
                   'ALTER TABLE reuse_probe DROP COLUMN more', 'ANALYZE reuse_probe', "UPDATE reuse_probe SET name='a'"):
        for _ in range(8):
            with serving() as conn:
                assert conn.execute(query, ('a',), prepare=True).fetchall() == [{'name': 'a'}]
        outside.execute(change)
    with serving() as conn:
        assert conn.execute(query, ('a',), prepare=True).fetchall() == [{'name': 'a'}]


def test_a_view_a_migration_replaces_reaches_a_kept_plan(serving, outside, table):
    outside.execute('CREATE VIEW reuse_view AS SELECT name FROM reuse_probe')
    try:
        for answer in ('a', 'b'):
            for _ in range(8):
                with serving() as conn:
                    assert conn.execute('SELECT name FROM reuse_view', prepare=True).fetchall() == [{'name': answer}]
            outside.execute("DROP VIEW reuse_view; CREATE VIEW reuse_view AS SELECT 'b'::text AS name FROM reuse_probe")
    finally:
        outside.execute('DROP VIEW reuse_view')


def test_collectors_who_share_a_kept_plan_each_get_their_own_rows(serving, outside):
    outside.execute('DROP TABLE IF EXISTS reuse_owned')
    outside.execute("CREATE TABLE reuse_owned(owner text, card int); INSERT INTO reuse_owned VALUES ('ann', 1), ('ben', 2), ('ben', 3)")
    cards = {'ann': [1], 'ben': [2, 3], 'nobody': []}
    query = 'SELECT card FROM reuse_owned WHERE owner=%s AND card=ANY(%s) ORDER BY card'
    try:
        pids = set()
        for owner in [*cards] * 4:
            with serving() as conn:
                pids.add(pid(conn))
                conn.execute("SET LOCAL plan_cache_mode='force_generic_plan'")
                assert [row['card'] for row in conn.execute(query, (owner, [1, 2, 3]), prepare=True)] == cards[owner]
        with serving() as conn:
            shared = conn.execute("SELECT generic_plans FROM pg_prepared_statements WHERE statement LIKE '%reuse_owned%'", prepare=False).fetchall()
            assert len(pids) == 1 and shared == [{'generic_plans': 12}]
    finally:
        outside.execute('DROP TABLE reuse_owned')


def test_a_kept_plan_obeys_the_role_and_search_path_of_the_work_that_runs_it(serving, outside, table):
    query = 'SELECT name FROM reuse_probe'
    outside.execute("DROP SCHEMA IF EXISTS reuse_other CASCADE; CREATE SCHEMA reuse_other; CREATE TABLE reuse_other.reuse_probe(name text)")
    try:
        def read(*settings):
            with serving() as conn:
                for setting in settings:
                    conn.execute(setting)
                return conn.execute(query, prepare=True).fetchall()

        for _ in range(8):
            assert read() == [{'name': 'a'}]
            assert read('SET search_path=reuse_other') == []
        with pytest.raises(psycopg.errors.InsufficientPrivilege):
            read('SET ROLE pg_monitor')
        assert read() == [{'name': 'a'}]
    finally:
        outside.execute('DROP SCHEMA reuse_other CASCADE')


def test_a_migration_that_changes_a_columns_type_fails_one_request_a_connection_at_most(serving, outside, table):
    query = 'SELECT name FROM reuse_probe'
    for _ in range(8):
        with serving() as conn:
            conn.execute(query, prepare=True).fetchall()
    outside.execute('ALTER TABLE reuse_probe ALTER COLUMN name TYPE varchar(9)')
    with pytest.raises(psycopg.errors.FeatureNotSupported), serving() as conn:
        conn.execute(query, prepare=True)
    with serving() as conn:
        assert conn.execute(query, prepare=True).fetchone() == {'name': 'a'}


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


# ------------------------------------------------------------------ lists of ids


class _OtherId(UUID):
    pass


ONE, TWO = UUID(int=1), UUID('ffffffff-ffff-4fff-bfff-ffffffffffff')


@pytest.mark.parametrize('items', [[ONE], [TWO, ONE, ONE], [uuid4() for _ in range(3000)], [], [None], [ONE, None], [None, TWO],
                                   [[ONE, TWO], [TWO, ONE]], [_OtherId(int=5)], ['a', 'b"c,', '', 'NULL'], [1, 2], [2**40], [True]])
def test_lists_are_sent_as_psycopg_sends_them(serving, outside, items):
    def sent(conn, form):
        adapted = Transformer(conn)
        return adapted.dump_sequence([items], [form]), adapted.types, adapted.formats
    with serving() as conn:
        assert type(Transformer(conn).get_dumper(items, PyFormat.AUTO)) is connection_reuse._IdListDumper
        for form in (PyFormat.AUTO, PyFormat.TEXT):
            assert sent(conn, form) == sent(outside, form)
        assert conn.execute('SELECT %s::text[] AS found', (items,)).fetchone()['found'] == outside.execute(
            'SELECT %s::text[]', (items,)).fetchone()[0]
