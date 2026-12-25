"""Catalog browse must be fast from the first request after an import (#972).

PostgreSQL plans a browse from its statistics. Without the new generation in them it expects one row, and compares every
Printing with every Edition. The tests keep autovacuum off the tables, since it would refresh the statistics by itself.
"""
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
import time

import psycopg
from psycopg.rows import dict_row
import pytest

from app.core.catalog import generation_statistics
from app.games.riftbound.catalog import writer
from app.main import connect
from test_catalog import Source, reset_catalog
from test_catalog_reconciliation import run
from test_core_baseline import admin, databases  # noqa: F401
from test_riftbound_catalog_plan import price, product, pull
from test_riftbound_migrate import ROOT, migrate

TABLES = ("catalog_generation_printing", "catalog_generation_edition")
CARDS = 40


class Pokemon:
    def __init__(self):
        reset_catalog()

    connect = staticmethod(connect)

    def load(self, cards):
        run(Source(ids=tuple(f"test-{number}" for number in range(1, cards + 1))))


class Riftbound:
    def __init__(self, url):
        migrate(ROOT, url)
        self.url = url

    def connect(self):
        return psycopg.connect(self.url, row_factory=dict_row)

    def load(self, cards):
        ids = range(9000001, 9000001 + cards)
        products = [product(pid, f"{pid - 9000000:03}") for pid in ids]
        with self.connect() as conn:
            assert writer.apply_run(conn, [pull(products, [price(pid) for pid in ids])]).promoted


@pytest.fixture(params=["pokemon", "riftbound"])
def game(request):
    game = Pokemon() if request.param == "pokemon" else Riftbound(request.getfixturevalue("databases")())
    with autovacuum_off(game):
        try:
            yield game
        finally:
            with game.connect() as conn:  # A lost import's run would block the next test's import.
                conn.execute("DELETE FROM catalog_run WHERE outcome IS NULL")


@contextmanager
def autovacuum_off(game):
    def each(statement):
        with game.connect() as conn:
            for table in TABLES:
                conn.execute(statement.format(table))
    each("ALTER TABLE {} SET (autovacuum_enabled=false)")
    try:
        yield
    finally:
        each("ALTER TABLE {} RESET (autovacuum_enabled)")


def expected_and_actual(game):
    """{table: (rows the planner expects in the active generation, rows it has)}"""
    found, generation = {}, active_generation(game)
    with game.connect() as conn:
        for table in TABLES:
            rows = f"FROM {table} WHERE generation_id='{generation}'"
            plan = conn.execute(f"EXPLAIN (FORMAT JSON) SELECT * {rows}").fetchone()["QUERY PLAN"]
            found[table] = (plan[0]["Plan"]["Plan Rows"], conn.execute(f"SELECT count(*) AS n {rows}").fetchone()["n"])
    return found


def load_twice(game):
    """The second load is the one that goes wrong: the statistics then describe the first generation only."""
    game.load(CARDS)
    with game.connect() as conn:
        conn.execute(f"ANALYZE {','.join(TABLES)}")
    game.load(CARDS + 1)


def test_the_planner_knows_the_size_of_a_generation_as_soon_as_it_is_active(game):
    load_twice(game)
    for table, (expected, actual) in expected_and_actual(game).items():
        assert actual >= CARDS + 1
        assert actual / 2 <= expected <= actual * 2, (table, expected, actual)


def test_an_import_succeeds_when_its_statistics_cannot_be_refreshed(game, monkeypatch, caplog):
    monkeypatch.setattr(generation_statistics, "LOCK_WAIT", "100ms")
    with game.connect() as other:
        # What a running VACUUM or ANALYZE holds. It blocks the refresh and none of the import's own writes.
        other.execute(f"LOCK TABLE {TABLES[1]} IN SHARE UPDATE EXCLUSIVE MODE")
        game.load(CARDS)
    assert "Catalog statistics not refreshed (LockNotAvailable)" in caplog.text
    with game.connect() as conn:
        assert conn.execute("SELECT outcome FROM catalog_run ORDER BY started_at DESC LIMIT 1").fetchone()["outcome"] == "succeeded"
    assert all(actual >= CARDS for _, actual in expected_and_actual(game).values())


def test_an_import_whose_connection_is_lost_while_refreshing_fails_and_keeps_the_old_generation(game):
    game.load(CARDS)
    before = active_generation(game)
    with ThreadPoolExecutor(1) as pool, game.connect() as other:
        other.execute(f"LOCK TABLE {TABLES[1]} IN SHARE UPDATE EXCLUSIVE MODE")
        loading = pool.submit(game.load, CARDS + 1)
        end_the_waiting_refresh(game)
        with pytest.raises(psycopg.OperationalError):
            loading.result(timeout=30)
    assert active_generation(game) == before


def test_an_import_whose_transaction_is_lost_while_refreshing_fails_and_keeps_the_old_generation(game, monkeypatch):
    game.load(CARDS)
    before = active_generation(game)
    monkeypatch.setattr(generation_statistics, "TABLES", f"{generation_statistics.TABLES}; ROLLBACK")
    with pytest.raises(psycopg.Error):
        game.load(CARDS + 1)
    assert active_generation(game) == before


def active_generation(game):
    with game.connect() as conn:
        return conn.execute("SELECT active_generation FROM catalog_state").fetchone()["active_generation"]


def end_the_waiting_refresh(game):
    """Terminate the import's own session while its refresh waits for the table, as a PostgreSQL restart would."""
    deadline = time.monotonic() + 30
    with game.connect() as conn:
        conn.autocommit = True
        while time.monotonic() < deadline:
            if conn.execute("""SELECT pg_terminate_backend(pid) FROM pg_stat_activity
              WHERE datname=current_database() AND wait_event_type='Lock' AND query LIKE 'ANALYZE %'""").fetchone():
                return
            time.sleep(0.02)
    raise AssertionError("The import never waited to refresh its statistics")
