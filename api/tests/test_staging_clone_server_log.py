"""The server log never carries a row the clone import refused (docs/planning/dev-staging-clone/design.md, "Server log").

Every pre-switch session of the clone import runs as ``prizecheck_import``, a role the host creates with log settings that keep PostgreSQL
from writing any statement, error detail or row into its log. These tests prove that against a private PostgreSQL 16 cluster started for
each test class, whose logging is as verbose as it can be (``log_min_messages = info``, ``log_statement = all``), so a leak shows. Each
case is paired with a control: the same load as a plain role without the defaults, which must leak, so a passing case means the defaults
worked and not that the log was silent.

The cluster is private because the settings and the log are server-wide and the shared test server's are not ours to change. The tests skip
only when no PostgreSQL 16 binaries are found. ``PrivatePostgres`` is importable without pytest, so the host-script tests of slice 3 and 4
can run their log assertions on it too."""
import gzip
import hashlib
import importlib.util
import io
import json
import os
import re
import signal
import socket
import struct
import subprocess
import sys
import tarfile
import tempfile
import threading
import time
from datetime import datetime, timezone
from pathlib import Path
from uuid import UUID, uuid4

import psycopg
import pytest
from psycopg import sql

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "scripts"))
import staging_clone as sc  # noqa: E402
from staging_clone_policy import POLICY  # noqa: E402

MIGRATIONS = ROOT / "migrations"
COMMIT = "c" * 40
ROLE = "prizecheck_import"

# --------------------------------------------------------------------------------------------------------------- the role

# The host runs this as the superuser at the start of every build (deploy/host/prizecheck-deploy.sh, import_role_ready): create the role if
# it is absent, install its defaults every time, then print the number of privileges it must not have, which must be 0. The defaults come
# from the same table the preflight checks, so the setup and the check cannot drift apart.
ROLE_SQL = (
    "DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'prizecheck_import') THEN "
    "CREATE ROLE prizecheck_import NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS; END IF; END $$;\n"
    + "".join(f"ALTER ROLE {ROLE} SET {name} = {value};\n" for name, value in sc.IMPORT_DEFAULTS))
ROLE_CHECK_SQL = (
    "SELECT (SELECT count(*) FROM pg_roles WHERE rolname = 'prizecheck_import' AND (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls))"
    " + (SELECT count(*) FROM pg_auth_members WHERE member = 'prizecheck_import'::regrole OR roleid = 'prizecheck_import'::regrole)"
    " + (SELECT count(*) FROM pg_database WHERE datdba = 'prizecheck_import'::regrole)"
    " + (SELECT count(*) FROM unnest(ARRAY['log_min_messages', 'log_min_error_statement', 'log_error_verbosity', 'log_statement',"
    " 'log_min_duration_statement']) p WHERE has_parameter_privilege('prizecheck_import', p, 'SET'))")
OVERRIDES = {"log_min_messages": "log", "log_min_error_statement": "info", "log_error_verbosity": "verbose", "log_statement": "all",
             "log_min_duration_statement": "0"}


def test_the_role_setup_matches_the_defaults_the_preflight_checks():
    wanted = {f"ALTER ROLE {ROLE} SET {name} = {value};" for name, value in sc.IMPORT_DEFAULTS}
    assert {line for line in ROLE_SQL.splitlines() if line.startswith("ALTER ROLE")} == wanted
    assert {name for name, _ in sc.IMPORT_DEFAULTS} == set(OVERRIDES)
    script = ROOT / "deploy/host/prizecheck-deploy.sh"
    text = re.sub(r"\s+", " ", script.read_text())
    assert "import_role_ready" in text, "the host script's import_role_ready function is missing"
    for line in wanted:       # its lines must be exactly the role setup's
        assert line.rstrip(";") in text, line


# --------------------------------------------------------------------------------------------- a private PostgreSQL 16 cluster


def _local_test_db():
    spec = importlib.util.spec_from_file_location("local_test_db", ROOT / "scripts/local_test_db.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def postgres_16_binaries():
    """The directory holding initdb, pg_ctl and postgres of a PostgreSQL 16, or None."""
    tools = _local_test_db()
    directory = tools.native_bin_dir(tools.candidate_bin_dirs(), major=16)
    if directory is None:
        return None
    version = subprocess.run([str(Path(directory) / "postgres"), "--version"], capture_output=True, text=True).stdout
    return Path(directory) if tools.server_major(version) == 16 else None


def _free_port():
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        return probe.getsockname()[1]


class PrivatePostgres:
    """One throwaway cluster: trust authentication on loopback, a logging collector, and every statement and connection logged."""

    def __init__(self, bin_dir):
        self.bin = Path(bin_dir)
        self.root = Path(tempfile.mkdtemp(prefix="pg16-"))
        self.data = self.root / "data"
        self.logs = self.root / "log"
        self.port = _free_port()

    def _tool(self, name, *args, **kwargs):
        env = {**os.environ, "LC_ALL": "en_US.UTF-8", "LANG": "en_US.UTF-8"}
        return subprocess.run([str(self.bin / name), *args], capture_output=True, text=True, env=env, **kwargs)

    def start(self):
        made = self._tool("initdb", "-D", str(self.data), "-U", "postgres", "--auth=trust", "-E", "UTF8")
        assert made.returncode == 0, made.stdout + made.stderr
        sockets = str(self.root) if len(str(self.root)) < 60 else ""
        options = {"port": self.port, "listen_addresses": "'127.0.0.1'", "unix_socket_directories": f"'{sockets}'",
                   "logging_collector": "on", "log_directory": f"'{self.logs}'", "log_line_prefix": "'%m [%p] %u@%d '",
                   "log_min_messages": "info", "log_statement": "all", "log_connections": "on", "log_min_error_statement": "info",
                   "autovacuum_naptime": 1, "fsync": "off", "max_connections": 50}
        with (self.data / "postgresql.conf").open("a") as conf:
            conf.write("\n" + "".join(f"{key} = {value}\n" for key, value in options.items()))
        started = self._tool("pg_ctl", "start", "-w", "-t", "60", "-D", str(self.data), "-l", str(self.root / "startup.log"))
        assert started.returncode == 0, started.stdout + started.stderr + (self.root / "startup.log").read_text()

    def stop(self):
        self._tool("pg_ctl", "stop", "-m", "immediate", "-D", str(self.data))

    def url(self, database="postgres", user="postgres"):
        return f"postgresql://{user}@127.0.0.1:{self.port}/{database}"

    def connect(self, database="postgres", user="postgres", **options):
        return psycopg.connect(self.url(database, user), autocommit=True, **options)

    def execute(self, query, *params, database="postgres"):
        with self.connect(database) as conn:
            return conn.execute(query, params).fetchall() if params or query.lstrip().upper().startswith("SELECT") else conn.execute(query)

    def create_database(self, owner, database=None):
        database = database or "cand_" + uuid4().hex[:12]
        with self.connect() as conn:
            conn.execute(sql.SQL("CREATE DATABASE {} OWNER {} TEMPLATE template0 ENCODING 'UTF8'").format(sql.Identifier(database), sql.Identifier(owner)))
        return database

    def wait_ready(self, seconds=90):
        deadline = time.monotonic() + seconds
        while time.monotonic() < deadline:
            try:
                with self.connect() as conn:
                    if not conn.execute("SELECT pg_is_in_recovery()").fetchone()[0]:
                        return
            except psycopg.Error:
                pass
            time.sleep(0.2)
        raise AssertionError("the cluster did not accept connections again")

    def log_bytes(self):
        return b"\n".join(path.read_bytes() for path in sorted(self.logs.glob("*"))) if self.logs.exists() else b""

    def settle(self, seconds=15):
        """Waits until everything logged so far has been written: a statement of its own is logged after it, and the collector keeps order."""
        sentinel = "settle-" + uuid4().hex
        self.execute(f"SELECT '{sentinel}'")
        deadline = time.monotonic() + seconds
        while sentinel.encode() not in self.log_bytes():
            assert time.monotonic() < deadline, "the log collector did not write the sentinel"
            time.sleep(0.1)

    def log_has(self, *needles):
        """True when the log, read in full, holds any needle as text or as its hex."""
        log = self.log_bytes().lower()
        for needle in needles:
            raw = needle if isinstance(needle, bytes) else needle.encode()
            if raw.lower() in log or raw.hex().encode() in log:
                return True
        return False

    def lines_of(self, user):
        return [line for line in self.log_bytes().decode(errors="replace").splitlines() if re.search(rf"\[\d+\] {user}@", line)]


def skip_without_postgres_16():
    directory = postgres_16_binaries()
    if directory is None:
        pytest.skip("no PostgreSQL 16 binaries (initdb, pg_ctl, postgres) were found for the private server-log cluster")
    return directory


@pytest.fixture(scope="class")
def pg():
    cluster = PrivatePostgres(skip_without_postgres_16())
    cluster.start()
    try:
        cluster.execute(ROLE_SQL.replace("\n", " "))
        assert cluster.execute(ROLE_CHECK_SQL)[0][0] == 0
        cluster.execute(f"ALTER ROLE {ROLE} LOGIN PASSWORD 'unused-under-trust'")
        yield cluster
    finally:
        cluster.stop()


# ------------------------------------------------------------------------------------------------------------ artifact builders

_BASE = {}


def base_artifact(pg):
    """A conforming artifact of a migrated, empty source, built once: the cases below swap one table's member for rows they make."""
    if "data" not in _BASE:
        source = "src_" + uuid4().hex[:12]
        pg.execute(f"CREATE DATABASE {source}")
        migrated = subprocess.run([sys.executable, str(ROOT / "scripts/migrate.py")], cwd=ROOT, capture_output=True, text=True,
                                  env={**os.environ, "DATABASE_URL": pg.url(source)})
        assert migrated.returncode == 0, migrated.stdout + migrated.stderr
        buffer = io.BytesIO()
        with psycopg.connect(pg.url(source)) as conn:
            sc.export(conn, buffer, COMMIT, MIGRATIONS)
        _BASE["data"] = buffer.getvalue()
        pg.execute(f"DROP DATABASE {source} WITH (FORCE)")
    return _BASE["data"]


def copy_binary(rows):
    """PostgreSQL's binary COPY of ``rows``, each a list of (kind, value): text, uuid, timestamptz or jsonb. A bytes value goes in as is."""
    out = b"PGCOPY\n\xff\r\n\0" + struct.pack(">ii", 0, 0)
    for row in rows:
        out += struct.pack(">h", len(row))
        for kind, value in row:
            if value is None:
                out += struct.pack(">i", -1)
                continue
            data = {"text": lambda v: v if isinstance(v, bytes) else v.encode(), "uuid": lambda v: UUID(v).bytes,
                    "timestamptz": lambda v: struct.pack(">q", v), "jsonb": lambda v: b"\x01" + (v if isinstance(v, bytes) else v.encode())}[kind](value)
            out += struct.pack(">i", len(data)) + data
    return out + struct.pack(">h", -1)


def with_rows(data, tables):
    """The artifact with each named table's member replaced by ``copy_binary(rows)`` and its manifest entry made to match."""
    with tarfile.open(fileobj=io.BytesIO(data), mode="r:") as tar:
        manifest = json.loads(tar.extractfile("manifest.json").read())
        members = {m.name: tar.extractfile(m).read() for m in tar.getmembers() if m.name != "manifest.json"}
    for table, rows in tables.items():
        packed = gzip.compress(copy_binary(rows), compresslevel=1, mtime=0)
        manifest["tables"][table].update(rows=len(rows), sha256=hashlib.sha256(packed).hexdigest())
        members[f"data/{table}.bin.gz"] = packed
    buffer = io.BytesIO()
    with tarfile.open(fileobj=buffer, mode="w", format=tarfile.USTAR_FORMAT) as out:
        for name, payload in {"manifest.json": json.dumps(manifest, sort_keys=True, separators=(",", ":")).encode(), **members}.items():
            info = tarfile.TarInfo(name)
            info.size = len(payload)
            out.addfile(info, io.BytesIO(payload))
    return buffer.getvalue()


def load(pg, database, user, data):
    """``staging_clone.load`` over a new connection of ``user``, as the import's own command does it; returns the manifest."""
    with tarfile.open(fileobj=io.BytesIO(data), mode="r:") as tar:
        manifest = sc.read_manifest(tar, datetime.now(timezone.utc))
        with psycopg.connect(pg.url(database, user)) as conn:
            sc.load(conn, tar, manifest, MIGRATIONS)
    return manifest


NOW = 0  # 2000-01-01, the epoch of a binary timestamptz


def case_rows(case, marker):
    """The rows of one refused load: (tables, the sqlstate the database refuses with, what a leaking log would show)."""
    handle = ("text", f"{marker}")
    if case == "check":
        return {"released_handle": [[("text", f"ZQX-{marker}"), ("timestamptz", NOW)]]}, "23514", [f"ZQX-{marker}"]
    if case == "unique key":
        return {"released_handle": [[handle, ("timestamptz", NOW)], [handle, ("timestamptz", NOW)]]}, "23505", [marker]
    if case == "foreign key":
        return {"legacy_contact": [[("text", f"{marker}a"), ("text", f"{marker}b")]]}, "23503", [f"{marker}a"]
    if case == "deferred constraint":
        decision, one, two = f"5a17c0de-0000-4000-8000-{marker[3:]}0000", str(uuid4()), str(uuid4())
        return ({"catalog_identity": [[("uuid", one), ("text", "en"), ("text", f"k-{marker}-1"), ("text", "One"), ("uuid", None), ("uuid", None)],
                                      [("uuid", two), ("text", "en"), ("text", f"k-{marker}-2"), ("text", "Two"), ("uuid", one), ("uuid", decision)]]},
                "23503", [decision])
    if case == "malformed UTF-8":
        return {"released_handle": [[("text", f"{marker}".encode() + b"\xff\xfe"), ("timestamptz", NOW)]]}, "22021", ["invalid byte sequence"]
    if case == "invalid JSON":
        return ({"trade_report_trade": [[("uuid", str(uuid4())), ("uuid", str(uuid4())), ("jsonb", f'{{"k": "{marker}'.encode())]]}, "22P02",
                [marker])
    raise AssertionError(case)


CASES = ("check", "unique key", "foreign key", "deferred constraint", "malformed UTF-8", "invalid JSON")


def refused_load(pg, user, case):
    """Loads one case into a fresh candidate owned by ``user``; returns (marker, needles) after asserting the database refused it."""
    marker = "zqx" + uuid4().hex[:8]
    tables, state, needles = case_rows(case, marker)
    database = pg.create_database(user)
    with pytest.raises(psycopg.Error) as raised:
        load(pg, database, user, with_rows(base_artifact(pg), tables))
    assert raised.value.sqlstate == state, (case, raised.value.sqlstate)
    return marker, needles


# ----------------------------------------------------------------------------------------------------------------- the tests


class TestImportRoleLog:
    def test_import_role_logs_no_refused_row(self, pg):
        leaked = {}
        for case in CASES:
            marker, needles = refused_load(pg, ROLE, case)
            leaked[case] = needles
        pg.settle()
        for case, needles in leaked.items():
            assert not pg.log_has(*needles), case
        assert not pg.log_has("invalid byte sequence"), "the error text of a refused row reached the log"
        lines = pg.lines_of(ROLE)
        assert lines, "the import role's connections were not logged, so the log check proves nothing"
        for line in lines:
            assert re.search(r"connection (received|authorized|authenticated)|disconnection:", line), line

    def test_control_role_logs_them(self, pg):
        pg.execute("CREATE ROLE control_plain LOGIN")
        for case in CASES:
            marker, needles = refused_load(pg, "control_plain", case)
            pg.settle()
            assert pg.log_has(*needles), f"{case}: the control role's log did not show the row, so the cases above prove nothing"

    def test_overrides_are_refused(self, pg):
        database = pg.create_database(ROLE)
        with pg.connect(database, ROLE) as owner:
            owner.execute("CREATE TABLE probe (v text CHECK (v ~ '^ok$'))")
        probes = []

        def probe(conn):
            marker = "zqx" + uuid4().hex[:8]
            probes.append(marker)
            with pytest.raises(psycopg.errors.CheckViolation):
                conn.execute("INSERT INTO probe VALUES (%s)", (marker,))

        def unchanged():
            with pg.connect(database, ROLE) as fresh:
                shown = {name: (value, source) for name, value, source in fresh.execute(
                    "SELECT name, setting, source FROM pg_settings WHERE name = ANY(%s)", (list(OVERRIDES),))}
                assert shown == {name: (value, "user") for name, value in sc.IMPORT_DEFAULTS}, shown
                probe(fresh)

        def refused(call, conn=None):
            with pytest.raises(psycopg.Error) as raised:
                call()
            assert raised.value.sqlstate == "42501" or "permission denied to set parameter" in str(raised.value), str(raised.value)[:120]
            if conn is not None:
                probe(conn)
            unchanged()

        with pg.connect(database, ROLE) as conn:
            for name, value in OVERRIDES.items():
                refused(lambda: conn.execute(f"SET {name} = '{value}'"), conn)
                refused(lambda: conn.execute(f"SET LOCAL {name} = '{value}'"), conn)
                refused(lambda: conn.execute("SELECT set_config(%s, %s, false)", (name, value)), conn)
                refused(lambda: conn.execute(f"ALTER ROLE CURRENT_USER SET {name} = '{value}'"), conn)
                refused(lambda: conn.execute(f"ALTER ROLE CURRENT_USER RESET {name}"), conn)
            refused(lambda: conn.execute(f"ALTER DATABASE {database} SET log_min_messages = log"), conn)
        refused(lambda: psycopg.connect(pg.url(database, ROLE), options="-c log_min_messages=log"))
        with pg.connect(database, ROLE) as conn:
            name = "f_" + uuid4().hex[:8]
            try:
                conn.execute(f"CREATE FUNCTION {name}() RETURNS int LANGUAGE sql SET log_min_messages = log AS 'SELECT 1'")
            except psycopg.Error as error:
                assert error.sqlstate == "42501"
            else:
                refused(lambda: conn.execute(f"SELECT {name}()"), conn)
            unchanged()
            conn.execute("ALTER ROLE CURRENT_USER RESET ALL")      # allowed, and it takes away nothing the role cannot set itself
            unchanged()
        pg.settle()
        assert probes and not pg.log_has(*probes), "a refused row reached the log after an override"
        # the same holds for a whole load after all of that
        marker, needles = refused_load(pg, ROLE, "check")
        pg.settle()
        assert not pg.log_has(*needles)

    def test_preflight_refuses_a_weakened_role(self, pg):
        database = pg.create_database(ROLE)

        def preflight():
            with psycopg.connect(pg.url(database, ROLE)) as conn:
                sc.preflight(conn)

        preflight()                                                  # the role as the host makes it passes
        cases = (
            ("one default removed", f"ALTER ROLE {ROLE} RESET log_statement", f"ALTER ROLE {ROLE} SET log_statement = none",
             "parameter log_statement is not at its required value"),
            ("a privilege to set a log parameter", f"GRANT SET ON PARAMETER log_min_messages TO {ROLE}",
             f"REVOKE SET ON PARAMETER log_min_messages FROM {ROLE}", "the import role may set parameter log_min_messages"),
            ("a membership", f"GRANT pg_read_all_data TO {ROLE}", f"REVOKE pg_read_all_data FROM {ROLE}",
             "the import role is a member of another role"),
            ("a database-level value in place of the role's", f"ALTER ROLE {ROLE} RESET log_min_messages; ALTER DATABASE {database} SET log_min_messages = panic",
             f"ALTER DATABASE {database} RESET log_min_messages; ALTER ROLE {ROLE} SET log_min_messages = panic",
             "parameter log_min_messages is not set by the import role"),
            ("a created-database privilege", f"ALTER ROLE {ROLE} CREATEDB", f"ALTER ROLE {ROLE} NOCREATEDB", "the import role has attribute rolcreatedb"),
        )
        for name, weaken, undo, sentence in cases:
            for statement in weaken.split("; "):
                pg.execute(statement)
            try:
                with pytest.raises(sc.CloneRefused) as raised:
                    preflight()
                assert sentence in str(raised.value), (name, str(raised.value))
            finally:
                for statement in undo.split("; "):
                    pg.execute(statement)
            preflight()


class TestBackgroundWork:
    def test_killed_backend_leaves_no_marker(self, pg):
        marker = "zqx" + uuid4().hex[:8]
        rows = [[("text", f"{marker}_{n:06d}"), ("timestamptz", NOW)] for n in range(300_000)]
        data = with_rows(base_artifact(pg), {"released_handle": rows})
        database = pg.create_database(ROLE)
        outcome = []

        def run():
            try:
                load(pg, database, ROLE, data)
                outcome.append("loaded")
            except psycopg.Error as error:
                outcome.append(type(error).__name__)

        worker = threading.Thread(target=run)
        worker.start()
        pid, deadline = None, time.monotonic() + 120
        with pg.connect() as watcher:
            while pid is None and time.monotonic() < deadline and worker.is_alive():
                found = watcher.execute("SELECT pid FROM pg_stat_activity WHERE usename = %s AND state = 'active' AND query LIKE 'COPY%%'", (ROLE,)).fetchone()
                pid = found[0] if found else None
        assert pid, "the load finished before its COPY was seen"
        os.kill(pid, signal.SIGKILL)
        worker.join(120)
        assert outcome and outcome[0] != "loaded", outcome
        pg.wait_ready()
        pg.settle()
        assert b"terminated by signal 9" in pg.log_bytes(), "the crash was not seen in the log, so its absence of a marker proves nothing"
        assert not pg.log_has(marker)

    def test_killed_audit_leaves_no_marker(self, pg):
        marker = "zqx" + uuid4().hex[:8]
        rows = [[("text", f"{marker}_{n:04d}"), ("timestamptz", NOW)] for n in range(500)]
        data = with_rows(base_artifact(pg), {"released_handle": rows})
        database = pg.create_database(ROLE)
        manifest = load(pg, database, ROLE, data)
        with pg.connect(database) as holder:
            tables = [name for (name,) in holder.execute("SELECT quote_ident(relname) FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relkind = 'r'")]
            holder.autocommit = False
            holder.execute("LOCK TABLE " + ", ".join(tables) + " IN ACCESS EXCLUSIVE MODE")
            outcome = []

            def run():
                try:
                    with psycopg.connect(pg.url(database, ROLE)) as conn:
                        sc.audit(conn, POLICY, manifest)
                    outcome.append("passed")
                except psycopg.Error as error:
                    outcome.append(type(error).__name__)

            worker = threading.Thread(target=run)
            worker.start()
            pid, deadline = None, time.monotonic() + 60
            with pg.connect() as watcher:
                while pid is None and time.monotonic() < deadline:
                    found = watcher.execute("SELECT pid FROM pg_stat_activity WHERE usename = %s AND state = 'active' AND wait_event_type = 'Lock'", (ROLE,)).fetchone()
                    pid = found[0] if found else None
            assert pid, "the audit never waited on a lock"
            os.kill(pid, signal.SIGKILL)
            worker.join(60)
            try:
                holder.rollback()
            except psycopg.Error:
                pass                       # the crash closed this session too
        assert outcome and outcome[0] != "passed", outcome
        pg.wait_ready()
        pg.settle()
        assert b"terminated by signal 9" in pg.log_bytes()
        assert not pg.log_has(marker)

    def test_background_analyze_is_kept_out(self, pg):
        """Autovacuum is off on every loaded table (``load``), so no background ANALYZE evaluates an expression statistic over a row the
        audit has not passed, and so no error of that evaluation reaches the log. The control shows the same setup does leak when
        autovacuum is on, and the last step shows the host's reset (at the switch) turns it back on."""
        marker = "zqx" + uuid4().hex[:8]
        evaluated = lambda value: f'invalid input syntax for type integer: "{value}'   # the error of the statistics expression, not our own INSERT statement, which the superuser's log settings write
        rows = [[("text", f"{marker}_{n:03d}"), ("timestamptz", NOW)] for n in range(5)]
        database = pg.create_database(ROLE)
        load(pg, database, ROLE, with_rows(base_artifact(pg), {"released_handle": rows}))
        control_marker = "zqx" + uuid4().hex[:8]
        with pg.connect(database) as su:
            su.execute("CREATE TABLE control_rows (v text)")
            su.execute("INSERT INTO control_rows SELECT %s || n FROM generate_series(1, 5) n", (control_marker + "_",))
            for table, column in (("released_handle", "handle_key"), ("control_rows", "v")):
                su.execute(f"CREATE STATISTICS s_{table} ON (({column})::int) FROM {table}")
                su.execute(f"ALTER TABLE {table} SET (autovacuum_analyze_threshold = 0, autovacuum_analyze_scale_factor = 0)")
            assert su.execute("SELECT reloptions FROM pg_class WHERE relname = 'released_handle'").fetchone()[0].count("autovacuum_enabled=false") == 1
            su.execute("INSERT INTO released_handle VALUES (%s, now())", (f"{marker}_extra",))
            su.execute("INSERT INTO control_rows VALUES (%s)", (control_marker + "_extra",))
            stamp = "SELECT last_autoanalyze FROM pg_stat_user_tables WHERE relname = %s"
            deadline = time.monotonic() + 30
            while time.monotonic() < deadline and not pg.log_has(evaluated(control_marker)):
                time.sleep(0.5)
                pg.settle()
            assert pg.log_has(evaluated(control_marker)), "autoanalyze never evaluated the control table, so the protected table proves nothing"
            time.sleep(15)                                                        # the protected table has had the control's time and more
            pg.settle()
            assert su.execute(stamp, ("released_handle",)).fetchone()[0] is None
            assert not pg.log_has(evaluated(marker))
            # as the switch does: the option is reset, and autovacuum then reaches the table (those rows passed the audit by then)
            su.execute("ALTER TABLE released_handle RESET (autovacuum_enabled, toast.autovacuum_enabled)")
            su.execute("INSERT INTO released_handle VALUES (%s, now())", (f"{marker}_again",))
            deadline = time.monotonic() + 30
            while time.monotonic() < deadline and not pg.log_has(evaluated(marker)):
                time.sleep(0.5)
                pg.settle()
            assert pg.log_has(evaluated(marker)), "the reset did not let autovacuum analyze the table"
