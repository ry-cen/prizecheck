"""The local release runtime's readiness check (scripts/release_runtime.py ``require_schema``) on disposable databases built by
the real migration entries: each game's database is read against the tracks its own entry in the release applies. The
repository checkout stands in for a release. Small fixture releases stand in for releases from before Riftbound's entry and
before migration tracks. The DB-free half is tests/tooling/test_migration_tracks.py."""
import os
import shutil
import subprocess
import sys
from pathlib import Path

import psycopg
import pytest

from test_core_baseline import admin, databases  # noqa: F401

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "scripts"))
import release_runtime  # noqa: E402


def migrate(script, variable, url):
    run = subprocess.run([sys.executable, str(ROOT / "scripts" / script)], cwd=ROOT,
                         env={**os.environ, variable: url}, capture_output=True, text=True)
    assert run.returncode == 0, run.stdout + run.stderr


def ledger(url):
    with psycopg.connect(url) as conn:
        return {name for (name,) in conn.execute("SELECT name FROM schema_migration")}


def ready(release, **env):
    release_runtime.require_schema(release, env, sys.executable)


@pytest.fixture(scope="module")
def pokemon(databases):
    url = databases()
    migrate("migrate.py", "DATABASE_URL", url)
    return url


@pytest.fixture(scope="module")
def riftbound(databases):
    url = databases()
    migrate("migrate_riftbound.py", "RIFTBOUND_DATABASE_URL", url)
    return url


@pytest.fixture(scope="module")
def unmigrated(databases):
    return databases()


def test_a_pokemon_only_host_passes_without_any_riftbound_ledger(pokemon):
    assert not {name for name in ledger(pokemon) if name.startswith("riftbound/")}
    assert list((ROOT / "migrations/riftbound").glob("*.sql"))
    ready(ROOT, DATABASE_URL=pokemon)
    ready(ROOT, DATABASE_URL=pokemon, RIFTBOUND_DATABASE_URL="")


def test_a_pokemon_database_missing_a_pokemon_file_is_refused(pokemon):
    newest = sorted(path.name for path in (ROOT / "migrations").glob("*.sql"))[-1]
    with psycopg.connect(pokemon) as conn:
        conn.execute("DELETE FROM schema_migration WHERE name = %s", (newest,))
    try:
        with pytest.raises(ValueError, match=f"Pokémon database does not have candidate schema: lacks {newest}"):
            ready(ROOT, DATABASE_URL=pokemon)
    finally:
        with psycopg.connect(pokemon) as conn:
            conn.execute("INSERT INTO schema_migration (name) VALUES (%s)", (newest,))


def test_a_configured_riftbound_database_needs_its_own_tracks(pokemon, riftbound, unmigrated):
    ready(ROOT, DATABASE_URL=pokemon, RIFTBOUND_DATABASE_URL=riftbound)
    # An unmigrated database lacks the core track first; the Pokémon database has core but no riftbound file.
    for wrong, first in ((unmigrated, "core/000_"), (pokemon, "riftbound/001_")):
        with pytest.raises(ValueError, match=f"^Riftbound database does not have candidate schema: lacks {first}"):
            ready(ROOT, DATABASE_URL=pokemon, RIFTBOUND_DATABASE_URL=wrong)


def test_the_pokemon_ledger_is_never_required_of_the_riftbound_database(riftbound):
    assert not {name for name in ledger(riftbound) if "/" not in name}
    with pytest.raises(ValueError, match="^Pokémon database does not have candidate schema: lacks 001_"):
        ready(ROOT, DATABASE_URL=riftbound)


def fixture_release(folder, migrate_py, tracks):
    (folder / "migrations").mkdir(parents=True)
    (folder / "migrations/001_a.sql").write_text("SELECT 1;\n")
    (folder / "scripts").mkdir()
    (folder / "scripts/migrate.py").write_text(migrate_py)
    if tracks:
        shutil.copy2(ROOT / "scripts/migration_tracks.py", folder / "scripts/migration_tracks.py")
    return folder


def test_a_release_from_before_an_entry_asks_nothing_of_that_games_database(tmp_path, databases, unmigrated):
    url = databases()
    with psycopg.connect(url) as conn:
        conn.execute("CREATE TABLE schema_migration (name text PRIMARY KEY)")
        conn.execute("INSERT INTO schema_migration VALUES ('001_a.sql')")
    before_riftbound = fixture_release(tmp_path / "tracks", "from migration_tracks import Track\nTRACKS = (Track(),)\n", tracks=True)
    ready(before_riftbound, DATABASE_URL=url, RIFTBOUND_DATABASE_URL=unmigrated)
    # Its migrate.py migrates when imported, so the check must read its migration files without importing it.
    before_tracks = fixture_release(tmp_path / "flat", "raise SystemExit('imported')\n", tracks=False)
    ready(before_tracks, DATABASE_URL=url, RIFTBOUND_DATABASE_URL=unmigrated)
    with pytest.raises(ValueError, match="^Pokémon database does not have candidate schema: lacks 001_a.sql$"):
        ready(before_tracks, DATABASE_URL=unmigrated)
    assert not list(tmp_path.rglob("__pycache__"))
