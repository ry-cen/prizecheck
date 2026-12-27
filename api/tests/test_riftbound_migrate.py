"""Riftbound's real migration entry on disposable databases, using the core baseline proof's helpers.

This does not prove the default multi-game test topology (IM-14 remains undecided): the shared disposable server is used
only to test migrations. It does not prove separate-role permissions, cross-game isolation or hosting readiness, nor the
16 catalog foreign keys omitted by the baseline. Riftbound's schema is incomplete until its catalog track exists.
"""
import os
import shutil
import subprocess
import sys
from pathlib import Path

import psycopg
import pytest

import core_baseline_ownership as owners
import schema_snapshot
from test_core_baseline import admin, core, databases, owned, real_core_tail, snapshot  # noqa: F401

ROOT = Path(__file__).resolve().parents[2]
STUB = Path(__file__).parent / "fixtures/stub_game_track"
STANDARD = "riftbound/008_standard_target_format.sql"
FORMAT_CHECK = "constraint:deck_list.deck_list_target_format_check"
PUBLISHING = "riftbound/013_publishing_setting.sql"
UNDO_STANDARD = """ALTER TABLE deck_list DROP CONSTRAINT deck_list_target_format_check,
    ADD CONSTRAINT deck_list_target_format_check CHECK (target_format IN ('standard', 'expanded', 'glc'))"""


def run_entry(root, url):
    return subprocess.run([sys.executable, str(root / "scripts/migrate_riftbound.py")], cwd=root,
                          env={**os.environ, "RIFTBOUND_DATABASE_URL": url, "DATABASE_URL": "must-not-be-read"},
                          capture_output=True, text=True)


def migrate(root, url):
    run = run_entry(root, url)
    assert run.returncode == 0, run.stdout + run.stderr
    return run.stdout.splitlines()


def ledger(url):
    with psycopg.connect(url) as conn:
        return conn.execute("SELECT name, applied_at FROM schema_migration ORDER BY name").fetchall()


def data(url):
    with psycopg.connect(url) as conn:
        return {table: schema_snapshot.rows_digest(conn, table) for table in schema_snapshot.relation_names(conn)
                if table != "schema_migration"}


@pytest.fixture(scope="module")
def fresh(databases):
    url = databases()
    lines = migrate(ROOT, url)
    return url, lines


def test_fresh_entry_runs_exactly_core_and_the_riftbound_track(fresh, core):
    url, lines = fresh
    names = [f"core/{path.name}" for path in sorted((ROOT / "migrations/core").glob("*.sql"))]
    assert names[:2] == ["core/000_baseline.sql", "core/001_zip_centroids.sql"]
    names += [f"riftbound/{path.name}" for path in sorted((ROOT / "migrations/riftbound").glob("*.sql"))]
    assert lines == [f"Applied {name}" for name in names]
    assert [row[0] for row in ledger(url)] == sorted(names)
    actual, extensions = snapshot(url)
    expected, expected_extensions = snapshot(core)
    omitted = {f"constraint:{table}.{name}" for table, name, _ in owners.OMITTED_FOREIGN_KEYS}
    # The one core object the track redefines (#959): Riftbound's Target Format is its own Standard and nothing else.
    assert "CHECK ((target_format = 'standard'::text))" in actual[FORMAT_CHECK]
    expected[FORMAT_CHECK] = actual[FORMAT_CHECK]
    assert {key: value for key, value in owned(actual, "core").items() if key not in omitted and key in expected} == expected
    assert extensions == expected_extensions
    assert not owned(actual, "auth")
    assert omitted <= actual.keys()
    assert {key: value for key, value in data(url).items() if key in data(core)} == data(core)


def test_rerunning_the_entry_changes_neither_schema_data_nor_ledger(fresh):
    url, _ = fresh
    before = snapshot(url), data(url), ledger(url)
    assert migrate(ROOT, url) == []
    assert (snapshot(url), data(url), ledger(url)) == before


def test_temporary_riftbound_file_runs_after_core_baseline_seed_and_tail(databases, tmp_path):
    shutil.copytree(ROOT / "scripts", tmp_path / "scripts", ignore=shutil.ignore_patterns("__pycache__"))
    tree = tmp_path / "migrations"
    shutil.copytree(ROOT / "migrations/core", tree / "core", ignore=real_core_tail)
    shutil.copy2(STUB / "core/002_core_tail.sql", tree / "core/002_core_tail.sql")
    (tree / "riftbound").mkdir()
    # Only a temporary ordering probe, not a proposed catalog schema. It cannot run before the core tail creates its table.
    (tree / "riftbound/001_probe.sql").write_text("INSERT INTO core_tail_marker VALUES (1);")
    (tree / "001_pokemon_probe.sql").write_text("SELECT 1 / 0;")
    url = databases()
    names = ["core/000_baseline.sql", "core/001_zip_centroids.sql", "core/002_core_tail.sql", "riftbound/001_probe.sql"]
    assert migrate(tmp_path, url) == [f"Applied {name}" for name in names]
    assert [row[0] for row in ledger(url)] == sorted(names)
    with psycopg.connect(url) as conn:
        assert conn.execute("SELECT id FROM core_tail_marker").fetchall() == [(1,)]
    before = ledger(url)
    assert migrate(tmp_path, url) == []
    assert ledger(url) == before


def migrated_before(databases, tmp_path, name):  # noqa: F811
    """A Riftbound database with every file before ``name``, as an earlier release left it, holding one Deck per owner with the
    default Target Format."""
    shutil.copytree(ROOT / "scripts", tmp_path / "scripts", ignore=shutil.ignore_patterns("__pycache__"))
    for track in ("core", "riftbound"):
        shutil.copytree(ROOT / "migrations" / track, tmp_path / "migrations" / track,
                        ignore=lambda _, names, track=track: [file for file in names if f"{track}/{file}" >= name])
    url = databases()
    assert name not in {line.removeprefix("Applied ") for line in migrate(tmp_path, url)}
    with psycopg.connect(url) as conn:
        for owner in ("first", "second"):
            add_deck(conn, owner)
    return url


@pytest.fixture
def before_standard(databases, tmp_path):  # noqa: F811
    return migrated_before(databases, tmp_path, STANDARD)


def add_deck(conn, owner):
    """A Deck as a release creates it: the location only. The core trigger makes its Deck List with the default Target Format."""
    conn.execute("INSERT INTO inventory_owner (user_id) VALUES (%s)", (owner,))
    conn.execute("INSERT INTO location (id, owner_id, name, kind) VALUES (gen_random_uuid(), %s, 'Dragons', 'deck')", (owner,))


def test_standard_keeps_every_deck_list_and_refuses_pokemons_formats(before_standard, core):
    url, rows = before_standard, data(before_standard)
    schema = snapshot(url)[0]
    assert migrate(ROOT, url)[0] == f"Applied {STANDARD}"
    assert {table: digest for table, digest in data(url).items() if table in rows} == rows
    with psycopg.connect(url) as conn:
        assert conn.execute("SELECT target_format, count(*) FROM deck_list GROUP BY 1").fetchall() == [("standard", 2)]
        add_deck(conn, "third")
        for value in ("expanded", "glc"):
            with pytest.raises(psycopg.errors.CheckViolation) as error, conn.transaction():
                conn.execute("UPDATE deck_list SET target_format = %s", (value,))
            assert error.value.diag.constraint_name == "deck_list_target_format_check"
    # The undo in the migration's comment is this statement, and it puts back the check the core baseline makes.
    comment = " ".join(line.removeprefix("--").strip() for line in (ROOT / "migrations" / STANDARD).read_text().splitlines()
                       if line.startswith("--"))
    assert " ".join(UNDO_STANDARD.split()) + ";" in " ".join(comment.split())
    with psycopg.connect(url) as conn:
        conn.execute(UNDO_STANDARD)
        conn.execute("UPDATE deck_list SET target_format = 'glc' WHERE owner_id = 'third'")
    assert snapshot(url)[0][FORMAT_CHECK] == schema[FORMAT_CHECK] == snapshot(core)[0][FORMAT_CHECK]


@pytest.mark.parametrize("value", ["expanded", "glc"])
def test_a_deck_list_with_another_target_format_stops_the_migration_and_changes_nothing(before_standard, value):
    url = before_standard
    with psycopg.connect(url) as conn:
        conn.execute("UPDATE deck_list SET target_format = %s WHERE owner_id = 'second'", (value,))
    before = snapshot(url), data(url), ledger(url)
    run = run_entry(ROOT, url)
    assert run.returncode != 0 and "deck_list_target_format_check" in run.stderr, run.stdout + run.stderr
    assert (snapshot(url), data(url), ledger(url)) == before


def test_the_publishing_setting_starts_off_and_changes_nothing_else(databases, tmp_path):  # noqa: F811
    url = migrated_before(databases, tmp_path, PUBLISHING)
    with psycopg.connect(url) as conn:
        conn.execute("INSERT INTO deck_publication (token, owner_id, title) VALUES (%s, 'first', 'Dragons')", ("T" * 32,))
        conn.execute("""INSERT INTO publication_command (owner_id, request_key, request_digest, token, projection, result)
            VALUES ('first', gen_random_uuid(), 'digest', %s, '{}', '{}')""", ("T" * 32,))
        conn.execute("UPDATE riftbound_picture_setting SET enabled = false")
    (schema, extensions), rows = snapshot(url), data(url)
    assert migrate(ROOT, url)[0] == f"Applied {PUBLISHING}"
    after, after_extensions = snapshot(url)
    assert {key: value for key, value in after.items() if "riftbound_publishing_setting" not in key} == schema
    assert after_extensions == extensions
    found = data(url)
    assert found.pop("riftbound_publishing_setting") and found == rows
    with psycopg.connect(url) as conn:
        assert conn.execute("SELECT singleton, enabled FROM riftbound_publishing_setting").fetchall() == [(True, False)]
