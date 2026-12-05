"""Each game's migration entry refuses the other game's database before it writes anything (#683 M7, OPS-2): the real
scripts/migrate.py and scripts/migrate_riftbound.py over the real tree, on disposable databases. Each entry on its own
database, fresh and already migrated, is proven in test_migration_tracks.py and test_riftbound_migrate.py; here a refused
run is followed by a run of the right entry, which still finds nothing to do."""
import os
import subprocess
import sys
from pathlib import Path
from uuid import uuid4

import psycopg
import pytest
from psycopg import sql
from psycopg.conninfo import make_conninfo

import schema_snapshot
from test_core_baseline import admin  # noqa: F401

ROOT = Path(__file__).resolve().parents[2]


@pytest.fixture(scope="module")
def databases(admin):  # noqa: F811
    made = []

    def make(template=None):
        name = "tcg_refusal_" + uuid4().hex
        with psycopg.connect(admin, autocommit=True) as conn:
            if template:
                conn.execute(sql.SQL("CREATE DATABASE {} TEMPLATE {}").format(sql.Identifier(name), sql.Identifier(template)))
            else:
                conn.execute(sql.SQL("CREATE DATABASE {}").format(sql.Identifier(name)))
        made.append(name)
        return make_conninfo(admin, dbname=name), name

    yield make
    with psycopg.connect(admin, autocommit=True) as conn:
        for name in made:
            conn.execute(sql.SQL("DROP DATABASE IF EXISTS {} WITH (FORCE)").format(sql.Identifier(name)))


def run(entry, url):
    return subprocess.run([sys.executable, str(ROOT / "scripts" / entry)], cwd=ROOT,
                          env={**os.environ, "DATABASE_URL": url, "RIFTBOUND_DATABASE_URL": url}, capture_output=True, text=True)


def migrated(databases, entry):
    url, name = databases()
    done = run(entry, url)
    assert done.returncode == 0, done.stdout + done.stderr
    return url, name


@pytest.fixture(scope="module")
def pokemon(databases):
    return migrated(databases, "migrate.py")


@pytest.fixture(scope="module")
def riftbound(databases):
    return migrated(databases, "migrate_riftbound.py")


def state(url):
    """Every object's definition, every relation's rows (the ledger's names and times among them) and the ledger rows."""
    with psycopg.connect(url) as conn:
        return (schema_snapshot.snapshot(conn),
                {table: schema_snapshot.rows_digest(conn, table) for table in schema_snapshot.relation_names(conn)},
                conn.execute("SELECT name, applied_at FROM schema_migration ORDER BY name").fetchall())


def applied(result):
    return [line for line in result.stdout.splitlines() if line.startswith(("Applied ", "Recorded "))]


def test_the_riftbound_entry_refuses_a_migrated_pokemon_database_and_changes_nothing(pokemon):
    url, _ = pokemon
    before = state(url)
    refused = run("migrate_riftbound.py", url)
    assert refused.returncode != 0
    assert applied(refused) == []
    assert "belongs to another game" in refused.stderr, refused.stderr
    assert "Pokémon's root track (001_inventory.sql, 002_auth.sql, 003_catalog.sql and " in refused.stderr, refused.stderr
    assert state(url) == before
    again = run("migrate.py", url)
    assert again.returncode == 0, again.stdout + again.stderr
    assert applied(again) == []


def test_the_riftbound_entry_refuses_a_populated_pokemon_database_that_predates_the_core_baseline(pokemon, databases):
    """A Pokémon database from before the core track records only root names."""
    _, template = pokemon
    url, _ = databases(template=template)
    with psycopg.connect(url) as conn:
        conn.execute("DELETE FROM schema_migration WHERE name LIKE 'core/%'")
    before = state(url)
    refused = run("migrate_riftbound.py", url)
    assert refused.returncode != 0
    assert applied(refused) == []
    assert "belongs to another game" in refused.stderr, refused.stderr
    assert state(url) == before


def test_the_pokemon_entry_refuses_a_migrated_riftbound_database_and_changes_nothing(riftbound):
    url, _ = riftbound
    before = state(url)
    refused = run("migrate.py", url)
    assert refused.returncode != 0
    assert applied(refused) == []
    assert "belongs to another game" in refused.stderr, refused.stderr
    assert "the riftbound track (riftbound/001_catalog.sql, riftbound/002_core_references.sql," in refused.stderr, refused.stderr
    assert state(url) == before
    again = run("migrate_riftbound.py", url)
    assert again.returncode == 0, again.stdout + again.stderr
    assert applied(again) == []
