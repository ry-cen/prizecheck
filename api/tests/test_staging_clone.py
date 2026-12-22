"""The sanitized staging clone (scripts/staging_clone.py, docs/planning/dev-staging-clone/design.md), end to end on disposable
databases: a ``source`` migrated and filled through the app's own routes, an empty ``candidate`` the artifact is replayed and
loaded into, and the audit that runs there. The DB-free half is tests/tooling/test_staging_clone_policy.py.

The app reaches ``source`` through DATABASE_URL, which ``api/app/db.py`` reads on every call, so a test sets it with
``monkeypatch`` and uses the same helpers the route tests use."""
import dataclasses
import gzip
import hashlib
import io
import json
import os
import re
import subprocess
import sys
import tarfile
import threading
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path
from uuid import uuid4

import psycopg
import pytest
from psycopg import sql
from psycopg.conninfo import conninfo_to_dict, make_conninfo

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "scripts"))
import migrate  # noqa: E402
import migration_tracks  # noqa: E402
import staging_clone as sc  # noqa: E402
import staging_clone_policy as policy  # noqa: E402

from app.main import connect  # noqa: E402
from app.games.pokemon.catalog import catalog  # noqa: E402
from app.games.pokemon.prices import catalog_targets  # noqa: E402
from test_catalog_metadata import Records  # noqa: E402
from test_catalog_reconciliation import run as catalog_run  # noqa: E402
from app.games.pokemon.prices.catalog_targets import LIVE, MATCHING, activate_rule  # noqa: E402
from test_catalog_targets import card  # noqa: E402
from test_deck_cost import store  # noqa: E402,F401  (the public records store the profile routes write to)
from test_friend_copies import collector, befriend  # noqa: E402
from test_holdings import call  # noqa: E402
from test_threads import message, thread  # noqa: E402

MIGRATIONS = ROOT / "migrations"
COMMIT = "c" * 40
OWNER_EMAIL = "owner@dev.example"


# ------------------------------------------------------------------------------------------------------------- databases


def admin_url():
    url = os.environ.get("RECOVERY_TEST_DATABASE_URL")
    if not url:
        pytest.skip("RECOVERY_TEST_DATABASE_URL names the disposable PostgreSQL server")
    return url


# The databases this process made. The privilege audit reads every other database the export role can connect to, which on the
# shared test server includes other workers' databases, made and dropped all the time; reading them would make these tests depend
# on that churn and get in the way of those workers' own CREATE and DROP DATABASE. So these tests audit only their own (the
# autouse fixture below), and test_the_audit_lists_every_connectable_database checks the unscoped listing.
OWN_DATABASES = set()
LIST_OTHER_DATABASES = sc.other_databases


@pytest.fixture(autouse=True)
def _audit_only_own_databases(monkeypatch):
    monkeypatch.setattr(sc, "other_databases", lambda conn, role, database_oid: [
        row for row in LIST_OTHER_DATABASES(conn, role, database_oid) if row[1] in OWN_DATABASES])


def create(admin, template=None):
    name = "tcg_clone_" + uuid4().hex
    OWN_DATABASES.add(name)
    with psycopg.connect(admin, autocommit=True) as conn:
        conn.execute(sql.SQL("CREATE DATABASE {}" + (" TEMPLATE {}" if template else "")).format(
            *([sql.Identifier(name)] + ([sql.Identifier(template)] if template else []))))
    return name, make_conninfo(admin, dbname=name)


def drop(admin, *names):
    with psycopg.connect(admin, autocommit=True) as conn:
        for name in names:
            conn.execute(sql.SQL("DROP DATABASE IF EXISTS {} WITH (FORCE)").format(sql.Identifier(name)))


def migrate_database(url):
    run = subprocess.run([sys.executable, str(ROOT / "scripts/migrate.py")], cwd=ROOT, env={**os.environ, "DATABASE_URL": url},
                         capture_output=True, text=True)
    assert run.returncode == 0, run.stdout + run.stderr


@pytest.fixture(scope="module")
def template():
    admin = admin_url()
    name, url = create(admin)
    migrate_database(url)
    yield name
    drop(admin, name)


class World:
    def __init__(self, admin, template_name, monkeypatch):
        self.admin = admin
        self.source_name, self.source = create(admin, template_name)
        self.candidates = []
        monkeypatch.setenv("DATABASE_URL", self.source)

    def new_candidate(self):
        name, url = create(self.admin)
        self.candidates.append(name)
        return url

    def close(self):
        drop(self.admin, self.source_name, *self.candidates)


@pytest.fixture
def world(template, monkeypatch, store):
    built = World(admin_url(), template, monkeypatch)
    yield built
    built.close()


# --------------------------------------------------------------------------------------------------- export, load, audit


def export_bytes(url, release=COMMIT, pol=None):
    buffer = io.BytesIO()
    with psycopg.connect(url) as conn:
        sc.export(conn, buffer, release, MIGRATIONS, policy=pol)
    return buffer.getvalue()


def opened(data):
    return tarfile.open(fileobj=io.BytesIO(data), mode="r:")


def install(url, data, pol=None, now=None):
    """Reads, replays and loads an artifact into an empty candidate; returns the manifest."""
    with opened(data) as tar:
        manifest = sc.read_manifest(tar, now or datetime.now(timezone.utc))
        with psycopg.connect(url) as conn:
            sc.load(conn, tar, manifest, MIGRATIONS, policy=pol)
    return manifest


def audit(url, manifest):
    with psycopg.connect(url) as conn:
        sc.audit(conn, policy.POLICY, manifest)


def clone(world, data=None):
    data = data or export_bytes(world.source)
    url = world.new_candidate()
    manifest = install(url, data)
    audit(url, manifest)
    return url, manifest, data


def decompressed(data):
    """Every table member of an artifact, decompressed, as {table: bytes}."""
    found = {}
    with opened(data) as tar:
        for member in tar.getmembers():
            if member.name.startswith("data/"):
                found[member.name[5:-7]] = gzip.decompress(tar.extractfile(member).read())
    return found


def rows(url, query, *params):
    with psycopg.connect(url) as conn:
        return conn.execute(query, params).fetchall()


def scalar(url, query, *params):
    return rows(url, query, *params)[0][0]


def execute(url, query, *params):
    with psycopg.connect(url) as conn:
        conn.execute(query, params)
        conn.commit()


# ------------------------------------------------------------------------------------------------------- the source world

EMAILS = {}


def make_user(user_id, name, email):
    with connect() as conn:
        conn.execute('INSERT INTO "user"(id,name,email,"emailVerified",image) VALUES (%s,%s,%s,true,%s)',
                     (user_id, name, email, "https://img.example/" + name))


def seed(monkeypatch=None):
    """A production-shaped source: an imported catalog with Editions, collectors with Handles, a friendship, an owner binding,
    holdings in Locations and a thread with messages. Returns the ids the tests need."""
    catalog_run(Records(card(1), card(2), card(3), card(4)))
    ash, ash_handle = collector("Ash Ketchum")
    misty, misty_handle = collector("Misty Waterflower")
    for user, name in ((ash, "Ash Ketchum"), (misty, "Misty Waterflower")):
        make_user(user, name, f"{name.split()[0].lower()}@real-person.example")
    befriend(ash, misty)
    with connect() as conn:
        conn.execute("DELETE FROM owner_binding")
        conn.execute("INSERT INTO owner_binding(singleton,user_id) VALUES (true,%s)", (ash,))
        edition = conn.execute("""SELECT e.id,e.printing_id FROM catalog_edition e JOIN catalog_printing p ON p.id=e.printing_id
          WHERE p.source_id='meta-1' ORDER BY e.descriptor_key LIMIT 1""").fetchone()
        leaf = conn.execute("SELECT id FROM location WHERE owner_id=%s AND kind='storage_leaf' LIMIT 1", (ash,)).fetchone()
        if leaf is None:
            leaf = conn.execute("INSERT INTO location(owner_id,name,kind) VALUES (%s,'Unsorted','storage_leaf') RETURNING id", (ash,)).fetchone()
        conn.execute("INSERT INTO holding(owner_id,edition_id,location_id,quantity,version) VALUES (%s,%s,%s,3,1)", (ash, edition["id"], leaf["id"]))
    tid, _ = thread(ash, misty)
    return {"ash": ash, "misty": misty, "thread": tid, "edition": edition["id"], "printing": edition["printing_id"], "leaf": leaf["id"]}


# ----------------------------------------------------------------------------------------------------- report helpers


def file_report(user, body):
    response = call("POST", "/api/missing-card-reports", user, body)
    assert response.status_code == 201, response.text
    return response.json()["id"]


def approve(owner, report_id, **fields):
    response = call("POST", f"/api/admin/missing-card-reports/{report_id}/decision", owner,
                    {"decision": "approve", "reason": "Verified against physical card", **fields})
    assert response.status_code == 200, response.text
    return response.json()


def add_edition(facts, descriptor, note="Seen in hand"):
    """A maintainer-approved Edition of the seeded Printing, through the real routes."""
    report = file_report(facts["misty"], {"kind": "edition", "printing_id": str(facts["printing"]), "descriptor": descriptor,
                                          "evidence_url": "https://example.org/edition", "note": note})
    return approve(facts["ash"], report)["approved_edition_id"]


def add_printing(facts, **fields):
    body = {"kind": "printing", "set_id": "jungle", "set_name": "Jungle", "collector_number": "99", "english_name": "Pikachu",
            "evidence_url": "https://example.org/evidence", "note": "Card in hand", **fields}
    return approve(facts["ash"], file_report(facts["misty"], body))["approved_printing_id"]


def weaken(table, **actions):
    """The real policy with some columns of ``table`` exported as stored: an artifact the real audit must still refuse."""
    entry = policy.POLICY[table]
    columns = {name: (dataclasses.replace(col, action="copy", sql=None) if name in actions or not actions else col)
               for name, col in entry.columns.items() if col.action != "generated"}
    columns.update({name: col for name, col in entry.columns.items() if col.action == "generated"})
    return {**policy.POLICY, table: dataclasses.replace(entry, columns=columns, where=None if not actions else entry.where)}


def refused(call_it, *fragments):
    with pytest.raises(sc.CloneRefused) as caught:
        call_it()
    for fragment in fragments:
        assert fragment in str(caught.value), str(caught.value)
    return str(caught.value)


# ----------------------------------------------------------------------------------------- schema, policy and triggers


def test_schema_equals_policy(world):
    with psycopg.connect(world.source) as conn:
        sc.check_policy(conn, policy.POLICY, exact=True)
        assert set(sc.inventory(conn)) == {name for name, entry in policy.POLICY.items() if entry.action != "rebuild"}


@pytest.mark.parametrize("change,fragment", [
    ("ALTER TABLE holding ADD COLUMN zz text", "column holding.zz has no policy entry"),
    ("CREATE TABLE zz_new(id int)", "table zz_new has no policy entry"),
    ("ALTER TABLE location ALTER COLUMN name TYPE varchar(40)", "location.name is character varying(40)"),
])
def test_schema_change_aborts(world, change, fragment):
    execute(world.source, change)
    with psycopg.connect(world.source) as conn:
        refused(lambda: sc.check_policy(conn, policy.POLICY, exact=True), fragment)
    with psycopg.connect(world.source) as conn:
        refused(lambda: sc.export(conn, io.BytesIO(), COMMIT, MIGRATIONS), fragment)


def test_new_column_aborts(world):
    test_schema_change_aborts(world, "ALTER TABLE thread_event ADD COLUMN zz text", "thread_event.zz")


def test_new_table_aborts(world):
    test_schema_change_aborts(world, "CREATE TABLE zz_other(id int)", "zz_other")


def test_changed_type_aborts(world):
    test_schema_change_aborts(world, "ALTER TABLE location ALTER COLUMN name TYPE varchar(40)", "location.name is")


def test_trigger_list(world):
    found = {(table, name) for table, name in rows(world.source, """SELECT c.relname, t.tgname FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
      WHERE NOT t.tgisinternal AND c.relnamespace = 'public'::regnamespace""")}
    assert found == set(policy.TRIGGERS)
    deferred = {(table, name) for table, name in rows(world.source, """SELECT c.relname, t.tgname FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
      WHERE NOT t.tgisinternal AND t.tgdeferrable AND c.relnamespace = 'public'::regnamespace""")}
    assert deferred == {key for key, kind in policy.TRIGGERS.items() if kind == "deferred"}


# --------------------------------------------------------------------------------------------- round trip and sequences


def definitions(url):
    queries = {
        "triggers": "SELECT c.relname, t.tgname, pg_get_triggerdef(t.oid) FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid WHERE NOT t.tgisinternal ORDER BY 1, 2",
        "constraints": "SELECT conrelid::regclass::text, conname, pg_get_constraintdef(oid) FROM pg_constraint WHERE connamespace = 'public'::regnamespace ORDER BY 1, 2",
        "indexes": "SELECT tablename, indexname, indexdef FROM pg_indexes WHERE schemaname = 'public' ORDER BY 1, 2",
        "sequences": "SELECT sequencename, data_type::text, start_value, increment_by, min_value, max_value, cycle FROM pg_sequences WHERE schemaname = 'public' ORDER BY 1",
        "identity": "SELECT attrelid::regclass::text, attname, attidentity, attgenerated FROM pg_attribute WHERE attrelid IN (SELECT oid FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relkind = 'r') AND attnum > 0 AND NOT attisdropped ORDER BY 1, 2",
    }
    return {name: rows(url, query) for name, query in queries.items()}


def test_round_trip(world):
    facts = seed()
    # a closed round, a pending friendship, sibling Locations (their names are pseudonymised apart), a promised loan
    closed, closed_round = thread(facts["ash"], facts["misty"], closed=True)
    third, _ = collector("Brock Harrison")
    call("POST", "/api/social/friend-requests", third, {"collector_id": facts["ash"], "idempotency_key": str(uuid4())})
    with connect() as conn:
        root = uuid4()
        conn.execute("INSERT INTO location(id,owner_id,name,kind) VALUES (%s,%s,'Binder shelf','organization')", (root, facts["ash"]))
        for name in ("Cases", "Boxes"):
            conn.execute("INSERT INTO location(id,owner_id,name,kind,parent_id) VALUES (%s,%s,%s,'storage_leaf',%s)", (uuid4(), facts["ash"], name, root))
    # a round whose proposer is gone (null participant) and whose closer is neither participant (an orphan closed_by)
    orphan = str(uuid4())
    replica(world.source, ("UPDATE thread SET user_low = NULL, user_high = NULL WHERE id = %s", (closed,)),
            ("DELETE FROM thread_member WHERE thread_id = %s", (closed,)),
            ("UPDATE trade SET proposer_id = NULL, recipient_id = NULL, closed_by = %s WHERE id = %s", (orphan, closed_round)))
    assert scalar(world.source, "SELECT closed_by FROM trade WHERE id = %s", closed_round) == orphan
    url, manifest, data = clone(world)
    assert rows(url, "SELECT proposer_id, proposer_name, closed_by FROM trade WHERE id = %s", closed_round)[0] == (None, "Former collector", None)
    assert rows(url, "SELECT recipient_id, recipient_name FROM trade WHERE id = %s", closed_round)[0] == (None, "Former collector")
    assert definitions(url) == definitions(world.source)
    for table, record in manifest["tables"].items():
        assert scalar(url, sql.SQL("SELECT count(*) FROM {}").format(sql.Identifier(table)).as_string()) == record["rows"], table
    names = {row[0] for row in rows(url, "SELECT name FROM location WHERE owner_id = %s", facts["ash"])}
    assert not names & {"Binder shelf", "Cases", "Boxes"}
    assert scalar(url, "SELECT count(*) FROM friendship WHERE state <> 'accepted'") >= 1
    # generated columns are recomputed, never loaded
    generated = [(table, name) for table, entry in policy.POLICY.items() for name, col in entry.columns.items() if col.action == "generated"]
    assert generated
    for table, name in generated:
        assert name not in {column for column, _ in manifest["tables"].get(table, {"columns": []})["columns"]}


def test_shared_sequence(world):
    facts = seed()
    trade_thread, trade_id = thread(facts["ash"], facts["misty"])
    loan_thread, loan_id = thread(facts["ash"], facts["misty"], kind="loan")
    replica(world.source,
            ("INSERT INTO trade_line(trade_id,side,edition_id,position,quantity) VALUES (%s,'proposer',%s,1,1)", (trade_id, facts["edition"])),
            ("INSERT INTO trade_pick(id,trade_id,side,owner_id,edition_id,source_location_id,quantity) VALUES (5000,%s,'proposer',%s,%s,%s,1)",
             (trade_id, facts["ash"], facts["edition"], facts["leaf"])),
            ("INSERT INTO loan_line(loan_id,edition_id,position,requested,promised,written_off) VALUES (%s,%s,1,1,1,0)", (loan_id, facts["edition"])),
            ("INSERT INTO loan_pick(id,loan_id,owner_id,edition_id,source_location_id,quantity) VALUES (10,%s,%s,%s,%s,1)",
             (loan_id, facts["ash"], facts["edition"], facts["leaf"])))
    url, manifest, data = clone(world)
    assert scalar(url, "SELECT max(id) FROM trade_pick") == 5000 and scalar(url, "SELECT max(id) FROM loan_pick") == 10
    with psycopg.connect(url) as conn:
        conn.execute("SET session_replication_role = replica")
        new_loan = conn.execute("INSERT INTO loan_pick(loan_id,owner_id,edition_id,source_location_id,quantity) VALUES (%s,%s,%s,%s,1) RETURNING id",
                                (loan_id, facts["ash"], facts["edition"], facts["leaf"])).fetchone()[0]
        new_trade = conn.execute("INSERT INTO trade_pick(trade_id,side,owner_id,edition_id,source_location_id,quantity) VALUES (%s,'proposer',%s,%s,%s,1) RETURNING id",
                                 (trade_id, facts["ash"], facts["edition"], facts["leaf"])).fetchone()[0]
        conn.rollback()
    assert new_loan > 5000 and new_trade > 5000 and new_loan != new_trade


# ------------------------------------------------------------------------------------------------------------------ canary

MARKERS = {"set_id": "zqxsetid", "number": "zqxnum9", "label": "Zqxlabel", "key": "zqxkey", "note": "zqxnote", "link": "zqxlink",
           "reason": "zqxreason", "mail": "zqxmail@zqx.example", "phone": "+1 555 019 9422", "live": "zqxlive", "chat": "zqxchat"}
ALLOWED = ("zqxname", "zqxsetname")


def activate(kind, user):
    with connect() as conn, conn.transaction():
        return activate_rule(conn, kind, 1, user, "https://example.org/rule", "Reviewed against the target")


def live_correct(facts, name, printing=None):
    """A maintainer's Live correction through the route, with the typed name in the reviewed inputs."""
    printing = printing or facts["printing"]
    admin = "/api/admin/catalog-metadata"
    item = call("GET", f"{admin}/printings/{printing}", facts["ash"])
    assert item.status_code == 200, item.text
    item = item.json()
    body = {"target": "live", "printing_id": str(printing), "edition_id": None, "decision": "correct",
            "basis_revision": item["basis_revision"], "evidence_digest": item["evidence_digest"],
            "evidence_url": f"https://{MARKERS['link']}.example/live", "reason": f"{MARKERS['reason']} live", "report_ids": [],
            "reviewed_value": {"category": "Pokemon", "name": name, "set_code": "DAB", "collector_number": "1"}}
    response = call("POST", f"{admin}/decisions", facts["ash"], body)
    assert response.status_code == 200, response.text


def type_markers(facts):
    """Fills every free-text, jsonb and array column a person can reach with a marker, through the real routes."""
    pikachu = add_printing(facts, set_id=MARKERS["set_id"], set_name="Zqxsetname", collector_number=MARKERS["number"],
                           english_name="Zqxname", note=f"{MARKERS['note']} {MARKERS['mail']} {MARKERS['phone']}",
                           evidence_url=f"https://{MARKERS['link']}.example/printing")
    add_edition(facts, {"label": MARKERS["label"], MARKERS["key"]: MARKERS["label"]},
                note=f"{MARKERS['note']} {MARKERS['mail']} {MARKERS['phone']}")
    activate(LIVE, facts["ash"])
    live_correct(facts, "Zqxlive")
    assert message(facts["ash"], facts["thread"], f"{MARKERS['chat']} {MARKERS['mail']} {MARKERS['phone']}").status_code == 201
    return pikachu


def leaks(url):
    """{table: rows} whose text holds a marker, ignoring the allowed card and set names."""
    found = {}
    for (table,) in rows(url, "SELECT relname FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relkind = 'r' ORDER BY 1"):
        query = sql.SQL("SELECT count(*) FROM {} t WHERE replace(replace(lower(t::text), 'zqxname', ''), 'zqxsetname', '') ~ '(zqx|555 019 9422|5550199422)'")
        count = scalar(url, query.format(sql.Identifier(table)).as_string())
        if count:
            found[table] = count
    return found


def run_rollout_and_backfill(url, monkeypatch, tmp_path):
    from app.games.pokemon.catalog import public_catalog, rule_rollout
    from app.core.publications.public_projection import public_record_store
    monkeypatch.setenv("DATABASE_URL", url)
    monkeypatch.setenv("PUBLIC_PROJECTION_DIR", str(tmp_path / "projection"))
    (tmp_path / "projection").mkdir(exist_ok=True)
    public_record_store().initialize(deadline=time.monotonic() + 10)
    outcome = rule_rollout.apply_newest_rules()
    assert outcome and "failed" not in outcome.values(), outcome
    public_catalog.backfill()


MARKER_PATTERNS = {name: re.escape(value.lower()) for name, value in MARKERS.items() if name not in ("mail", "phone")}
MARKER_PATTERNS["mail"] = "zqxmail"
MARKER_PATTERNS["phone"] = "(555 019 9422|5550199422)"
MARKER_PATTERNS["name"] = "zqxname"
MARKER_PATTERNS["setname"] = "zqxsetname"
# the only columns where an approved card or set name may appear: the display copies of an approved Printing
APPROVED_NAME_COLUMNS = {("catalog_generation_printing", "display_name"), ("catalog_generation_printing", "search_name"),
                         ("catalog_generation_printing", "set_name"), ("catalog_identity", "display_name"), ("catalog_identity", "identity_key"),
                         ("catalog_printing_display", "display_name"), ("catalog_printing_display", "set_name")}
# where each marker is typed in the source, one entry per sensitive field a person can reach through a route
SOURCE_FIELDS = {
    "set_id": {("missing_card_report", "set_id")}, "number": {("missing_card_report", "collector_number")},
    "name": {("missing_card_report", "english_name")}, "setname": {("missing_card_report", "set_name")},
    "label": {("missing_card_report", "descriptor"), ("catalog_edition", "descriptor")},
    "key": {("missing_card_report", "descriptor"), ("catalog_edition", "descriptor")},
    "note": {("missing_card_report", "note")}, "mail": {("missing_card_report", "note"), ("thread_message", "body")},
    "phone": {("missing_card_report", "note"), ("thread_message", "body")}, "chat": {("thread_message", "body")},
    "link": {("missing_card_report", "evidence_url"), ("catalog_override", "evidence_url"), ("catalog_metadata_decision", "evidence_url")},
    "reason": {("catalog_metadata_decision", "reason")},
    "live": {("catalog_metadata_decision", "reviewed_value"), ("catalog_printing_metadata", "live_inputs"), ("catalog_printing_metadata", "live_identity")},
}


def marker_columns(url):
    """{(table, column): {marker names}} for every text, jsonb or array column whose value holds a marker."""
    found = {}
    columns = rows(url, """SELECT c.relname, a.attname FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid
      WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r' AND a.attnum > 0 AND NOT a.attisdropped AND a.attgenerated = ''
      AND a.atttypid IN ('text'::regtype, 'jsonb'::regtype, 'text[]'::regtype, 'varchar'::regtype) ORDER BY 1, 2""")
    everything = "(" + "|".join(MARKER_PATTERNS.values()) + ")"
    for table, column in columns:
        probe = sql.SQL("SELECT count(*) FROM {} WHERE lower({}::text) ~ {}").format(sql.Identifier(table), sql.Identifier(column), sql.Literal(everything))
        if not scalar(url, probe.as_string()):
            continue
        for name, pattern in MARKER_PATTERNS.items():
            query = sql.SQL("SELECT count(*) FROM {} WHERE lower({}::text) ~ {}").format(sql.Identifier(table), sql.Identifier(column), sql.Literal(pattern))
            if scalar(url, query.as_string()):
                found.setdefault((table, column), set()).add(name)
    return found


def only_approved_names(url):
    """No marker anywhere in the database, except an approved name in exactly the approved columns."""
    found = marker_columns(url)
    stray = {key: sorted(names) for key, names in found.items() if key not in APPROVED_NAME_COLUMNS or names - {"name", "setname"}}
    assert stray == {}, stray


def test_canary(world, monkeypatch, tmp_path):
    facts = seed()
    type_markers(facts)
    source = marker_columns(world.source)
    for name, fields in SOURCE_FIELDS.items():            # each marker reached the source, in each field a person can fill
        assert all(name in source.get(field, ()) for field in fields), (name, [field for field in fields if name not in source.get(field, ())])
    data = export_bytes(world.source)
    allowed_tables = {table for table, _ in APPROVED_NAME_COLUMNS}
    for table, blob in decompressed(data).items():
        text = blob.lower()
        if table in allowed_tables:
            text = text.replace(b"zqxname", b"").replace(b"zqxsetname", b"")
        assert b"zqx" not in text and b"555 019 9422" not in text, f"the artifact's {table} holds a marker"
    url = world.new_candidate()
    manifest = install(url, data)
    audit(url, manifest)
    only_approved_names(url)
    assert any(key in APPROVED_NAME_COLUMNS for key in marker_columns(url)), "the approved names must survive, or the exception proves nothing"
    run_rollout_and_backfill(url, monkeypatch, tmp_path)
    only_approved_names(url)


# Written out by hand from the design's changed and emptied tables, so a change to the policy cannot change what is checked.
# Collector text the clone must never carry: names, handles, emails, Location names, report-derived values and stored errors.
SENSITIVE = {
    "user": ("name", "email", "image"), "collector_profile": ("handle", "handle_key", "display_name"), "location": ("name",),
    "thread_message": ("body",), "loan": ("lender_name", "borrower_name"), "trade": ("proposer_name", "recipient_name"),
    "inbox_update": ("other_name",), "discovery_setting": ("zip",),
    "missing_card_report": ("reporter_id", "set_id", "set_name", "collector_number", "english_name", "descriptor", "evidence_url", "note", "review_reason"),
    "catalog_attribute_decision": ("evidence_url", "reason"), "catalog_card_identity_decision": ("evidence_url", "reason"),
    "catalog_edition_replacement": ("evidence_url", "reason"), "catalog_metadata_decision": ("evidence_url", "reason"),
    "catalog_override": ("evidence_url", "reason"), "catalog_rule_activation": ("evidence_url", "reason"),
    "catalog_review": ("evidence_url", "reason"), "catalog_source_reference": ("evidence_url",),
    "catalog_rule_rollout": ("error",), "catalog_run": ("error",), "price_import": ("public_error",), "thread_event": ("source_key",),
}
EMPTIED = ("account", "art_fetch_failure", "art_hit", "art_large_upgrade", "art_object", "auth_rate_event", "auth_send_event", "block",
           "catalog_approval_code", "catalog_attribute_report", "catalog_metadata_report", "catalog_public_outbox", "collection_import",
           "collection_import_row", "collection_import_start", "conversation", "conversation_member", "deck_format_result", "deck_publication",
           "friend_request_declined", "handle_lookup_event", "inventory_undo", "invite_link", "invite_projection_outbox", "location_command",
           "message", "moderation_event", "move_manifest", "move_manifest_entry", "move_manifest_item", "move_response", "mutation_request",
           "mutation_response", "native_credential", "native_grant", "native_rate_event", "operations_alert", "operations_counter",
           "operations_hour", "operations_quota", "publication_command", "released_handle", "session", "trade_report", "trade_report_message", "trade_report_trade", "verification", "request_latency_hour")
# Columns that are unique or shaped, so each row gets its own marker
PER_ROW = {("user", "email"): "'zqxcol_email_' || id || '@x.example'",
           ("collector_profile", "handle"): "'zqxcol_' || left(md5(user_id), 8), handle_key = 'zqxcol_' || left(md5(user_id), 8)",
           ("collector_profile", "handle_key"): "'zqxcol_' || left(md5(user_id), 8)"}
# Columns that cannot be filled directly in the source, each with the reason; none is expected today.
UNFILLABLE = {}


def fill_value(kind, marker):
    if kind in ("text", "character varying"):
        return marker
    if kind.startswith("character("):
        return marker[:5]
    if kind == "jsonb":
        return json.dumps({"k": marker})
    if kind == "text[]":
        return [marker]
    raise AssertionError(f"no marker form for type {kind}")


def column_types(url, table):
    return dict(rows(url, """SELECT a.attname, format_type(a.atttypid, a.atttypmod) FROM pg_attribute a WHERE a.attrelid = %s::regclass
      AND a.attnum > 0 AND NOT a.attisdropped AND a.attgenerated = ''""", table))


def dummy_row(url, table, marker):
    """One row of ``table`` in the source, every NOT NULL column without a default filled, triggers and foreign keys off."""
    needed = rows(url, """SELECT a.attname, format_type(a.atttypid, a.atttypmod) FROM pg_attribute a WHERE a.attrelid = %s::regclass AND a.attnum > 0
      AND NOT a.attisdropped AND a.attgenerated = '' AND a.attidentity = '' AND a.attnotnull
      AND NOT EXISTS (SELECT 1 FROM pg_attrdef d WHERE d.adrelid = a.attrelid AND d.adnum = a.attnum)""", table)
    simple = {"uuid": str(uuid4()), "integer": 1, "bigint": 1, "smallint": 1, "boolean": False, "numeric": 1, "double precision": 1.0,
              "timestamp with time zone": datetime.now(timezone.utc), "date": datetime.now(timezone.utc).date(), "bytea": b"x", "inet": "10.0.0.1"}
    values = {}
    for name, kind in needed:
        if kind.startswith("numeric"):
            values[name] = 1
        elif kind == "uuid[]":
            values[name] = []
        elif kind == "jsonb":
            values[name] = "{}"                        # an empty object passes every strict JSON rule
        else:
            values[name] = simple[kind] if kind in simple else fill_value(kind, marker)
    with psycopg.connect(url) as conn:
        conn.execute("SET session_replication_role = replica")
        # the source is a disposable copy: CHECKs that would refuse an arbitrary row are dropped from the table being filled
        for (name,) in conn.execute("SELECT conname FROM pg_constraint WHERE conrelid = %s::regclass AND contype = 'c'", (table,)).fetchall():
            conn.execute(sql.SQL("ALTER TABLE {} DROP CONSTRAINT {}").format(sql.Identifier(table), sql.Identifier(name)))
        if values:
            columns = sql.SQL(", ").join(sql.Identifier(name) for name in values)
            conn.execute(sql.SQL("INSERT INTO {} ({}) VALUES ({})").format(sql.Identifier(table), columns, sql.SQL(", ").join(sql.Placeholder() for _ in values)),
                         list(values.values()))
        else:
            conn.execute(sql.SQL("INSERT INTO {} DEFAULT VALUES").format(sql.Identifier(table)))
        conn.commit()


def test_free_text_columns_never_copied(world):
    """Every collector-text column, filled directly in the source with a marker of its own, is absent from the artifact."""
    facts = seed()
    type_markers(facts)
    filled, failed = set(), {}
    for table, columns in SENSITIVE.items():
        types = column_types(world.source, table)
        assert set(columns) <= set(types), (table, set(columns) - set(types))
        if not scalar(world.source, sql.SQL("SELECT count(*) FROM {}").format(sql.Identifier(table)).as_string()):
            dummy_row(world.source, table, "zqxdum_seed")
            if table == "inbox_update":                    # only an owner's own updates are exported
                execute(world.source, "UPDATE inbox_update SET recipient_id = %s", facts["ash"])
        for column in columns:
            marker = f"zqxcol_{table}_{column}".lower()
            try:
                with psycopg.connect(world.source) as conn:
                    conn.execute("SET session_replication_role = replica")
                    if (table, column) in PER_ROW:
                        cur = conn.execute(sql.SQL("UPDATE {} SET {} = {}").format(sql.Identifier(table), sql.Identifier(column), sql.SQL(PER_ROW[(table, column)])))
                    else:
                        cur = conn.execute(sql.SQL("UPDATE {} SET {} = %s").format(sql.Identifier(table), sql.Identifier(column)),
                                           (fill_value(types[column], marker),))
                    conn.commit()
                assert cur.rowcount, f"{table}.{column}: no row to fill"
                filled.add((table, column))
            except psycopg.Error as error:
                failed[(table, column)] = type(error).__name__
    assert set(failed) == set(UNFILLABLE), failed
    assert filled == {(table, column) for table, columns in SENSITIVE.items() for column in columns} - set(UNFILLABLE)
    data = export_bytes(world.source)
    with opened(data) as tar:
        manifest = json.loads(tar.extractfile("manifest.json").read())
    for table in SENSITIVE:
        assert manifest["tables"][table]["rows"] > 0, f"{table} sends no rows, so its filled columns prove nothing"
    reached = sorted(table for table, blob in decompressed(data).items() if b"zqxcol_" in blob.lower())
    assert reached == [], f"a filled column reached the artifact: {reached}"


def test_emptied_tables_hold_nothing(world):
    facts = seed()
    for table in EMPTIED:
        if not scalar(world.source, sql.SQL("SELECT count(*) FROM {}").format(sql.Identifier(table)).as_string()):
            dummy_row(world.source, table, "zqxdum_empty")
        assert scalar(world.source, sql.SQL("SELECT count(*) FROM {}").format(sql.Identifier(table)).as_string()), table
    data = export_bytes(world.source)
    with opened(data) as tar:
        manifest = json.loads(tar.extractfile("manifest.json").read())
        names = {member.name for member in tar.getmembers()}
    for table in EMPTIED:
        assert manifest["tables"][table]["rows"] == 0 and f"data/{table}.bin.gz" not in names, table
    assert all(b"zqxcol_" not in blob.lower() for blob in decompressed(data).values())
    clone(world, data)


def marker_columns_for(url, pattern):
    found = {}
    for (table,) in rows(url, "SELECT relname FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relkind = 'r' ORDER BY 1"):
        count = scalar(url, sql.SQL("SELECT count(*) FROM {} t WHERE lower(t::text) ~ {}").format(sql.Identifier(table), sql.Literal(pattern)).as_string())
        if count:
            found[table] = count
    return found


# ------------------------------------------------------------------------------------------------------- the catalog rules


def rejected(world, pol, fragment=None):
    """A source exported under a weaker policy must not get through this release's load and audit."""
    data = export_bytes(world.source, pol=pol)
    url = world.new_candidate()
    with pytest.raises(sc.CloneRefused) as caught:
        audit_after_install(url, data)
    if fragment:
        assert fragment in str(caught.value)
    return str(caught.value)


def audit_after_install(url, data):
    manifest = install(url, data)
    audit(url, manifest)


def display(url, printing):
    return rows(url, "SELECT set_id, collector_number FROM catalog_printing_display WHERE printing_id = %s", printing)[0]


def test_number_membership(world, monkeypatch, tmp_path):
    facts = seed()
    typed = add_printing(facts, set_id="swsh3", set_name="Darkness Ablaze", collector_number="1234/5678", english_name="Zubat")
    kept = add_printing(facts, set_id="jungle", set_name="Jungle", collector_number="3", english_name="Eevee")
    url, manifest, data = clone(world)
    assert display(url, typed) == ("swsh3", "S0")      # an imported set id stays, an absent number becomes S0
    set_id, number = display(url, kept)
    assert number == "3" and re.fullmatch(r"staging-[0-9a-f]{12}", set_id)
    run_rollout_and_backfill(url, monkeypatch, tmp_path)
    assert display(url, typed) == ("swsh3", "S0")
    assert scalar(url, "SELECT collector_number FROM catalog_generation_printing WHERE printing_id = %s", typed) == "S0"


def refuses_unspecified(facts, printing):
    """The maintainer routes still refuse a mapping for the Unspecified Variant that approving a Printing gives it."""
    edition = scalar(os.environ["DATABASE_URL"], "SELECT id FROM catalog_edition WHERE printing_id = %s AND descriptor->>'label' = 'Unspecified Variant'", printing)
    assert edition, "approving a Printing must leave it an Unspecified Variant"
    admin = "/api/admin/catalog-metadata"
    item = call("GET", f"{admin}/editions/{edition}", facts["ash"])
    assert item.status_code == 200, item.text
    item = item.json()
    for decision, value in (("verify_source", None), ("correct", {"product_id": 5, "quote_variant": None})):
        body = {"target": item["target"], "printing_id": item["printing_id"], "edition_id": item["edition_id"], "decision": decision,
                "basis_revision": item["basis_revision"], "evidence_digest": item["evidence_digest"],
                "evidence_url": "https://example.org/evidence", "reason": "Checked the physical card", "report_ids": [],
                **({"reviewed_value": value} if value is not None else {})}
        response = call("POST", f"{admin}/decisions", facts["ash"], body)
        assert (response.status_code, response.json()["detail"]["code"]) == (422, "UNSPECIFIED_VARIANT"), response.text
    assert scalar(os.environ["DATABASE_URL"], "SELECT mapping_state FROM catalog_edition_metadata WHERE edition_id = %s", edition) == "unverified"


def art_withheld(url, edition):
    return scalar(url, "SELECT art_withheld FROM catalog_edition_art WHERE edition_id = %s", edition)


def test_vocabulary_keeps_safe_values(world, monkeypatch, tmp_path):
    facts = seed()
    # a Pokémon Center promo whose own import supplies the `holo` type
    promo = card(5, **{"id": "svp-5", "localId": "5", "variants_detailed__0__type": "holo"})
    other_set = card(6, **{"set__id": "sv1", "set__name": "Scarlet and Violet", "localId": "77"})
    catalog_run(Records(card(1), card(2), card(3), card(4), promo, other_set))
    with connect() as conn:
        promo_printing = conn.execute("SELECT id FROM catalog_printing WHERE source_id = 'svp-5'").fetchone()["id"]
    safe_facts = {**facts, "printing": promo_printing}
    stamped = add_edition(safe_facts, {"type": "holo", "stamp": ["pokemon-center"]})
    safe = add_edition(facts, {"type": "reverse", "size": "standard", "stamp": ["pokemon-center"]})
    # an approved Printing in an imported set keeps an imported number
    kept = add_printing(facts, set_id="swsh3", set_name="Darkness Ablaze", collector_number="77", english_name="Zubat")
    assert art_withheld(world.source, stamped) is True
    url, manifest, data = clone(world)
    assert rows(url, "SELECT descriptor FROM catalog_edition WHERE id = %s", stamped)[0][0] == {"type": "holo", "stamp": ["pokemon-center"]}
    assert rows(url, "SELECT descriptor FROM catalog_edition WHERE id = %s", safe)[0][0] == {"type": "reverse", "size": "standard", "stamp": ["pokemon-center"]}
    assert display(url, kept) == ("swsh3", "77")
    assert art_withheld(url, stamped) is True
    monkeypatch.setenv("DATABASE_URL", url)
    refuses_unspecified(facts, kept)                              # before the rollout, on the loaded candidate
    run_rollout_and_backfill(url, monkeypatch, tmp_path)
    assert art_withheld(url, stamped) is True
    refuses_unspecified(facts, kept)                              # and after it
    assert rows(url, "SELECT descriptor FROM catalog_edition WHERE id = %s", stamped)[0][0] == {"type": "holo", "stamp": ["pokemon-center"]}
    # approving a Printing whose number the import already has is still refused as a duplicate
    duplicate = file_report(facts["misty"], {"kind": "printing", "set_id": "swsh3", "set_name": "Darkness Ablaze", "collector_number": "77",
                                             "english_name": "Zubat", "evidence_url": "https://example.org/evidence"})
    response = call("POST", f"/api/admin/missing-card-reports/{duplicate}/decision", facts["ash"],
                    {"decision": "approve", "reason": "Checked", "evidence_url": "https://example.org/evidence"})
    assert response.status_code != 200


STATES = ("unverified", "quarantined", "rule", "maintainer")
DESCRIPTORS = ({"label": "Zqxtyped"}, {"type": "holo", "thirdParty": "Zqxtyped"}, {"stamp": ["pokemon-center"], "zqxextra": "Zqxtyped"})


def put_state(facts, edition, state):
    with connect() as conn:
        if state == "unverified":
            conn.execute("UPDATE catalog_edition_metadata SET mapping_state='unverified', auto_closed=false WHERE edition_id=%s", (edition,))
        elif state == "quarantined":
            conn.execute("""UPDATE catalog_edition_metadata SET mapping_state='quarantined', mapping_reason='candidate_changed',
              auto_closed=true, product_id=4242, quote_variant='holo-1' WHERE edition_id=%s""", (edition,))
        elif state == "rule":
            activation = conn.execute("SELECT activation_id FROM catalog_rule_state WHERE kind=%s", (MATCHING,)).fetchone()["activation_id"]
            conn.execute("""UPDATE catalog_edition_metadata SET mapping_state='verified', mapping_basis='matching_rule', product_id=4242,
              quote_variant='holo-1', matching_activation_id=%s, auto_closed=true, accepted_fingerprint='f1' WHERE edition_id=%s""",
                         (activation, edition))
        else:
            decision = conn.execute("""INSERT INTO catalog_metadata_decision(target,printing_id,edition_id,decision,reviewed_value,checks,
              basis_revision,evidence_url,reason,reviewer_id,clock_revision) VALUES ('marketplace',%s,%s,'correct','{}','{}',1,
              'https://zqxlink.example/m','zqxreason',%s,1) RETURNING id""", (facts["printing"], edition, facts["ash"])).fetchone()["id"]
            conn.execute("""UPDATE catalog_edition_metadata SET mapping_state='verified', mapping_basis='maintainer', product_id=4242,
              quote_variant='holo-1', mapping_decision_id=%s, auto_closed=true WHERE edition_id=%s""", (decision, edition))
        conn.execute("UPDATE catalog_edition_metadata SET mapping_evidence = %s WHERE edition_id = %s",
                     (json.dumps({"checked": "Zqxevidence", "product": 4242}), edition))
        conn.execute("""INSERT INTO edition_price_binding(edition_id,product_id,mapping_revision,sub_type_name) VALUES (%s,4242,1,'Holofoil')
          ON CONFLICT (edition_id) DO NOTHING""", (edition,))


def replaced_state(url, edition):
    """The Edition's descriptor, its whole marketplace state, its price bindings, its art and the Printing's fallback art, as one value."""
    descriptor = rows(url, "SELECT descriptor, descriptor_key FROM catalog_edition WHERE id = %s", edition)[0]
    meta = rows(url, """SELECT mapping_state, mapping_reason, mapping_basis, product_id, quote_variant, matching_activation_id,
      auto_closed, mapping_candidate, quote_candidate, mapping_evidence FROM catalog_edition_metadata WHERE edition_id = %s""", edition)[0]
    printing = scalar(url, "SELECT printing_id FROM catalog_edition WHERE id = %s", edition)
    return (descriptor, meta, scalar(url, "SELECT count(*) FROM edition_price_binding WHERE edition_id = %s", edition),
            rows(url, "SELECT * FROM catalog_edition_art WHERE edition_id = %s", edition),
            rows(url, "SELECT * FROM catalog_printing_fallback_art WHERE printing_id = %s", printing))


def reexamine(url, monkeypatch, edition, owner):
    """What a deploy and the price runner do next on the candidate: --rebind-only (binding, art, publishing without a fetch),
    refresh_editions on the Edition, and the V1-V3 matching rules activated in turn."""
    from app.games.pokemon.prices import price_import
    from app.games.pokemon.prices.catalog_targets import TargetContext, refresh_editions
    monkeypatch.setenv("DATABASE_URL", url)
    monkeypatch.setattr(price_import, "make_client", lambda *a, **k: pytest.fail("rebind-only must not fetch"))
    # a price record of the kind production publishes, left on the replaced Edition: --rebind-only must remove it
    from app.core.publications.public_projection import public_record_store
    from app.core.publications.public_records import price_key
    store = public_record_store()
    ref = scalar(url, "SELECT public_ref FROM catalog_edition WHERE id = %s", edition)
    key = price_key(ref)
    current = store.read_records([key], deadline=time.monotonic() + 10).records[key]
    assert store.compare_and_swap({key: current.version}, {key: {"mapping_revision": 1, "product_id": 4242, "amount": "1.5"}}, deadline=time.monotonic() + 10)
    execute(url, "INSERT INTO public_price_ref(edition_ref) VALUES (%s) ON CONFLICT DO NOTHING", ref)
    assert store.read_records([key], deadline=time.monotonic() + 10).records[key].value is not None
    assert price_import.main(["--rebind-only"]) == 0
    assert store.read_records([key], deadline=time.monotonic() + 10).records[key].value is None, "the stale price record is still published"
    assert scalar(url, "SELECT count(*) FROM public_price_ref WHERE edition_ref = %s", ref) == 0
    with connect() as conn, conn.transaction():
        refresh_editions(conn, TargetContext(conn), [edition])
        refresh_editions(conn, TargetContext(conn), [edition], complete=True)
    for version in (2, 3):
        with connect() as conn, conn.transaction():
            activate_rule(conn, MATCHING, version, owner,
                          "https://example.org/rule", "Reviewed against the target")


@pytest.mark.parametrize("state", STATES)
@pytest.mark.parametrize("descriptor", DESCRIPTORS, ids=("label", "third-party", "stamp"))
def test_replaced_edition(world, monkeypatch, tmp_path, state, descriptor):
    facts = seed()
    activate(MATCHING, facts["ash"])
    edition = add_edition(facts, descriptor)
    put_state(facts, edition, state)
    url, manifest, data = clone(world)
    row = rows(url, "SELECT descriptor, descriptor_key FROM catalog_edition WHERE id = %s", edition)[0]
    assert row[0] == {"label": "Staging variant 1"} and json.loads(row[1]) == row[0] and row[1] == json.dumps(row[0], sort_keys=True)
    meta = rows(url, """SELECT mapping_state, mapping_reason, mapping_basis, product_id, quote_variant, mapping_decision_id,
      matching_activation_id, accepted_fingerprint, auto_closed, mapping_candidate, quote_candidate FROM catalog_edition_metadata WHERE edition_id = %s""", edition)[0]
    assert meta == ("unverified", "reviewed_unmapped", None, None, None, None, None, None, True, {}, {})
    assert scalar(url, "SELECT mapping_evidence FROM catalog_edition_metadata WHERE edition_id = %s", edition) == {}
    assert scalar(url, "SELECT count(*) FROM edition_price_binding WHERE edition_id = %s", edition) == 0
    run_rollout_and_backfill(url, monkeypatch, tmp_path)
    assert rows(url, "SELECT mapping_state, product_id FROM catalog_edition_metadata WHERE edition_id = %s", edition)[0] == ("unverified", None)
    assert scalar(url, "SELECT count(*) FROM edition_price_binding WHERE edition_id = %s", edition) == 0
    state = replaced_state(url, edition)
    reexamine(url, monkeypatch, edition, facts["ash"])
    assert replaced_state(url, edition) == state, "re-evaluating the replaced Edition must change nothing"
    assert state[2] == 0 and state[1] == ("unverified", "reviewed_unmapped", None, None, None, None, True, {}, {}, {})
    assert "zqx" not in json.dumps(rows(url, "SELECT descriptor FROM catalog_edition WHERE id = %s", edition)).lower()


def test_replacement_keys(world):
    facts = seed()
    first = add_edition(facts, {"label": "Zqx one"})
    second = add_edition(facts, {"label": "Zqx two"})
    third = add_edition(facts, {"label": "Staging variant 1"})   # a typed label equal to a replacement key
    url, manifest, data = clone(world)
    labels = {row[0]: row[1]["label"] for row in rows(url, "SELECT id, descriptor FROM catalog_edition WHERE id = ANY(%s)", [first, second, third])}
    assert sorted(labels.values()) == ["Staging variant 1", "Staging variant 2", "Staging variant 3"]
    ordered = sorted(labels)                                      # id order
    assert [labels[key] for key in ordered] == ["Staging variant 1", "Staging variant 2", "Staging variant 3"]
    assert not any(re.search(r"[0-9a-f]{8}-[0-9a-f]{4}", label) for label in labels.values())
    with psycopg.connect(url) as conn:
        assert sc.descriptor_plan(conn)[0] == {}                  # a second pass changes nothing
    # an imported label that starts like a replacement is refused
    with connect() as conn:
        victim = conn.execute("""SELECT e.id FROM catalog_edition e WHERE NOT EXISTS (SELECT 1 FROM catalog_override o WHERE o.edition_id = e.id) LIMIT 1""").fetchone()["id"]
        conn.execute("UPDATE catalog_edition SET descriptor = %s, descriptor_key = %s WHERE id = %s",
                     (json.dumps({"label": "Staging variant 9"}), json.dumps({"label": "Staging variant 9"}), victim))
    with psycopg.connect(world.source) as conn:
        refused(lambda: sc.export(conn, io.BytesIO(), COMMIT, MIGRATIONS), "staging label")


def test_override_colliding_with_a_kept_key(world):
    facts = seed()
    kept = facts["edition"]
    big = 10 ** 21
    sibling = add_edition(facts, {"type": "holo", "size": 1e21})     # the owner's route stores the float
    # the imported sibling carries the same number as an integer (the route's duplicate check would have stopped the reverse order)
    execute(world.source, "UPDATE catalog_edition SET descriptor = %s, descriptor_key = %s WHERE id = %s",
            json.dumps({"type": "holo", "size": big}), json.dumps({"type": "holo", "size": big}, sort_keys=True, separators=(",", ":")), kept)
    with psycopg.connect(world.source) as conn:
        plan, unmapped = sc.descriptor_plan(conn)
    plan = {str(key): value for key, value in plan.items()}
    assert sibling in {str(key) for key in unmapped} and plan[str(sibling)][1] == {"label": "Staging variant 1"}, "a canonical collision replaces the override"
    assert str(kept) not in plan
    url, manifest, data = clone(world)
    assert rows(url, "SELECT descriptor FROM catalog_edition WHERE id = %s", sibling)[0][0] == {"label": "Staging variant 1"}
    assert rows(url, "SELECT descriptor FROM catalog_edition WHERE id = %s", kept)[0][0] == {"type": "holo", "size": big}
    with psycopg.connect(url) as conn:
        assert sc.descriptor_plan(conn)[0] == {}


def test_settlement_extra_keys_are_refused(world):
    facts = seed()
    for subject, extra in (("printing", {"review_probe": True}), ("edition", {"review_probe": "zqxprobe"})):
        with psycopg.connect(world.source) as conn:
            conn.execute("INSERT INTO catalog_auto_settlement(subject,action,trigger,before,after,printing_id,edition_id) VALUES (%s,'released','automatic',%s,'{}',%s,%s)",
                         (subject, json.dumps(extra), facts["printing"], facts["edition"]))
            conn.commit()
        with psycopg.connect(world.source) as conn:
            refused(lambda: sc.export(conn, io.BytesIO(), COMMIT, MIGRATIONS), "unexpected JSON shape in catalog_auto_settlement")
        with psycopg.connect(world.source) as conn:
            conn.execute("SET session_replication_role = replica")
            conn.execute("ALTER TABLE catalog_auto_settlement DISABLE TRIGGER USER")
            conn.execute("DELETE FROM catalog_auto_settlement")
            conn.commit()


def test_load_refuses_a_populated_target(world):
    facts = seed()
    url, manifest, data = clone(world)
    before = scalar(url, "SELECT count(*) FROM holding")
    execute(url, "DELETE FROM holding WHERE owner_id = %s", facts["ash"])
    after = scalar(url, "SELECT count(*) FROM holding")
    assert after < before
    for target in (url, world.source):
        with opened(data) as tar, psycopg.connect(target) as conn:
            refused(lambda: sc.load(conn, tar, manifest, MIGRATIONS), "the target is not empty")
        with psycopg.connect(target) as conn:
            refused(lambda: sc.replay(conn, MIGRATIONS, sc.check_ledger(manifest["ledger"], MIGRATIONS)), "the target is not empty")
    assert scalar(url, "SELECT count(*) FROM holding") == after, "a refused load changes no row"
    assert scalar(world.source, "SELECT count(*) FROM holding") == before


def waiting_on_a_lock(world, url, seconds=30):
    """True once a session on the candidate's database is blocked on a lock (what a second migrate looks like to PostgreSQL)."""
    dbname = conninfo_to_dict(url)["dbname"]
    deadline = time.monotonic() + seconds
    with psycopg.connect(world.admin, autocommit=True) as conn:
        while time.monotonic() < deadline:
            if conn.execute("SELECT count(*) FROM pg_stat_activity WHERE datname = %s AND wait_event_type = 'Lock'", (dbname,)).fetchone()[0]:
                return True
            time.sleep(0.1)
    return False


def in_thread(call_it):
    result = {}

    def target():
        try:
            result["value"] = call_it()
        except BaseException as error:  # noqa: BLE001 - handed back to the test
            result["error"] = error
    thread_ = threading.Thread(target=target, daemon=True)
    thread_.start()
    return thread_, result


@pytest.mark.parametrize("ledger_table_first", (False, True), ids=("fresh", "ledger-table-exists"))
def test_a_migrate_cannot_slip_between_the_claim_and_the_rows(world, monkeypatch, ledger_table_first):
    """The race of review 2 finding 1: a second migrate (what ``migrate.py`` runs) starts after the load's claim and before its
    TRUNCATE. It must wait for the load, not write a row the TRUNCATE then removes."""
    seed()
    data = export_bytes(world.source)
    url = world.new_candidate()
    if ledger_table_first:
        execute(url, migration_tracks.LEDGER)                       # a migrate that created its ledger and stopped
    inside, release = threading.Event(), threading.Event()
    original = sc._compare_inventory

    def pause(conn, manifest):
        original(conn, manifest)                                    # the schema is replayed; the rows are not in yet
        inside.set()
        assert release.wait(120)
    monkeypatch.setattr(sc, "_compare_inventory", pause)
    loader, loaded = in_thread(lambda: install(url, data))
    assert inside.wait(120), loaded

    def competitor():
        with psycopg.connect(url) as conn:
            migration_tracks.apply(conn, MIGRATIONS, migrate.TRACKS, announce=lambda message: None)   # migrate.py's call
            conn.execute('INSERT INTO "user"(id,name,email,"emailVerified") VALUES (%s,%s,%s,false)', ("zqx-competitor", "Zqx Competitor", "zqx@dev.example"))
            conn.commit()
    rival, rivalled = in_thread(competitor)
    assert waiting_on_a_lock(world, url), "the second migrate must wait on the load's claim"
    assert rival.is_alive() and not rivalled
    release.set()
    loader.join(180)
    rival.join(180)
    assert "error" not in loaded and "error" not in rivalled, (loaded, rivalled)
    assert scalar(url, "SELECT count(*) FROM holding") > 0, "the load's rows are in"
    assert scalar(url, "SELECT count(*) FROM \"user\" WHERE id = 'zqx-competitor'") == 1, "the competitor's row came after the load and stayed"
    assert {row[0] for row in rows(url, "SELECT name FROM schema_migration")} >= set(sc.read_manifest(opened(data), datetime.now(timezone.utc))["ledger"])


def test_a_running_migrate_makes_the_load_refuse(world):
    """The other order: a migrate that has recorded a file but not committed. The load waits for it, then sees the ledger row."""
    seed()
    data = export_bytes(world.source)
    url = world.new_candidate()
    execute(url, migration_tracks.LEDGER)
    rival = psycopg.connect(url)
    rival.execute("INSERT INTO schema_migration(name) VALUES ('zz_competing.sql')")
    loader, loaded = in_thread(lambda: install(url, data))
    assert waiting_on_a_lock(world, url), "the load must wait for the open migrate"
    rival.commit()
    rival.close()
    loader.join(120)
    assert isinstance(loaded.get("error"), sc.CloneRefused) and "the target is not empty" in str(loaded["error"]), loaded
    assert [row[0] for row in rows(url, "SELECT name FROM schema_migration")] == ["zz_competing.sql"]
    assert scalar(url, "SELECT count(*) FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relkind = 'r'") == 1, "nothing else was made"


def test_a_migrate_that_is_creating_the_ledger_ends_in_a_refusal(world, monkeypatch):
    """migrate.py runs in one transaction, so its CREATE TABLE of the ledger can be uncommitted while a load starts."""
    url = world.new_candidate()
    monkeypatch.setattr(sc, "CLAIM_TIMEOUT", "1s")
    rival = psycopg.connect(url)
    rival.execute(migration_tracks.LEDGER)
    try:
        with psycopg.connect(url) as conn:
            refused(lambda: sc._claim(conn), "the target is busy")
    finally:
        rival.rollback()
        rival.close()


def test_a_stuck_migrate_ends_in_a_refusal_not_a_hang(world, monkeypatch):
    url = world.new_candidate()
    monkeypatch.setattr(sc, "CLAIM_TIMEOUT", "1s")
    execute(url, migration_tracks.LEDGER)
    rival = psycopg.connect(url)
    rival.execute("SELECT count(*) FROM schema_migration")           # ACCESS SHARE held by a session that never finishes
    try:
        with psycopg.connect(url) as conn:
            refused(lambda: sc._claim(conn), "the target is busy")
    finally:
        rival.rollback()
        rival.close()


def test_snapshot_open_comes_first(world, capsys):
    seed()
    capsys.readouterr()
    export_bytes(world.source)
    lines = capsys.readouterr().err.splitlines()
    assert lines[0] == "snapshot open" and lines.count("snapshot open") == 1 and len(lines) > 1
    capsys.readouterr()
    short = {name: entry for name, entry in policy.POLICY.items() if name != "holding"}
    with psycopg.connect(world.source) as conn:
        refused(lambda: sc.export(conn, io.BytesIO(), COMMIT, MIGRATIONS, policy=short), "holding")
    assert capsys.readouterr().err.splitlines()[0] == "snapshot open"      # before any check


def test_until_column_exports_and_grants(world):
    facts = seed()
    plan = [name for name, _ in migration_tracks.planned(MIGRATIONS, migrate.TRACKS)]
    old = policy.Col("text", "copy", until=plan[-1])
    holding = dataclasses.replace(policy.POLICY["holding"], columns={**policy.POLICY["holding"].columns, "zz_retired": old})
    pol = {**policy.POLICY, "holding": holding,
           "zz_retired_table": policy.Table("copy", {"id": policy.Col("integer", "copy")}, until=plan[-1])}
    with psycopg.connect(world.source) as conn:
        sc.check_policy(conn, pol, exact=True)                       # the policy check already accepts both
    export_bytes(world.source, pol=pol)                              # and so must the exporter
    with psycopg.connect(world.source) as conn:
        ledger, existing = sc._ledger_names(conn), set(sc.inventory(conn))
        statements = sc.grants(pol, "clone_export_x", ledger, existing)
    granted = {s.split('"')[1] for s in statements if s.startswith("GRANT SELECT ON TABLE")}
    assert "zz_retired_table" not in granted and "holding" in granted and granted <= existing
    assert 'GRANT SELECT (name) ON TABLE "schema_migration" TO "clone_export_x"' in statements


def test_sequences_restart_inside_the_transaction(world):
    facts = seed()
    url, manifest, data = clone(world)
    seq = "loan_pick_id_seq"
    def state(conn):
        return conn.execute(sql.SQL("SELECT last_value, is_called FROM {}").format(sql.Identifier(seq))).fetchone()
    with psycopg.connect(url) as conn:
        before = state(conn)
        conn.execute("SET session_replication_role = replica")
        conn.execute("INSERT INTO loan_pick(id,loan_id,owner_id,edition_id,source_location_id,quantity) VALUES (7000000,%s,%s,%s,%s,1)",
                     (uuid4(), facts["ash"], facts["edition"], facts["leaf"]))
        sc._set_sequences(conn)
        assert state(conn) == (7000001, False)
        conn.rollback()
        assert state(conn) == before, "setting sequences is part of the load's transaction"


def test_artifact_file_shape(world, tmp_path, monkeypatch):
    seed()
    data = export_bytes(world.source)
    path = tmp_path / "artifact.tar"
    path.write_bytes(data)
    sc._open_artifact(path).close()
    path.write_bytes(data + b"appended")
    refused(lambda: sc._open_artifact(path), "end marker")
    pax = io.BytesIO()
    with tarfile.open(fileobj=pax, mode="w", format=tarfile.PAX_FORMAT) as tar:
        info = tarfile.TarInfo("manifest.json")
        info.pax_headers = {"comment": "x"}
        tar.addfile(info, io.BytesIO(b""))
    path.write_bytes(pax.getvalue())
    refused(lambda: sc._open_artifact(path), "header this tool does not write")
    # data hidden in a member's padding
    with opened(data) as tar:
        first = tar.getmembers()[0]
        assert first.size % 512, "the manifest leaves padding to test"
        hidden = first.offset_data + first.size
    padded = bytearray(data)
    padded[hidden] = 1
    path.write_bytes(bytes(padded))
    refused(lambda: sc._open_artifact(path), "between its members")
    # the walk and the read use one descriptor: a file swapped in after the walk changes nothing the tar reads
    path.write_bytes(data)
    walk = sc.check_archive

    def walk_then_swap(fileobj):
        walk(fileobj)
        other = tmp_path / "other.tar"
        other.write_bytes(b"not a tar at all")
        os.replace(other, path)                                      # a new file at the path; the open descriptor keeps the old one
    monkeypatch.setattr(sc, "check_archive", walk_then_swap)
    tar = sc._open_artifact(path)
    try:
        assert sc.read_manifest(tar, datetime.now(timezone.utc))["kind"] == sc.KIND
    finally:
        tar.close()
    assert tar.fileobj.closed


def set_live(printing, **columns):
    with connect() as conn:
        sets = ", ".join(f"{name} = %s" for name in columns)
        conn.execute(f"UPDATE catalog_printing_metadata SET {sets} WHERE printing_id = %s", (*columns.values(), printing))


def live_rows(url):
    return {row[0]: row[1:] for row in rows(url, """SELECT m.printing_id, m.live_state, m.live_basis, m.live_inputs, m.live_identity, m.live_claim,
      m.live_activation_id, m.live_reason, m.live_auto_closed FROM catalog_printing_metadata m""")}


OPEN_AFTER_ROLLOUT = ('unreviewed_inputs', False)


def test_live_never_copied(world, monkeypatch, tmp_path):
    facts = seed()
    ids = [row[0] for row in rows(world.source, "SELECT id FROM catalog_printing ORDER BY source_id")]
    activate(LIVE, facts["ash"])
    live_correct(facts, "Zqxlive", ids[0])                                    # maintainer, eligible
    inputs = json.dumps({"category": "Pokemon", "name": "Zqxlive", "set_code": "DAB", "collector_number": "1"})
    set_live(ids[1], live_state="suspended", live_reason="source_changed", live_auto_closed=True, live_basis="rule", live_inputs=inputs)
    set_live(ids[2], live_state="unsupported", live_reason="unreviewed_inputs", live_auto_closed=False, live_inputs=inputs)
    url, manifest, data = clone(world)
    for printing in ids:
        state, basis, inputs_, identity, claim, activation, reason, closed = live_rows(url)[printing]
        assert (state, basis, inputs_, identity, claim, activation) == ("unsupported", None, None, None, None, None), printing
        assert reason is not None
    assert live_rows(url)[ids[0]][-2:] == ("reviewed_unsupported", True)
    assert live_rows(url)[ids[1]][-2:] == ("reviewed_unsupported", True)
    assert live_rows(url)[ids[2]][-2:] == ("unreviewed_inputs", False)       # an open, unsupported row keeps its own reason
    run_rollout_and_backfill(url, monkeypatch, tmp_path)
    after = live_rows(url)
    for printing in ids[:3]:
        state, basis, inputs_, identity, claim, activation, reason, closed = after[printing]
        assert (state, identity, claim) == ("unsupported", None, None), printing
    assert after[ids[0]][-2:] == ("reviewed_unsupported", True) and after[ids[1]][-2:] == ("reviewed_unsupported", True)
    assert after[ids[2]][-2:] == OPEN_AFTER_ROLLOUT, after[ids[2]][-2:]
    from app.core.publications.public_projection import public_record_store
    from app.core.publications.public_records import catalog_printing_key
    ref = scalar(url, "SELECT public_ref FROM catalog_printing WHERE id = %s", ids[0])
    value = public_record_store().read_records([catalog_printing_key(ref)], deadline=time.monotonic() + 10).records[catalog_printing_key(ref)].value
    assert value["live"]["state"] == "unsupported" and value["live"]["identity"] is None and value["live"]["rule_version"] is None
    assert value["live"]["reason"] == "reviewed_unsupported"


@pytest.mark.parametrize("columns", [
    {"live_state": "eligible", "live_basis": "rule", "live_inputs": None, "live_reason": None, "live_auto_closed": True,
     "live_identity": json.dumps({"category": "Pokemon", "name": "Anything", "set_code": "XXX", "number": "1"}), "live_activation": True},
    {"live_claim": json.dumps({"claimed": "Anything"})},
    {"live_basis": "rule"},
], ids=("rule-without-inputs", "only-a-claim", "only-a-basis"))
def test_live_bypass_rejected(world, columns):
    facts = seed()
    activate(LIVE, facts["ash"])
    columns = dict(columns)
    if columns.pop("live_activation", False):
        columns["live_activation_id"] = scalar(world.source, "SELECT activation_id FROM catalog_rule_state WHERE kind = %s", LIVE)
    set_live(facts["printing"], **columns)
    rejected(world, weaken("catalog_printing_metadata", **{name: None for name in ("live_state", "live_basis", "live_inputs", "live_identity",
             "live_claim", "live_activation_id", "live_reason", "live_auto_closed")}), "catalog_printing_metadata")


# ------------------------------------------------------------------------------------------------ export, events and audit


def replica(url, *statements):
    """Runs statements on a database with triggers and foreign-key checks off, to build what the app itself would refuse."""
    with psycopg.connect(url) as conn:
        conn.execute("SET session_replication_role = replica")
        for statement in statements:
            conn.execute(statement) if isinstance(statement, str) else conn.execute(*statement)
        conn.commit()


def test_export_role(world):
    facts = seed()
    role = "clone_export_" + uuid4().hex[:12]
    admin = world.admin
    with psycopg.connect(admin, autocommit=True) as conn:
        conn.execute(sql.SQL("CREATE ROLE {} LOGIN PASSWORD 'exportpass'").format(sql.Identifier(role)))
    try:
        with psycopg.connect(world.source) as conn:
            sc.apply_grants(conn, role)
        url = make_conninfo(world.source, user=role, password="exportpass")
        data = export_bytes(url)
        assert opened(data).getmember("manifest.json")
        with psycopg.connect(url) as conn:
            for forbidden in ('SELECT 1 FROM "session"', "SELECT 1 FROM account", "SELECT 1 FROM verification"):
                with pytest.raises(psycopg.errors.InsufficientPrivilege):
                    conn.execute(forbidden)
                conn.rollback()
            with pytest.raises(psycopg.errors.InsufficientPrivilege):
                conn.execute("SELECT applied_at FROM schema_migration")
        url2, manifest, _ = clone(world, data)
        assert manifest["tables"]["holding"]["rows"] == 1
    finally:
        with psycopg.connect(world.source, autocommit=True) as conn:
            conn.execute(sql.SQL("DROP OWNED BY {}").format(sql.Identifier(role)))
        with psycopg.connect(admin, autocommit=True) as conn:
            conn.execute(sql.SQL("DROP ROLE IF EXISTS {}").format(sql.Identifier(role)))


def test_export_role_effective_privileges(world):
    """The reset covers every schema and the preflight counts PUBLIC: a grant left behind in another schema is removed, one the
    reset cannot remove (to PUBLIC, or by another grantor) is refused."""
    seed()
    role = "clone_export_" + uuid4().hex[:12]
    with psycopg.connect(world.admin, autocommit=True) as conn:
        conn.execute(sql.SQL("CREATE ROLE {} NOLOGIN").format(sql.Identifier(role)))
    try:
        with psycopg.connect(world.source, autocommit=True) as conn:
            conn.execute("CREATE SCHEMA other_stuff")
            conn.execute("CREATE TABLE other_stuff.t (id int)")
            conn.execute("CREATE SEQUENCE other_stuff.s")
            conn.execute(sql.SQL("GRANT USAGE, CREATE ON SCHEMA other_stuff TO {}").format(sql.Identifier(role)))
            conn.execute(sql.SQL("GRANT UPDATE, SELECT ON other_stuff.t TO {}").format(sql.Identifier(role)))
            conn.execute(sql.SQL("GRANT USAGE ON SEQUENCE other_stuff.s TO {}").format(sql.Identifier(role)))
            conn.execute(sql.SQL("GRANT INSERT ON holding TO {}").format(sql.Identifier(role)))
            conn.execute(sql.SQL("ALTER DEFAULT PRIVILEGES IN SCHEMA other_stuff GRANT SELECT ON TABLES TO {}").format(sql.Identifier(role)))
            conn.execute(sql.SQL("GRANT CREATE ON DATABASE {} TO {}").format(sql.Identifier(conn.info.dbname), sql.Identifier(role)))
        with psycopg.connect(world.source) as conn:
            before = sc.privilege_problems(conn, policy.POLICY, role)
            assert any("other_stuff.t" in p for p in before) and any("sequence" in p for p in before) and "CREATE on schema other_stuff" in before
            assert any("database" in p.lower() for p in before), before   # the database-level CREATE is named
            sc.apply_grants(conn, role)                       # clean after the reset
            assert sc.privilege_problems(conn, policy.POLICY, role, sc._ledger_names(conn), set(sc.inventory(conn))) == []
        with psycopg.connect(world.source, autocommit=True) as conn:
            conn.execute("GRANT UPDATE ON other_stuff.t TO PUBLIC")
        with psycopg.connect(world.source) as conn:
            message = refused(lambda: sc.apply_grants(conn, role), "other_stuff.t")
        with psycopg.connect(world.source) as conn:
            assert "other_stuff.t" in "; ".join(sc.privilege_problems(conn, policy.POLICY, role))
        with psycopg.connect(world.source, autocommit=True) as conn:
            conn.execute("REVOKE UPDATE ON other_stuff.t FROM PUBLIC")
        with psycopg.connect(world.source) as conn:
            sc.apply_grants(conn, role)
        # A SECURITY DEFINER routine keeps PUBLIC's default EXECUTE, which the role has too: refused, by name. An invoker routine is not.
        with psycopg.connect(world.source, autocommit=True) as conn:
            conn.execute("CREATE FUNCTION public.clone_probe_definer() RETURNS int LANGUAGE sql SECURITY DEFINER AS 'SELECT 1'")
            conn.execute("CREATE FUNCTION public.clone_probe_invoker() RETURNS int LANGUAGE sql AS 'SELECT 1'")
        try:
            with psycopg.connect(world.source) as conn:
                message = refused(lambda: sc.apply_grants(conn, role), "public.clone_probe_definer")
                assert "1 SECURITY DEFINER" in message and "clone_probe_invoker" not in message
            with psycopg.connect(world.source, autocommit=True) as conn:
                conn.execute("DROP FUNCTION public.clone_probe_definer()")
            with psycopg.connect(world.source) as conn:
                sc.apply_grants(conn, role)
            # The same outside the public schema (an extension's schema is just another schema).
            with psycopg.connect(world.source, autocommit=True) as conn:
                conn.execute("CREATE FUNCTION other_stuff.clone_probe_ext_definer() RETURNS int LANGUAGE sql SECURITY DEFINER AS 'SELECT 1'")
            with psycopg.connect(world.source) as conn:
                refused(lambda: sc.apply_grants(conn, role), "other_stuff.clone_probe_ext_definer")
        finally:
            with psycopg.connect(world.source, autocommit=True) as conn:
                conn.execute("DROP FUNCTION IF EXISTS other_stuff.clone_probe_ext_definer()")
                conn.execute("DROP FUNCTION IF EXISTS public.clone_probe_definer()")
                conn.execute("DROP FUNCTION IF EXISTS public.clone_probe_invoker()")
    finally:
        with psycopg.connect(world.source, autocommit=True) as conn:
            conn.execute(sql.SQL("DROP OWNED BY {}").format(sql.Identifier(role)))
            conn.execute("DROP SCHEMA IF EXISTS other_stuff CASCADE")
        with psycopg.connect(world.admin, autocommit=True) as conn:
            conn.execute(sql.SQL("DROP ROLE IF EXISTS {}").format(sql.Identifier(role)))


def privilege_role(world):
    """A fresh export-like role, reset by apply_grants, plus a function that lists its privilege problems. Returns (role, problems)."""
    seed()
    role = "clone_export_" + uuid4().hex[:12]
    with psycopg.connect(world.admin, autocommit=True) as conn:
        conn.execute(sql.SQL("CREATE ROLE {} NOLOGIN").format(sql.Identifier(role)))
    with psycopg.connect(world.source) as conn:
        sc.apply_grants(conn, role)

    def problems():
        with psycopg.connect(world.source) as conn:
            return sc.privilege_problems(conn, policy.POLICY, role, sc._ledger_names(conn), set(sc.inventory(conn)))
    assert problems() == []   # a clean database, with the release policy's grants, passes
    return role, problems


def drop_privilege_role(world, role):
    with psycopg.connect(world.source, autocommit=True) as conn:
        conn.execute(sql.SQL("DROP OWNED BY {}").format(sql.Identifier(role)))
    with psycopg.connect(world.admin, autocommit=True) as conn:
        conn.execute(sql.SQL("DROP ROLE IF EXISTS {}").format(sql.Identifier(role)))


def planted(world, problems, plant, undo, fragment):
    """Runs the plant statements, asserts that a problem naming ``fragment`` appears, then undoes them and asserts a clean result."""
    with psycopg.connect(world.source, autocommit=True) as conn:
        for statement in plant:
            conn.execute(statement)
    try:
        found = problems()
        assert any(fragment in problem for problem in found), (fragment, found)
        assert not any("'" in problem or "=" in problem for problem in found), found   # identifiers only
    finally:
        with psycopg.connect(world.source, autocommit=True) as conn:
            for statement in undo:
                conn.execute(statement)
    assert problems() == []


def test_acl_catalogs_are_the_servers_acl_catalogs(world):
    """The allowlist is only as complete as its catalog list: it must be the server's own list of ACL columns."""
    with psycopg.connect(world.source) as conn:
        server = set(conn.execute(
            """SELECT c.relname, a.attname FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid
               WHERE a.atttypid = 'aclitem[]'::regtype AND c.relnamespace = 'pg_catalog'::regnamespace AND c.relkind = 'r'""").fetchall())
    ours = {(catalog, column) for catalog, column, *_ in sc.ACL_CATALOGS} | {sc.ACL_BASELINE}
    assert server == ours, (sorted(server - ours), sorted(ours - server))
    assert set(sc.ACL_SHAPES) == {entry[0] for entry in sc.ACL_CATALOGS} and set(sc.ACL_KINDS) == set(sc.ACL_SHAPES)


def test_builtin_privileges_must_match_the_initdb_baseline(world):
    role, problems = privilege_role(world)
    try:
        for grant, revoke, fragment in (
                ("GRANT EXECUTE ON FUNCTION pg_read_file(text) TO PUBLIC", "REVOKE EXECUTE ON FUNCTION pg_read_file(text) FROM PUBLIC", "EXECUTE on routine pg_catalog.pg_read_file"),
                ("GRANT UPDATE ON pg_catalog.pg_description TO PUBLIC", "REVOKE UPDATE ON pg_catalog.pg_description FROM PUBLIC", "UPDATE on relation pg_catalog.pg_description"),
                # initdb grants PUBLIC SELECT on information_schema's views and its three base tables without a pg_init_privs row: that
                # one grant is the baseline, and any other privilege or entry on them is refused.
                ("GRANT INSERT ON information_schema.tables TO PUBLIC", "REVOKE INSERT ON information_schema.tables FROM PUBLIC", "INSERT on relation information_schema.tables"),
                ("GRANT REFERENCES ON information_schema.sql_features TO PUBLIC", "REVOKE REFERENCES ON information_schema.sql_features FROM PUBLIC", "REFERENCES on relation information_schema.sql_features"),
                (f'GRANT SELECT ON information_schema.tables TO "{role}"', f'REVOKE SELECT ON information_schema.tables FROM "{role}"', "SELECT on relation information_schema.tables"),
                # The rule is for information_schema only: the same PUBLIC SELECT on a restricted catalog table is refused.
                ("GRANT SELECT ON pg_catalog.pg_authid TO PUBLIC", "REVOKE SELECT ON pg_catalog.pg_authid FROM PUBLIC", "SELECT on relation pg_catalog.pg_authid"),
                (f'GRANT SELECT ON information_schema.sql_sizing TO "{role}"', f'REVOKE SELECT ON information_schema.sql_sizing FROM "{role}"', "SELECT on relation information_schema.sql_sizing")):
            try:
                with psycopg.connect(world.source, autocommit=True) as conn:
                    conn.execute(grant)
                    conn.execute(revoke)
            except psycopg.Error as error:
                pytest.skip(f"the server refuses {grant}: {error.sqlstate}")
            planted(world, problems, [grant], [revoke], fragment)
        # ... and for views and base tables only: a sequence created there by the bootstrap superuser gets no baseline.
        try:
            with psycopg.connect(world.source, autocommit=True) as conn:
                conn.execute("CREATE SEQUENCE information_schema.clone_probe_seq")
        except psycopg.Error as error:
            pytest.skip(f"the server refuses a sequence in information_schema: {error.sqlstate}")
        try:
            planted(world, problems, ["GRANT SELECT ON SEQUENCE information_schema.clone_probe_seq TO PUBLIC"],
                    ["DROP SEQUENCE information_schema.clone_probe_seq"], "SELECT on relation information_schema.clone_probe_seq")
        finally:
            with psycopg.connect(world.source, autocommit=True) as conn:
                conn.execute("DROP SEQUENCE IF EXISTS information_schema.clone_probe_seq")
        # The rule is for objects the bootstrap superuser owns: the same views under another owner get no baseline.
        stranger = "clone_probe_owner_" + uuid4().hex[:8]
        with psycopg.connect(world.source, autocommit=True) as conn:
            bootstrap = conn.execute("SELECT pg_get_userbyid(10)").fetchone()[0]
        try:
            with psycopg.connect(world.admin, autocommit=True) as conn:
                conn.execute(sql.SQL("CREATE ROLE {} NOLOGIN").format(sql.Identifier(stranger)))
            with psycopg.connect(world.source, autocommit=True) as conn:
                conn.execute(sql.SQL("ALTER VIEW information_schema.tables OWNER TO {}").format(sql.Identifier(stranger)))
                conn.execute(sql.SQL("ALTER VIEW information_schema.tables OWNER TO {}").format(sql.Identifier(bootstrap)))
        except psycopg.Error as error:
            pytest.skip(f"the server refuses a changed owner on an information_schema view: {error.sqlstate}")
        try:
            planted(world, problems, [f'ALTER VIEW information_schema.tables OWNER TO "{stranger}"'],
                    [f'ALTER VIEW information_schema.tables OWNER TO "{bootstrap}"'], "SELECT on relation information_schema.tables")
        finally:
            with psycopg.connect(world.source, autocommit=True) as conn:
                conn.execute(sql.SQL("ALTER VIEW information_schema.tables OWNER TO {}").format(sql.Identifier(bootstrap)))
            with psycopg.connect(world.admin, autocommit=True) as conn:
                conn.execute(sql.SQL("DROP ROLE IF EXISTS {}").format(sql.Identifier(stranger)))
        # A grant option on a built-in is refused too (PostgreSQL does not allow one for PUBLIC, so it goes to the role).
        planted(world, problems, [f'GRANT SELECT ON information_schema.tables TO "{role}" WITH GRANT OPTION'], [f'REVOKE ALL ON information_schema.tables FROM "{role}"'],
                "WITH GRANT OPTION on relation information_schema.tables")
    finally:
        drop_privilege_role(world, role)


def test_a_large_object_bypass_setting_is_refused_wherever_it_is_set(world):
    """lo_compat_privileges bypasses every large object ACL: no role, database or ALL-roles setting may turn it on."""
    role, problems = privilege_role(world)
    database = sql.Identifier(world.source_name).as_string()
    who = sql.Identifier(role).as_string()
    overrides = [
        (f"ALTER ROLE {who} IN DATABASE {database} SET lo_compat_privileges = on", f"ALTER ROLE {who} IN DATABASE {database} RESET lo_compat_privileges"),
        (f"ALTER ROLE ALL IN DATABASE {database} SET lo_compat_privileges = on", f"ALTER ROLE ALL IN DATABASE {database} RESET lo_compat_privileges"),
        (f"ALTER ROLE {who} SET lo_compat_privileges = on", f"ALTER ROLE {who} RESET lo_compat_privileges"),
        (f"ALTER DATABASE {database} SET lo_compat_privileges = on", f"ALTER DATABASE {database} RESET lo_compat_privileges"),
        (f"ALTER ROLE {who} IN DATABASE {database} SET lo_compat_privileges = off", f"ALTER ROLE {who} IN DATABASE {database} RESET lo_compat_privileges"),
    ]
    try:
        for plant, undo in overrides:
            with psycopg.connect(world.admin, autocommit=True) as conn:
                try:
                    conn.execute(plant)
                except psycopg.Error as error:
                    pytest.skip(f"the test server refuses {plant}: {error.sqlstate}")
            try:
                found = problems()
                assert any("lo_compat_privileges is set by a role or database setting" in p for p in found), (plant, found)
            finally:
                with psycopg.connect(world.admin, autocommit=True) as conn:
                    conn.execute(undo)
            assert problems() == []
    finally:
        drop_privilege_role(world, role)


def test_the_export_role_cannot_turn_the_large_object_bypass_on_at_connection(world):
    """The audit trusts that the role cannot set lo_compat_privileges itself: it is a superuser-only setting."""
    role, problems = privilege_role(world)
    try:
        password = uuid4().hex
        with psycopg.connect(world.admin, autocommit=True) as conn:
            conn.execute(sql.SQL("ALTER ROLE {} LOGIN PASSWORD {}").format(sql.Identifier(role), sql.Literal(password)))
        try:
            with psycopg.connect(make_conninfo(world.source, user=role, password=password, options="-c lo_compat_privileges=on")) as there:
                value = there.execute("SELECT current_setting('lo_compat_privileges')").fetchone()[0]
            assert value == "off", "the role turned the bypass on at connection start"
        except psycopg.Error:
            pass   # refused at startup: the expected outcome
        try:
            with psycopg.connect(make_conninfo(world.source, user=role, password=password)) as there:
                there.execute("SET lo_compat_privileges = on")
                assert there.execute("SELECT current_setting('lo_compat_privileges')").fetchone()[0] == "off"
        except psycopg.Error:
            pass   # refused: the expected outcome
    finally:
        drop_privilege_role(world, role)


def test_a_grant_on_a_system_column_is_refused(world):
    role, problems = privilege_role(world)
    who = f'"{role}"'
    try:
        planted(world, problems, ["GRANT SELECT (ctid) ON schema_migration TO PUBLIC"], ["REVOKE SELECT (ctid) ON schema_migration FROM PUBLIC"],
                "SELECT on column public.schema_migration.ctid")
        planted(world, problems, [f"GRANT SELECT (xmin) ON schema_migration TO {who}"], [f"REVOKE SELECT (xmin) ON schema_migration FROM {who}"],
                "SELECT on column public.schema_migration.xmin")
    finally:
        drop_privilege_role(world, role)


def test_the_role_must_be_able_to_read_the_policy_tables(world):
    role, problems = privilege_role(world)
    try:
        planted(world, problems, [f'REVOKE SELECT ON holding FROM "{role}"'], [f'GRANT SELECT ON holding TO "{role}"'], "no SELECT on public.holding")
    finally:
        drop_privilege_role(world, role)


def test_ledger_columns_are_allowlisted(world):
    role, problems = privilege_role(world)
    try:
        planted(world, problems, ["GRANT SELECT (applied_at) ON schema_migration TO PUBLIC"], ["REVOKE SELECT (applied_at) ON schema_migration FROM PUBLIC"],
                "SELECT on column public.schema_migration.applied_at")
        planted(world, problems, [f'GRANT SELECT (applied_at) ON schema_migration TO "{role}"'], [f'REVOKE SELECT (applied_at) ON schema_migration FROM "{role}"'],
                "SELECT on column public.schema_migration.applied_at")
        planted(world, problems, [f'GRANT UPDATE (name) ON schema_migration TO "{role}"'], [f'REVOKE UPDATE (name) ON schema_migration FROM "{role}"'],
                "UPDATE on column public.schema_migration.name")
        planted(world, problems, [f'GRANT INSERT (name) ON schema_migration TO "{role}"'], [f'REVOKE INSERT (name) ON schema_migration FROM "{role}"'],
                "INSERT on column public.schema_migration.name")
        planted(world, problems, [f'GRANT SELECT (quantity) ON holding TO "{role}"'], [f'REVOKE SELECT (quantity) ON holding FROM "{role}"'], "column public.holding.quantity")
        with psycopg.connect(world.source, autocommit=True) as conn:
            conn.execute("GRANT SELECT (applied_at) ON schema_migration TO PUBLIC")
        try:
            with psycopg.connect(world.source) as conn:
                refused(lambda: sc.apply_grants(conn, role), "public.schema_migration.applied_at")
        finally:
            with psycopg.connect(world.source, autocommit=True) as conn:
                conn.execute("REVOKE SELECT (applied_at) ON schema_migration FROM PUBLIC")
        with psycopg.connect(world.source) as conn:
            sc.apply_grants(conn, role)
    finally:
        drop_privilege_role(world, role)


def test_allowlist_covers_every_object_class(world):
    role, problems = privilege_role(world)
    who = f'"{role}"'
    try:
        with psycopg.connect(world.source, autocommit=True) as conn:
            conn.execute("CREATE TABLE clone_probe_other (id int)")
            conn.execute("CREATE SEQUENCE clone_probe_seq")
            conn.execute("CREATE TYPE clone_probe_type AS (x int)")
        try:
            planted(world, problems, ["GRANT SELECT ON clone_probe_other TO PUBLIC"], ["REVOKE SELECT ON clone_probe_other FROM PUBLIC"], "SELECT on relation public.clone_probe_other")
            planted(world, problems, [f"GRANT USAGE ON SEQUENCE clone_probe_seq TO {who}"], [f"REVOKE USAGE ON SEQUENCE clone_probe_seq FROM {who}"], "USAGE on relation public.clone_probe_seq")
            planted(world, problems, [f"GRANT USAGE ON TYPE clone_probe_type TO {who}"], [f"REVOKE USAGE ON TYPE clone_probe_type FROM {who}"], "clone_probe_type")
            planted(world, problems, [f"GRANT SELECT ON holding TO {who} WITH GRANT OPTION"], [f"REVOKE ALL ON holding FROM {who}", f"GRANT SELECT ON holding TO {who}"], "WITH GRANT OPTION on relation public.holding")
            planted(world, problems, [f"CREATE POLICY clone_probe_policy ON holding TO {who}"], ["DROP POLICY clone_probe_policy ON holding"], "policy referencing the role")
            planted(world, problems, ["ALTER DEFAULT PRIVILEGES GRANT SELECT ON TABLES TO PUBLIC"], ["ALTER DEFAULT PRIVILEGES REVOKE SELECT ON TABLES FROM PUBLIC"], "default privileges")
            planted(world, problems, [f"GRANT CREATE ON SCHEMA public TO {who}"], [f"REVOKE CREATE ON SCHEMA public FROM {who}"], "CREATE on schema public")
            database = sql.Identifier(world.source_name).as_string()
            planted(world, problems, [f"GRANT CREATE ON DATABASE {database} TO {who}"], [f"REVOKE ALL ON DATABASE {database} FROM {who}"], "CREATE on database")
        finally:
            with psycopg.connect(world.source, autocommit=True) as conn:
                conn.execute("DROP TYPE IF EXISTS clone_probe_type")
                conn.execute("DROP SEQUENCE IF EXISTS clone_probe_seq")
                conn.execute("DROP TABLE IF EXISTS clone_probe_other")
        # A large object, a foreign server and a parameter privilege.
        with psycopg.connect(world.source, autocommit=True) as conn:
            lo = conn.execute("SELECT lo_create(0)").fetchone()[0]
        try:
            planted(world, problems, [f"GRANT SELECT ON LARGE OBJECT {lo} TO PUBLIC"], [f"REVOKE SELECT ON LARGE OBJECT {lo} FROM PUBLIC"], f"SELECT on large object {lo}")
        finally:
            with psycopg.connect(world.source, autocommit=True) as conn:
                conn.execute(f"SELECT lo_unlink({lo})")
        with psycopg.connect(world.source, autocommit=True) as conn:
            conn.execute("CREATE FOREIGN DATA WRAPPER clone_probe_fdw")
            conn.execute("CREATE SERVER clone_probe_srv FOREIGN DATA WRAPPER clone_probe_fdw")
        try:
            planted(world, problems, ["GRANT USAGE ON FOREIGN SERVER clone_probe_srv TO PUBLIC"], ["REVOKE USAGE ON FOREIGN SERVER clone_probe_srv FROM PUBLIC"], "USAGE on foreign server clone_probe_srv")
            planted(world, problems, ["GRANT USAGE ON FOREIGN DATA WRAPPER clone_probe_fdw TO PUBLIC"], ["REVOKE USAGE ON FOREIGN DATA WRAPPER clone_probe_fdw FROM PUBLIC"], "USAGE on foreign-data wrapper clone_probe_fdw")
        finally:
            with psycopg.connect(world.source, autocommit=True) as conn:
                conn.execute("DROP SERVER IF EXISTS clone_probe_srv")
                conn.execute("DROP FOREIGN DATA WRAPPER IF EXISTS clone_probe_fdw")
        planted(world, problems, [f"GRANT SET ON PARAMETER log_statement TO {who}"], [f"REVOKE SET ON PARAMETER log_statement FROM {who}"], "SET on parameter log_statement")
        # Another database: a grant to the role, and a PUBLIC-only grant that leaves no footprint on the role.
        other = "clone_probe_" + uuid4().hex[:10]
        OWN_DATABASES.add(other)
        try:
            with psycopg.connect(world.admin, autocommit=True) as conn:
                conn.execute(sql.SQL("CREATE DATABASE {}").format(sql.Identifier(other)))
        except psycopg.Error as error:
            pytest.skip(f"the test server forbids CREATE DATABASE: {error.sqlstate}")
        other_url = make_conninfo(world.source, dbname=other)
        try:
            with psycopg.connect(other_url, autocommit=True) as conn:
                conn.execute("CREATE TABLE t (id int)")
            with psycopg.connect(other_url, autocommit=True) as conn:
                conn.execute(f"GRANT SELECT ON t TO {who}")
            found = problems()
            assert any("footprint" in p and other in p for p in found), found
            with psycopg.connect(other_url, autocommit=True) as conn:
                conn.execute(f"REVOKE ALL ON t FROM {who}")
                conn.execute("GRANT SELECT ON t TO PUBLIC")
            found = problems()
            assert any("SELECT on relation public.t" in p and other in p for p in found), found
            with psycopg.connect(other_url, autocommit=True) as conn:
                conn.execute("REVOKE ALL ON t FROM PUBLIC")
            assert problems() == []
            # A grant on the public schema there has the same object id as the allowed one here; only its database tells them apart.
            with psycopg.connect(other_url, autocommit=True) as conn:
                conn.execute(f"GRANT CREATE ON SCHEMA public TO {who}")
            found = problems()
            assert any("footprint" in p and other in p for p in found), found
            with psycopg.connect(other_url, autocommit=True) as conn:
                conn.execute(f"REVOKE ALL ON SCHEMA public FROM {who}")
            assert problems() == []
        finally:
            with psycopg.connect(world.admin, autocommit=True) as conn:
                conn.execute(sql.SQL("DROP DATABASE IF EXISTS {} WITH (FORCE)").format(sql.Identifier(other)))
    finally:
        drop_privilege_role(world, role)


def probe_database(world):
    """A new empty database of this test's own, which the scoped audit reads."""
    name = "clone_probe_" + uuid4().hex[:10]
    OWN_DATABASES.add(name)
    with psycopg.connect(world.admin, autocommit=True) as conn:
        conn.execute(sql.SQL("CREATE DATABASE {}").format(sql.Identifier(name)))
    return name


def test_the_audit_lists_every_connectable_database(world):
    """The production listing, unscoped: another database the role can connect to is listed; one it cannot, or that does not take
    connections, is not."""
    role, problems = privilege_role(world)
    listed, closed = probe_database(world), probe_database(world)
    try:
        with psycopg.connect(world.admin, autocommit=True) as conn:
            conn.execute(sql.SQL("ALTER DATABASE {} WITH ALLOW_CONNECTIONS false").format(sql.Identifier(closed)))
        with psycopg.connect(world.source) as conn:
            own = conn.execute("SELECT oid FROM pg_database WHERE datname = current_database()").fetchone()[0]
            names = [name for _oid, name in LIST_OTHER_DATABASES(conn, role, own)]
        assert listed in names and closed not in names and world.source_name not in names
        with psycopg.connect(world.admin, autocommit=True) as conn:
            conn.execute(sql.SQL("REVOKE CONNECT ON DATABASE {} FROM PUBLIC").format(sql.Identifier(listed)))
        with psycopg.connect(world.source) as conn:
            assert listed not in [name for _oid, name in LIST_OTHER_DATABASES(conn, role, own)]
    finally:
        drop(world.admin, listed, closed)
        drop_privilege_role(world, role)


def test_a_database_dropped_before_the_audit_reaches_it_is_not_a_refusal(world, monkeypatch):
    """Listed, then dropped before the audit connects (another session's DROP DATABASE between the two): nothing is left to read."""
    role, problems = privilege_role(world)
    probe = probe_database(world)
    conninfo_for = sc.conninfo_for

    def drop_first(conn, database):
        if database == probe:
            drop(world.admin, probe)
        return conninfo_for(conn, database)
    monkeypatch.setattr(sc, "conninfo_for", drop_first)
    try:
        assert problems() == []
    finally:
        drop(world.admin, probe)
        drop_privilege_role(world, role)


def test_a_database_dropped_while_the_audit_reads_it_is_not_a_refusal(world, monkeypatch):
    """Dropped WITH (FORCE) while the audit is connected to it: the audit's session is ended, and the database is gone."""
    role, problems = privilege_role(world)
    probe = probe_database(world)
    acl_problems = sc._acl_problems

    def drop_during(conn, *args):
        if conn.info.dbname == probe:
            drop(world.admin, probe)
        return acl_problems(conn, *args)
    monkeypatch.setattr(sc, "_acl_problems", drop_during)
    try:
        assert problems() == []
    finally:
        drop(world.admin, probe)
        drop_privilege_role(world, role)


def test_a_database_that_still_exists_but_cannot_be_audited_is_refused(world, monkeypatch):
    role, problems = privilege_role(world)
    probe = probe_database(world)
    conninfo_for = sc.conninfo_for
    monkeypatch.setattr(sc, "conninfo_for", lambda conn, database: make_conninfo(conninfo_for(conn, database), user="clone_no_such_role")
                        if database == probe else conninfo_for(conn, database))
    try:
        assert f"cannot audit database {probe}" in problems()
        # So is one dropped and made again under the same name since the listing: it is not the database that was listed.
        def remake(conn, database):
            if database == probe:
                drop(world.admin, probe)
                with psycopg.connect(world.admin, autocommit=True) as admin:
                    admin.execute(sql.SQL("CREATE DATABASE {}").format(sql.Identifier(probe)))
                return make_conninfo(conninfo_for(conn, database), user="clone_no_such_role")
            return conninfo_for(conn, database)
        monkeypatch.setattr(sc, "conninfo_for", remake)
        assert f"cannot audit database {probe}" in problems()
    finally:
        drop(world.admin, probe)
        drop_privilege_role(world, role)


def test_event_string_aborts(world):
    facts = seed()
    tid, rid = thread(facts["ash"], facts["misty"])
    good = {"lines": [{"giver": "low", "edition_id": str(facts["edition"]), "from_qty": 0, "to_qty": 1}]}
    event = uuid4()
    with connect() as conn:
        conn.execute("INSERT INTO thread_event(id,thread_id,actor,kind,round_id,data,created_at) VALUES (%s,%s,'low','proposed',%s,%s,now())",
                     (event, tid, rid, json.dumps(good)))
    export_bytes(world.source)  # a well-formed event exports
    execute(world.source, "UPDATE thread_event SET data = %s WHERE id = %s",
            json.dumps({"lines": [{**good["lines"][0], "to_qty": "Zqx typed in"}]}), event)
    with psycopg.connect(world.source) as conn:
        message_ = refused(lambda: sc.export(conn, io.BytesIO(), COMMIT, MIGRATIONS), "unexpected JSON shape in thread_event")
    assert "Zqx" not in message_ and str(event) in message_
    # an artifact altered after export fails the audit: the row is replaced in the candidate
    execute(world.source, "UPDATE thread_event SET data = %s WHERE id = %s", json.dumps(good), event)
    url, manifest, data = clone(world)
    execute(url, "UPDATE thread_event SET data = %s WHERE id = %s", json.dumps({"lines": [{**good["lines"][0], "from_qty": True}]}), event)
    with psycopg.connect(url) as conn:
        refused(lambda: sc.audit(conn, policy.POLICY, manifest), "unexpected JSON shape in thread_event")


def decision(facts, target, checks, reviewed=None, user=None):
    """A metadata decision row as a writer would leave it, with the given ``checks`` (marketplace needs the Edition, Live none)."""
    edition = facts["edition"] if target == "marketplace" else None
    with connect() as conn:
        clock = conn.execute("SELECT revision FROM catalog_public_clock").fetchone()["revision"]
        return conn.execute(
            "INSERT INTO catalog_metadata_decision(target,printing_id,edition_id,decision,reviewed_value,checks,basis_revision,evidence_url,reason,reviewer_id,clock_revision)"
            " VALUES (%s,%s,%s,'unsupported',%s,%s,1,'https://example.org/e','Reviewed',%s,%s) RETURNING id",
            (target, facts["printing"], edition, json.dumps(reviewed if reviewed is not None else {}), json.dumps(checks), user or facts["ash"], clock)).fetchone()["id"]


GOOD_CHECKS = {"printing": "passed", "product": "passed", "variant": "not_established"}


def test_decision_checks_keys_are_refused(world):
    facts = seed()
    decision(facts, "marketplace", GOOD_CHECKS, {"product_id": 5, "quote_variant": None})
    decision(facts, "marketplace", {})
    decision(facts, "live", {})
    export_bytes(world.source)                                       # what the writers store exports
    for target, checks in (("marketplace", {"zqx@dev.example": "passed"}), ("marketplace", {**GOOD_CHECKS, "extra": "passed"}),
                           ("live", {"zqx@dev.example": "passed"}), ("live", GOOD_CHECKS)):
        bad = decision(facts, "live" if target == "live" else "marketplace", checks)
        with psycopg.connect(world.source) as conn:
            message_ = refused(lambda: sc.export(conn, io.BytesIO(), COMMIT, MIGRATIONS), "unexpected JSON shape in catalog_metadata_decision")
        assert str(bad) in message_ and "zqx" not in message_
        with connect() as conn, conn.transaction():
            conn.execute("ALTER TABLE catalog_metadata_decision DISABLE TRIGGER catalog_metadata_decision_append_only")
            conn.execute("DELETE FROM catalog_metadata_decision WHERE id = %s", (bad,))
            conn.execute("ALTER TABLE catalog_metadata_decision ENABLE TRIGGER catalog_metadata_decision_append_only")
    # the audit refuses the same row planted in a loaded candidate
    url, manifest, data = clone(world)
    for target, checks in (("marketplace", {"zqx@dev.example": "passed"}), ("live", {"zqx@dev.example": "passed"})):
        with psycopg.connect(url) as conn:
            edition = facts["edition"] if target == "marketplace" else None
            conn.execute("INSERT INTO catalog_metadata_decision(target,printing_id,edition_id,decision,reviewed_value,checks,basis_revision,evidence_url,reason,reviewer_id,clock_revision)"
                         " VALUES (%s,%s,%s,'unsupported','{}',%s,1,'https://example.org/e','Reviewed',%s,1)",
                         (target, facts["printing"], edition, json.dumps(checks), facts["ash"]))
            conn.commit()
            refused(lambda: sc.audit(conn, policy.POLICY, manifest), "unexpected JSON shape in catalog_metadata_decision")
            conn.rollback()
            conn.execute("ALTER TABLE catalog_metadata_decision DISABLE TRIGGER catalog_metadata_decision_append_only")
            conn.execute("DELETE FROM catalog_metadata_decision WHERE checks = %s", (json.dumps(checks),))
            conn.commit()


def test_a_retired_column_is_not_read_by_the_json_checks(world):
    facts = seed()
    plan = [name for name, _ in migration_tracks.planned(MIGRATIONS, migrate.TRACKS)]
    table = policy.POLICY["catalog_metadata_decision"]
    retired = {**policy.POLICY, "catalog_metadata_decision": dataclasses.replace(
        table, columns={**table.columns, "checks": dataclasses.replace(table.columns["checks"], until=plan[-1])})}
    decision(facts, "marketplace", GOOD_CHECKS)
    execute(world.source, "ALTER TABLE catalog_metadata_decision DROP COLUMN checks")
    with psycopg.connect(world.source) as conn:
        sc.check_policy(conn, retired, exact=True)
        sc.check_json(conn)                                          # no UndefinedColumn
    data = export_bytes(world.source, pol=retired)
    with opened(data) as tar:
        columns = sc.read_manifest(tar, datetime.now(timezone.utc))["tables"]["catalog_metadata_decision"]["columns"]
    assert "checks" not in [name for name, _ in columns] and "reviewed_value" in [name for name, _ in columns]


def test_a_table_with_no_columns_is_not_missed(world):
    seed()
    execute(world.source, "CREATE TABLE zz_nocolumns ()")
    with psycopg.connect(world.source) as conn:
        assert sc.inventory(conn)["zz_nocolumns"] == []
        refused(lambda: sc.check_policy(conn, policy.POLICY, exact=False), "zz_nocolumns has no policy entry")
    with psycopg.connect(world.source) as conn:
        refused(lambda: sc.export(conn, io.BytesIO(), COMMIT, MIGRATIONS), "zz_nocolumns")


AUDIT_CASES = {
    "collector profile per owner": lambda f: [("DELETE FROM collector_profile WHERE user_id = %s", (collector("Solo")[0],))],
    "deck list per deck": lambda f: [("INSERT INTO location(id,owner_id,name,kind) VALUES (%s,%s,'Deck Zqx','deck')", (uuid4(), f["ash"]))],
    "Printing display": lambda f: [("DELETE FROM catalog_printing_display WHERE printing_id = %s", (f["printing"],))],
    "Printing metadata": lambda f: [("DELETE FROM catalog_printing_metadata WHERE printing_id = %s", (f["printing"],))],
    "Edition metadata": lambda f: [("DELETE FROM catalog_edition_metadata WHERE edition_id = %s", (f["edition"],))],
    "derived Printing attributes": lambda f: [("UPDATE catalog_printing_metadata SET category = 'Trainer' WHERE printing_id = %s", (f["printing"],))],
    "Printing metadata revision": lambda f: [("UPDATE catalog_printing_metadata SET public_revision = 999999999 WHERE printing_id = %s", (f["printing"],))],
    "Edition metadata revision": lambda f: [("UPDATE catalog_edition_metadata SET public_revision = 999999999 WHERE edition_id = %s", (f["edition"],))],
    "holding leaf guard": lambda f: [("""UPDATE holding SET location_id = (SELECT id FROM location WHERE owner_id = %s AND kind = 'organization' LIMIT 1)
      WHERE owner_id = %s""", (f["ash"], f["ash"]))],
    "trade round in thread pair": lambda f: [("UPDATE trade SET recipient_id = %s WHERE thread_id = %s", (collector("Third")[0], f["thread"]))],
    "promise guards": lambda f: [
        ("UPDATE loan SET state = 'accepted', accepted_at = now() WHERE thread_id = %s", (thread(f["ash"], f["misty"], kind="loan")[0],)),
        ("INSERT INTO loan_line(loan_id,edition_id,position,requested,promised,written_off) SELECT id,%s,1,10,10,0 FROM loan WHERE state = 'accepted'", (f["edition"],))],
    "must hold exactly one row": lambda f: [("DELETE FROM catalog_state",)],
}


@pytest.mark.parametrize("rule", list(AUDIT_CASES))
def test_audit_rejects(world, rule):
    facts = seed()
    with connect() as conn:
        conn.execute("INSERT INTO location(id,owner_id,name,kind) VALUES (%s,%s,'Shelf','organization')", (uuid4(), facts["ash"]))
    replica(world.source, *AUDIT_CASES[rule](facts))
    data = export_bytes(world.source)
    url = world.new_candidate()
    with pytest.raises(sc.CloneRefused) as caught:
        audit_after_install(url, data)
    assert rule in str(caught.value), str(caught.value)
    assert "zqx" not in str(caught.value).lower() or rule == "deck list per deck"


def test_audit_rejects_a_printing_under_a_merged_identity(world):
    facts = seed()
    url, manifest, data = clone(world)
    replica(url, "INSERT INTO catalog_identity(identity_key,display_name) VALUES ('Survivor','Survivor')",
            ("""UPDATE catalog_identity SET merged_into = (SELECT id FROM catalog_identity i2 WHERE i2.identity_key = 'Survivor'),
      merge_decision_id = gen_random_uuid() WHERE id = (SELECT identity_id FROM catalog_printing WHERE id = %s)""", (facts["printing"],)))
    with psycopg.connect(url) as conn:
        refused(lambda: sc.audit(conn, policy.POLICY, manifest), "surviving Card Identity")


def test_audit_rejects_an_unexplained_reprint_membership(world):
    facts = seed()
    url, manifest, data = clone(world)
    replica(url, ("INSERT INTO catalog_reprint_group_membership(printing_id,group_id) VALUES (%s, gen_random_uuid())", (facts["printing"],)))
    with psycopg.connect(url) as conn:
        refused(lambda: sc.audit(conn, policy.POLICY, manifest), "reprint group membership")


def test_audit_rejects_weak_exports(world):
    facts = seed()
    execute(world.source, 'INSERT INTO "session"(id,"expiresAt",token,"createdAt","updatedAt","userId") VALUES (%s, now(), %s, now(), now(), %s)',
            str(uuid4()), "secret-token", facts["ash"])
    # an original handle of the right shape
    rejected(world, weaken("collector_profile", handle=None, handle_key=None), "differ in column handle")
    # a row in an emptied table
    kept = {**policy.POLICY, "session": dataclasses.replace(policy.POLICY["session"], action="copy")}
    assert "must be empty" in rejected(world, kept)
    # a replaced Edition whose metadata still holds a mapping
    edition = add_edition(facts, {"label": "Zqx typed"})
    put_state(facts, edition, "maintainer")
    assert "catalog_edition_metadata" in rejected(world, weaken("catalog_edition_metadata", mapping_state=None, product_id=None, mapping_basis=None,
                                                                mapping_decision_id=None, auto_closed=None, mapping_reason=None))
    # a user whose email is the real one
    assert "differ in column email" in rejected(world, weaken("user", email=None))


def test_audit_triggers(world):
    facts = seed()
    url, manifest, data = clone(world)
    execute(url, "ALTER TABLE holding DISABLE TRIGGER USER")
    with psycopg.connect(url) as conn:
        refused(lambda: sc.audit(conn, policy.POLICY, manifest), "is not enabled")
    execute(url, "ALTER TABLE holding ENABLE TRIGGER USER")
    execute(url, "CREATE FUNCTION zz_noop() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NEW; END $$")
    execute(url, "CREATE TRIGGER zz_unknown BEFORE INSERT ON holding FOR EACH ROW EXECUTE FUNCTION zz_noop()")
    with psycopg.connect(url) as conn:
        refused(lambda: sc.audit(conn, policy.POLICY, manifest), "trigger zz_unknown on holding has no decision")


def test_audit_accepts_users_without_owners_and_null_participants(world):
    facts = seed()
    make_user(str(uuid4()), "Passer By", "passer@real-person.example")
    tid, rid = thread(facts["ash"], facts["misty"])
    replica(world.source, ("UPDATE thread SET user_low = NULL, user_high = NULL WHERE id = %s", (tid,)),
            ("DELETE FROM thread_member WHERE thread_id = %s", (tid,)),
            ("UPDATE trade SET proposer_id = NULL, recipient_id = NULL WHERE id = %s", (rid,)))
    clone(world)


# ----------------------------------------------------------------------------------------------------------- the artifact


def retar(data, change):
    """Rebuilds an artifact after ``change(manifest, members)`` edited its manifest and {name: bytes} members."""
    with opened(data) as tar:
        manifest = json.loads(tar.extractfile("manifest.json").read())
        members = {member.name: tar.extractfile(member).read() for member in tar.getmembers() if member.name != "manifest.json"}
    change(manifest, members)
    buffer = io.BytesIO()
    with tarfile.open(fileobj=buffer, mode="w", format=tarfile.USTAR_FORMAT) as out:
        body = json.dumps(manifest, sort_keys=True).encode()
        entries = {"manifest.json": body, **members}
        for name, payload in entries.items():
            info = tarfile.TarInfo(name)
            info.size = len(payload)
            out.addfile(info, io.BytesIO(payload))
    return buffer.getvalue()


def test_conforming_artifact(world):
    facts = seed()
    execute(world.source, 'INSERT INTO "session"(id,"expiresAt",token,"createdAt","updatedAt","userId") VALUES (%s, now(), %s, now(), now(), %s)',
            str(uuid4()), "secret-token", facts["ash"])
    execute(world.source, "INSERT INTO account(id,\"accountId\",\"providerId\",\"userId\",\"createdAt\",\"updatedAt\") VALUES (%s,'a','google',%s,now(),now())",
            str(uuid4()), facts["ash"])
    data = export_bytes(world.source)
    with opened(data) as tar:
        names = {member.name for member in tar.getmembers()}
        manifest = json.loads(tar.extractfile("manifest.json").read())
    for table in ("session", "account", "verification"):
        assert manifest["tables"][table]["rows"] == 0 and manifest["tables"][table]["sha256"] is None
        assert f"data/{table}.bin.gz" not in names
    assert "schema_migration" not in manifest["tables"] and not any("schema_migration" in name for name in names)
    clone(world, data)
    # a zero-row table with a member, and a counted table without one
    def with_member(m, members):
        members["data/session.bin.gz"] = gzip.compress(b"x")
    def without_member(m, members):
        del members["data/holding.bin.gz"]
    for change in (with_member, without_member):
        with opened(retar(data, change)) as tar:
            refused(lambda: sc.read_manifest(tar, datetime.now(timezone.utc)))


def test_artifact_rejects(world):
    facts = seed()
    data = export_bytes(world.source)

    def omit_table(m, members):
        del m["tables"]["holding"]
        del members["data/holding.bin.gz"]

    def zero_rows(m, members):
        m["tables"]["holding"].update(rows=0, sha256=None)
        del members["data/holding.bin.gz"]

    def extra_table(m, members):
        m["tables"]["zz_extra"] = {"columns": [["id", "integer"]], "rows": 0, "sha256": None}

    def omit_column(m, members):
        m["tables"]["location"]["columns"].pop()

    def ledger_member(m, members):
        members["data/schema_migration.bin.gz"] = gzip.compress(b"x")

    def schema_migration_table(m, members):
        m["tables"]["schema_migration"] = {"columns": [["name", "text"]], "rows": 0, "sha256": None}

    def older_ledger(m, members):
        m["ledger"] = {name: digest for name, digest in m["ledger"].items() if "/" in name or name <= migrate.CUTOFF}

    def tampered_member(m, members):
        members["data/holding.bin.gz"] = gzip.compress(gzip.decompress(members["data/holding.bin.gz"]) + b"\x00")

    def wrong_count(m, members):
        m["tables"]["holding"]["rows"] += 1

    cases = {omit_table: "lacks table holding", zero_rows: "audit", extra_table: "the artifact lists tables the candidate schema lacks: 1", omit_column: "differs from the candidate schema",
             ledger_member: "member the manifest does not list", schema_migration_table: "may not carry", older_ledger: "differs from the candidate schema",
             tampered_member: "does not match its hash", wrong_count: "loaded"}
    for change, fragment in cases.items():
        url = world.new_candidate()
        with pytest.raises(sc.CloneRefused) as caught:
            audit_after_install(url, retar(data, change))
        text = str(caught.value)
        assert fragment in text or change is zero_rows or change is older_ledger, (change.__name__, text)
        assert "zz_extra" not in text
    # a raw pg_dump file and an old snapshot
    dump = world.admin and Path(os.environ.get("TMPDIR", "/tmp")) / f"dump-{uuid4().hex}.bin"
    dump.write_bytes(b"PGDMP\x01\x0e\x00" + b"\x00" * 600)
    try:
        refused(lambda: sc._open_artifact(dump))
    finally:
        dump.unlink()
    with opened(data) as tar:
        far = datetime.now(timezone.utc).replace(year=datetime.now().year + 1)
        refused(lambda: sc.read_manifest(tar, far), "36 hours")


def test_ledger_replay(world):
    facts = seed()
    url, manifest, data = clone(world)
    assert {row[0] for row in rows(url, "SELECT name FROM schema_migration")} == set(manifest["ledger"])
    plan = [name for name, _ in migration_tracks.planned(MIGRATIONS, migrate.TRACKS)]
    # a release ledger ending exactly at the cutoff: replay it, bring it up with migrate.py, and the policy still matches
    older = world.new_candidate()
    names = sc.check_ledger({name: hashlib_sha(name) for name in plan if "/" in name or name <= migrate.CUTOFF}, MIGRATIONS)
    with psycopg.connect(older) as conn:
        sc.replay(conn, MIGRATIONS, names)
        sc.check_policy(conn, policy.POLICY, exact=False)         # entries of newer migrations are ignored on the older schema
        refused(lambda: sc.check_policy(conn, policy.POLICY, exact=True), "which does not exist")
    migrate_database(older)
    with psycopg.connect(older) as conn:
        sc.check_policy(conn, policy.POLICY, exact=True)
        # a stale policy entry fails check
        stale = {**policy.POLICY, "zz_gone": policy.Table("copy", {"id": policy.Col("integer", "copy")})}
        refused(lambda: sc.check_policy(conn, stale, exact=True), "zz_gone")
        # an `until` entry: the table is gone once its migration is in the ledger, and an entry whose migration the ledger lacks is not required
        ledger_name = plan[-1]
        retired = {**policy.POLICY, "holding": dataclasses.replace(policy.POLICY["holding"], until=ledger_name)}
        refused(lambda: sc.check_policy(conn, retired, exact=True), "dropped it")
        future = {**policy.POLICY, "zz_future": policy.Table("copy", {"id": policy.Col("integer", "copy")}, until="999_future.sql")}
        refused(lambda: sc.check_policy(conn, future, exact=True), "zz_future")
        late = {**policy.POLICY, "zz_late": policy.Table("copy", {"id": policy.Col("integer", "copy")}, until=ledger_name)}
        sc.check_policy(conn, late, exact=True)                  # its migration is in the ledger: the entry is retired, not required
    # both refusals on a real database
    ledger = dict(manifest["ledger"])
    refused(lambda: sc.check_ledger({**ledger, "999_ahead.sql": "d" * 64}, MIGRATIONS), "ahead")
    first = min(name for name in ledger if "/" not in name)
    refused(lambda: sc.check_ledger({**ledger, first: "e" * 64}, MIGRATIONS), "differs")


def trimmed(conn):
    """The real policy cut down to what an older schema has: the policy the older release's exporter would have carried."""
    have = {table: {name for name, _ in columns} for table, columns in sc.inventory(conn).items()}
    kept = {}
    for table, entry in policy.POLICY.items():
        if table == sc.LEDGER_TABLE:
            kept[table] = entry
        elif table in have:
            kept[table] = dataclasses.replace(entry, columns={name: col for name, col in entry.columns.items() if name in have[table] or col.action == "generated"})
    return kept


def older_release(world, monkeypatch, last):
    """A seeded source whose ledger ends at ``last`` (and the track entries), and its artifact: dev is ahead of production."""
    plan = [name for name, _ in migration_tracks.planned(MIGRATIONS, migrate.TRACKS)]
    ledger = [name for name in plan if "/" in name or name <= last]
    assert last in ledger and len(ledger) < len(plan)
    older = world.new_candidate()
    with psycopg.connect(older) as conn:
        sc.replay(conn, MIGRATIONS, ledger)
    monkeypatch.setenv("DATABASE_URL", older)
    with monkeypatch.context() as patch:
        # The seed runs this release's catalog import, which reads Edition proposal decisions (migration 168). An older
        # ledger has no such table, and no decisions either.
        patch.setattr(catalog, "OWNER_APPROVED", "false")
        patch.setattr(catalog_targets, "OWNER_APPROVED", "false")
        facts = seed()
    with psycopg.connect(older) as conn:
        older_policy = trimmed(conn)
    buffer = io.BytesIO()
    with psycopg.connect(older) as conn:
        sc.export(conn, buffer, COMMIT, MIGRATIONS, policy=older_policy)
    monkeypatch.setenv("DATABASE_URL", world.source)
    return ledger, buffer.getvalue(), facts


def cli_order(world, data, ledger, tamper=None):
    """What the dev host runs on an artifact older than this release: load, audit, fixup, migrate, check. Returns the candidate."""
    url = world.new_candidate()
    with opened(data) as tar:
        manifest = sc.read_manifest(tar, datetime.now(timezone.utc))
        assert set(manifest["ledger"]) == set(ledger)
        with psycopg.connect(url) as conn:
            sc.load(conn, tar, manifest, MIGRATIONS)           # loaded under the current policy, entries of newer migrations ignored
    if tamper:
        execute(url, tamper)
    with psycopg.connect(url) as conn:
        sc.audit(conn, policy.POLICY, manifest)
    with psycopg.connect(url) as conn:
        sc.fixup(conn, OWNER_EMAIL)
    migrate_database(url)                                      # then brought up to this release
    with psycopg.connect(url) as conn:
        sc.check_policy(conn, policy.POLICY, exact=True)
    assert {row[0] for row in rows(url, "SELECT name FROM schema_migration")} >= set(ledger)
    return url


@pytest.mark.parametrize("which", ("past", "at"))
def test_older_ledgers_take_the_full_cli_order(world, monkeypatch, which):
    plan = [name for name, _ in migration_tracks.planned(MIGRATIONS, migrate.TRACKS)]
    last = min(name for name in plan if "/" not in name and name > migrate.CUTOFF) if which == "past" else migrate.CUTOFF
    ledger, data, facts = older_release(world, monkeypatch, last)
    url = cli_order(world, data, ledger)
    assert scalar(url, 'SELECT email FROM "user" WHERE id = %s', facts["ash"]) == OWNER_EMAIL
    # the same untouched artifact, with one row altered after the load, is still refused by the audit
    with pytest.raises(sc.CloneRefused):
        cli_order(world, data, ledger, tamper="UPDATE \"user\" SET name = 'Real Person'")


def test_load_refuses_a_claimed_migration_whose_column_is_missing(world):
    seed()
    data = export_bytes(world.source)
    plan = [name for name, _ in migration_tracks.planned(MIGRATIONS, migrate.TRACKS) if "/" not in name]
    with opened(data) as tar:
        manifest = json.loads(tar.extractfile("manifest.json").read())
    pattern = re.compile(r"ALTER\s+TABLE\s+(?:IF\s+EXISTS\s+)?(?:ONLY\s+)?(\w+)\s+ADD\s+COLUMN\s+(?:IF\s+NOT\s+EXISTS\s+)?(\w+)", re.I)
    target = None
    for name in reversed(plan):                              # the newest claimed migration that added a column the manifest lists
        for table, column in pattern.findall(Path(migration_tracks.files(MIGRATIONS)[name]).read_text()):
            if table in manifest["tables"] and any(pair[0] == column for pair in manifest["tables"][table]["columns"]):
                target = (name, table, column)
                break
        if target:
            break
    assert target, "no migration added a column that the manifest lists"
    name, table, column = target
    assert name in manifest["ledger"]

    def drop_column(m, members):
        m["tables"][table]["columns"] = [pair for pair in m["tables"][table]["columns"] if pair[0] != column]

    url = world.new_candidate()
    with pytest.raises(sc.CloneRefused) as caught:
        audit_after_install(url, retar(data, drop_column))
    assert f"table {table} differs from the candidate schema" in str(caught.value) and column in str(caught.value)


def hashlib_sha(name):
    import hashlib
    return hashlib.sha256(Path(migration_tracks.files(MIGRATIONS)[name]).read_bytes()).hexdigest()


# --------------------------------------------------------------------------------------------- fixup, errors and the CLI


def test_fixup(world):
    facts = seed()
    url, manifest, data = clone(world)
    before = dict(rows(url, 'SELECT id, email FROM "user"'))
    with psycopg.connect(url) as conn:
        sc.fixup(conn, OWNER_EMAIL)
        refused(lambda: sc.fixup(conn, "not an address"), "OWNER_EMAIL")
    after = dict(rows(url, 'SELECT id, email FROM "user"'))
    changed = {key for key in after if after[key] != before[key]}
    assert changed == {facts["ash"]} and after[facts["ash"]] == OWNER_EMAIL
    assert scalar(url, 'SELECT "emailVerified" FROM "user" WHERE id = %s', facts["ash"]) is True
    execute(url, "DELETE FROM owner_binding")
    with psycopg.connect(url) as conn:
        refused(lambda: sc.fixup(conn, OWNER_EMAIL), "expected one owner binding, found 0")
    execute(url, "INSERT INTO inventory_owner(user_id) VALUES ('nobody')")
    execute(url, "INSERT INTO owner_binding(singleton,user_id) VALUES (true,'nobody')")
    with psycopg.connect(url) as conn:
        refused(lambda: sc.fixup(conn, OWNER_EMAIL), "no user row")
    assert dict(rows(url, 'SELECT id, email FROM "user"')) == after


def test_errors_hide_values(world, monkeypatch, tmp_path, capsys):
    facts = seed()
    secret = "zqxbadvalue-" + uuid4().hex
    execute(world.source, "ALTER TABLE location DROP CONSTRAINT location_kind_check")
    execute(world.source, "INSERT INTO location(id,owner_id,name,kind) VALUES (%s,%s,'Elsewhere',%s)", uuid4(), facts["ash"], secret)
    data = export_bytes(world.source)
    artifact = tmp_path / "artifact.tar"
    artifact.write_bytes(data)
    url = world.new_candidate()
    monkeypatch.setenv("DATABASE_URL", url)
    # the database's own text quotes the failing row, which is why describe() exists
    with pytest.raises(psycopg.errors.CheckViolation) as raised:
        with opened(data) as tar:
            manifest = sc.read_manifest(tar, datetime.now(timezone.utc))
            with psycopg.connect(url) as conn:
                sc.load(conn, tar, manifest, MIGRATIONS)
    assert secret in str(raised.value)
    described = sc.describe(raised.value)
    assert secret not in described and "23514" in described and "location_kind_check" in described
    capsys.readouterr()
    monkeypatch.setenv("DATABASE_URL", world.new_candidate())
    assert sc.main(["load", str(artifact)]) == 1                 # an integrity error is the artifact's fault
    seen = capsys.readouterr()
    assert secret not in seen.out + seen.err and "23514" in seen.err


def _marker():
    return "zqxmark" + uuid4().hex[:12]


def _unknown_table(marker, rows=0):
    def change(m, members):
        entry = {"columns": [["id", "integer"]], "rows": 0, "sha256": None}
        if rows:
            payload = gzip.compress(b"x")
            entry.update(rows=rows, sha256=hashlib.sha256(payload).hexdigest())
            members[f"data/{marker}.bin.gz"] = payload
        m["tables"][marker] = entry
    return change


def _unknown_column(marker):
    def change(m, members):
        m["tables"]["location"]["columns"].append([marker, "integer"])
    return change


ARTIFACT_STRING_CASES = {
    "unknown_table": (lambda mk, f: _unknown_table(mk), ["the artifact lists tables the candidate schema lacks: 1"]),
    "unknown_table_with_rows": (lambda mk, f: _unknown_table(mk, rows=1), ["the artifact lists tables the candidate schema lacks: 1"]),
    "malformed_unknown_entry": (lambda mk, f: (lambda m, members: m["tables"].update({mk: {"columns": [["id", "integer"]], "rows": 0, "sha256": None, "extra": 1}})),
                                ["a manifest table entry has unexpected keys"]),
    "unknown_column": (lambda mk, f: _unknown_column(mk),
                       ["table location differs from the candidate schema", "artifact columns not in the candidate schema: 1"]),
    "renamed_column": (lambda mk, f: (lambda m, members: m["tables"]["location"]["columns"].__setitem__(-1, [mk, m["tables"]["location"]["columns"][-1][1]])),
                       ["table location differs from the candidate schema", "the artifact lacks columns {last}", "artifact columns not in the candidate schema: 1"]),
    "unknown_type": (lambda mk, f: (lambda m, members: m["tables"]["location"]["columns"].__setitem__(-1, [m["tables"]["location"]["columns"][-1][0], mk])),
                     ["table location differs from the candidate schema: column order or type"]),
    "unknown_ledger_name": (lambda mk, f: (lambda m, members: m["ledger"].update({f"999_{mk}.sql": "d" * 64})),
                            ["production is ahead", "recorded migrations: 1"]),
}


@pytest.mark.parametrize("case", list(ARTIFACT_STRING_CASES))
def test_load_never_echoes_artifact_strings(world, monkeypatch, tmp_path, capsys, case):
    seed()
    data = export_bytes(world.source)
    marker = _marker()
    with opened(data) as tar:
        last = json.loads(tar.extractfile("manifest.json").read())["tables"]["location"]["columns"][-1][0]
    make, fragments = ARTIFACT_STRING_CASES[case]
    tampered = retar(data, make(marker, None))
    path = tmp_path / "artifact.tar"
    path.write_bytes(tampered)
    structural = case == "malformed_unknown_entry"
    if not structural:
        with opened(tampered) as tar:
            sc.read_manifest(tar, datetime.now(timezone.utc))        # the reader accepts it: the refusal below is the load's
    monkeypatch.setenv("DATABASE_URL", world.new_candidate())
    capsys.readouterr()
    assert sc.main(["load", str(path)]) == 1
    seen = capsys.readouterr()
    assert marker not in seen.out + seen.err, seen.err
    for fragment in fragments:
        assert fragment.format(last=last) in seen.err, seen.err


def test_audit_never_echoes_artifact_strings(world, monkeypatch, tmp_path, capsys):
    seed()
    url, manifest, data = clone(world)
    marker = _marker()
    first, second = _unknown_table(marker), _unknown_column(marker)

    def both(m, members):
        first(m, members)
        second(m, members)
    path = tmp_path / "artifact.tar"
    path.write_bytes(retar(data, both))
    monkeypatch.setenv("DATABASE_URL", url)
    capsys.readouterr()
    assert sc.main(["audit", str(path)]) == 1
    seen = capsys.readouterr()
    assert marker not in seen.out + seen.err, seen.err
    assert "1: the artifact lists tables the candidate schema lacks: 1" in seen.err
    assert "artifact columns not in the candidate schema: 1" in seen.err


def test_export_and_replay_never_echo_a_ledger_name(world, monkeypatch, capsys):
    seed()
    mark = _marker()
    execute(world.source, "INSERT INTO schema_migration(name) VALUES (%s)", f"999_{mark}.sql")
    monkeypatch.setenv("RELEASE_COMMIT", COMMIT)
    capsys.readouterr()
    assert sc.main(["export"]) == 1                                  # DATABASE_URL is the source
    seen = capsys.readouterr()
    assert mark not in seen.out + seen.err, seen.err
    assert "the ledger records migrations this release does not have: 1" in seen.err
    with psycopg.connect(world.new_candidate()) as conn:
        text = refused(lambda: sc.replay(conn, MIGRATIONS, [f"999_{mark}.sql"]), "cannot replay migrations this release does not have: 1")
    assert mark not in text


def test_cli_exit_codes(world, monkeypatch, tmp_path, capsys):
    facts = seed()
    # 0: export writes a tar to stdout, check, load, audit and fixup succeed
    class Out:
        buffer = io.BytesIO()
        def flush(self):
            pass
    out = Out()
    monkeypatch.setattr(sys, "stdout", out)
    monkeypatch.setenv("RELEASE_COMMIT", COMMIT)
    assert sc.main(["export"]) == 0
    monkeypatch.undo()
    monkeypatch.setenv("DATABASE_URL", world.source)
    data = out.buffer.getvalue()
    assert tarfile.is_tarfile(io.BytesIO(data))
    artifact = tmp_path / "artifact.tar"
    artifact.write_bytes(data)
    candidate = world.new_candidate()
    assert sc.main(["check"]) == 0
    monkeypatch.setenv("DATABASE_URL", candidate)
    assert sc.main(["load", str(artifact)]) == 0
    assert sc.main(["audit", str(artifact)]) == 0
    monkeypatch.setenv("OWNER_EMAIL", OWNER_EMAIL)
    assert sc.main(["fixup"]) == 0
    assert scalar(candidate, 'SELECT email FROM "user" WHERE id = %s', facts["ash"]) == OWNER_EMAIL
    # 1: refusals
    assert sc.main(["load", str(tmp_path / "missing.tar")]) == 1
    old = retar(data, lambda m, members: m.update(snapshot_at="2020-01-01T00:00:00+00:00"))
    stale = tmp_path / "stale.tar"
    stale.write_bytes(old)
    assert sc.main(["audit", str(stale)]) == 1
    monkeypatch.delenv("OWNER_EMAIL")
    assert sc.main(["fixup"]) == 1
    # 2: usage, an unreachable database, and an exception of any other kind
    assert sc.main(["nonsense"]) == 2
    assert sc.main([]) == 2
    monkeypatch.setenv("DATABASE_URL", "postgresql://nobody@127.0.0.1:1/none?connect_timeout=2")
    assert sc.main(["check"]) == 2
    capsys.readouterr()
    monkeypatch.setattr(sc, "run", lambda argv: (_ for _ in ()).throw(ValueError("secret row value")))
    assert sc.main(["check"]) == 2
    seen = capsys.readouterr()
    assert "unexpected ValueError" in seen.err and "secret" not in seen.err + seen.out


# --------------------------------------------------------------------------------------------- slice 4a: the import session


def plain_login(world, monkeypatch):
    """A LOGIN role with no log defaults and no privilege on anything the candidate holds, and DATABASE_URL naming the candidate as
    that role. Roles belong to the whole server, so the name is unique to the test."""
    candidate = world.new_candidate()
    name = "tcg_plain_" + uuid4().hex[:12]
    password = uuid4().hex
    with psycopg.connect(world.admin, autocommit=True) as conn:
        conn.execute(sql.SQL("CREATE ROLE {} LOGIN PASSWORD {}").format(sql.Identifier(name), sql.Literal(password)))
    world.roles.append(name)
    url = make_conninfo(candidate, user=name, password=password)
    monkeypatch.setenv("DATABASE_URL", url)
    return candidate, url


@pytest.fixture(autouse=True)
def _role_cleanup(request):
    yield
    world = request.node.funcargs.get("world")
    if world is not None and getattr(world, "roles", None):
        with psycopg.connect(world.admin, autocommit=True) as conn:
            for name in world.roles:
                conn.execute(sql.SQL("DROP ROLE IF EXISTS {}").format(sql.Identifier(name)))


World.roles = ()


def _roles(world):
    if not world.roles:
        world.roles = []
    return world.roles


def test_preflight_refuses_without_the_role_defaults(world, monkeypatch, tmp_path, capsys):
    seed()
    data = export_bytes(world.source)
    artifact = tmp_path / "artifact.tar"
    artifact.write_bytes(data)
    _roles(world)
    candidate, url = plain_login(world, monkeypatch)
    with psycopg.connect(url) as conn:
        with pytest.raises(sc.CloneRefused) as raised:
            sc.preflight(conn)
    text = str(raised.value)
    assert "the session is not the import role" in text and "parameter log_min_messages is not at its required value" in text
    # every command an import session runs refuses before it does any work, and before the claim: the candidate stays empty
    monkeypatch.setenv("STAGING_CLONE_PREFLIGHT", "import")
    monkeypatch.setenv("OWNER_EMAIL", OWNER_EMAIL)
    for command in (["load", str(artifact)], ["audit", str(artifact)], ["fixup"], ["check"], ["ready"], ["preflight"]):
        capsys.readouterr()
        assert sc.main(command) == 1, command
        seen = capsys.readouterr()
        assert "the session is not the import role" in seen.err, (command, seen.err)
    assert scalar(candidate, "SELECT count(*) FROM pg_class WHERE relnamespace = 'public'::regnamespace") == 0
    # any other value is refused, whatever the command
    for value in ("", "on", "Import"):
        monkeypatch.setenv("STAGING_CLONE_PREFLIGHT", value)
        capsys.readouterr()
        assert sc.main(["check"]) == 1
        assert "STAGING_CLONE_PREFLIGHT must be import or unset" in capsys.readouterr().err


def test_load_disables_autovacuum_on_every_table(world, tmp_path):
    seed()
    data = export_bytes(world.source)
    url, manifest, _ = clone(world, data)
    tables = rows(url, "SELECT c.relname, c.reloptions, t.reloptions FROM pg_class c LEFT JOIN pg_class t ON t.oid = c.reltoastrelid"
                       " WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p') ORDER BY 1")
    assert len(tables) > 100 and {name for name, _, _ in tables} >= {sc.LEDGER_TABLE, "holding", "location"}
    for name, options, toast in tables:
        assert "autovacuum_enabled=false" in (options or []), name
        assert toast is None or "autovacuum_enabled=false" in toast, name
    # replay alone (a manual rebuild) leaves the option off
    plain = world.new_candidate()
    with psycopg.connect(plain) as conn:
        sc.replay(conn, MIGRATIONS, sorted(manifest["ledger"]))
    assert scalar(plain, "SELECT count(*) FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relkind = 'r'"
                         " AND coalesce(reloptions, '{}') @> ARRAY['autovacuum_enabled=false']") == 0
    # a failed load leaves nothing: the options went in the load's own transaction
    broken = world.new_candidate()
    tampered = retar(data, lambda m, members: m["tables"]["location"].update(rows=m["tables"]["location"]["rows"] + 1))
    with pytest.raises(sc.CloneRefused):
        install(broken, tampered)
    # only the ledger table the claim committed on its own remains, and it holds no option
    assert rows(broken, "SELECT relname, reloptions FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relkind = 'r'") == [(sc.LEDGER_TABLE, None)]


def test_snapshot_time_prints_only_the_time(world, monkeypatch, tmp_path, capsys):
    seed()
    data = export_bytes(world.source)
    zone = timezone(timedelta(hours=2))
    taken = (datetime.now(timezone.utc) - timedelta(hours=1)).replace(microsecond=0)
    artifact = tmp_path / "artifact.tar"
    artifact.write_bytes(retar(data, lambda m, members: m.update(snapshot_at=taken.astimezone(zone).isoformat())))
    capsys.readouterr()
    assert sc.main(["snapshot-time", str(artifact)]) == 0
    seen = capsys.readouterr()
    assert seen.out == taken.strftime("%Y-%m-%dT%H:%M:%SZ") + "\n" and seen.err == ""
    old = tmp_path / "old.tar"
    old.write_bytes(retar(data, lambda m, members: m.update(snapshot_at=(datetime.now(timezone.utc) - timedelta(hours=37)).isoformat())))
    assert sc.main(["snapshot-time", str(old)]) == 1
    seen = capsys.readouterr()
    assert seen.out == "" and "over 36 hours old" in seen.err
    assert sc.main(["snapshot-time"]) == 2 and sc.main(["snapshot-time", str(old), "x"]) == 2


# -------------------------------------------------------------------------------------------------------- ready, smoke-price


def priced(url, monkeypatch, facts):
    """Gives one Edition a verified mapping, a binding at its mapping revision and a stored TCGCSV price."""
    execute(url, """UPDATE catalog_edition_metadata SET mapping_state='verified', mapping_reason=NULL, mapping_basis='matching_rule', product_id=4242,
      quote_variant='holo-1', matching_activation_id=%s, auto_closed=true, accepted_fingerprint='f1' WHERE edition_id=%s""",
            active_activation(url, MATCHING), facts["edition"])
    execute(url, """INSERT INTO edition_price_binding(edition_id,product_id,mapping_revision,sub_type_name)
      SELECT edition_id, 4242, mapping_revision, 'Holofoil' FROM catalog_edition_metadata WHERE edition_id = %s
      ON CONFLICT (edition_id) DO UPDATE SET product_id = 4242, mapping_revision = EXCLUDED.mapping_revision, sub_type_name = 'Holofoil', reason = NULL""",
            facts["edition"])
    execute(url, """INSERT INTO tcgplayer_price(product_id,sub_type_name,market_price,low_price,mid_price,seen_at,source_updated_at)
      VALUES (4242,'Holofoil',1.5,1,2,now(),now()) ON CONFLICT (product_id,sub_type_name) DO NOTHING""")


def ready_world(world, monkeypatch, tmp_path, *, price=True):
    facts = seed()
    type_markers(facts)
    url, manifest, data = clone(world)
    monkeypatch.setenv("RELEASE_COMMIT", COMMIT)          # the release applies its newest rules, as the deploy's rule-rollout step does
    run_rollout_and_backfill(url, monkeypatch, tmp_path)
    if price:
        priced(url, monkeypatch, facts)
    return url, facts


def active_activation(url, kind):
    return scalar(url, "SELECT activation_id FROM catalog_rule_state WHERE kind = %s", kind)


def activate_again(kind, user, version, digest=None, source="owner", commit=None):
    from app.games.pokemon.prices.catalog_targets import record_activation
    with connect() as conn, conn.transaction():
        return record_activation(conn, kind, version, user, "https://example.org/rule", "Reviewed against the target", source=source,
                                 release_commit=commit, digest=digest)


def break_rollout(url, phase, activation):
    """Writes the row the rollout code writes for an unfinished or a failed rollout of one activation; it must change one row."""
    fields = "phase = 'failed', failed_phase = 'deliver', finished_at = NULL" if phase == "failed" else "phase = 'deliver', finished_at = NULL"
    with psycopg.connect(url) as conn:
        assert conn.execute(f"UPDATE catalog_rule_rollout SET {fields} WHERE activation_id = %s", (activation,)).rowcount == 1


def case_passes(world, url, facts):
    pass


def case_older_rule(world, url, facts):
    activate_again(MATCHING, facts["ash"], 1)


def case_older_live_rule_is_still_the_newest(world, url, facts):
    # the live registry holds one version, so reactivating it is the current state with a new activation: still ready
    activate_again(LIVE, facts["ash"], 1)


def case_digest_mismatch(world, url, facts):
    from app.games.pokemon.prices.catalog_targets import REGISTRIES
    activate_again(MATCHING, facts["ash"], max(REGISTRIES[MATCHING]), digest="0" * 64)


def case_unfinished_rollout(world, url, facts):
    break_rollout(url, "deliver", active_activation(url, MATCHING))


def case_failed_rollout(world, url, facts):
    break_rollout(url, "failed", active_activation(url, MATCHING))


def case_failed_rollout_of_an_inactive_activation(world, url, facts):
    from app.games.pokemon.prices.catalog_targets import REGISTRIES
    old = active_activation(url, MATCHING)
    activate_again(MATCHING, facts["ash"], max(REGISTRIES[MATCHING]))
    assert active_activation(url, MATCHING) != old
    break_rollout(url, "failed", old)


def case_image_changed(world, url, facts):
    from app.core.publications.public_projection import public_record_store
    from app.core.publications.public_records import catalog_printing_key
    store, ref = public_record_store(), scalar(url, "SELECT public_ref FROM catalog_printing WHERE id = %s", facts["printing"])
    key = catalog_printing_key(ref)
    current = store.read_records([key], deadline=time.monotonic() + 10).records[key]
    assert current.value["image_url"] != "https://img.example/changed.png"
    store.compare_and_swap({key: current.version}, {key: {**current.value, "image_url": "https://img.example/changed.png"}},
                           deadline=time.monotonic() + 10)


READY_CASES = {
    "passes": (case_passes, 0, ""),
    "an older matching rule": (case_older_rule, 1, "marketplace_matching rule is not at this release's newest version"),
    "an unfinished rollout": (case_unfinished_rollout, 1, "rule rollouts not finished: 1"),
    "a failed rollout": (case_failed_rollout, 1, "rule rollouts not finished: 1"),
    "a failed rollout of an inactive activation": (case_failed_rollout_of_an_inactive_activation, 0, ""),
    "a digest mismatch": (case_digest_mismatch, 1, "marketplace_matching rule's code digest differs"),
    "a changed published image": (case_image_changed, 1, "published Printing images that differ from the rebuilt catalog: 1"),
}


@pytest.mark.parametrize("case", list(READY_CASES))
def test_ready(world, monkeypatch, tmp_path, capsys, case):
    url, facts = ready_world(world, monkeypatch, tmp_path)
    change, status, sentence = READY_CASES[case]
    change(world, url, facts)
    capsys.readouterr()
    assert sc.main(["ready"]) == status
    seen = capsys.readouterr()
    assert sentence in seen.err
    for stream in (seen.out, seen.err):
        assert "zqx" not in stream.lower() and "img.example" not in stream and "4242" not in stream, stream


def test_ready_refuses_a_store_with_no_prices(world, monkeypatch, tmp_path, capsys):
    url, facts = ready_world(world, monkeypatch, tmp_path, price=False)
    capsys.readouterr()
    assert sc.main(["ready"]) == 1
    seen = capsys.readouterr()
    assert "no Edition has a stored price" in seen.err and "zqx" not in (seen.out + seen.err).lower()


def test_smoke_price(world, monkeypatch, tmp_path, capsys):
    url, facts = ready_world(world, monkeypatch, tmp_path, price=False)
    capsys.readouterr()
    assert sc.main(["smoke-price"]) == 1
    assert "no Edition has a stored price" in capsys.readouterr().err
    priced(url, monkeypatch, facts)
    assert sc.main(["smoke-price"]) == 0
    # the price condition alone: a broken published image does not stop it
    case_image_changed(world, url, facts)
    assert sc.main(["smoke-price"]) == 0
    assert sc.main(["smoke-price", "x"]) == 2
    # a price that no longer reads back as available
    execute(url, "UPDATE tcgplayer_price SET market_price = 0 WHERE product_id = 4242")
    assert sc.main(["smoke-price"]) == 1
