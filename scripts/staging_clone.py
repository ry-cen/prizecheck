"""The sanitized staging clone: export on production, load and audit on dev (docs/planning/dev-staging-clone/design.md).

``export`` writes a tar of the rows ``staging_clone_policy.POLICY`` allows, transformed, from one read-only snapshot. ``load``
replays the migration ledger the artifact names onto an empty candidate database, loads the rows and fixes the sequences.
``audit`` recomputes every transform on the candidate and refuses the artifact on any difference. Neither this script nor the
policy imports ``app``, except ``ready`` and ``smoke-price``, which import it inside ``_app`` only. Nothing here reads a row value into a message: an error names a table, a column, a rule or a count.

Environment: DATABASE_URL always, RELEASE_COMMIT for ``export``, OWNER_EMAIL for ``fixup``,
STAGING_CLONE_PREFLIGHT=import on dev (``load``, ``audit``, ``fixup``, ``check`` and ``ready`` then run ``preflight`` first). Exit status: 0 done, 1 refused,
2 unexpected. A database error is reported as its SQLSTATE, table and constraint names only, because PostgreSQL's DETAIL line
quotes the offending row.
"""
from collections import defaultdict
from datetime import date, datetime, timedelta, timezone
import dataclasses
import gzip
import hashlib
import io
import json
import os
from pathlib import Path
import re
import shutil
import sys
import tarfile
import tempfile
import time
from uuid import UUID
import zlib

import psycopg
from psycopg import sql

import migration_tracks
from staging_clone_policy import NOT_EMPTY, ONE_ROW, POLICY, TRIGGERS

KIND = "prizecheck-staging-clone"
ACCEPTED_FORMATS = (1,)   # a fixed set: N-1 stays when N is added
MANIFEST_LIMIT = 1 << 20  # 1 MiB
ARTIFACT_LIMIT = 2 << 30  # 2 GiB, also the fetch cap
TABLE_LIMIT = 4 << 30     # one table, decompressed
TOTAL_LIMIT = 8 << 30     # all tables, decompressed
MAX_AGE = timedelta(hours=36)
MAX_AHEAD = timedelta(minutes=5)
STATEMENT_TIMEOUT_MS = 600_000
IDLE_TIMEOUT_MS = 120_000
CHUNK = 1 << 20
EXPORT_ROLE = "prizecheck_export"
IMPORT_ROLE = "prizecheck_import"
# The import role's log settings, installed by the host with ALTER ROLE ... SET (docs/planning/dev-staging-clone/design.md, "Server log").
IMPORT_DEFAULTS = (("log_min_messages", "panic"), ("log_min_error_statement", "panic"), ("log_error_verbosity", "terse"),
                   ("log_statement", "none"), ("log_min_duration_statement", "-1"))
PREFLIGHT_VARIABLE = "STAGING_CLONE_PREFLIGHT"
LEDGER_TABLE = "schema_migration"
STAGING_DESCRIPTOR_PREFIX = "Staging variant "

HEX64 = re.compile(r"^[0-9a-f]{64}\Z")
HEX40 = re.compile(r"^[0-9a-f]{40}\Z")
IDENT = re.compile(r"^[A-Za-z_][A-Za-z0-9_]{0,62}\Z")
TYPE_TEXT = re.compile(r"^[a-z][a-z0-9 ]{0,40}(\(\d{1,4}(,\d{1,4})?\))?(\[\])?\Z")
LEDGER_NAME = re.compile(r"^(?!/)(?!.*\.\.)[A-Za-z0-9_./-]{1,200}\Z")
UUID_TEXT = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\Z")
QUOTE_VARIANT = re.compile(r"^[a-z0-9-]{1,40}\Z")
EVENT_KIND = re.compile(r"^[a-z_]{1,40}\Z")
SETTLEMENT_VALUE = re.compile(r"^[a-z0-9_:.-]{1,80}\Z")
ROLE_NAME = re.compile(r"^[a-z_][a-z0-9_]{0,62}\Z")
EMAIL_SHAPE = re.compile(r"^[^@\s]+@[^@\s]+\Z")


class CloneRefused(Exception):
    """A refusal. It names only identifiers from the local schema, policy or migration plan, counts, and uuid or integer row keys; never a value or a string only the artifact supplies."""


def _fail(problems, limit=12):
    shown = "; ".join(problems[:limit]) + (f"; and {len(problems) - limit} more" if len(problems) > limit else "")
    raise CloneRefused(shown)


def _row_ref(value):
    """A row key as a diagnostic may show it: a uuid or an integer, or ``a row`` for anything else (a string could be a value)."""
    return str(value) if isinstance(value, UUID) or type(value) is int else "a row"


def quote_ident(name):
    if not IDENT.match(name):
        raise CloneRefused(f"{name!r} is not a plain identifier")
    return '"' + name + '"'


# ----------------------------------------------------------------------------------------------------------------- inventory


def _columns(conn):
    """``{table: [(column, type, generated)]}`` of every public base table, in attnum order, generated columns included. The
    tables are listed on their own, so one with no column at all still appears (as ``[]``) and cannot escape the policy."""
    found = defaultdict(list)
    for (table,) in conn.execute("SELECT relname FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relkind IN ('r', 'p')"):
        found[table] = []
    for table, column, kind, generated in conn.execute(
            "SELECT c.relname, a.attname, format_type(a.atttypid, a.atttypmod), a.attgenerated <> ''"
            " FROM pg_class c JOIN pg_attribute a ON a.attrelid = c.oid"
            " WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p') AND a.attnum > 0 AND NOT a.attisdropped"
            " ORDER BY c.relname COLLATE \"C\", a.attnum"):
        found[table].append((column, kind, bool(generated)))
    return dict(found)


def inventory(conn):
    """The only definition of "the tables and columns": public base tables except ``schema_migration``, their non-generated
    columns as (name, type) in attnum order."""
    return {table: [(name, kind) for name, kind, generated in columns if not generated]
            for table, columns in _columns(conn).items() if table != LEDGER_TABLE}


def _ledger_names(conn):
    if not conn.execute("SELECT to_regclass('schema_migration') IS NOT NULL").fetchone()[0]:
        return set()
    return {name for (name,) in conn.execute("SELECT name FROM schema_migration")}


def active_policy(policy, ledger):
    """The policy as the ledger sees it: entries and columns whose ``until`` migration is recorded are gone. ``check_policy``,
    the exporter's SELECTs and the export role's grants all read the policy through this."""
    kept = {}
    for table, entry in policy.items():
        if entry.until and entry.until in ledger:
            continue
        columns = {name: col for name, col in entry.columns.items() if not (col.until and col.until in ledger)}
        kept[table] = dataclasses.replace(entry, columns=columns)
    return kept


def check_policy(conn, policy, *, exact):
    """Every table and column of the database, generated ones included, has a policy entry of the same type and generated flag
    whose ``until`` is not in the ledger. With ``exact`` the reverse holds too: every entry without an ``until`` in the ledger
    exists. Without it, entries the schema lacks are ignored (they belong to migrations the artifact's ledger lacks)."""
    ledger = _ledger_names(conn)
    live = _columns(conn)
    problems = []
    for table, columns in live.items():
        if table == LEDGER_TABLE:
            continue
        entry = policy.get(table)
        if entry is None or entry.action == "rebuild":
            problems.append(f"table {table} has no policy entry")
            continue
        if entry.until and entry.until in ledger:
            problems.append(f"table {table} exists but the policy says {entry.until} dropped it")
            continue
        for name, kind, generated in columns:
            col = entry.columns.get(name)
            if col is None or (col.until and col.until in ledger):
                problems.append(f"column {table}.{name} has no policy entry")
            elif col.type != kind:
                problems.append(f"column {table}.{name} is {kind} but the policy says {col.type}")
            elif (col.action == "generated") != generated:
                problems.append(f"column {table}.{name} generated flag differs from the policy")
    if exact:
        for table, entry in policy.items():
            if table == LEDGER_TABLE or (entry.until and entry.until in ledger):
                continue
            if table not in live:
                problems.append(f"policy lists table {table}, which does not exist")
                continue
            present = {name for name, _, _ in live[table]}
            problems += [f"policy lists column {table}.{name}, which does not exist" for name, col in entry.columns.items()
                         if name not in present and not (col.until and col.until in ledger)]
    if problems:
        _fail(problems)


# ----------------------------------------------------------------------------------------------------------- descriptors


def _canon(value):
    return json.dumps(value, sort_keys=True)


def _descriptor_pairs(descriptor):
    """(key, canonical value) pairs of a descriptor, a ``stamp`` list element by element; None when it is not an object."""
    if not isinstance(descriptor, dict):
        return None
    pairs = set()
    for key, value in descriptor.items():
        if key == "stamp" and isinstance(value, list):
            pairs.update((key, _canon(element)) for element in value)
        else:
            pairs.add((key, _canon(value)))
    return pairs


BUILTIN_VOCABULARY = {("stamp", _canon("pokemon-center")), ("size", _canon("standard")), ("kind", _canon("unspecified")),
                      ("label", _canon("Unspecified Variant"))}


def descriptor_plan(conn):
    """``(changed, unmapped)``. ``changed`` maps an Edition id to the (descriptor_key, descriptor) it must carry, only where that
    differs from what is stored; ``unmapped`` names every Edition whose descriptor was replaced (also on a clone, where it maps
    to itself). An Edition is imported when no ``catalog_override`` row names it. A descriptor whose every key and canonical
    value occurs on an imported Edition (or is a built-in one) is kept; any other is replaced by ``Staging variant <n>``, n
    counting the replaced Editions of that Printing from 1 in id order."""
    rows = conn.execute(
        "SELECT e.id, e.printing_id, e.descriptor, e.descriptor_key,"
        " EXISTS (SELECT 1 FROM catalog_override o WHERE o.edition_id = e.id) FROM catalog_edition e ORDER BY e.id").fetchall()
    vocabulary = set(BUILTIN_VOCABULARY)
    for edition_id, _, descriptor, _, override in rows:
        if override:
            continue
        pairs = _descriptor_pairs(descriptor)
        if pairs is None:
            raise CloneRefused(f"imported Edition {_row_ref(edition_id)} has a descriptor that is not an object")
        label = descriptor.get("label") if isinstance(descriptor, dict) else None
        if isinstance(label, str) and label.startswith(STAGING_DESCRIPTOR_PREFIX):
            raise CloneRefused(f"imported Edition {_row_ref(edition_id)} has a label that starts like a staging label")
        vocabulary |= pairs
    changed, unmapped, counts = {}, set(), defaultdict(int)
    taken = defaultdict(set)                       # a Printing's kept keys: every imported Edition's, then kept overrides' in id order
    for edition_id, printing_id, descriptor, key, override in rows:
        if not override:
            taken[printing_id].update((key, _canon(descriptor)))
    for edition_id, printing_id, descriptor, key, override in rows:
        if not override:
            continue
        pairs = _descriptor_pairs(descriptor)
        if pairs is not None and pairs <= vocabulary and _canon(descriptor) not in taken[printing_id]:
            wanted = (_canon(descriptor), descriptor)
            taken[printing_id].add(wanted[0])
        else:
            counts[printing_id] += 1
            replacement = {"label": f"{STAGING_DESCRIPTOR_PREFIX}{counts[printing_id]}"}
            wanted = (_canon(replacement), replacement)
            unmapped.add(edition_id)
        if (key, descriptor) != wanted:
            changed[edition_id] = wanted
    return changed, unmapped


def make_literals(changed, unmapped):
    """The values ``{descriptors}`` and ``{unmapped}`` take in a policy expression, always through ``sql.Literal``."""
    descriptors = [{"id": str(edition_id), "key": key, "descriptor": descriptor} for edition_id, (key, descriptor) in sorted(changed.items())]
    ids = "{" + ",".join(sorted(str(edition_id) for edition_id in unmapped)) + "}"
    return {"descriptors": sql.SQL("CAST({} AS jsonb)").format(sql.Literal(json.dumps(descriptors, sort_keys=True))),
            "unmapped": sql.SQL("CAST({} AS uuid[])").format(sql.Literal(ids))}


# ------------------------------------------------------------------------------------------------------------ strict JSON


def _is_int(value):
    return type(value) is int


def _is_nonneg(value):
    return type(value) is int and value >= 0


def _is_uuid(value):
    return isinstance(value, str) and bool(UUID_TEXT.match(value))


def _is_date(value):
    if not isinstance(value, str) or len(value) != 10:
        return False
    try:
        return date.fromisoformat(value).isoformat() == value
    except ValueError:
        return False


def _slot(value):
    return value in ("low", "high") and isinstance(value, str)


def _keys(value, required, optional=()):
    return isinstance(value, dict) and set(required) <= set(value) <= set(required) | set(optional)


def _line(value):
    return (_keys(value, ("giver", "edition_id", "from_qty", "to_qty")) and _slot(value["giver"]) and _is_uuid(value["edition_id"])
            and _is_nonneg(value["from_qty"]) and _is_nonneg(value["to_qty"]))


def _quantity(value):
    return _keys(value, ("edition_id", "quantity")) and _is_uuid(value["edition_id"]) and _is_nonneg(value["quantity"])


def _cash(value):
    return (_keys(value, (), ("cents", "payer")) and (value.get("cents") is None or _is_nonneg(value["cents"]))
            and (value.get("payer") is None or _slot(value["payer"])))


def _dated(value):
    return _keys(value, ("from", "to")) and all(value[side] is None or _is_date(value[side]) for side in ("from", "to"))


def _list_of(value, check):
    return value is None or (isinstance(value, list) and all(check(item) for item in value))


def event_data_ok(data):
    """The keys and shapes of ``_EventData`` (api/app/core/social/threads.py), strictly: no coercion, ``bool`` is not an int."""
    if not _keys(data, (), ("lines", "cash", "return_by", "not_lent", "returned")):
        return False
    cash = data.get("cash")
    change = data.get("return_by")
    return (_list_of(data.get("lines"), _line) and _list_of(data.get("not_lent"), _quantity) and _list_of(data.get("returned"), _quantity)
            and (cash is None or (_keys(cash, ("from", "to")) and _cash(cash["from"]) and _cash(cash["to"])))
            and (change is None or _dated(change)))


POKEMON_TYPES = ("Grass", "Fire", "Water", "Lightning", "Psychic", "Fighting", "Darkness", "Metal", "Fairy", "Dragon", "Colorless")


def attribute_values_ok(value):
    """The keys and value types of ``AttributeValues`` (attribute_corrections.py); null means "not stated" for each."""
    if value is None:
        return True
    if not _keys(value, (), ("regulation_mark", "card_kind", "basic_energy", "types", "rule_box", "ace_spec", "radiant", "prism_star",
                            "basic_pokemon", "trainer_type")):
        return False
    types = value.get("types")
    return (value.get("regulation_mark") is None or (isinstance(value["regulation_mark"], str) and re.fullmatch(r"[A-Z]", value["regulation_mark"]) is not None)) \
        and value.get("card_kind") in (None, "pokemon", "trainer", "energy") \
        and all(value.get(flag) is None or type(value[flag]) is bool
                for flag in ("basic_energy", "rule_box", "ace_spec", "radiant", "prism_star", "basic_pokemon")) \
        and (types is None or (isinstance(types, list) and len(types) <= 11 and len(set(types)) == len(types)
                               and all(isinstance(kind, str) and kind in POKEMON_TYPES for kind in types))) \
        and value.get("trainer_type") in (None, "supporter", "item", "tool", "stadium")


def _marketplace_value_ok(value):
    return (_keys(value, (), ("product_id", "quote_variant")) and (value.get("product_id") is None or _is_int(value["product_id"]))
            and (value.get("quote_variant") is None or (isinstance(value["quote_variant"], str) and bool(QUOTE_VARIANT.match(value["quote_variant"])))))


CHECK_NAMES = ("printing", "product", "variant")


def _checks_ok(value):
    """What ``plan_marketplace`` stores (metadata_reviews.py): ``{}`` for a decision that verifies nothing, otherwise exactly the
    printing, product and variant checks, the variant one possibly ``not_established``."""
    if value == {}:
        return True
    return (isinstance(value, dict) and set(value) == set(CHECK_NAMES) and value["printing"] == "passed" and value["product"] == "passed"
            and value["variant"] in ("passed", "not_established"))


def _decision_ok(target, reviewed, checks):
    """A metadata decision's JSON as its writers store it. A marketplace decision keeps a product value and the checks above; a
    Live decision's ``checks`` is always ``{}`` (``plan_live``) and its reviewed value is removed by the policy."""
    if target == "marketplace":
        return (reviewed == {} or _marketplace_value_ok(reviewed)) and _checks_ok(checks)
    return checks == {}


HEX_DIGEST = re.compile(r"^[0-9a-f]{64}\Z")


def _word(value):
    return isinstance(value, str) and bool(SETTLEMENT_VALUE.match(value))


def _maybe(check):
    return lambda value: value is None or check(value)


def _digest(value):
    return isinstance(value, str) and bool(HEX_DIGEST.match(value))


def _bool(value):
    return type(value) is bool


_STATE_KEYS = {"state": _word, "reason": _maybe(_word), "basis": _maybe(_word), "decision_id": _maybe(_is_uuid),
               "activation_id": _maybe(_is_uuid), "accepted_fingerprint": _maybe(_digest), "auto_closed": _bool,
               "accepted_projection": _maybe(_digest)}
# The keys and value types each writer stores (review_settlement.py _close and reopen_review, and ``asdict`` of EditionState
# and PrintingState in metadata_settlement.py and catalog_targets.py). A printing's inputs, identity and claim are removed by
# the policy, so they may hold anything here and are never copied.
SETTLEMENT_KEYS = {
    "review": {"status": _word, "source_fingerprint": _digest, "current_fingerprint": _digest},
    "edition": {**_STATE_KEYS, "product_id": _maybe(_is_int), "quote_variant": _maybe(lambda v: isinstance(v, str) and bool(QUOTE_VARIANT.match(v)))},
    "printing": {**_STATE_KEYS, "inputs": lambda v: True, "identity": lambda v: True, "claim": lambda v: True},
}


def _settlement_ok(value, subject):
    if value is None:
        return True
    allowed = SETTLEMENT_KEYS.get(subject)
    return (allowed is not None and isinstance(value, dict) and set(value) <= set(allowed)
            and all(allowed[key](item) for key, item in value.items()))


def check_json(conn):
    """Strict JSON rules for the columns a person's input can reach through a system payload. An unexpected shape is refused,
    naming the table and id, never the value. A table or column the schema has retired is not read."""
    bad = []
    have = {table: {name for name, _ in columns} for table, columns in inventory(conn).items()}

    def scan(table, key, rules, context=()):
        """``rules`` maps a column to ``check(value, row)``; a column the schema lacks is skipped, ``context`` columns ride along."""
        present = have.get(table, set())
        wanted = [name for name in rules if name in present]
        if key not in present or not wanted:
            return
        selected = list(dict.fromkeys([key, *wanted, *(name for name in context if name in present)]))
        query = sql.SQL("SELECT {} FROM {}").format(sql.SQL(", ").join(sql.Identifier(name) for name in selected), sql.Identifier(table))
        for values in conn.execute(query):
            row = dict(zip(selected, values))
            if not all(rules[name](row[name], row) for name in wanted):
                bad.append(f"{table} {_row_ref(row[key])}")

    scan("thread_event", "id", {"data": lambda value, row: event_data_ok(value),
                                "kind": lambda value, row: isinstance(value, str) and bool(EVENT_KIND.match(value))})
    scan("catalog_attribute_decision", "id", {name: (lambda value, row: attribute_values_ok(value))
                                              for name in ("correction", "previous_correction", "derived")})
    scan("catalog_metadata_decision", "id", {"checks": lambda value, row: _decision_ok(row.get("target"), row.get("reviewed_value"), value),
                                             "reviewed_value": lambda value, row: row.get("target") != "marketplace" or value == {} or _marketplace_value_ok(value)},
         context=("target", "reviewed_value"))
    scan("catalog_edition_metadata", "edition_id", {"quote_variant": lambda value, row: value is None or bool(QUOTE_VARIANT.match(value))})
    scan("catalog_auto_settlement", "id", {name: (lambda value, row: _settlement_ok(value, row.get("subject"))) for name in ("before", "after")},
         context=("subject",))
    if bad:
        _fail([f"unexpected JSON shape in {item}" for item in dict.fromkeys(bad)])


# ------------------------------------------------------------------------------------------------------------- SQL building


def _fill(text, literals):
    return sql.SQL(text).format(**literals)


def _expression(name, col, literals):
    if col.action == "copy":
        return sql.SQL("t.{}").format(sql.Identifier(name))
    if col.action == "null":
        return sql.SQL("NULL")
    if col.action in ("const", "expr"):
        return _fill(col.sql, literals)
    raise CloneRefused(f"column {name} has action {col.action!r}, which selects nothing")


def _type(kind):
    if not TYPE_TEXT.match(kind):
        raise CloneRefused(f"type {kind!r} is not a plain type name")
    return sql.SQL(kind)


def select_sql(table, policy, literals, order=None):
    """``SELECT CAST(expr AS type) AS "col", ... FROM "table" AS t <joins> WHERE <where>``: the rows the exporter sends. Generated
    columns are never selected. ``order`` overrides the policy's column order (the exporter passes the inventory's)."""
    entry = policy[table]
    if entry.action not in ("copy", "change"):
        raise CloneRefused(f"table {table} exports no rows")
    columns = {name: col for name, col in entry.columns.items() if col.action != "generated"}
    names = list(order) if order is not None else list(columns)
    if set(names) != set(columns):
        raise CloneRefused(f"table {table} columns differ from its policy")
    parts = [sql.SQL("CAST({} AS {}) AS {}").format(_expression(name, columns[name], literals), _type(columns[name].type), sql.Identifier(name))
             for name in names]
    query = sql.SQL("SELECT {} FROM {} AS t").format(sql.SQL(", ").join(parts), sql.Identifier(table))
    if entry.joins:
        query += sql.SQL(" ") + _fill(entry.joins, literals)
    if entry.where:
        query += sql.SQL(" WHERE ") + _fill(entry.where, literals)
    return query


# --------------------------------------------------------------------------------------------------------------------- export


def _entry():
    """The Pokémon entry's tracks and cutoff (scripts/migrate.py), imported here so this module loads without a database."""
    import migrate
    return migrate.TRACKS, migrate.CUTOFF


def _ledger_hashes(conn, migrations):
    files = migration_tracks.files(migrations)
    ledger, missing = {}, 0
    for name in sorted(_ledger_names(conn)):
        if name not in files:
            missing += 1
        else:
            ledger[name] = hashlib.sha256(Path(files[name]).read_bytes()).hexdigest()
    if missing:
        _fail([f"the ledger records migrations this release does not have: {missing}"])
    return ledger


class _HashingWriter:
    def __init__(self, raw):
        self.raw, self.sha, self.size = raw, hashlib.sha256(), 0

    def write(self, data):
        self.sha.update(data)
        self.size += len(data)
        return self.raw.write(data)

    def flush(self):
        self.raw.flush()


def _tar_member(tar, name, size, source):
    info = tarfile.TarInfo(name)
    info.size, info.mode, info.mtime, info.uid, info.gid, info.uname, info.gname = size, 0o600, 0, 0, 0, "", ""
    tar.addfile(info, source)


def _utc_iso(moment):
    return moment.astimezone(timezone.utc).replace(microsecond=0).isoformat()


def export(conn, out, release_commit, migrations, policy=None):
    """Writes the artifact tar to ``out`` and returns its manifest. One ``REPEATABLE READ READ ONLY`` transaction, so the whole
    artifact is one snapshot, and no temporary table is made. The caller passes a fresh connection with autocommit off."""
    policy = POLICY if policy is None else policy
    if not HEX40.match(release_commit or ""):
        raise CloneRefused("release commit must be 40 lowercase hex characters")
    conn.execute("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY")
    conn.execute(sql.SQL("SET LOCAL statement_timeout = {}").format(sql.Literal(STATEMENT_TIMEOUT_MS)))
    conn.execute(sql.SQL("SET LOCAL idle_in_transaction_session_timeout = {}").format(sql.Literal(IDLE_TIMEOUT_MS)))
    conn.execute("SELECT pg_current_snapshot()")      # the first query: the snapshot every table is read from exists from here
    print("snapshot open", file=sys.stderr, flush=True)
    check_policy(conn, policy, exact=True)
    policy = active_policy(policy, _ledger_names(conn))
    check_json(conn)
    changed, unmapped = descriptor_plan(conn)
    literals = make_literals(changed, unmapped)
    ledger = _ledger_hashes(conn, migrations)
    snapshot_at = _utc_iso(conn.execute("SELECT transaction_timestamp()").fetchone()[0])
    tables, total, packed = {}, 0, 0
    with tempfile.TemporaryDirectory(prefix="staging-clone-") as scratch:
        for table, columns in sorted(inventory(conn).items()):
            entry = policy[table]
            record = {"columns": [list(column) for column in columns], "rows": 0, "sha256": None}
            tables[table] = record
            if entry.action not in ("copy", "change"):
                continue
            query = select_sql(table, policy, literals, order=[name for name, _ in columns])
            path = Path(scratch) / f"{table}.bin.gz"
            raw_bytes = 0
            with path.open("wb") as raw:
                writer = _HashingWriter(raw)
                with gzip.GzipFile(fileobj=writer, mode="wb", compresslevel=1, mtime=0) as packer, conn.cursor() as cur:
                    with cur.copy(sql.SQL("COPY ({}) TO STDOUT (FORMAT binary)").format(query)) as copy:
                        for block in copy:
                            raw_bytes += len(block)
                            if raw_bytes > TABLE_LIMIT or total + raw_bytes > TOTAL_LIMIT:
                                raise CloneRefused(f"table {table} passes a size limit")
                            packer.write(block)
                    record["rows"] = cur.rowcount
            total += raw_bytes
            if record["rows"] == 0:
                path.unlink()
                continue
            record["sha256"] = writer.sha.hexdigest()
            packed += writer.size
            if packed > ARTIFACT_LIMIT:
                raise CloneRefused("the artifact would pass the size limit")
            print(f"exported {table}: {record['rows']} rows", file=sys.stderr)
        manifest = {"kind": KIND, "format": ACCEPTED_FORMATS[-1], "release_commit": release_commit, "snapshot_at": snapshot_at,
                    "ledger": ledger, "tables": tables}
        body = json.dumps(manifest, sort_keys=True, separators=(",", ":")).encode()
        if len(body) > MANIFEST_LIMIT or packed + len(body) + 1024 * (len(tables) + 2) > ARTIFACT_LIMIT:
            raise CloneRefused("the artifact would pass a size limit")
        with tarfile.open(fileobj=out, mode="w|", format=tarfile.USTAR_FORMAT) as tar:
            _tar_member(tar, "manifest.json", len(body), io.BytesIO(body))
            for table, record in tables.items():
                if record["rows"]:
                    path = Path(scratch) / f"{table}.bin.gz"
                    with path.open("rb") as source:
                        _tar_member(tar, f"data/{table}.bin.gz", path.stat().st_size, source)
        out.flush()
    return manifest


# ------------------------------------------------------------------------------------------------------------------ manifest


def _no_duplicates(pairs):
    keys = [key for key, _ in pairs]
    if len(set(keys)) != len(keys):
        raise CloneRefused("the manifest repeats a key")
    return dict(pairs)


def _no_constant(name):
    raise CloneRefused("the manifest holds a non-finite number")


def _parse_time(text):
    if not isinstance(text, str):
        raise CloneRefused("snapshot_at is not text")
    try:
        moment = datetime.fromisoformat(text)
    except ValueError:
        raise CloneRefused("snapshot_at is not an ISO 8601 time") from None
    if moment.tzinfo is None:
        raise CloneRefused("snapshot_at has no time zone")
    return moment.astimezone(timezone.utc)


def _check_table_record(table, record):
    if not IDENT.match(table) or table == LEDGER_TABLE:
        raise CloneRefused("manifest names a table an artifact may not carry")
    if not _keys(record, ("columns", "rows", "sha256")):
        raise CloneRefused("a manifest table entry has unexpected keys")
    columns = record["columns"]
    if (not isinstance(columns, list) or not columns
            or any(not isinstance(pair, list) or len(pair) != 2 or not all(isinstance(part, str) for part in pair)
                   or not IDENT.match(pair[0]) or not TYPE_TEXT.match(pair[1]) for pair in columns)
            or len({pair[0] for pair in columns}) != len(columns)):
        raise CloneRefused("a manifest table entry has malformed columns")
    rows, digest = record["rows"], record["sha256"]
    if type(rows) is not int or rows < 0:
        raise CloneRefused("a manifest row count is not a non-negative integer")
    if rows > 0 and not (isinstance(digest, str) and HEX64.match(digest)):
        raise CloneRefused("a manifest table entry lists rows without a hash")
    if rows == 0 and digest is not None:
        raise CloneRefused("a manifest table entry lists a hash with no rows")


ZERO_BLOCK = bytes(512)


def _octal(field):
    text = field.rstrip(b"\0 ")
    if not text or any(byte not in b"01234567" for byte in text):
        raise CloneRefused("the artifact has a malformed tar header")
    return int(text, 8)


def check_archive(fileobj):
    """Walks the artifact's headers before ``tarfile`` reads them. Only what the exporter writes is accepted: USTAR headers with
    a good checksum and a short name, regular members, at most one per policy table plus the manifest, sizes inside the file and
    the file itself inside the size limit, zero padding after every member, then two zero blocks and nothing but zero bytes to
    the end. Extension (pax, GNU), sparse and base-256 headers are refused."""
    start = fileobj.tell()
    fileobj.seek(0, 2)
    end = fileobj.tell()
    fileobj.seek(0)
    if end > ARTIFACT_LIMIT:
        raise CloneRefused("the artifact passes the size limit")
    position = count = 0
    cap = len(POLICY) + 1
    while True:
        block = fileobj.read(512)
        position += len(block)
        if len(block) < 512:
            raise CloneRefused("the artifact is a truncated tar")
        if block == ZERO_BLOCK:
            if fileobj.read(512) != ZERO_BLOCK:
                raise CloneRefused("the artifact lacks its end-of-archive marker")
            while True:
                chunk = fileobj.read(1 << 20)
                if not chunk:
                    break
                if chunk.strip(b"\0"):
                    raise CloneRefused("the artifact has data after its end marker")
            break
        count += 1
        if count > cap:
            raise CloneRefused("the artifact holds more members than the policy has tables")
        if block[156:157] not in (b"0", b"\0") or block[257:265] != b"ustar\x0000" or any(block[345:500]):
            raise CloneRefused("the artifact has a header this tool does not write")
        if not block[:100].rstrip(b"\0") or _octal(block[148:156]) != sum(block[:148]) + 8 * 32 + sum(block[156:]):
            raise CloneRefused("the artifact has a bad tar header")
        size = _octal(block[124:136])
        step = (size + 511) // 512 * 512
        if size > ARTIFACT_LIMIT or position + step > end:
            raise CloneRefused("the artifact has a member larger than the file")
        fileobj.seek(position + size)
        if fileobj.read(step - size).strip(b"\0"):
            raise CloneRefused("the artifact has data between its members")
        position += step
    fileobj.seek(start)


def _bounded_members(tar):
    """The artifact's members, read one header at a time: manifest.json must come first, and no more than one member per policy
    table follows it. An overrun is refused before another header is read, so a flood of tiny members costs nothing."""
    cap = len(POLICY) + 1
    members = []
    try:
        for member in tar:
            if not members and (member.name != "manifest.json" or not member.isreg()):
                raise CloneRefused("the first member is not manifest.json")
            members.append(member)
            if len(members) > cap:
                raise CloneRefused("the artifact holds more members than the policy has tables")
    except tarfile.TarError:
        raise CloneRefused("the artifact is not a readable tar") from None
    if not members:
        raise CloneRefused("the first member is not manifest.json")
    return members


def read_manifest(tar, now):
    """The manifest of an open artifact, after every structural check: kind and format, keys, age, the first member, and that
    the members are exactly ``data/<table>.bin.gz`` once for each table with rows. ``tar`` is a seekable ``TarFile``."""
    if getattr(tar, "fileobj", None) is not None:
        check_archive(tar.fileobj)
    members = _bounded_members(tar)
    if members[0].size > MANIFEST_LIMIT:
        raise CloneRefused("manifest.json passes its size limit")
    try:
        raw = tar.extractfile(members[0]).read(MANIFEST_LIMIT + 1)
        manifest = json.loads(raw.decode(), object_pairs_hook=_no_duplicates, parse_constant=_no_constant)
    except (UnicodeDecodeError, ValueError):
        raise CloneRefused("manifest.json is not valid JSON") from None
    if not _keys(manifest, ("kind", "format", "release_commit", "snapshot_at", "ledger", "tables")):
        raise CloneRefused("manifest.json has unexpected keys")
    if manifest["kind"] != KIND:
        raise CloneRefused("this is not a staging clone artifact")
    if type(manifest["format"]) is not int or manifest["format"] not in ACCEPTED_FORMATS:
        raise CloneRefused("this artifact format is not accepted")
    if not isinstance(manifest["release_commit"], str) or not HEX40.match(manifest["release_commit"]):
        raise CloneRefused("release_commit is not 40 hex characters")
    taken = _parse_time(manifest["snapshot_at"])
    if now - taken > MAX_AGE:
        raise CloneRefused("the snapshot is over 36 hours old")
    if taken - now > MAX_AHEAD:
        raise CloneRefused("the snapshot is from the future")
    ledger = manifest["ledger"]
    if (not isinstance(ledger, dict) or not ledger
            or any(not LEDGER_NAME.match(name) or not isinstance(digest, str) or not HEX64.match(digest) for name, digest in ledger.items())):
        raise CloneRefused("the manifest ledger is malformed")
    tables = manifest["tables"]
    if not isinstance(tables, dict) or not tables:
        raise CloneRefused("the manifest lists no tables")
    for table, record in tables.items():
        _check_table_record(table, record)
    expected = {f"data/{table}.bin.gz" for table, record in tables.items() if record["rows"] > 0}
    names = [member.name for member in members[1:]]
    if len(set(names)) != len(names):
        raise CloneRefused("the artifact repeats a member")
    for member in members[1:]:
        if not member.isreg():
            raise CloneRefused("the artifact holds a member that is not a regular file")
        if member.name not in expected:
            raise CloneRefused("the artifact holds a member the manifest does not list")
    if set(names) != expected:
        raise CloneRefused("the artifact lacks a member the manifest lists")
    return manifest


# ------------------------------------------------------------------------------------------------------- ledger and replay


def check_ledger(ledger, migrations):
    """Names of the ledger's files in this release's plan order. Refuses a name this release lacks (production is ahead), a
    changed hash (history differs), a missing recorded core file or a missing file up to the cutoff."""
    tracks, cutoff = _entry()
    plan = migration_tracks.planned(migrations, tracks)
    hashes = {name: hashlib.sha256(Path(path).read_bytes()).hexdigest() for name, path in plan}
    problems = []
    unknown = sorted(name for name in ledger if name not in hashes)
    if unknown:
        problems.append(f"production is ahead: this release lacks recorded migrations: {len(unknown)}")
    differs = sorted(name for name in ledger if name in hashes and ledger[name] != hashes[name])
    if differs:
        problems.append("history differs for " + ", ".join(differs[:5]))
    required = migration_tracks.recorded_names(tracks) | {name for name, _ in plan if "/" not in name and name <= cutoff}
    absent = sorted(required - set(ledger))
    if absent:
        problems.append("the ledger lacks " + ", ".join(absent[:5]) + (f" and {len(absent) - 5} more" if len(absent) > 5 else ""))
    if problems:
        _fail(problems)
    return [name for name, _ in plan if name in ledger]


CLAIM_TIMEOUT = "30s"


def _claim(conn):
    """Claims the target for one load. The ledger table is created and committed on its own (an empty table every migrate may
    see), then the transaction this opens locks it ACCESS EXCLUSIVE and requires that no public table other than an empty ledger
    exists. The caller keeps that transaction open until the load commits or rolls back, so the claim and the replay and load
    that follow are one atomic step.

    Why the ledger table: ``migrate.py`` (``migration_tracks.apply``) reads ``schema_migration`` before it runs each file, so a
    migrate that starts while the claim is held waits there and, once the load commits, sees the loaded ledger and runs only what
    is newer. One that is already running holds a lock on it (ACCESS SHARE, or a row lock after an insert), so the LOCK waits for
    it and the emptiness check that follows sees what it made and refuses. A session advisory lock would bind only code that
    takes it, and ``migrate.py`` does not. The table is committed first because a ``CREATE TABLE IF NOT EXISTS`` that meets another
    session's uncommitted one fails on the catalog's unique index instead of skipping. The wait is bounded, so an idle
    transaction on the target ends in a refusal, not a hang."""
    try:
        conn.execute(f"SET LOCAL lock_timeout = '{CLAIM_TIMEOUT}'")
        conn.execute(migration_tracks.LEDGER)
        conn.commit()
        conn.execute(f"SET LOCAL lock_timeout = '{CLAIM_TIMEOUT}'")
        conn.execute(sql.SQL("LOCK TABLE {} IN ACCESS EXCLUSIVE MODE").format(sql.Identifier(LEDGER_TABLE)))
        held = conn.execute("SELECT count(*) FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relkind IN ('r', 'p')"
                            " AND relname <> %s", (LEDGER_TABLE,)).fetchone()[0]
        recorded = conn.execute(sql.SQL("SELECT count(*) FROM {}").format(sql.Identifier(LEDGER_TABLE))).fetchone()[0]
    except (psycopg.errors.LockNotAvailable, psycopg.errors.UniqueViolation):
        conn.rollback()
        raise CloneRefused("the target is busy: another session holds its migration ledger") from None
    except BaseException:
        conn.rollback()
        raise
    if held or recorded:
        conn.rollback()
        raise CloneRefused(f"the target is not empty: it already holds {held} tables and {recorded} recorded migrations")


def _replay(conn, migrations, names):
    tracks, _ = _entry()
    plan = dict(migration_tracks.planned(migrations, tracks))
    unknown = [name for name in names if name not in plan]
    if unknown:
        _fail([f"cannot replay migrations this release does not have: {len(unknown)}"])
    recorded = migration_tracks.recorded_names(tracks)
    with tempfile.TemporaryDirectory(prefix="staging-replay-") as scratch:
        for name in names:
            target = Path(scratch) / name
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(plan[name], target)
            if name in recorded:
                shutil.copyfile(migration_tracks.manifest_path(plan[name]), migration_tracks.manifest_path(target))
        migration_tracks.apply(conn, Path(scratch), tracks, announce=lambda message: None)


def replay(conn, migrations, names):
    """Claims the empty candidate (``_claim``), applies exactly ``names`` (this release's files) through ``migration_tracks.apply``
    and commits. A target that holds any public table, or a recorded migration, is refused. ``load`` does the same inside its own
    transaction instead of committing here."""
    try:
        _claim(conn)
        _replay(conn, migrations, names)
    except BaseException:
        conn.rollback()
        raise
    conn.commit()


# ---------------------------------------------------------------------------------------------------------------------- load


def _compare_inventory(conn, manifest):
    wanted = {table: [tuple(pair) for pair in record["columns"]] for table, record in manifest["tables"].items()}
    have = inventory(conn)
    problems = [f"the artifact lacks table {table}" for table in sorted(set(have) - set(wanted))]
    extra = len(set(wanted) - set(have))
    if extra:
        problems.append(f"the artifact lists tables the candidate schema lacks: {extra}")
    for table in sorted(set(have) & set(wanted)):
        if have[table] != wanted[table]:
            local = {name for name, _ in have[table]}
            listed = {name for name, _ in wanted[table]}
            missing, unknown = sorted(local - listed), len(listed - local)
            parts = []
            if missing:
                parts.append("the artifact lacks columns " + ", ".join(missing[:5]) + (f" and {len(missing) - 5} more" if len(missing) > 5 else ""))
            if unknown:
                parts.append(f"artifact columns not in the candidate schema: {unknown}")
            problems.append(f"table {table} differs from the candidate schema: " + ("; ".join(parts) if parts else "column order or type"))
    if problems:
        _fail(problems)


def _fk_order(conn, tables):
    """``tables`` in an order where every parent precedes its children, over non-deferrable foreign keys between different tables."""
    parents = defaultdict(set)
    for child, parent in conn.execute(
            "SELECT cl.relname, pl.relname FROM pg_constraint k JOIN pg_class cl ON cl.oid = k.conrelid JOIN pg_class pl ON pl.oid = k.confrelid"
            " WHERE k.contype = 'f' AND NOT k.condeferrable AND k.conrelid <> k.confrelid"
            " AND cl.relnamespace = 'public'::regnamespace AND pl.relnamespace = 'public'::regnamespace"):
        if child in tables and parent in tables:
            parents[child].add(parent)
    ordered, left = [], sorted(tables)
    while left:
        ready = [table for table in left if not parents[table] - set(ordered)]
        if not ready:
            _fail([f"foreign keys with no deferrable edge form a cycle among {', '.join(left[:8])}"])
        ordered += ready
        left = [table for table in left if table not in ready]
    return ordered


class _Inflater:
    """Reads one member as compressed bytes, hashes them, and yields the decompressed chunks, counting against the limits."""

    def __init__(self, source, table, expected, spent):
        self.source, self.table, self.expected, self.spent = source, table, expected, spent
        self.sha, self.size = hashlib.sha256(), 0

    def __iter__(self):
        inflater = zlib.decompressobj(wbits=31)
        while True:
            block = self.source.read(CHUNK)
            if not block:
                break
            self.sha.update(block)
            if inflater.eof:
                raise CloneRefused(f"member of {self.table} has data after its compressed stream")
            pending = block
            while pending:
                try:
                    data = inflater.decompress(pending, CHUNK)
                except zlib.error:
                    raise CloneRefused(f"member of {self.table} is not valid gzip") from None
                pending = inflater.unconsumed_tail
                self.size += len(data)
                if self.size > TABLE_LIMIT or self.spent[0] + self.size > TOTAL_LIMIT:
                    raise CloneRefused(f"table {self.table} passes a size limit")
                if data:
                    yield data
        if not inflater.eof:
            raise CloneRefused(f"member of {self.table} ends inside its compressed stream")
        if inflater.unused_data:
            raise CloneRefused(f"member of {self.table} has data after its compressed stream")
        if self.sha.hexdigest() != self.expected:
            raise CloneRefused(f"member of {self.table} does not match its hash")
        self.spent[0] += self.size


def _set_sequences(conn):
    owners = defaultdict(set)
    for seq, table, column in conn.execute(
            "SELECT s.oid, t.relname, a.attname FROM pg_class s JOIN pg_depend d ON d.objid = s.oid"
            " AND d.classid = 'pg_class'::regclass AND d.refclassid = 'pg_class'::regclass AND d.deptype IN ('a', 'i')"
            " JOIN pg_class t ON t.oid = d.refobjid JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum = d.refobjsubid"
            " WHERE s.relkind = 'S' AND s.relnamespace = 'public'::regnamespace"
            " UNION"
            " SELECT s.oid, t.relname, a.attname FROM pg_class s JOIN pg_depend d ON d.refobjid = s.oid AND d.refclassid = 'pg_class'::regclass"
            " AND d.classid = 'pg_attrdef'::regclass JOIN pg_attrdef ad ON ad.oid = d.objid"
            " JOIN pg_class t ON t.oid = ad.adrelid JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum = ad.adnum"
            " WHERE s.relkind = 'S' AND s.relnamespace = 'public'::regnamespace"):
        owners[seq].add((table, column))
    for seq, name in conn.execute("SELECT oid, relname FROM pg_class WHERE relkind = 'S' AND relnamespace = 'public'::regnamespace ORDER BY relname").fetchall():
        highest = None
        for table, column in sorted(owners.get(seq, ())):
            value = conn.execute(sql.SQL("SELECT max({}) FROM {}").format(sql.Identifier(column), sql.Identifier(table))).fetchone()[0]
            if value is not None and (highest is None or value > highest):
                highest = value
        # RESTART is transactional, unlike setval: an error later in the load leaves every sequence where it was
        conn.execute(sql.SQL("ALTER SEQUENCE {} RESTART WITH {}").format(sql.Identifier(name), sql.Literal(1 if highest is None else int(highest) + 1)))


def _disable_autovacuum(conn):
    """Turns autovacuum (and its TOAST table's) off on every public base table of the replayed schema, in the load's transaction,
    so no background ANALYZE reads a row (and may log it through an expression statistic) before the audit has passed it. A
    partitioned table cannot take the option, so only the leaves (relkind r) get it. The host resets it when it switches the
    candidate in. PostgreSQL's anti-wraparound autovacuum ignores the option; that residual path is accepted in the design."""
    for (name,) in conn.execute("SELECT relname FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relkind = 'r' ORDER BY relname").fetchall():
        conn.execute(sql.SQL("ALTER TABLE {} SET (autovacuum_enabled = false, toast.autovacuum_enabled = false)").format(sql.Identifier(name)))


def load(conn, tar, manifest, migrations, policy=None):
    """Loads the artifact's rows into the replayed candidate in one transaction: the schema must equal the manifest, every table is
    truncated, triggers are off while the rows go in foreign-key order, counts and hashes are checked, deferred constraints run,
    triggers come back and the sequences are set. CHECKs, unique keys and foreign keys are enforced throughout."""
    policy = POLICY if policy is None else policy
    names = check_ledger(manifest["ledger"], migrations)
    members = {member.name: member for member in _bounded_members(tar)}
    try:
        _claim(conn)                  # one transaction from here to the commit: the claim, the replay and the rows
        _replay(conn, migrations, names)
        _disable_autovacuum(conn)
        _compare_inventory(conn, manifest)
        if _ledger_names(conn) != set(manifest["ledger"]):
            raise CloneRefused("the candidate ledger differs from the artifact's")
        check_policy(conn, policy, exact=False)
        tables = sorted(manifest["tables"])
        order = _fk_order(conn, set(tables))
        conn.execute("SET CONSTRAINTS ALL DEFERRED")
        conn.execute(sql.SQL("TRUNCATE {}").format(sql.SQL(", ").join(sql.Identifier(table) for table in tables)))
        for table in tables:
            conn.execute(sql.SQL("ALTER TABLE {} DISABLE TRIGGER USER").format(sql.Identifier(table)))
        spent = [0]
        for table in order:
            record = manifest["tables"][table]
            if record["rows"] > 0:
                columns = sql.SQL(", ").join(sql.Identifier(name) for name, _ in record["columns"])
                source = tar.extractfile(members[f"data/{table}.bin.gz"])
                feed = _Inflater(source, table, record["sha256"], spent)
                with conn.cursor() as cur, cur.copy(sql.SQL("COPY {} ({}) FROM STDIN (FORMAT binary)").format(sql.Identifier(table), columns)) as copy:
                    for data in feed:
                        copy.write(data)
            count = conn.execute(sql.SQL("SELECT count(*) FROM {}").format(sql.Identifier(table))).fetchone()[0]
            if count != record["rows"]:
                raise CloneRefused(f"table {table} loaded {count} rows, not the {record['rows']} the manifest lists")
        conn.execute("SET CONSTRAINTS ALL IMMEDIATE")
        for table in tables:
            conn.execute(sql.SQL("ALTER TABLE {} ENABLE TRIGGER USER").format(sql.Identifier(table)))
        _set_sequences(conn)
        conn.commit()
    except BaseException:
        conn.rollback()
        raise


# --------------------------------------------------------------------------------------------------------------------- audit

HOLDING_LEAF = ("SELECT count(*) FROM {table} h WHERE NOT EXISTS (SELECT 1 FROM location l WHERE l.owner_id = h.{owner} AND l.id = h.location_id"
                " AND l.kind IN ('storage_leaf', 'deck') AND NOT EXISTS (SELECT 1 FROM location child WHERE child.parent_id = l.id))")
PAIR = ("SELECT count(*) FROM {table} r LEFT JOIN thread th ON th.id = r.thread_id WHERE"
        " COALESCE((SELECT array_agg(u ORDER BY u COLLATE \"C\") FROM unnest(ARRAY[th.user_low, th.user_high]) u WHERE u IS NOT NULL), ARRAY[]::text[])"
        " IS DISTINCT FROM"
        " COALESCE((SELECT array_agg(u ORDER BY u COLLATE \"C\") FROM unnest(ARRAY[r.{a}, r.{b}]) u WHERE u IS NOT NULL), ARRAY[]::text[])")
# (rule, tables and functions it needs, query): a rule is skipped when the replayed ledger lacks what it reads.
TRIGGER_RULES = (
    ("holding leaf guard", ("holding", "location"), HOLDING_LEAF.format(table="holding", owner="owner_id")),
    ("borrowed holding leaf guard", ("borrowed_holding", "location"), HOLDING_LEAF.format(table="borrowed_holding", owner="borrower_id")),
    ("promise guards", ("holding", "inventory_owner", "loan", "loan_line", "trade", "trade_line", "fn:reserved_copies(text[],uuid[])"),
     "SELECT count(*) FROM reserved_copies(ARRAY(SELECT user_id FROM inventory_owner), NULL) r"
     " WHERE r.reserved > COALESCE((SELECT sum(h.quantity) FROM holding h WHERE h.owner_id = r.owner_id AND h.edition_id = r.edition_id), 0)"),
    ("trade round in thread pair", ("trade", "thread"), PAIR.format(table="trade", a="proposer_id", b="recipient_id")),
    ("loan round in thread pair", ("loan", "thread"), PAIR.format(table="loan", a="lender_id", b="borrower_id")),
    ("verified Unspecified Variant", ("catalog_edition_metadata", "catalog_edition"),
     "SELECT count(*) FROM catalog_edition_metadata m JOIN catalog_edition e ON e.id = m.edition_id"
     " WHERE m.mapping_state = 'verified' AND e.descriptor->>'label' = 'Unspecified Variant'"),
    ("collector profile per owner", ("inventory_owner", "collector_profile"),
     "SELECT count(*) FROM inventory_owner o WHERE NOT EXISTS (SELECT 1 FROM collector_profile p WHERE p.user_id = o.user_id)"),
    ("deck list per deck", ("location", "deck_list"),
     "SELECT count(*) FROM location l WHERE l.kind = 'deck' AND NOT EXISTS (SELECT 1 FROM deck_list d WHERE d.owner_id = l.owner_id AND d.deck_id = l.id)"),
    ("Printing display", ("catalog_generation_printing", "catalog_printing_display"),
     "SELECT count(*) FROM (SELECT DISTINCT printing_id FROM catalog_generation_printing) g"
     " WHERE NOT EXISTS (SELECT 1 FROM catalog_printing_display d WHERE d.printing_id = g.printing_id)"),
    ("Printing metadata", ("catalog_printing", "catalog_printing_metadata"),
     "SELECT count(*) FROM catalog_printing p WHERE NOT EXISTS (SELECT 1 FROM catalog_printing_metadata m WHERE m.printing_id = p.id)"),
    ("Edition metadata", ("catalog_edition", "catalog_edition_metadata"),
     "SELECT count(*) FROM catalog_edition e WHERE NOT EXISTS (SELECT 1 FROM catalog_edition_metadata m WHERE m.edition_id = e.id)"),
    ("derived Printing attributes", ("catalog_printing_metadata", "fn:catalog_card_category(jsonb)", "fn:catalog_elemental_types(jsonb)"),
     "SELECT count(*) FROM catalog_printing_metadata m WHERE m.category IS DISTINCT FROM catalog_card_category(m.source_record)"
     " OR m.elemental_types IS DISTINCT FROM catalog_elemental_types(m.source_record)"),
    ("reprint group membership", ("catalog_reprint_group_membership", "catalog_reprint_group_effective"),
     "SELECT count(*) FROM ((SELECT printing_id, group_id FROM catalog_reprint_group_membership EXCEPT SELECT printing_id, group_id FROM catalog_reprint_group_effective)"
     " UNION ALL (SELECT printing_id, group_id FROM catalog_reprint_group_effective EXCEPT SELECT printing_id, group_id FROM catalog_reprint_group_membership)) d"),
    ("surviving Card Identity", ("catalog_printing", "catalog_identity"),
     "SELECT count(*) FROM catalog_printing p JOIN catalog_identity i ON i.id = p.identity_id WHERE i.merged_into IS NOT NULL"),
    ("Printing metadata revision", ("catalog_printing_metadata", "catalog_public_clock"),
     "SELECT count(*) FROM catalog_printing_metadata m WHERE m.public_revision > (SELECT revision FROM catalog_public_clock)"),
    ("Edition metadata revision", ("catalog_edition_metadata", "catalog_public_clock"),
     "SELECT count(*) FROM catalog_edition_metadata m WHERE m.public_revision > (SELECT revision FROM catalog_public_clock)"),
)


def _exists(conn, name):
    if name.startswith("fn:"):
        return conn.execute("SELECT to_regprocedure(%s) IS NOT NULL", (name[3:],)).fetchone()[0]
    return conn.execute("SELECT to_regclass(%s) IS NOT NULL", (name,)).fetchone()[0]


def audit(conn, policy, manifest):
    """Recomputes every rule on the loaded candidate under this release's policy and raises ``CloneRefused`` naming each rule and
    table that fails, with counts, never values. Rule numbers are those of the design's "Audit"."""
    failures = []
    live = _columns(conn)

    def count(query):
        return conn.execute(query).fetchone()[0]

    # 1. counts
    try:
        _compare_inventory(conn, manifest)
    except CloneRefused as refusal:
        failures.append(f"1: {refusal}")
    for table in sorted(live):
        if table == LEDGER_TABLE:
            continue
        entry = policy.get(table)
        rows = count(sql.SQL("SELECT count(*) FROM {}").format(sql.Identifier(table)))
        wanted = manifest["tables"].get(table, {}).get("rows")
        if wanted is not None and rows != wanted:
            failures.append(f"1: {table} has {rows} rows, the manifest lists {wanted}")
        if entry is not None and entry.action == "empty" and rows:
            failures.append(f"1: {table} must be empty and has {rows} rows")
        if table in NOT_EMPTY and not rows:
            failures.append(f"1: {table} must not be empty")
        if table in ONE_ROW and rows != 1:
            failures.append(f"1: {table} must hold exactly one row and holds {rows}")
    if "catalog_rule_state" in live:
        kinds = {kind for (kind,) in conn.execute("SELECT kind FROM catalog_rule_state")}
        rows = count("SELECT count(*) FROM catalog_rule_state")
        if rows != 2 or len(kinds) != 2:
            failures.append("1: catalog_rule_state must hold its two kinds")
    # 3 first, because rule 2 needs the replaced Editions
    changed, unmapped = descriptor_plan(conn) if "catalog_edition" in live else ({}, set())
    if changed:
        failures.append(f"3: {len(changed)} Edition descriptors still need replacing")
    try:
        check_json(conn)
    except CloneRefused as refusal:
        failures.append(f"3: {refusal}")
    # 2. transforms
    literals = make_literals({}, unmapped)
    for table, entry in sorted(policy.items()):
        if table not in live or entry.action not in ("copy", "change"):
            continue
        present = {name for name, _, _ in live[table]}
        try:
            if entry.where:
                bad = count(sql.SQL("SELECT count(*) FROM {} AS t {} WHERE NOT COALESCE(({}), false)").format(
                    sql.Identifier(table), _fill(entry.joins, literals) if entry.joins else sql.SQL(""), _fill(entry.where, literals)))
                if bad:
                    failures.append(f"2: {bad} rows of {table} fail its row filter")
            for name, col in entry.columns.items():
                if col.action not in ("null", "const", "expr") or name not in present:
                    continue
                bad = count(sql.SQL("SELECT count(*) FROM {} AS t {} WHERE t.{} IS DISTINCT FROM CAST(({}) AS {})").format(
                    sql.Identifier(table), _fill(entry.joins, literals) if entry.joins else sql.SQL(""), sql.Identifier(name),
                    _expression(name, col, literals), _type(col.type)))
                if bad:
                    failures.append(f"2: {bad} rows of {table} differ in column {name}")
        except (psycopg.errors.UndefinedColumn, psycopg.errors.UndefinedTable, psycopg.errors.UndefinedFunction):
            raise CloneRefused(f"2: a transform of {table} reads an object the artifact's schema lacks") from None
    # 4. triggers
    found = conn.execute(
        "SELECT c.relname, t.tgname, t.tgenabled, t.tgdeferrable FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid"
        " WHERE NOT t.tgisinternal AND c.relnamespace = 'public'::regnamespace").fetchall()
    for table, name, enabled, deferrable in found:
        if enabled != "O":
            failures.append(f"4: trigger {name} on {table} is not enabled")
        if (table, name) not in TRIGGERS:
            failures.append(f"4: trigger {name} on {table} has no decision")
    deferrable_now = {(table, name) for table, name, _, deferrable in found if deferrable}
    deferred_marked = {key for key, kind in TRIGGERS.items() if kind == "deferred" and (key[0], key[1]) in {(t, n) for t, n, _, _ in found}}
    for table, name in sorted(deferrable_now ^ deferred_marked):
        failures.append(f"4: trigger {name} on {table} disagrees with TRIGGERS about being deferred")
    # 5. what the skipped triggers would have written or refused
    for rule, needs, query in TRIGGER_RULES:
        if not all(_exists(conn, name) for name in needs):
            continue
        bad = count(query)
        if bad:
            failures.append(f"5: {rule}: {bad} rows")
    if failures:
        _fail(failures, limit=40)


# --------------------------------------------------------------------------------------------------------------------- fixup


def fixup(conn, owner_email):
    """Sets the bound owner's email to dev's own, verified. Requires exactly one binding whose user exists; changes one row."""
    email = (owner_email or "").strip().lower()
    if not EMAIL_SHAPE.match(email):
        raise CloneRefused("OWNER_EMAIL is missing or not an address")
    bound = conn.execute("SELECT user_id FROM owner_binding").fetchall()
    if len(bound) != 1:
        raise CloneRefused(f"expected one owner binding, found {len(bound)}")
    cur = conn.execute('UPDATE "user" SET email = %s, "emailVerified" = true WHERE id = %s', (email, bound[0][0]))
    if cur.rowcount != 1:
        conn.rollback()
        raise CloneRefused("the bound owner has no user row")
    conn.commit()


# -------------------------------------------------------------------------------------------------------------------- grants


def grants(policy, role, ledger=None, existing=None, schemas=("public",), database=None):
    """SQL for the export role: everything revoked in every given schema (tables, sequences, functions, the schema itself, default
    privileges) and on the database, then USAGE on public and SELECT on each table the exporter reads and the ledger's name column.
    Given the database's ``ledger`` and ``existing`` tables, only active entries of tables that exist are named."""
    if ledger is not None:
        policy = active_policy(policy, ledger)
    if not ROLE_NAME.match(role):
        raise CloneRefused("role name is not a plain identifier")
    who = quote_ident(role)
    statements = []
    if database is not None:
        statements.append(f"REVOKE ALL ON DATABASE {quote_ident(database)} FROM {who}")
    for schema in schemas:
        name = quote_ident(schema)
        for kind in ("TABLES", "SEQUENCES", "FUNCTIONS"):
            statements.append(f"REVOKE ALL ON ALL {kind} IN SCHEMA {name} FROM {who}")
            statements.append(f"ALTER DEFAULT PRIVILEGES IN SCHEMA {name} REVOKE ALL ON {kind} FROM {who}")
        statements.append(f"REVOKE ALL ON SCHEMA {name} FROM {who}")
    statements.append(f"GRANT USAGE ON SCHEMA public TO {who}")
    statements += [f"GRANT SELECT ON TABLE {quote_ident(table)} TO {who}" for table, entry in sorted(policy.items())
                   if entry.action in ("copy", "change") and (existing is None or table in existing)]
    statements.append(f"GRANT SELECT (name) ON TABLE {quote_ident(LEDGER_TABLE)} TO {who}")
    return statements


SYSTEM_SCHEMAS = "nspname NOT IN ('pg_catalog', 'information_schema') AND nspname NOT LIKE 'pg\\_toast%' AND nspname NOT LIKE 'pg\\_temp\\_%'"

# The role may hold exactly what the policy gives it, and nothing else. "Nothing else" is judged by one rule, not one branch per
# kind of object: every ACL entry in the server that names the role or PUBLIC is read from every catalog that stores ACLs
# (ACL_CATALOGS; a test proves the list is the server's own), with the built-in default standing in for a NULL ACL, and each entry
# must be in the allowlist (``_acl_allowed``). The role's own footprint (pg_shdepend, which sees every database) is checked
# against the same list of allowed objects, and every other database the role can connect to is audited for PUBLIC entries.

FIRST_USER_OID = 16384  # objects below it were made by initdb (information_schema included)
# (catalog, ACL column, owner column, acldefault code, shared across databases). The owner column and the code are None where the
# server has no default: a NULL ACL there means no entry at all.
ACL_CATALOGS = (
    ("pg_class", "relacl", "relowner", "r", False),  # the code is "s" for a sequence
    ("pg_attribute", "attacl", None, None, False),
    ("pg_proc", "proacl", "proowner", "f", False),
    ("pg_namespace", "nspacl", "nspowner", "n", False),
    ("pg_database", "datacl", "datdba", "d", True),
    ("pg_tablespace", "spcacl", "spcowner", "t", True),
    ("pg_type", "typacl", "typowner", "T", False),
    ("pg_language", "lanacl", "lanowner", "l", False),
    ("pg_largeobject_metadata", "lomacl", "lomowner", "L", False),
    ("pg_foreign_data_wrapper", "fdwacl", "fdwowner", "F", False),
    ("pg_foreign_server", "srvacl", "srvowner", "S", False),
    ("pg_default_acl", "defaclacl", None, None, False),
    ("pg_parameter_acl", "paracl", None, None, True),
)
# Not scanned for live privileges: the initdb baseline that built-in objects are compared with.
ACL_BASELINE = ("pg_init_privs", "initprivs")

# Per catalog: FROM clause, object oid, sub-object id, schema, object name, column name, a flag for the allowlist, the ACL
# expression (a NULL ACL replaced by its default) and an extra WHERE. Built-in objects are compared with their baseline.
_RELKINDS = "('r','p','v','m','f','S')"
ACL_SHAPES = {
    "pg_class": ("pg_class o JOIN pg_namespace n ON n.oid = o.relnamespace", "o.oid", "0", "n.nspname", "o.relname", "''", "o.relkind::text",
                 "coalesce(o.relacl, acldefault(CASE WHEN o.relkind = 'S' THEN 's'::\"char\" ELSE 'r'::\"char\" END, o.relowner))", f"o.relkind IN {_RELKINDS}", True),
    "pg_attribute": ("pg_attribute o JOIN pg_class c ON c.oid = o.attrelid JOIN pg_namespace n ON n.oid = c.relnamespace", "o.attrelid",
                     "o.attnum::int", "n.nspname", "c.relname", "o.attname::text", "''", "o.attacl",
                     "o.attacl IS NOT NULL AND NOT o.attisdropped", True),  # system columns (attnum < 0) included: no grant on one is ever allowed
    "pg_proc": ("pg_proc o JOIN pg_namespace n ON n.oid = o.pronamespace", "o.oid", "0", "n.nspname", "o.proname", "''", "o.prosecdef::text",
                "coalesce(o.proacl, acldefault('f', o.proowner))", "true", True),
    "pg_namespace": ("pg_namespace o", "o.oid", "0", "''", "o.nspname", "''", "''", "coalesce(o.nspacl, acldefault('n', o.nspowner))", "true", False),
    "pg_database": ("pg_database o", "o.oid", "0", "''", "o.datname", "''", "''", "coalesce(o.datacl, acldefault('d', o.datdba))", "true", False),
    "pg_tablespace": ("pg_tablespace o", "o.oid", "0", "''", "o.spcname", "''", "''", "coalesce(o.spcacl, acldefault('t', o.spcowner))", "true", False),
    "pg_type": ("pg_type o JOIN pg_namespace n ON n.oid = o.typnamespace", "o.oid", "0", "n.nspname", "o.typname", "''", "''",
                "coalesce(o.typacl, acldefault('T', o.typowner))", "true", True),
    "pg_language": ("pg_language o", "o.oid", "0", "''", "o.lanname", "''", "o.lanpltrusted::text",
                    "coalesce(o.lanacl, acldefault('l', o.lanowner))", "true", True),
    "pg_largeobject_metadata": ("pg_largeobject_metadata o", "o.oid", "0", "''", "o.oid::text", "''", "''",
                                "coalesce(o.lomacl, acldefault('L', o.lomowner))", "true", False),
    "pg_foreign_data_wrapper": ("pg_foreign_data_wrapper o", "o.oid", "0", "''", "o.fdwname", "''", "''",
                                "coalesce(o.fdwacl, acldefault('F', o.fdwowner))", "true", False),
    "pg_foreign_server": ("pg_foreign_server o", "o.oid", "0", "''", "o.srvname", "''", "''",
                          "coalesce(o.srvacl, acldefault('S', o.srvowner))", "true", False),
    "pg_default_acl": ("pg_default_acl o LEFT JOIN pg_namespace n ON n.oid = o.defaclnamespace", "o.oid", "0", "coalesce(n.nspname, '')",
                       "o.defaclobjtype::text", "''", "o.defaclobjtype::text", "o.defaclacl", "o.defaclacl IS NOT NULL", False),
    "pg_parameter_acl": ("pg_parameter_acl o", "o.oid", "0", "''", "o.parname", "''", "''", "o.paracl", "o.paracl IS NOT NULL", False),
}
ACL_KINDS = {"pg_class": "relation", "pg_attribute": "column", "pg_proc": "routine", "pg_namespace": "schema", "pg_database": "database",
             "pg_tablespace": "tablespace", "pg_type": "type", "pg_language": "language", "pg_largeobject_metadata": "large object",
             "pg_foreign_data_wrapper": "foreign-data wrapper", "pg_foreign_server": "foreign server", "pg_default_acl": "default privileges",
             "pg_parameter_acl": "parameter"}


def _acl_sql(catalog):
    """One statement for one ACL catalog: every entry that names the role (%(role)s, an oid) or PUBLIC, one row each. A built-in object
    (oid below FIRST_USER_OID) is returned only when the entry is not in its initdb baseline: the PUBLIC entries of its pg_init_privs
    row, or its built-in default when it has none."""
    from_clause, oid, subid, nsp, name, col, flag, acl, where, baseline = ACL_SHAPES[catalog]
    entry = next(e for e in ACL_CATALOGS if e[0] == catalog)
    if catalog == "pg_class":
        default = "acldefault(CASE WHEN o.relkind = 'S' THEN 's'::\"char\" ELSE 'r'::\"char\" END, o.relowner)"
    elif entry[2]:
        default = f"acldefault('{entry[3]}', o.{entry[2]})"
    else:
        default = None  # no built-in default: without a pg_init_privs row the baseline is empty
    init_class = "pg_class" if catalog == "pg_attribute" else catalog  # pg_init_privs records a column against its relation
    init = f"i.classoid = '{init_class}'::regclass AND i.objoid = {oid} AND i.objsubid = {subid} AND i.privtype = 'i'"
    match = "b.grantee = 0 AND b.privilege_type = a.privilege_type AND NOT b.is_grantable"
    in_baseline = f"EXISTS (SELECT 1 FROM pg_init_privs i, aclexplode(i.initprivs) b WHERE {init} AND {match})"
    if default:
        in_baseline += f" OR (NOT EXISTS (SELECT 1 FROM pg_init_privs i WHERE {init}) AND EXISTS (SELECT 1 FROM aclexplode({default}) b WHERE {match}))"
    if catalog == "pg_class":
        # initdb grants SELECT on the information_schema views to PUBLIC from information_schema.sql, and pg_init_privs does not
        # record those grants. This one named rule is their baseline: a view or base table of that schema, owned by the bootstrap superuser, with
        # PUBLIC SELECT and nothing else.
        in_baseline += (" OR (o.relkind IN ('v', 'r') AND n.nspname = 'information_schema' AND o.relowner = 10 AND a.privilege_type = 'SELECT')")
    baseline_ok = f"(a.grantee = 0 AND NOT a.is_grantable AND ({in_baseline}))" if baseline else "false"
    limit = f"AND ({oid} >= {FIRST_USER_OID} OR NOT {baseline_ok})" if baseline else ""
    return (f"SELECT {nsp}, {name}, {col}, {oid}::bigint, {subid}, a.privilege_type, a.grantee = 0, a.is_grantable, {flag} "
            f"FROM {from_clause}, LATERAL aclexplode({acl}) a WHERE {where} AND a.grantee IN (%(role)s, 0) {limit}")


def _acl_allowed(catalog, nsp, name, col, privilege, flag, oid, readable, ledger_ok, public_grantee):
    """The allowlist: True when this entry (for the role or PUBLIC) may exist. Built-in objects reach this function only when they
    differ from their baseline, so for those catalogs a built-in object never passes."""
    if catalog in ("pg_class", "pg_attribute", "pg_proc", "pg_type", "pg_language") and oid < FIRST_USER_OID:
        return False
    if catalog == "pg_class":
        return flag != "S" and nsp == "public" and name in readable and privilege == "SELECT"
    if catalog == "pg_attribute":
        return ledger_ok and nsp == "public" and name == LEDGER_TABLE and col == "name" and privilege == "SELECT"
    if catalog == "pg_proc":
        return privilege == "EXECUTE" and flag != "true"
    if catalog == "pg_namespace":
        return name in ("pg_catalog", "information_schema", "public") and privilege == "USAGE"
    if catalog == "pg_database":
        return privilege in ("CONNECT", "TEMPORARY")
    if catalog == "pg_type":
        return privilege == "USAGE"
    if catalog == "pg_language":
        return privilege == "USAGE" and flag == "true"
    if catalog == "pg_default_acl":
        return public_grantee and ((flag == "f" and privilege == "EXECUTE") or (flag == "T" and privilege == "USAGE"))
    return False


def _acl_problems(conn, role_oid, readable, ledger_ok, shared):
    """Allowlist problems for the entries of every ACL catalog in the connected database (and, when ``shared``, the shared ones)."""
    problems, definers = set(), set()
    for catalog, _acl, _owner, _code, is_shared in ACL_CATALOGS:
        if is_shared and not shared:
            continue
        for nsp, name, col, oid, subid, privilege, public_grantee, grantable, flag in conn.execute(_acl_sql(catalog), {"role": role_oid}):
            label = ".".join(part for part in (nsp, name, col) if part)
            if catalog == "pg_proc" and flag == "true" and not grantable:
                definers.add(label)
                continue
            if grantable or not _acl_allowed(catalog, nsp, name, col, privilege, flag, oid, readable, ledger_ok, public_grantee):
                problems.add(f"{privilege}{' WITH GRANT OPTION' if grantable else ''} on {ACL_KINDS[catalog]} {label}")
    if definers:
        problems.add(f"{len(definers)} SECURITY DEFINER routine(s) the role can execute: " + ", ".join(sorted(definers)[:10]))
    return problems


def privilege_problems(conn, policy, role, ledger=None, existing=None):
    """What the role holds beyond reading the policy's tables, as identifiers only. Three parts: (A) the role's own footprint in the
    server (pg_shdepend, every database), (B) every ACL entry for the role or PUBLIC in this database and the shared catalogs, and
    (B') PUBLIC entries in every other database the role can connect to. The role holds no membership, ownership or attribute (the
    caller's precondition), so these are its whole effective privileges."""
    if ledger is not None:
        policy = active_policy(policy, ledger)
    readable = {table for table, entry in policy.items() if entry.action in ("copy", "change") and (existing is None or table in existing)}
    readable.discard(LEDGER_TABLE)
    row = conn.execute("SELECT oid FROM pg_roles WHERE rolname = %s", (role,)).fetchone()
    if row is None:
        return ["the export role does not exist"]
    role_oid = row[0]
    problems = set()
    database, database_oid = conn.execute("SELECT current_database(), (SELECT oid FROM pg_database WHERE datname = current_database())").fetchone()
    # (A) The footprint: a grant, an ownership or a policy naming the role, in any database. A grant leaves a row here whether it was
    # made on a table, a column or anything else; only the policy's own objects are allowed.
    allowed = set()
    for (oid,) in conn.execute("SELECT c.oid FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relname = ANY(%s)",
                               (sorted(readable),)):
        allowed.add(("pg_class", oid, 0))
    for (oid, attnum) in conn.execute("SELECT c.oid, a.attnum FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace "
                                      "JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = 'name' "
                                      "WHERE n.nspname = 'public' AND c.relname = %s", (LEDGER_TABLE,)):
        allowed.add(("pg_class", oid, attnum))
    for (oid,) in conn.execute("SELECT oid FROM pg_namespace WHERE nspname = 'public'"):
        allowed.add(("pg_namespace", oid, 0))
    for dbid, classid, objid, objsubid, deptype, datname, described in conn.execute(
            """SELECT d.dbid, d.classid::regclass::text, d.objid, d.objsubid, d.deptype, (SELECT datname FROM pg_database WHERE oid = d.dbid),
                      CASE WHEN d.dbid IN (0, %(db)s) THEN pg_describe_object(d.classid, d.objid, d.objsubid) END
               FROM pg_shdepend d WHERE d.refclassid = 'pg_authid'::regclass AND d.refobjid = %(role)s""", {"role": role_oid, "db": database_oid}):
        if deptype == "a" and dbid == database_oid and (classid, objid, objsubid) in allowed:
            continue
        if dbid not in (0, database_oid):
            problems.add(f"{'policy referencing the role' if deptype == 'r' else deptype + ' footprint'} in database {datname}")
        elif deptype == "r":
            problems.add(f"policy referencing the role on {described}")
        else:
            problems.add(f"{'ownership of' if deptype == 'o' else 'privilege on'} {described}")
    # (B) and (C).
    problems |= _acl_problems(conn, role_oid, readable, True, True)
    for table in sorted(readable):
        if not conn.execute("SELECT has_table_privilege(%s, %s, 'SELECT')", (role, f"public.{quote_ident(table)}")).fetchone()[0]:
            problems.add(f"no SELECT on public.{table}")
    if conn.execute("SELECT to_regclass('public.schema_migration') IS NOT NULL").fetchone()[0] and not conn.execute(
            "SELECT has_column_privilege(%s, 'public.schema_migration', 'name', 'SELECT')", (role,)).fetchone()[0]:
        problems.add("no SELECT on public.schema_migration.name")
    # (D) Large objects bypass their ACLs when this is on. The server-level value must be off, and no per-role or per-database
    # override may set it (pg_db_role_setting is a shared catalog, so this sees every database's rows). The export role cannot
    # override it itself at connection start: it is a superuser-only setting, and the role is not a superuser.
    if conn.execute("SELECT current_setting('lo_compat_privileges')").fetchone()[0] != "off":
        problems.add("lo_compat_privileges is on")
    if conn.execute("SELECT EXISTS (SELECT 1 FROM pg_db_role_setting s, unnest(s.setconfig) AS c WHERE c LIKE 'lo\\_compat\\_privileges=%')").fetchone()[0]:
        problems.add("lo_compat_privileges is set by a role or database setting")
    # (B') PUBLIC entries in every other database the role can connect to leave no footprint on the role.
    for other_oid, other in other_databases(conn, role, database_oid):
        try:
            with psycopg.connect(conninfo_for(conn, other)) as there:
                problems |= {f"{problem} (database {other})" for problem in _acl_problems(there, role_oid, set(), False, False)}
        except psycopg.Error:
            if still_connectable(conn, role, other_oid, other):
                problems.add(f"cannot audit database {other}")
    return sorted(problems)


_CONNECTABLE = "datallowconn AND datconnlimit <> -2 AND has_database_privilege(%(role)s, oid, 'CONNECT')"


def other_databases(conn, role, database_oid):
    """(oid, name) of every database other than this one the role can connect to. A database DROP DATABASE has marked invalid
    (datconnlimit -2) takes no connection from anyone, so it holds nothing the role could reach."""
    return conn.execute(f"SELECT oid, datname FROM pg_database WHERE oid <> %(db)s AND {_CONNECTABLE} ORDER BY datname",
                        {"db": database_oid, "role": role}).fetchall()


def still_connectable(conn, role, oid, name):
    """Whether a database the audit could not read still takes the role's connections: the one listed (by oid) or one made since
    under its name. False only when it was dropped, is being dropped, or stopped taking the role's connections since the listing,
    so a database that went away mid-audit is not a refusal. Needs a fresh snapshot per statement (READ COMMITTED)."""
    return conn.execute(f"SELECT EXISTS (SELECT 1 FROM pg_database WHERE (oid = %(oid)s OR datname = %(name)s) AND {_CONNECTABLE})",
                        {"oid": oid, "name": name, "role": role}).fetchone()[0]


def conninfo_for(conn, database):
    """The connection's own parameters with another database name."""
    return psycopg.conninfo.make_conninfo(conn.info.dsn, dbname=database, password=conn.info.password)


def apply_grants(conn, role):
    """Resets the role's privileges in every schema, grants the policy's, and refuses (rolling back) when the role still has any
    effective privilege beyond them. Commits only a clean result; returns the number of statements."""
    schemas = [name for (name,) in conn.execute(f"SELECT nspname FROM pg_namespace WHERE {SYSTEM_SCHEMAS} ORDER BY 1")]
    database = conn.execute("SELECT current_database()").fetchone()[0]
    ledger, existing = _ledger_names(conn), set(inventory(conn))
    statements = grants(POLICY, role, ledger, existing, schemas, database)
    for statement in statements:
        conn.execute(statement)
    problems = privilege_problems(conn, POLICY, role, ledger, existing)
    if problems:
        conn.rollback()
        raise CloneRefused("the export role has privileges the policy does not give it: " + "; ".join(sorted(problems)[:20]))
    conn.commit()
    return len(statements)


# --------------------------------------------------------------------------------------------------------------- preflight


def preflight(conn):
    """Refuses unless this session is the import role with the log settings the host gave it: a role that is not a superuser, has
    no other privilege or membership and cannot change those settings, on PostgreSQL 16, each setting at its value and set by the
    role (``source = user``), so a database-level or session-level value is not mistaken for it. Every refusal names a parameter
    or an attribute, never a value."""
    problems = []
    user, version = conn.execute("SELECT current_user, current_setting('server_version_num')::int / 10000").fetchone()
    if user != IMPORT_ROLE:
        problems.append("the session is not the import role")
    if version != 16:
        problems.append("the server is not PostgreSQL 16")
    settings = {name: (value, source) for name, value, source in conn.execute(
        "SELECT name, setting, source FROM pg_settings WHERE name = ANY(%s)", ([name for name, _ in IMPORT_DEFAULTS],))}
    for name, wanted in IMPORT_DEFAULTS:
        value, source = settings.get(name, (None, None))
        if value != wanted:
            problems.append(f"parameter {name} is not at its required value")
        elif source != "user":
            problems.append(f"parameter {name} is not set by the import role")
    flags = conn.execute("SELECT rolsuper, rolcreatedb, rolcreaterole, rolreplication, rolbypassrls FROM pg_roles WHERE rolname = current_user").fetchone()
    for flag, held in zip(("rolsuper", "rolcreatedb", "rolcreaterole", "rolreplication", "rolbypassrls"), flags or (True,) * 5):
        if held:
            problems.append(f"the import role has attribute {flag}")
    members = conn.execute("SELECT count(*) FROM pg_auth_members WHERE member = (SELECT oid FROM pg_roles WHERE rolname = current_user)").fetchone()[0]
    if members:
        problems.append("the import role is a member of another role")
    for name, _ in IMPORT_DEFAULTS:
        if conn.execute("SELECT has_parameter_privilege(current_user, %s, 'SET')", (name,)).fetchone()[0]:
            problems.append(f"the import role may set parameter {name}")
    conn.rollback()
    if problems:
        _fail(problems)


# ---------------------------------------------------------------------------------------------------------------- ready


def _app():
    """The application modules ``ready`` and ``smoke-price`` reuse. Imported here and nowhere else: this script otherwise never
    imports ``app``, so ``load`` and ``audit`` cannot be changed by it."""
    api = str(Path(__file__).resolve().parents[1] / "api")
    if api not in sys.path:
        sys.path.insert(0, api)
    from app.games.pokemon.catalog import public_catalog
    from app.games.pokemon.prices import catalog_targets, prices
    from app.core.publications.public_projection import public_record_store
    return public_catalog, catalog_targets, prices, public_record_store


def _app_connection(conn):
    """A connection like ``conn`` whose rows are dicts, which is what the application functions read."""
    from psycopg.rows import dict_row
    return psycopg.connect(conninfo_for(conn, conn.info.dbname), row_factory=dict_row)


def _rule_problems(conn, catalog_targets):
    """Each rule kind's state must point at the release's newest registered version, with the release's own code digest, and a
    rollout of that activation must be finished. Both use what ``rule_rollout.apply_newest_rules`` uses to decide."""
    problems, active = [], []
    for kind in (catalog_targets.LIVE, catalog_targets.MATCHING):
        newest = max(catalog_targets.REGISTRIES[kind])
        row = conn.execute("SELECT s.activation_id, a.version, a.code_digest FROM catalog_rule_state s"
                           " JOIN catalog_rule_activation a ON a.id = s.activation_id WHERE s.kind = %s", (kind,)).fetchone()
        if row is None or row[1] != newest:
            problems.append(f"the {kind} rule is not at this release's newest version")
        elif row[2] != catalog_targets.code_digest(kind, newest):
            problems.append(f"the {kind} rule's code digest differs from this release's")
        if row is not None:
            active.append(row[0])
    unfinished = conn.execute("SELECT count(*) FROM catalog_rule_rollout WHERE activation_id = ANY(%s) AND phase <> 'done'", (active,)).fetchone()[0]
    if unfinished:
        problems.append(f"rule rollouts not finished: {unfinished}")
    return problems


def _image_differences(conn, public_catalog, public_record_store):
    """How many published Printings carry an image other than the one the catalog rebuild makes for them now. A Printing with no
    published record counts."""
    store, last, different = public_record_store(), None, 0
    while True:
        ids = [row["printing_id"] for row in conn.execute(
            "SELECT printing_id FROM catalog_printing_metadata WHERE (%s::uuid IS NULL OR printing_id > %s::uuid) ORDER BY printing_id LIMIT 500", (last, last))]
        conn.commit()
        if not ids:
            return different
        last = ids[-1]
        built = public_catalog.build_values(conn, [("printing", printing) for printing in ids])
        conn.commit()
        wanted = {}
        for target in built.values():
            for key, value in target.values.items():
                if isinstance(value, dict) and "image_url" in value:
                    wanted[key] = value["image_url"]
        records = store.read_all(list(wanted), deadline=time.monotonic() + public_catalog.CHUNK_SECONDS).records
        for key, image in wanted.items():
            stored = records[key].value
            if not isinstance(stored, dict) or stored.get("image_url") != image:
                different += 1


def _price_problem(conn, prices):
    """None when the lowest Edition id that has a verified binding and a stored price reads back as available through the public price
    reader, else a fixed sentence."""
    row = conn.execute(
        "SELECT e.id FROM catalog_edition e JOIN catalog_edition_metadata m ON m.edition_id = e.id AND m.mapping_state = 'verified'"
        " JOIN edition_price_binding b ON b.edition_id = e.id AND b.product_id = m.product_id AND b.mapping_revision = m.mapping_revision"
        " AND b.reason IS NULL AND b.sub_type_name IS NOT NULL"
        " JOIN tcgplayer_price p ON p.product_id = b.product_id AND p.sub_type_name = b.sub_type_name WHERE p.market_price > 0"
        " ORDER BY e.id LIMIT 1").fetchone()
    conn.rollback()
    if row is None:
        return "no Edition has a stored price"
    views = prices.stored_edition_quotes([row[0]], wait_seconds=10.0)
    if views is None or views[row[0]].status != "quote":
        return "the stored price of the first priced Edition does not read back as available"
    return None


def ready(conn):
    """Refuses unless the rebuilt clone is ready to serve: the rule state, the rollouts, the published images and one price (see
    ``_rule_problems``, ``_image_differences``, ``_price_problem``). Run after ``preflight``; imports ``app`` only here."""
    public_catalog, catalog_targets, prices, public_record_store = _app()
    problems = _rule_problems(conn, catalog_targets)
    conn.rollback()
    with _app_connection(conn) as wide:
        differences = _image_differences(wide, public_catalog, public_record_store)
    if differences:
        problems.append(f"published Printing images that differ from the rebuilt catalog: {differences}")
    price = _price_problem(conn, prices)
    if price:
        problems.append(price)
    if problems:
        _fail(problems)


def smoke_price(conn):
    """The price condition of ``ready`` alone, as the application role."""
    _, _, prices, _ = _app()
    problem = _price_problem(conn, prices)
    if problem:
        raise CloneRefused(problem)


# ----------------------------------------------------------------------------------------------------------------------- CLI


def describe(error):
    """A database error as its SQLSTATE, table and constraint names. ``str(error)`` is never used: its DETAIL quotes row values."""
    parts = [f"database error {error.sqlstate or 'unknown'}"]
    diag = error.diag
    if diag.table_name:
        parts.append(f"table {diag.table_name}")
    if diag.constraint_name:
        parts.append(f"constraint {diag.constraint_name}")
    return ", ".join(parts)


def _migrations():
    return Path(__file__).resolve().parents[1] / "migrations"


def _database_url():
    url = os.environ.get("DATABASE_URL")
    if not url:
        raise CloneRefused("DATABASE_URL is not set")
    return url


class _OwnedTar(tarfile.TarFile):
    """A ``TarFile`` that closes the file it was opened over."""

    def close(self):
        try:
            super().close()
        finally:
            self.fileobj.close()


def _open_artifact(path):
    """The artifact as a ``TarFile`` over one open file: the walk of its headers and every later read use the same descriptor, so
    the file cannot change between the check and the load."""
    path = Path(path)
    if not path.is_file():
        raise CloneRefused("the artifact is missing or passes the size limit")
    raw = open(path, "rb")
    try:
        if os.fstat(raw.fileno()).st_size > ARTIFACT_LIMIT:
            raise CloneRefused("the artifact is missing or passes the size limit")
        check_archive(raw)
        return _OwnedTar.open(fileobj=raw, mode="r:")
    except tarfile.TarError:
        raw.close()
        raise CloneRefused("the artifact is not a plain tar") from None
    except BaseException:
        raw.close()
        raise


def _connect_checked(import_session):
    """A new connection; for an import session (``STAGING_CLONE_PREFLIGHT=import``) one that has passed ``preflight`` on a connection
    of its own first, so the working connection is opened only for a role whose log settings are proven."""
    if import_session:
        with psycopg.connect(_database_url()) as checking:
            preflight(checking)
    return psycopg.connect(_database_url())


USAGE = ("usage: staging_clone.py export | load FILE | audit FILE | fixup | check | grants [ROLE] | preflight | snapshot-time FILE"
         " | ready | smoke-price")


def run(argv):
    command, args = (argv[0] if argv else ""), argv[1:]
    now = datetime.now(timezone.utc)
    mode = os.environ.get(PREFLIGHT_VARIABLE)
    if mode is not None and mode != "import":
        raise CloneRefused(f"{PREFLIGHT_VARIABLE} must be import or unset")
    import_session = mode == "import"
    if command == "export" and not args:
        with psycopg.connect(_database_url()) as conn:
            export(conn, sys.stdout.buffer, os.environ.get("RELEASE_COMMIT", ""), _migrations())
            conn.rollback()
    elif command == "load" and len(args) == 1:
        with _open_artifact(args[0]) as tar:
            manifest = read_manifest(tar, now)
            with _connect_checked(import_session) as conn:
                load(conn, tar, manifest, _migrations())
        print(f"loaded {sum(record['rows'] for record in manifest['tables'].values())} rows", file=sys.stderr)
    elif command == "audit" and len(args) == 1:
        with _open_artifact(args[0]) as tar:
            manifest = read_manifest(tar, now)
        with _connect_checked(import_session) as conn:
            audit(conn, POLICY, manifest)
            conn.rollback()
        print("audit passed", file=sys.stderr)
    elif command == "fixup" and not args:
        with _connect_checked(import_session) as conn:
            fixup(conn, os.environ.get("OWNER_EMAIL"))
        print("fixup done", file=sys.stderr)
    elif command == "check" and not args:
        with _connect_checked(import_session) as conn:
            check_policy(conn, POLICY, exact=True)
            conn.rollback()
        print("policy matches the schema", file=sys.stderr)
    elif command == "grants" and len(args) <= 1:
        with psycopg.connect(_database_url()) as conn:
            count = apply_grants(conn, args[0] if args else EXPORT_ROLE)
        print(f"applied {count} statements and checked the effective privileges", file=sys.stderr)
    elif command == "preflight" and not args:
        with psycopg.connect(_database_url()) as conn:
            preflight(conn)
        print("preflight passed", file=sys.stderr)
    elif command == "snapshot-time" and len(args) == 1:
        with _open_artifact(args[0]) as tar:
            manifest = read_manifest(tar, now)
        print(_parse_time(manifest["snapshot_at"]).strftime("%Y-%m-%dT%H:%M:%SZ"))
    elif command == "ready" and not args:
        with _connect_checked(import_session) as conn:
            ready(conn)
        print("ready", file=sys.stderr)
    elif command == "smoke-price" and not args:
        with psycopg.connect(_database_url()) as conn:
            smoke_price(conn)
        print("price reads back", file=sys.stderr)
    else:
        print(USAGE, file=sys.stderr)
        return 2
    return 0


def main(argv=None):
    try:
        return run(list(sys.argv[1:] if argv is None else argv))
    except CloneRefused as refusal:
        print(f"refused: {refusal}", file=sys.stderr)
        return 1
    except psycopg.Error as error:
        print(describe(error), file=sys.stderr)
        # A row the database refuses is the artifact's fault; anything else is unexpected.
        return 1 if isinstance(error, (psycopg.errors.IntegrityError, psycopg.errors.DataError)) else 2
    except Exception as error:  # noqa: BLE001 - the message of an arbitrary error can hold a value, so only its class is printed
        print(f"unexpected {type(error).__name__}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    sys.exit(main())
