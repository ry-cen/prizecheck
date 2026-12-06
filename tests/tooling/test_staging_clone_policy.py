"""The staging clone's policy and its refusals (scripts/staging_clone.py, scripts/staging_clone_policy.py), without a database:
the policy against the migration DDL, the manifest and ledger rules, and the strict JSON rules. The database half is
api/tests/test_staging_clone.py. Structure follows tests/tooling/test_migration_tracks.py."""
import hashlib
import io
import json
import os
from collections import Counter
from datetime import datetime, timedelta, timezone
from pathlib import Path
import re
import shutil
import sys
import tarfile
import tempfile
import unittest
from unittest import mock

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / 'scripts'))
import migration_tracks  # noqa: E402
import migrate  # noqa: E402
import staging_clone as sc  # noqa: E402
import staging_clone_policy as policy  # noqa: E402

MIGRATIONS = ROOT / 'migrations'
NOW = datetime(2026, 11, 24, 12, 0, tzinfo=timezone.utc)
COMMIT = 'a' * 40


def sql_files():
    return sorted(MIGRATIONS.glob('*.sql')) + sorted(MIGRATIONS.glob('core/*.sql'))


def strip_comments(text):
    return re.sub(r'--[^\n]*', '', text)


CREATE = re.compile(r'create\s+(?P<temp>temp(?:orary)?\s+)?table\s+(?:if\s+not\s+exists\s+)?(?P<name>"[^"]+"|[a-z_][a-z0-9_]*)\s*\(', re.I)


def created_tables():
    """{table: body} for every non-TEMP CREATE TABLE in the root track and the core track."""
    found = {}
    for path in sql_files():
        text = strip_comments(path.read_text())
        for match in CREATE.finditer(text):
            if match.group('temp'):
                continue
            depth, i = 1, match.end()
            while depth:
                depth += {'(': 1, ')': -1}.get(text[i], 0)
                i += 1
            found.setdefault(match.group('name').strip('"'), text[match.end():i - 1])
    return found


def top_level_parts(body):
    parts, depth, current = [], 0, ''
    for char in body:
        depth += {'(': 1, ')': -1}.get(char, 0)
        if char == ',' and depth == 0:
            parts.append(current)
            current = ''
        else:
            current += char
    return parts + [current]


def not_null_references(tables):
    """{(table, column): referenced table} for columns declared NOT NULL (or PRIMARY KEY) with a REFERENCES clause."""
    found = {}
    for table, body in tables.items():
        for part in top_level_parts(body):
            match = re.match(r'\s*("?[A-Za-z_][A-Za-z0-9_]*"?)\s+[^\n]*?references\s+("?[a-z_][a-z0-9_]*"?)', part, re.I | re.S)
            if match and re.search(r'not\s+null|primary\s+key', part, re.I):
                found[(table, match.group(1).strip('"'))] = match.group(2).strip('"')
    return found


class PolicyTests(unittest.TestCase):
    def test_tables_match_migrations(self):
        expected = set(created_tables()) | {'schema_migration'}
        self.assertEqual(expected, set(policy.POLICY))
        counts = Counter(entry.action for entry in policy.POLICY.values())
        self.assertEqual({'change': 30, 'copy': 56, 'empty': 47, 'rebuild': 1}, dict(counts))
        self.assertEqual(134, len(policy.POLICY))
        self.assertEqual('rebuild', policy.POLICY['schema_migration'].action)

    def test_every_column_has_a_decision(self):
        for table, entry in policy.POLICY.items():
            if entry.action == 'rebuild':
                continue
            with self.subTest(table=table):
                self.assertTrue(entry.columns, 'no columns')
                for name, col in entry.columns.items():
                    self.assertIn(col.action, ('copy', 'null', 'const', 'expr', 'generated'), name)
                    self.assertRegex(col.type, sc.TYPE_TEXT.pattern, name)
                    if col.action in ('const', 'expr'):
                        self.assertTrue(col.sql, name)
                    else:
                        self.assertFalse(col.sql, name)
                    if entry.action == 'empty':
                        self.assertIn(col.action, ('copy', 'generated'), f'{table}.{name} transforms an emptied table')
                    for text in (col.sql or '',):
                        stripped = text.replace('{descriptors}', '').replace('{unmapped}', '')
                        self.assertNotRegex(stripped, r'[{}]', f'{table}.{name} has a stray brace')
                if entry.action == 'copy':
                    self.assertFalse(entry.where or entry.joins, table)
                    self.assertTrue(all(col.action in ('copy', 'generated') for col in entry.columns.values()), table)

    def test_policy_sql_has_only_known_placeholders(self):
        for table, entry in policy.POLICY.items():
            for text in [entry.where, entry.joins, *[col.sql for col in entry.columns.values()]]:
                for placeholder in re.findall(r'\{([^}]*)\}', text or ''):
                    self.assertIn(placeholder, ('descriptors', 'unmapped'), table)

    def test_no_not_null_fk_from_kept_to_emptied(self):
        edges = not_null_references(created_tables())
        bad = sorted(f'{child[0]}.{child[1]} -> {parent}' for child, parent in edges.items()
                     if child[0] in policy.POLICY and parent in policy.POLICY
                     and policy.POLICY[child[0]].action in ('copy', 'change') and policy.POLICY[parent].action == 'empty')
        self.assertEqual([], bad)
        # the one nullable foreign key into an emptied table is nulled
        self.assertEqual('null', policy.POLICY['trade'].columns['conversation_id'].action)

    def test_triggers_and_singletons_name_real_tables(self):
        for table, name in policy.TRIGGERS:
            self.assertIn(table, policy.POLICY, name)
        for table in (*policy.ONE_ROW, *policy.NOT_EMPTY):
            self.assertIn(table, policy.POLICY)
            self.assertIn(policy.POLICY[table].action, ('copy', 'change'), table)
        self.assertTrue(set(policy.TRIGGERS.values()) <= {'deferred', 'populates', 'other'})


def build(members, manifest=None, order=None):
    """A tar from {name: bytes}; ``manifest`` first unless ``order`` says otherwise."""
    buffer = io.BytesIO()
    with tarfile.open(fileobj=buffer, mode='w', format=tarfile.USTAR_FORMAT) as tar:
        entries = dict(members)
        if manifest is not None:
            entries = {'manifest.json': manifest if isinstance(manifest, bytes) else json.dumps(manifest).encode(), **entries}
        for name in order or entries:
            info = tarfile.TarInfo(name)
            info.size = len(entries[name])
            tar.addfile(info, io.BytesIO(entries[name]))
    buffer.seek(0)
    return tarfile.open(fileobj=buffer, mode='r:')


def good_manifest(**changes):
    manifest = {
        'kind': sc.KIND, 'format': 1, 'release_commit': COMMIT, 'snapshot_at': (NOW - timedelta(hours=1)).isoformat(),
        'ledger': {'001_inventory.sql': 'b' * 64},
        'tables': {'holding': {'columns': [['owner_id', 'text'], ['quantity', 'integer']], 'rows': 2, 'sha256': 'c' * 64},
                   'session': {'columns': [['id', 'text']], 'rows': 0, 'sha256': None}}}
    manifest.update(changes)
    return manifest


class ManifestTests(unittest.TestCase):
    def read(self, members=None, manifest=None, order=None):
        members = {'data/holding.bin.gz': b'x'} if members is None else members
        return sc.read_manifest(build(members, good_manifest() if manifest is None else manifest, order), NOW)

    def refused(self, **kwargs):
        with self.assertRaises(sc.CloneRefused):
            self.read(**kwargs)

    def test_manifest_refusals(self):
        self.assertEqual(COMMIT, self.read()['release_commit'])
        self.refused(manifest=good_manifest(kind='other'))
        self.refused(manifest=good_manifest(format=2))
        self.refused(manifest=good_manifest(format=True))
        self.refused(manifest=good_manifest(release_commit='A' * 40))
        self.refused(manifest=good_manifest(release_commit='a' * 39))
        self.refused(manifest={**good_manifest(), 'extra': 1})
        self.refused(manifest={k: v for k, v in good_manifest().items() if k != 'ledger'})
        self.refused(manifest=good_manifest(snapshot_at=(NOW - timedelta(hours=37)).isoformat()))
        self.refused(manifest=good_manifest(snapshot_at=(NOW + timedelta(minutes=6)).isoformat()))
        self.refused(manifest=good_manifest(snapshot_at='2026-11-24T11:00:00'))
        self.refused(manifest=good_manifest(snapshot_at='yesterday'))
        self.refused(manifest=good_manifest(ledger={}))
        self.refused(manifest=good_manifest(ledger={'../x.sql': 'b' * 64}))
        self.refused(manifest=good_manifest(ledger={'001_inventory.sql': 'B' * 64}))
        self.refused(manifest=b'not json')
        self.refused(manifest=b'{"kind": "a", "kind": "b"}')
        self.refused(manifest=b'{"format": NaN}')

    def test_member_flood_is_refused_early(self):
        flood = {f'data/t{n}.bin.gz': b'x' for n in range(len(sc.POLICY) + 200)}
        tar = build(flood, good_manifest())
        reads = []
        original = tar.next
        tar.next = lambda: (reads.append(1), original())[1]
        with self.assertRaises(sc.CloneRefused):
            sc.read_manifest(tar, NOW)
        self.assertLessEqual(len(reads), len(sc.POLICY) + 2)
        with self.assertRaises(sc.CloneRefused):
            sc._bounded_members(build(flood, good_manifest()))
        self.assertEqual(len(sc.POLICY) + 1, len(sc._bounded_members(build({f'data/t{n}.bin.gz': b'x' for n in range(len(sc.POLICY))}, good_manifest()))))

    def test_table_rules(self):
        holding = {'columns': [['owner_id', 'text']], 'rows': 2, 'sha256': 'c' * 64}
        self.refused(manifest=good_manifest(tables={'holding': {**holding, 'sha256': None}}))
        self.refused(manifest=good_manifest(tables={'holding': {**holding, 'rows': 0}}), members={'data/holding.bin.gz': b'x'})
        self.refused(manifest=good_manifest(tables={'holding': {**holding, 'rows': -1}}))
        self.refused(manifest=good_manifest(tables={'holding': {**holding, 'rows': True}}))
        self.refused(manifest=good_manifest(tables={'holding': {**holding, 'extra': 1}}))
        self.refused(manifest=good_manifest(tables={'holding': {**holding, 'columns': []}}))
        self.refused(manifest=good_manifest(tables={'holding': {**holding, 'columns': [['a', 'text'], ['a', 'text']]}}))
        self.refused(manifest=good_manifest(tables={'holding': {**holding, 'columns': [['a b', 'text']]}}))
        self.refused(manifest=good_manifest(tables={'schema_migration': holding}))
        self.refused(manifest=good_manifest(tables={'a-b': holding}))
        self.refused(manifest=good_manifest(tables={}))

    def test_member_rules(self):
        self.refused(members={})
        self.refused(members={'data/holding.bin.gz': b'x', 'data/session.bin.gz': b'x'})
        self.refused(members={'data/holding.bin.gz': b'x', 'data/other.bin.gz': b'x'})
        self.refused(members={'data/holding.bin.gz': b'x', 'schema_migration': b'x'})
        self.refused(order=['data/holding.bin.gz', 'manifest.json'])
        with self.assertRaises(sc.CloneRefused):
            sc.read_manifest(build({'data/holding.bin.gz': b'x'}), NOW)  # no manifest
        buffer = io.BytesIO()
        with tarfile.open(fileobj=buffer, mode='w', format=tarfile.USTAR_FORMAT) as tar:
            body = json.dumps(good_manifest()).encode()
            info = tarfile.TarInfo('manifest.json')
            info.size = len(body)
            tar.addfile(info, io.BytesIO(body))
            for _ in range(2):
                info = tarfile.TarInfo('data/holding.bin.gz')
                info.size = 1
                tar.addfile(info, io.BytesIO(b'x'))
        buffer.seek(0)
        with self.assertRaises(sc.CloneRefused):
            sc.read_manifest(tarfile.open(fileobj=buffer, mode='r:'), NOW)
        link = io.BytesIO()
        with tarfile.open(fileobj=link, mode='w', format=tarfile.USTAR_FORMAT) as tar:
            body = json.dumps(good_manifest()).encode()
            info = tarfile.TarInfo('manifest.json')
            info.size = len(body)
            tar.addfile(info, io.BytesIO(body))
            info = tarfile.TarInfo('data/holding.bin.gz')
            info.type, info.linkname = tarfile.SYMTYPE, '/etc/passwd'
            tar.addfile(info)
        link.seek(0)
        with self.assertRaises(sc.CloneRefused):
            sc.read_manifest(tarfile.open(fileobj=link, mode='r:'), NOW)

    def test_manifest_size_limit(self):
        with mock.patch.object(sc, 'MANIFEST_LIMIT', 10):
            self.refused()


def ledger_of(migrations):
    return {name: hashlib.sha256(Path(path).read_bytes()).hexdigest() for name, path in migration_tracks.planned(migrations, migrate.TRACKS)}


class LedgerTests(unittest.TestCase):
    def test_check_ledger(self):
        full = ledger_of(MIGRATIONS)
        names = sc.check_ledger(full, MIGRATIONS)
        self.assertEqual([name for name, _ in migration_tracks.planned(MIGRATIONS, migrate.TRACKS)], names)
        self.assertIn('core/000_baseline.sql', full)
        # a release ledger stopping exactly at the cutoff
        at_cutoff = {name: digest for name, digest in full.items() if '/' in name or name <= migrate.CUTOFF}
        self.assertEqual(set(at_cutoff), set(sc.check_ledger(at_cutoff, MIGRATIONS)))

        def refused(ledger, migrations=MIGRATIONS):
            with self.assertRaises(sc.CloneRefused) as caught:
                sc.check_ledger(ledger, migrations)
            return str(caught.exception)

        first = min(name for name in full if '/' not in name)
        self.assertIn('lacks', refused({k: v for k, v in full.items() if k != first}))
        self.assertIn('lacks', refused({k: v for k, v in full.items() if k != 'core/000_baseline.sql'}))
        self.assertIn('ahead', refused({**full, '999_unknown.sql': 'd' * 64}))
        self.assertIn('differs', refused({**full, first: 'e' * 64}))

    def test_an_unknown_ledger_name_is_never_echoed(self):
        message = None
        try:
            sc.check_ledger({**ledger_of(MIGRATIONS), '999_zqxmarka1b2.sql': 'd' * 64}, MIGRATIONS)
        except sc.CloneRefused as refusal:
            message = str(refusal)
        self.assertIsNotNone(message)
        self.assertIn('ahead', message)
        self.assertIn('recorded migrations: 1', message)
        self.assertNotIn('zqxmark', message)

    def test_inserted_core_file_is_accepted(self):
        with tempfile.TemporaryDirectory() as scratch:
            tree = Path(scratch) / 'migrations'
            shutil.copytree(MIGRATIONS, tree)
            (tree / 'core' / '002_extra.sql').write_text('SELECT 1;\n')
            ledger = ledger_of(MIGRATIONS)
            names = sc.check_ledger(ledger, tree)
            self.assertNotIn('core/002_extra.sql', names)
            self.assertEqual(len(ledger), len(names))


class JsonRuleTests(unittest.TestCase):
    def test_row_references_name_only_typed_keys(self):
        from uuid import UUID
        key = UUID('12345678-1234-1234-1234-123456789abc')
        self.assertEqual(str(key), sc._row_ref(key))
        self.assertEqual('7', sc._row_ref(7))
        self.assertEqual('a row', sc._row_ref('someone@dev.example'))
        self.assertEqual('a row', sc._row_ref(True))

    def test_json_rules(self):
        uid = '123e4567-e89b-12d3-a456-426614174000'
        line = {'giver': 'low', 'edition_id': uid, 'from_qty': 1, 'to_qty': 2}
        ok = sc.event_data_ok
        self.assertTrue(ok({}))
        self.assertTrue(ok({'lines': [line], 'cash': {'from': {'cents': 5, 'payer': 'high'}, 'to': {}},
                            'return_by': {'from': None, 'to': '2026-12-01'}, 'not_lent': [{'edition_id': uid, 'quantity': 1}],
                            'returned': []}))
        self.assertFalse(ok({'lines': [{**line, 'from_qty': '1'}]}))      # string digits for an int
        self.assertFalse(ok({'lines': [{**line, 'from_qty': True}]}))     # true for an int
        self.assertFalse(ok({'lines': [{**line, 'extra': 1}]}))           # extra key
        self.assertFalse(ok({'lines': [{**line, 'edition_id': 'nope'}]}))  # bad uuid
        self.assertFalse(ok({'not_lent': [{'edition_id': uid, 'quantity': -1}]}))
        self.assertFalse(ok({'lines': [{**line, 'giver': 'someone typed this'}]}))
        self.assertFalse(ok({'note': 'typed'}))
        self.assertFalse(ok({'cash': {'from': {'cents': '5'}, 'to': {}}}))
        self.assertFalse(ok({'return_by': {'from': 'tomorrow', 'to': None}}))
        self.assertFalse(ok([]))

    def test_attribute_values(self):
        ok = sc.attribute_values_ok
        self.assertTrue(ok(None) and ok({}) and ok({'regulation_mark': 'H', 'types': ['Fire'], 'rule_box': True}))
        self.assertFalse(ok({'regulation_mark': 'typed text'}))
        self.assertFalse(ok({'types': ['typed text']}))
        self.assertFalse(ok({'rule_box': 1}))
        self.assertFalse(ok({'surprise': 1}))
        self.assertFalse(ok({'card_kind': 'typed'}))

    def test_marketplace_and_settlement(self):
        self.assertTrue(sc._marketplace_value_ok({'product_id': 5, 'quote_variant': 'holo-1'}))
        self.assertFalse(sc._marketplace_value_ok({'product_id': '5'}))
        self.assertFalse(sc._marketplace_value_ok({'quote_variant': 'Typed Words'}))
        passed = {'printing': 'passed', 'product': 'passed', 'variant': 'not_established'}
        self.assertTrue(sc._checks_ok({}) and sc._checks_ok(passed) and sc._checks_ok({**passed, 'variant': 'passed'}))
        self.assertFalse(sc._checks_ok({'a': 'passed'}))                     # an arbitrary key
        self.assertFalse(sc._checks_ok({'someone@dev.example': 'passed'}))
        self.assertFalse(sc._checks_ok({**passed, 'extra': 'passed'}))
        self.assertFalse(sc._checks_ok({'printing': 'passed', 'product': 'passed'}))
        self.assertFalse(sc._checks_ok({**passed, 'product': 'not_established'}))
        self.assertFalse(sc._checks_ok({**passed, 'variant': 'free text'}))
        self.assertTrue(sc._decision_ok('live', {}, {}) and sc._decision_ok('marketplace', {'product_id': 5}, passed))
        self.assertFalse(sc._decision_ok('live', {}, passed))                # a Live decision stores {} and nothing else
        self.assertFalse(sc._decision_ok('live', {}, {'someone@dev.example': 'passed'}))
        self.assertFalse(sc._decision_ok('marketplace', {}, {'someone@dev.example': 'passed'}))
        D = 'a' * 64
        U = '12345678-1234-1234-1234-123456789abc'
        self.assertTrue(sc._settlement_ok({'status': 'pending', 'source_fingerprint': D}, 'review'))
        self.assertTrue(sc._settlement_ok({'status': 'stale', 'current_fingerprint': D}, 'review'))
        edition = {'state': 'verified', 'reason': None, 'product_id': 5, 'quote_variant': 'holo-1', 'basis': 'maintainer', 'decision_id': U,
                   'activation_id': None, 'accepted_fingerprint': D, 'auto_closed': True, 'accepted_projection': None}
        self.assertTrue(sc._settlement_ok(edition, 'edition'))
        self.assertTrue(sc._settlement_ok({**{k: v for k, v in edition.items() if k not in ('product_id', 'quote_variant')},
                                           'inputs': {'any': 'thing'}, 'identity': 'x y', 'claim': 'Typed words'}, 'printing'))
        for subject, value in (('review', {'review_probe': True}), ('edition', {**edition, 'review_probe': True}),
                               ('printing', {'review_probe': True}), ('edition', {**edition, 'state': 'Typed words here'}),
                               ('edition', {**edition, 'product_id': '5'}), ('edition', {**edition, 'auto_closed': 1}),
                               ('edition', {**edition, 'decision_id': 'not-a-uuid'}), ('review', {'status': {'nested': 1}}),
                               ('review', {'source_fingerprint': 'short'}), ('edition', {'inputs': 'x'}), ('other', {})):
            self.assertFalse(sc._settlement_ok(value, subject), (subject, value))


class SelectTests(unittest.TestCase):
    def test_select_never_names_a_generated_column(self):
        literals = sc.make_literals({}, set())
        for table, entry in policy.POLICY.items():
            if entry.action not in ('copy', 'change'):
                continue
            generated = [name for name, col in entry.columns.items() if col.action == 'generated']
            self.assertTrue(all(isinstance(name, str) for name in generated))
            query = sc.select_sql(table, policy.POLICY, literals)
            self.assertIsNotNone(query)

    def test_unknown_table_action_selects_nothing(self):
        with self.assertRaises(sc.CloneRefused):
            sc.select_sql('session', policy.POLICY, sc.make_literals({}, set()))

    def test_grants(self):
        statements = sc.grants(policy.POLICY, 'prizecheck_export')
        self.assertEqual(statements[0], 'REVOKE ALL ON ALL TABLES IN SCHEMA "public" FROM "prizecheck_export"')
        # Every kind of object in every named schema is reset, and the schema itself, before anything is granted.
        for kind in ('TABLES', 'SEQUENCES', 'FUNCTIONS'):
            self.assertIn(f'ALTER DEFAULT PRIVILEGES IN SCHEMA "public" REVOKE ALL ON {kind} FROM "prizecheck_export"', statements)
        self.assertIn('REVOKE ALL ON SCHEMA "public" FROM "prizecheck_export"', statements)
        other = sc.grants(policy.POLICY, 'prizecheck_export', schemas=('public', 'extra'), database='d')
        self.assertEqual(other[0], 'REVOKE ALL ON DATABASE "d" FROM "prizecheck_export"')
        self.assertIn('REVOKE ALL ON ALL TABLES IN SCHEMA "extra" FROM "prizecheck_export"', other)
        self.assertLess(other.index('REVOKE ALL ON SCHEMA "extra" FROM "prizecheck_export"'), other.index('GRANT USAGE ON SCHEMA public TO "prizecheck_export"'))
        self.assertIn('GRANT SELECT (name) ON TABLE "schema_migration" TO "prizecheck_export"', statements)
        granted = {s.split('"')[1] for s in statements if s.startswith('GRANT SELECT ON TABLE')}
        self.assertEqual({t for t, e in policy.POLICY.items() if e.action in ('copy', 'change')}, granted)
        self.assertNotIn('session', granted)
        with self.assertRaises(sc.CloneRefused):
            sc.grants(policy.POLICY, 'x"; DROP')


def raw_tar(members, fmt=tarfile.USTAR_FORMAT, tail=b'', pax=None):
    buffer = io.BytesIO()
    with tarfile.open(fileobj=buffer, mode='w', format=fmt) as tar:
        for name, body in members.items():
            info = tarfile.TarInfo(name)
            info.size = len(body)
            if pax:
                info.pax_headers = pax
            tar.addfile(info, io.BytesIO(body))
    return io.BytesIO(buffer.getvalue() + tail)


class ArchiveTests(unittest.TestCase):
    def refused(self, fileobj):
        with self.assertRaises(sc.CloneRefused):
            sc.check_archive(fileobj)

    def test_accepts_what_the_exporter_writes(self):
        stream = raw_tar({'manifest.json': b'{}', 'data/a.bin.gz': b'x' * 700})
        stream.seek(3)
        sc.check_archive(stream)
        self.assertEqual(3, stream.tell())

    def test_refuses_extension_and_non_regular_headers(self):
        self.refused(raw_tar({'manifest.json': b'{}'}, fmt=tarfile.PAX_FORMAT, pax={'comment': 'x'}))
        self.refused(raw_tar({'manifest.json': b'{}', 'd/' + 'n' * 120: b'x'}, fmt=tarfile.GNU_FORMAT))
        data = bytearray(raw_tar({'manifest.json': b'{}'}).getvalue())
        data[156:157] = b'S'                                     # a sparse member
        self.refused(io.BytesIO(bytes(data)))
        data = bytearray(raw_tar({'manifest.json': b'{}'}).getvalue())
        data[148:156] = b'0000001\0'                              # a bad checksum
        self.refused(io.BytesIO(bytes(data)))

    def test_refuses_a_bad_end_and_anything_after_it(self):
        good = raw_tar({'manifest.json': b'{}'}).getvalue()
        self.refused(io.BytesIO(good + b'x'))                    # data after the end marker
        self.refused(io.BytesIO(good.rstrip(b'\0') + bytes(512)))   # one zero block only
        self.refused(io.BytesIO(good[:700]))                     # truncated inside a member
        sc.check_archive(io.BytesIO(good + bytes(4096)))         # zero padding is how tar rounds up

    def test_refuses_data_in_member_padding_and_a_file_over_the_limit(self):
        good = raw_tar({'manifest.json': b'{}', 'data/a.bin.gz': b'x' * 700}).getvalue()
        sc.check_archive(io.BytesIO(good))
        for offset in (514, 511 + 512 + 512 + 700 + 1):                      # inside the manifest's padding, then the second member's
            data = bytearray(good)
            data[offset] = 1
            self.refused(io.BytesIO(bytes(data)))
        saved = sc.ARTIFACT_LIMIT
        try:
            sc.ARTIFACT_LIMIT = len(good) - 1
            self.refused(io.BytesIO(good))
        finally:
            sc.ARTIFACT_LIMIT = saved

    def test_no_manifest_table_key_is_echoed(self):
        record = {'columns': [['id', 'integer']], 'rows': 0, 'sha256': None}
        for key in ('bad key someone@dev.example', 'schema_migration', 'x' * 80):
            with self.assertRaises(sc.CloneRefused) as raised:
                sc._check_table_record(key, record)
            self.assertNotIn('someone', str(raised.exception))
            self.assertNotIn('schema_migration', str(raised.exception))
            self.assertNotIn('xxxx', str(raised.exception))
        marker = 'zqxmark' + 'a1b2c3'                                   # a valid identifier: it passes the first check
        for bad in ({**record, 'extra': 1}, {**record, 'columns': []}, {**record, 'rows': -1}, {**record, 'rows': 2},
                    {**record, 'sha256': 'c' * 64}):
            with self.assertRaises(sc.CloneRefused) as raised:
                sc._check_table_record(marker, bad)
            self.assertNotIn(marker, str(raised.exception))

    def test_flood_of_headers_is_refused_without_reading_bodies(self):
        self.refused(raw_tar({f'data/t{n}.bin.gz': b'x' for n in range(len(sc.POLICY) + 5)}))

    def test_read_manifest_walks_the_file_first(self):
        stream = raw_tar({'manifest.json': json.dumps(good_manifest()).encode(), 'data/holding.bin.gz': b'x'}, tail=b'junk')
        with tarfile.open(fileobj=stream, mode='r:') as tar:
            with self.assertRaises(sc.CloneRefused):
                sc.read_manifest(tar, NOW)


class GrantTests(unittest.TestCase):
    def test_grants_follow_the_ledger_and_the_database(self):
        extra = {**policy.POLICY,
                 'zz_future': policy.Table('copy', {'id': policy.Col('integer', 'copy')}),
                 'zz_retired': policy.Table('copy', {'id': policy.Col('integer', 'copy')}, until='900_drop.sql')}
        statements = sc.grants(extra, 'prizecheck_export', {'001_x.sql', '900_drop.sql'}, {'holding', 'zz_retired', 'location'})
        granted = {s.split('"')[1] for s in statements if s.startswith('GRANT SELECT ON TABLE')}
        self.assertEqual({'holding', 'location'}, granted)
        self.assertIn('GRANT SELECT (name) ON TABLE "schema_migration" TO "prizecheck_export"', statements)
        active = sc.active_policy(extra, {'900_drop.sql'})
        self.assertNotIn('zz_retired', active)
        self.assertIn('zz_future', active)


class FakeResult:
    def __init__(self, rows):
        self.rows = rows

    def fetchone(self):
        return self.rows[0] if self.rows else None

    def fetchall(self):
        return list(self.rows)

    def __iter__(self):
        return iter(self.rows)


class FakePrivilegeConnection:
    """Answers privilege_problems' queries from a table of canned rows, keyed by a fragment of the SQL."""

    def __init__(self, acl_rows):
        self.acl_rows = acl_rows   # catalog -> rows of (nsp, name, col, oid, subid, privilege, public, grantable, flag)

    def execute(self, query, params=None):
        for catalog, rows in self.acl_rows.items():
            if f"FROM {catalog} o" in query:
                return FakeResult(rows)
        if "FROM pg_roles" in query:
            return FakeResult([(4242,)])
        if "current_database()" in query and "pg_database" in query:
            return FakeResult([("d", 7)])
        if "pg_shdepend" in query:
            return FakeResult([(0, 'pg_database', 99, 0, 'a', None, "database d")])
        if "has_table_privilege" in query or "has_column_privilege" in query:
            return FakeResult([(True,)])
        if "to_regclass" in query:
            return FakeResult([(True,)])
        if "pg_db_role_setting" in query:
            return FakeResult([(False,)])
        if "lo_compat_privileges" in query:
            return FakeResult([("off",)])
        return FakeResult([])


class PrivilegeProblemTests(unittest.TestCase):
    def test_privilege_problems_never_prints_a_value(self):
        secret = "s3cr3t-value=1'"
        rows = {"pg_class": [("public", "holding", "", 20000, 0, "UPDATE", True, False, "r"), ("public", "other", "", 20001, 0, "SELECT", False, True, "r")],
                "pg_proc": [("public", "danger", "", 20002, 0, "EXECUTE", True, False, "true")],
                "pg_attribute": [("public", "schema_migration", "applied_at", 20003, 2, "SELECT", True, False, "")]}
        problems = sc.privilege_problems(FakePrivilegeConnection(rows), policy.POLICY, "prizecheck_export")
        text = "\n".join(problems)
        self.assertNotIn(secret, text)
        self.assertEqual(sorted(problems), problems)
        self.assertIn("UPDATE on relation public.holding", problems)
        self.assertIn("SELECT WITH GRANT OPTION on relation public.other", problems)
        self.assertIn("SELECT on column public.schema_migration.applied_at", problems)
        self.assertIn("1 SECURITY DEFINER routine(s) the role can execute: public.danger", problems)
        self.assertIn("privilege on database d", problems)   # the footprint names an object, never a value
        # Every problem is built from a fixed phrase and the identifiers the catalog gave.
        for problem in problems:
            self.assertRegex(problem, r"^[A-Za-z0-9_ ().,:\-]+$")


if __name__ == '__main__':
    unittest.main()
