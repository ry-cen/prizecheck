"""Migration tracks (IM-11, IM-12): the shared runner (scripts/migration_tracks.py), the Pokémon entry (scripts/migrate.py)
and the tools that list migration files (deploy/host/prizecheck-deploy.sh, scripts/release.py, scripts/release_runtime.py,
scripts/check_guardrails.py). Nothing here needs a database: the deploy script's Python is run against a fake psycopg, and
the DB-backed proof is api/tests/test_migration_tracks.py. A fixture tree with a core-only pending file is the case the
deploy used to skip."""
import hashlib
import importlib.util
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
import unittest
from unittest import mock

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / 'scripts'))
import migration_tracks  # noqa: E402
from migration_tracks import Track  # noqa: E402
import release  # noqa: E402

DEPLOY = (ROOT / 'deploy/host/prizecheck-deploy.sh').read_text()


def load(name, relative):
    spec = importlib.util.spec_from_file_location(name, ROOT / relative)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def tree(base, files):
    """Writes {'core/001_x.sql': text} under base/migrations and returns that directory."""
    for name, text in files.items():
        path = base / 'migrations' / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text)
    return base / 'migrations'


class FakeConn:
    """Just enough of a psycopg connection for migration_tracks.apply: a ledger set and a log of executed SQL."""
    def __init__(self, applied=(), ledger_table=True):
        self.ledger, self.log, self.ledger_table = set(applied), [], ledger_table

    def execute(self, query, params=()):
        self.log.append((query, params))
        if query.startswith('SELECT 1 FROM'):
            rows = [(1,)] if params[0] in self.ledger else []
        elif query.startswith('SELECT to_regclass'):
            rows = [(self.ledger_table,)]
        elif query.startswith('SELECT name FROM schema_migration'):
            rows = [(name,) for name in sorted(self.ledger)]
        else:
            rows = []
        if query.startswith('INSERT INTO schema_migration'):
            self.ledger.add(params[0])
        return type('Result', (), {'fetchone': lambda self: rows[0] if rows else None, '__iter__': lambda self: iter(rows)})()

    def transaction(self):
        return type('Tx', (), {'__enter__': lambda self: None, '__exit__': lambda self, *args: False})()


class TrackTest(unittest.TestCase):
    def test_a_track_is_the_root_or_one_directory_under_migrations(self):
        for bad in ('a/b', '.', '..'):
            with self.assertRaises(ValueError):
                Track(bad)
        self.assertEqual((Track().ledger_name('001_x.sql'), Track('core').ledger_name('001_x.sql')), ('001_x.sql', 'core/001_x.sql'))

    def test_pending_core_files_plan_before_game_files_and_ledger_names_are_path_qualified(self):
        with tempfile.TemporaryDirectory() as folder:
            migrations = tree(Path(folder), {'001_a.sql': '', '010_b.sql': '', 'core/002_y.sql': '', 'core/001_x.sql': '', 'core/notes.txt': ''})
            plan = migration_tracks.planned(migrations, (Track('core'), Track()))
            self.assertEqual([name for name, _ in plan], ['core/001_x.sql', 'core/002_y.sql', '001_a.sql', '010_b.sql'])
            self.assertEqual(plan[0][1], migrations / 'core/001_x.sql')

    def test_the_entry_decides_the_order_and_a_missing_directory_is_an_empty_track(self):
        with tempfile.TemporaryDirectory() as folder:
            migrations = tree(Path(folder), {'001_a.sql': ''})
            self.assertEqual([n for n, _ in migration_tracks.planned(migrations, (Track('core'), Track()))], ['001_a.sql'])
            self.assertEqual(migration_tracks.planned(migrations, ()), [])

    def test_a_repeated_track_is_refused(self):
        with tempfile.TemporaryDirectory() as folder:
            with self.assertRaises(ValueError):
                migration_tracks.planned(tree(Path(folder), {'001_a.sql': ''}), (Track(), Track()))

    def test_every_track_lists_the_root_and_each_directory_holding_sql(self):
        with tempfile.TemporaryDirectory() as folder:
            migrations = tree(Path(folder), {'001_a.sql': '', 'core/001_x.sql': '', 'auth/001_z.sql': '', 'empty/readme.md': ''})
            self.assertEqual(set(migration_tracks.files(migrations)), {'001_a.sql', 'core/001_x.sql', 'auth/001_z.sql'})

    def test_apply_records_qualified_names_core_first_and_skips_what_the_ledger_holds(self):
        with tempfile.TemporaryDirectory() as folder:
            migrations = tree(Path(folder), {'001_a.sql': 'SELECT 1', 'core/001_x.sql': 'SELECT 2', 'core/002_y.sql': 'SELECT 3'})
            conn, said = FakeConn(applied={'core/001_x.sql'}), []
            self.assertEqual(migration_tracks.apply(conn, migrations, (Track('core'), Track()), said.append),
                             ['core/002_y.sql', '001_a.sql'])
            self.assertEqual(said, ['Applied core/002_y.sql', 'Applied 001_a.sql'])
            self.assertEqual(conn.ledger, {'core/001_x.sql', 'core/002_y.sql', '001_a.sql'})
            self.assertEqual(migration_tracks.apply(conn, migrations, (Track('core'), Track()), said.append), [])


class OtherGamesDatabaseTest(unittest.TestCase):
    """An entry refuses a database whose ledger records files of a track this release has and the entry does not apply,
    before it writes anything, the ledger table included (#683 M7, OPS-2). The api suite proves it on real databases."""
    FILES = {'001_a.sql': 'SELECT 1', 'core/001_x.sql': 'SELECT 2', 'riftbound/001_r.sql': 'SELECT 3'}
    POKEMON, RIFTBOUND = (Track(), Track('core')), (Track('core'), Track('riftbound'))

    def refused(self, tracks, ledger):
        with tempfile.TemporaryDirectory() as folder:
            conn, said = FakeConn(applied=ledger), []
            with self.assertRaises(migration_tracks.OtherGamesDatabase) as raised:
                migration_tracks.apply(conn, tree(Path(folder), self.FILES), tracks, said.append)
            self.assertEqual([query for query, _ in conn.log if not query.startswith('SELECT')], [])
            self.assertEqual((conn.ledger, said), (set(ledger), []))
            return str(raised.exception)

    def test_each_entry_refuses_the_other_games_ledger_and_names_its_track(self):
        message = self.refused(self.RIFTBOUND, {'001_a.sql', '000_renamed.sql', 'core/001_x.sql'})
        self.assertIn("Pokémon's root track (000_renamed.sql, 001_a.sql)", message)
        self.assertIn('Nothing was written', message)
        self.assertIn('the riftbound track (riftbound/001_r.sql)', self.refused(self.POKEMON, {'core/001_x.sql', 'riftbound/001_r.sql'}))

    def test_a_long_list_of_names_is_cut_to_three(self):
        message = self.refused(self.RIFTBOUND, {f'00{n}_a.sql' for n in range(6)})
        self.assertIn('(000_a.sql, 001_a.sql, 002_a.sql and 3 more)', message)

    def test_own_names_no_longer_on_disk_and_tracks_this_release_lacks_are_left_alone(self):
        """A renamed root file keeps its old ledger name, and a newer release's track is an extra row to an older one."""
        with tempfile.TemporaryDirectory() as folder:
            migrations = tree(Path(folder), self.FILES)
            conn = FakeConn(applied={'000_renamed.sql', 'auth/001_z.sql'})
            self.assertEqual(migration_tracks.apply(conn, migrations, self.POKEMON, lambda line: None), ['001_a.sql', 'core/001_x.sql'])
            conn = FakeConn(applied={'auth/001_z.sql'})
            self.assertEqual(migration_tracks.apply(conn, migrations, self.RIFTBOUND, lambda line: None),
                             ['core/001_x.sql', 'riftbound/001_r.sql'])

    def test_a_database_without_a_ledger_is_migrated(self):
        with tempfile.TemporaryDirectory() as folder:
            migrations = tree(Path(folder), self.FILES)
            no_ledger = FakeConn(ledger_table=False)
            self.assertEqual(migration_tracks.apply(no_ledger, migrations, self.RIFTBOUND, lambda line: None),
                             ['core/001_x.sql', 'riftbound/001_r.sql'])
            self.assertFalse([query for query, _ in no_ledger.log if query == 'SELECT name FROM schema_migration'])


NESTED = 'core/x/001_a.sql'


class NestedMigrationTest(unittest.TestCase):
    """A .sql file two or more directories below migrations/ is refused by name where it used to be ignored (S3R-11). Root
    files and files directly in a track directory behave as they always did. The suffix is matched as the runner globs it:
    lower-case .sql only, at every depth."""
    def test_nested_files_are_listed_by_path_and_one_level_files_are_not(self):
        with tempfile.TemporaryDirectory() as folder:
            migrations = tree(Path(folder), {'001_a.sql': '', 'core/001_x.sql': '', NESTED: '', 'a/b/c/002_b.sql': '',
                                             'core/x/readme.md': '', 'core/x/002_b.SQL': ''})
            self.assertEqual(migration_tracks.nested_files(migrations), ['a/b/c/002_b.sql', NESTED])
            self.assertEqual(migration_tracks.nested_files(tree(Path(folder) / 'ok', {'001_a.sql': '', 'core/001_x.sql': ''})), [])

    def test_every_listing_function_refuses_the_tree_and_names_each_file(self):
        with tempfile.TemporaryDirectory() as folder:
            migrations = tree(Path(folder), {'001_a.sql': '', 'core/001_x.sql': '', NESTED: '', 'a/b/c/002_b.sql': ''})
            for call in (lambda: migration_tracks.planned(migrations, (Track('core'), Track())),
                         lambda: migration_tracks.files(migrations), lambda: migration_tracks.every_track(migrations)):
                with self.assertRaises(migration_tracks.NestedMigrationError) as raised:
                    call()
                self.assertIn('migrations/core/x/001_a.sql', str(raised.exception))
                self.assertIn('migrations/a/b/c/002_b.sql', str(raised.exception))

    def test_apply_refuses_before_it_runs_or_records_anything(self):
        with tempfile.TemporaryDirectory() as folder:
            migrations = tree(Path(folder), {'001_a.sql': 'SELECT 1', 'core/001_x.sql': 'SELECT 2', NESTED: 'SELECT 3'})
            conn, said = FakeConn(), []
            with self.assertRaises(migration_tracks.NestedMigrationError):
                migration_tracks.apply(conn, migrations, (Track('core'), Track()), said.append)
            self.assertEqual((conn.log, conn.ledger, said), ([], set(), []))

    def test_root_and_one_level_files_still_plan_and_apply_and_a_nested_non_sql_or_upper_case_file_is_ignored(self):
        with tempfile.TemporaryDirectory() as folder:
            migrations = tree(Path(folder), {'001_a.sql': 'SELECT 1', 'core/001_x.sql': 'SELECT 2', 'core/x/notes.txt': '',
                                             'core/x/002_b.SQL': '', 'core/003_c.SQL': ''})
            conn = FakeConn()
            self.assertEqual(migration_tracks.apply(conn, migrations, (Track('core'), Track()), lambda line: None),
                             ['core/001_x.sql', '001_a.sql'])
            self.assertEqual(set(migration_tracks.files(migrations)), {'001_a.sql', 'core/001_x.sql'})

    def test_a_symlinked_directory_is_not_followed(self):
        with tempfile.TemporaryDirectory() as folder:
            migrations = tree(Path(folder), {'001_a.sql': '', 'core/001_x.sql': ''})
            outside = Path(folder) / 'outside'
            (outside / 'deep').mkdir(parents=True)
            (outside / 'deep' / '009_z.sql').write_text('')
            (migrations / 'core' / 'link').symlink_to(outside, target_is_directory=True)
            self.assertEqual(migration_tracks.nested_files(migrations), [])

    def test_the_release_tools_refuse_a_nested_file_in_either_release(self):
        with tempfile.TemporaryDirectory() as folder:
            clean = tree(Path(folder) / 'clean', {'001_a.sql': 'a', 'core/001_x.sql': 'x'}).parent
            nested = tree(Path(folder) / 'nested', {'001_a.sql': 'a', 'core/001_x.sql': 'x', NESTED: 'n'}).parent
            for previous, candidate in ((clean, nested), (nested, clean)):
                with self.assertRaises(release.ReleaseError) as raised:
                    release.compatible(previous, candidate)
                self.assertEqual(str(raised.exception), 'A migration file sits more than one directory below migrations/; migrations cannot be compared')
                self.assertIn('migrations/core/x/001_a.sql', str(raised.exception.__cause__))
            with self.assertRaises(release.ReleaseError):
                release.migration_files(nested / 'migrations')
            release.compatible(clean, clean)


class PokemonEntryTest(unittest.TestCase):
    def test_the_entry_names_root_to_the_cutoff_then_core_then_the_rest_of_root(self):
        migrate_source = (ROOT / 'scripts/migrate.py').read_text()
        self.assertIn('os.environ["DATABASE_URL"]', migrate_source)
        self.assertNotIn('GAME', migrate_source)
        migrate = load('migrate_entry', 'scripts/migrate.py')
        self.assertEqual(migrate.TRACKS, (
            Track(through='162_trade_loan_threads.sql'),
            Track('core', recorded=('000_baseline.sql', '001_zip_centroids.sql')),
            Track(after='162_trade_loan_threads.sql')))

    def test_on_todays_tree_the_plan_is_root_through_the_cutoff_then_the_core_track_then_root_after_it(self):
        migrate = load('migrate_plan', 'scripts/migrate.py')
        root_files = sorted(p.name for p in (ROOT / 'migrations').glob('*.sql'))
        before = [name for name in root_files if name <= migrate.CUTOFF]
        after = [name for name in root_files if name > migrate.CUTOFF]
        core = [f'core/{p.name}' for p in sorted((ROOT / 'migrations/core').glob('*.sql'))]
        self.assertEqual(core[:2], ['core/000_baseline.sql', 'core/001_zip_centroids.sql'])
        plan = migration_tracks.planned(ROOT / 'migrations', migrate.TRACKS)
        self.assertEqual([name for name, _ in plan], [*before, *core, *after])
        self.assertEqual(before[-1], migrate.CUTOFF)
        self.assertEqual(len(before), 86)
        self.assertEqual(migration_tracks.recorded_names(migrate.TRACKS), {'core/000_baseline.sql', 'core/001_zip_centroids.sql'})

    def test_a_163_file_lands_after_the_recorded_names_and_a_pending_core_tail_lands_before_it(self):
        """The next ordinary root migration must neither break this plan nor move: a temporary 163 stands in for it (S10R-02)."""
        migrate = load('migrate_next', 'scripts/migrate.py')
        names = sorted(p.name for p in (ROOT / 'migrations').glob('*.sql') if p.name <= migrate.CUTOFF)
        with tempfile.TemporaryDirectory() as folder:
            migrations = tree(Path(folder), {name: '' for name in names})
            tree(Path(folder), {'core/000_baseline.sql': '', 'core/001_zip_centroids.sql': '', 'core/002_tail.sql': '',
                                '163_next_ordinary_change.sql': '', '164_and_another.sql': ''})
            plan = [name for name, _ in migration_tracks.planned(migrations, migrate.TRACKS)]
        self.assertEqual(plan, [*names, 'core/000_baseline.sql', 'core/001_zip_centroids.sql', 'core/002_tail.sql',
                                '163_next_ordinary_change.sql', '164_and_another.sql'])

    def test_importing_the_entry_applies_nothing_and_leaves_no_bytecode(self):
        run = subprocess.run([sys.executable, '-c', 'import sys; sys.path.insert(0, "scripts"); import migrate; print(migrate.TRACKS)'],
                             cwd=ROOT, env={**os.environ, 'PYTHONDONTWRITEBYTECODE': ''}, capture_output=True, text=True)
        self.assertEqual(run.returncode, 0, run.stderr)
        self.assertIn("Track(directory='', through='162_trade_loan_threads.sql', after='', recorded=())", run.stdout)
        self.assertIn("recorded=('000_baseline.sql', '001_zip_centroids.sql')", run.stdout)


class SliceAndRecordTest(unittest.TestCase):
    """The runner support for S10: slices of the root track, files recorded instead of run, and the precondition."""
    ENTRY = (Track(through='002_b.sql'), Track('core', recorded=('000_baseline.sql', '001_seed.sql')), Track(after='002_b.sql'))
    FILES = {'001_a.sql': 'SELECT 1', '002_b.sql': 'SELECT 2', '003_c.sql': 'SELECT 3', 'core/000_baseline.sql': 'CREATE TABLE seen (n int);',
             'core/001_seed.sql': 'INSERT INTO seen VALUES (1);', 'core/002_tail.sql': 'SELECT 4'}

    def test_slices_cut_the_root_by_name_and_the_plan_runs_core_between_the_halves(self):
        with tempfile.TemporaryDirectory() as folder:
            migrations = tree(Path(folder), self.FILES)
            self.assertEqual([n for n, _ in migration_tracks.planned(migrations, self.ENTRY)],
                             ['001_a.sql', '002_b.sql', 'core/000_baseline.sql', 'core/001_seed.sql', 'core/002_tail.sql', '003_c.sql'])
            self.assertEqual([p.name for p in Track(through='002_b.sql').files(migrations)], ['001_a.sql', '002_b.sql'])
            self.assertEqual([p.name for p in Track(after='002_b.sql').files(migrations)], ['003_c.sql'])
            self.assertEqual([p.name for p in Track(after='001_a.sql', through='002_b.sql').files(migrations)], ['002_b.sql'])

    def test_a_slice_that_overlaps_another_is_refused_by_the_ledger_name_check(self):
        with tempfile.TemporaryDirectory() as folder:
            migrations = tree(Path(folder), self.FILES)
            with self.assertRaises(ValueError):
                migration_tracks.planned(migrations, (Track(through='002_b.sql'), Track(after='001_a.sql')))

    def test_a_recorded_file_the_track_does_not_have_is_refused(self):
        with tempfile.TemporaryDirectory() as folder:
            migrations = tree(Path(folder), {'core/000_baseline.sql': ''})
            with self.assertRaises(ValueError) as raised:
                migration_tracks.planned(migrations, (Track('core', recorded=('000_baseline.sql', '009_gone.sql')),))
            self.assertIn('009_gone.sql', str(raised.exception))

    MANIFEST = ('# a comment\ntable seen n name\nview seen_view n\nfunction f(x integer)\nindex seen_name_idx\n'
                'constraint seen seen_pkey\nconstraint seen seen_name_check\ntrigger seen seen_guard\nrows seen 1\n')
    FULL = {'table': {'seen'}, 'view': {'seen_view'}, 'column': {'seen.n', 'seen.name', 'seen_view.n'}, 'function': {'f(x integer)'},
            'index': {'seen_name_idx'}, 'constraint': {'seen.seen_pkey', 'seen.seen_name_check'}, 'trigger': {'seen.seen_guard'}}

    def present(self, **without):
        """FULL, minus the named facts, as present_objects would report them."""
        return {kind: found - set(without.get(kind, ())) | {'extra'} for kind, found in self.FULL.items()}

    def check(self, found, counts=None):
        with mock.patch.object(migration_tracks, 'present_objects', lambda conn: found), \
                mock.patch.object(migration_tracks, 'row_counts', lambda conn, tables: {'seen': 1} if counts is None else counts):
            return migration_tracks.missing_objects(None, self.MANIFEST)

    def test_a_manifest_parses_into_facts_and_rejects_an_unknown_line(self):
        wanted = migration_tracks.parse_manifest(self.MANIFEST)
        self.assertEqual({kind: wanted[kind] for kind in self.FULL}, self.FULL)
        self.assertEqual(wanted['rows'], {'seen': 1})
        with self.assertRaises(ValueError):
            migration_tracks.parse_manifest('sequence x\n')

    def test_a_database_holding_everything_the_manifest_names_passes_and_extras_are_ignored(self):
        self.assertEqual(self.check(self.present()), [])

    def test_each_missing_kind_of_object_is_refused_by_name(self):
        for kind, name, wanted in (('table', 'seen', 'table seen'), ('view', 'seen_view', 'view seen_view'),
                                   ('column', 'seen.name', 'column seen.name'), ('function', 'f(x integer)', 'function f(x integer)'),
                                   ('index', 'seen_name_idx', 'index seen_name_idx'), ('constraint', 'seen.seen_name_check', 'constraint seen.seen_name_check'),
                                   ('constraint', 'seen.seen_pkey', 'constraint seen.seen_pkey'), ('trigger', 'seen.seen_guard', 'trigger seen.seen_guard')):
            self.assertEqual(self.check(self.present(**{kind: {name}})), [wanted], kind)

    def test_the_seed_must_have_exactly_the_rows_the_manifest_names(self):
        for counts, shown in (({'seen': 0}, '1 rows in seen (has 0)'), ({'seen': 2}, '1 rows in seen (has 2)'), ({}, '1 rows in seen (has no such table)')):
            self.assertEqual(self.check(self.present(), counts), [shown])

    def test_the_real_manifests_parse_and_name_the_baseline_and_the_seed(self):
        baseline = migration_tracks.parse_manifest((ROOT / 'migrations/core/000_baseline.manifest').read_text())
        seed = migration_tracks.parse_manifest((ROOT / 'migrations/core/001_zip_centroids.manifest').read_text())
        self.assertEqual({kind: len(baseline[kind]) for kind in ('table', 'view', 'function', 'trigger')},
                         {'table': 65, 'view': 1, 'function': 38, 'trigger': 29})
        self.assertGreater(len(baseline['column']), 400)
        self.assertGreater(len(baseline['constraint']), 300)
        self.assertGreater(len(baseline['index']), 100)
        self.assertEqual((baseline['rows'], seed['rows']), ({'operations_state': 1}, {'zip_centroid': 41471}))
        self.assertEqual({kind: seed[kind] for kind in self.FULL}, {kind: set() for kind in self.FULL})

    def test_rendering_a_manifest_and_parsing_it_back_gives_the_same_facts(self):
        text = migration_tracks.render_manifest(self.FULL, {'seen': 1}, 'two\nlines')
        self.assertTrue(text.startswith('# two\n# lines\n'))
        wanted = migration_tracks.parse_manifest(text)
        self.assertEqual({kind: wanted[kind] for kind in self.FULL}, self.FULL)

    def manifests(self, folder, files):
        return tree(Path(folder), {**files, 'core/000_baseline.manifest': self.MANIFEST.replace('rows seen 1\n', ''),
                                   'core/001_seed.manifest': 'rows seen 1\n'})

    def test_a_recorded_file_is_recorded_not_run_once_its_manifest_is_met_and_the_rest_runs_in_plan_order(self):
        with tempfile.TemporaryDirectory() as folder:
            migrations = self.manifests(folder, self.FILES)
            conn, said = FakeConn(), []
            with mock.patch.object(migration_tracks, 'present_objects', lambda conn: self.present()), \
                    mock.patch.object(migration_tracks, 'row_counts', lambda conn, tables: {'seen': 1}):
                added = migration_tracks.apply(conn, migrations, self.ENTRY, said.append)
            self.assertEqual(added, ['001_a.sql', '002_b.sql', 'core/000_baseline.sql', 'core/001_seed.sql', 'core/002_tail.sql', '003_c.sql'])
            self.assertEqual(said, ['Applied 001_a.sql', 'Applied 002_b.sql', 'Recorded core/000_baseline.sql without running it',
                                    'Recorded core/001_seed.sql without running it', 'Applied core/002_tail.sql', 'Applied 003_c.sql'])
            self.assertEqual(self.ran(conn), ['SELECT 1', 'SELECT 2', 'SELECT 4', 'SELECT 3'])
            self.assertEqual(conn.ledger, set(added))
            self.assertEqual(migration_tracks.apply(conn, migrations, self.ENTRY, said.append), [])

    def ran(self, conn):
        return [query for query, _ in conn.log if 'schema_migration' not in query and query.startswith(('SELECT 1', 'SELECT 2', 'SELECT 3', 'SELECT 4', 'CREATE', 'INSERT INTO seen'))]

    def test_a_recorded_file_is_refused_when_the_database_lacks_something_and_nothing_after_it_runs(self):
        with tempfile.TemporaryDirectory() as folder:
            migrations = self.manifests(folder, self.FILES)
            for found, counts, refused, ledger in (
                    (self.present(trigger={'seen.seen_guard'}), {'seen': 1}, 'core/000_baseline.sql', {'001_a.sql', '002_b.sql'}),
                    (self.present(), {'seen': 0}, 'core/001_seed.sql', {'001_a.sql', '002_b.sql', 'core/000_baseline.sql'})):
                conn = FakeConn()
                with mock.patch.object(migration_tracks, 'present_objects', lambda conn, found=found: found), \
                        mock.patch.object(migration_tracks, 'row_counts', lambda conn, tables, counts=counts: counts):
                    with self.assertRaises(migration_tracks.MissingObjects) as raised:
                        migration_tracks.apply(conn, migrations, self.ENTRY, lambda line: None)
                self.assertIn(refused, str(raised.exception))
                self.assertEqual(conn.ledger, ledger)
                self.assertEqual(self.ran(conn), ['SELECT 1', 'SELECT 2'])

    def test_a_recorded_file_without_a_manifest_is_refused(self):
        with tempfile.TemporaryDirectory() as folder:
            migrations = tree(Path(folder), self.FILES)
            with self.assertRaises(migration_tracks.MissingObjects) as raised:
                migration_tracks.apply(FakeConn(), migrations, self.ENTRY, lambda line: None)
            self.assertIn('000_baseline.manifest is missing', str(raised.exception))

    def test_a_new_games_entry_lists_core_whole_and_the_baseline_runs_without_a_manifest(self):
        with tempfile.TemporaryDirectory() as folder:
            migrations = tree(Path(folder), {k: v for k, v in self.FILES.items() if k.startswith('core/')})
            conn = FakeConn()
            added = migration_tracks.apply(conn, migrations, (Track('core'),), lambda line: None)
            self.assertEqual(added, ['core/000_baseline.sql', 'core/001_seed.sql', 'core/002_tail.sql'])
            self.assertEqual(self.ran(conn), ['CREATE TABLE seen (n int);', 'INSERT INTO seen VALUES (1);', 'SELECT 4'])


def heredoc(function_or_marker):
    """The Python the deploy script pipes into a container, found by what it opens with."""
    bodies = re.findall(r"<<'PY'[^\n]*\n(.*?)\nPY\n", DEPLOY, re.S)
    [body] = [b for b in bodies if function_or_marker in b]
    return body


FAKE_PSYCOPG = '''
import os
class Result:
    def __init__(self, rows): self.rows = rows
    def fetchone(self): return self.rows[0]
    def __iter__(self): return iter(self.rows)
class Conn:
    def __enter__(self): return self
    def __exit__(self, *args): return False
    def execute(self, query, params=()):
        with open(os.environ['FAKE_SQL_LOG'], 'a') as log:
            log.write(query.splitlines()[0] + '\\n')
        if 'to_regclass' in query: return Result([(True,)])
        return Result([(name,) for name in os.environ['FAKE_LEDGER'].split(',') if name])
def connect(url, **options): return Conn()
'''

# What a release before migration tracks did on import: its migrate.py ran its migrations at module level.
OLD_IMAGE_MIGRATE = '''
import os
import psycopg
with psycopg.connect(os.environ["DATABASE_URL"]) as conn:
    conn.execute("CREATE TABLE IF NOT EXISTS schema_migration (name text PRIMARY KEY)")
'''
HISTORY_ROOT = Path(os.environ.get('RELEASE_TEST_HISTORY_ROOT', ROOT))
BEFORE_TRACKS = 'c42d6fb142811ede4db9e393b68d6b6543585571'  # dev before migration tracks: no migration_tracks.py
BEFORE_BASELINE = '97fb02cf1e39d0f1fcf6b202f418fd3ecc70452f'  # dev with migration tracks and no core directory: the release before S10


def git_env():
    """No GIT_* variables (a commit hook exports GIT_DIR and GIT_INDEX_FILE) and no user or system git config, so a test that
    reads this repository's history can neither be redirected nor change any configuration."""
    env = {key: value for key, value in os.environ.items() if not key.startswith('GIT_')}
    return {**env, 'GIT_CONFIG_GLOBAL': os.devnull, 'GIT_CONFIG_SYSTEM': os.devnull, 'GIT_CONFIG_NOSYSTEM': '1'}


def have_commit(commit):
    return subprocess.run(['git', 'cat-file', '-e', commit + '^{commit}'], cwd=HISTORY_ROOT, env=git_env(), capture_output=True).returncode == 0


def extract(commit, folder, *paths):
    archive = subprocess.run(['git', 'archive', commit, *paths], cwd=HISTORY_ROOT, env=git_env(), capture_output=True, check=True).stdout
    subprocess.run(['tar', '-x', '-C', str(folder)], input=archive, check=True)


# What the Pokémon entry needs of a tree: its recorded core files, and a root file at or before the cutoff.
ENTRY_FILES = {'001_a.sql': '', 'core/000_baseline.sql': '', 'core/001_zip_centroids.sql': ''}
ENTRY_LEDGER = ['001_a.sql', 'core/000_baseline.sql', 'core/001_zip_centroids.sql']


class DeployTest(unittest.TestCase):
    def run_in_app(self, body, files, ledger, scripts=None):
        """Runs deploy-script Python with /app replaced by a scratch tree holding fixture migrations and `scripts` (this
        checkout's by default), against a fake psycopg. The result's `.sql` lists the first line of each statement run."""
        with tempfile.TemporaryDirectory() as folder:
            app = Path(folder) / 'app'
            shutil.copytree(scripts or ROOT / 'scripts', app / 'scripts', ignore=shutil.ignore_patterns('__pycache__'))
            tree(app, files)
            (Path(folder) / 'fake').mkdir()
            (Path(folder) / 'fake/psycopg.py').write_text(FAKE_PSYCOPG)
            log = Path(folder) / 'sql.log'
            env = {**os.environ, 'PYTHONPATH': str(Path(folder) / 'fake'), 'DATABASE_URL': 'x', 'FAKE_LEDGER': ','.join(ledger),
                   'FAKE_SQL_LOG': str(log), 'PYTHONDONTWRITEBYTECODE': '1'}
            run = subprocess.run([sys.executable, '-c', body.replace('/app', str(app))], env=env, capture_output=True, text=True)
            run.sql = log.read_text().splitlines() if log.exists() else []
            return run

    def test_a_core_only_pending_file_is_listed_for_the_deploy(self):
        run = self.run_in_app(heredoc("print('schema' if exists"), {**ENTRY_FILES, 'core/002_x.sql': ''}, ENTRY_LEDGER)
        self.assertEqual(run.returncode, 0, run.stderr)
        self.assertEqual(run.stdout.split(), ['schema', 'core/002_x.sql'])

    def test_a_database_without_the_recorded_core_names_lists_them_so_the_deploy_migrates(self):
        run = self.run_in_app(heredoc("print('schema' if exists"), ENTRY_FILES, ['001_a.sql'])
        self.assertEqual(run.stdout.split(), ['schema', 'core/000_baseline.sql', 'core/001_zip_centroids.sql'])

    def test_pending_files_follow_the_entrys_order_and_skip_applied_ones(self):
        files = {**ENTRY_FILES, '163_b.sql': '', 'core/002_x.sql': '', 'core/003_y.sql': ''}
        run = self.run_in_app(heredoc("print('schema' if exists"), files, [*ENTRY_LEDGER, 'core/002_x.sql'])
        self.assertEqual(run.stdout.split(), ['schema', 'core/003_y.sql', '163_b.sql'])

    def test_the_deploy_list_and_smoke_check_refuse_a_nested_file_but_the_old_image_fallback_is_unchanged(self):
        files = {'001_a.sql': '', NESTED: ''}
        for body in (heredoc("print('schema' if exists"), heredoc('sys.exit(0 if files <= applied else 1)')):
            run = self.run_in_app(body, files, ['001_a.sql'])
            self.assertNotEqual(run.returncode, 0)
            self.assertIn('migrations/core/x/001_a.sql', run.stderr)
        # An image from before migration tracks has no migration_tracks.py: the flat glob it always had, with nothing new to trip.
        body = heredoc('sys.exit(0 if files <= applied else 1)')
        with tempfile.TemporaryDirectory() as folder:
            (Path(folder) / 'migrate.py').write_text(OLD_IMAGE_MIGRATE)
            self.assertEqual(self.run_in_app(body, files, ['001_a.sql'], Path(folder)).returncode, 0)

    def test_the_smoke_check_requires_every_track_of_the_entry_in_the_ledger(self):
        body = heredoc('sys.exit(0 if files <= applied else 1)')
        files = {**ENTRY_FILES, 'core/002_x.sql': ''}
        self.assertEqual(self.run_in_app(body, files, ['001_a.sql']).returncode, 1)
        self.assertEqual(self.run_in_app(body, files, ENTRY_LEDGER).returncode, 1)
        self.assertEqual(self.run_in_app(body, files, [*ENTRY_LEDGER, 'core/002_x.sql']).returncode, 0)

    def assert_smoke_passes_without_importing_the_entry(self, scripts):
        """The smoke check also runs in the previous release on a rollback or a restore. That release has the flat root
        files only, no migration_tracks.py, and a migrate.py that migrates when imported."""
        body = heredoc('sys.exit(0 if files <= applied else 1)')
        run = self.run_in_app(body, {'001_a.sql': '', '002_b.sql': ''}, ['001_a.sql', '002_b.sql'], scripts)
        self.assertEqual(run.returncode, 0, run.stderr)
        self.assertEqual(run.sql, ['SELECT name FROM schema_migration'])
        self.assertEqual(self.run_in_app(body, {'001_a.sql': '', '002_b.sql': ''}, ['001_a.sql'], scripts).returncode, 1)

    def test_the_smoke_check_passes_in_an_image_from_before_migration_tracks(self):
        with tempfile.TemporaryDirectory() as folder:
            (Path(folder) / 'migrate.py').write_text(OLD_IMAGE_MIGRATE)
            self.assert_smoke_passes_without_importing_the_entry(Path(folder))

    def test_the_smoke_check_passes_against_the_scripts_of_the_commit_before_migration_tracks(self):
        if not have_commit(BEFORE_TRACKS):
            self.skipTest('a shallow clone does not hold ' + BEFORE_TRACKS)
        with tempfile.TemporaryDirectory() as folder:
            extract(BEFORE_TRACKS, folder, 'scripts')
            self.assertFalse((Path(folder) / 'scripts/migration_tracks.py').exists())
            self.assert_smoke_passes_without_importing_the_entry(Path(folder) / 'scripts')

    def test_the_smoke_check_passes_against_this_checkouts_scripts(self):
        body = heredoc('sys.exit(0 if files <= applied else 1)')
        run = self.run_in_app(body, {**ENTRY_FILES, 'core/002_x.sql': ''}, [*ENTRY_LEDGER, 'core/002_x.sql'])
        self.assertEqual(run.returncode, 0, run.stderr)


class RollbackAcrossTheBaselineTest(unittest.TestCase):
    """S10 adds migrations/core/ and two ledger names. The release before it ignores both: its smoke check and the release gate
    still pass, on a rollback to it and on promoting this one."""
    def test_the_release_before_the_baseline_passes_its_smoke_check_on_the_ledger_this_release_leaves(self):
        if not have_commit(BEFORE_BASELINE):
            self.skipTest('a shallow clone does not hold ' + BEFORE_BASELINE)
        old_files = {path.name: '' for path in (ROOT / 'migrations').glob('*.sql')}
        ledger = [*old_files, 'core/000_baseline.sql', 'core/001_zip_centroids.sql']
        body = heredoc('sys.exit(0 if files <= applied else 1)')
        with tempfile.TemporaryDirectory() as folder:
            extract(BEFORE_BASELINE, folder, 'scripts')
            self.assertTrue((Path(folder) / 'scripts/migration_tracks.py').exists())
            run = DeployTest('run_in_app').run_in_app(body, old_files, ledger, Path(folder) / 'scripts')
            self.assertEqual(run.returncode, 0, run.stderr)
            # It still fails closed on a database missing one of its own files.
            missing = DeployTest('run_in_app').run_in_app(body, old_files, ledger[1:], Path(folder) / 'scripts')
            self.assertEqual(missing.returncode, 1)

    def test_this_releases_smoke_check_requires_the_recorded_core_names_in_the_ledger(self):
        files = {path.name: '' for path in (ROOT / 'migrations').glob('*.sql')}
        files.update({'core/000_baseline.sql': '', 'core/001_zip_centroids.sql': ''})
        body = heredoc('sys.exit(0 if files <= applied else 1)')
        deploy = DeployTest('run_in_app')
        root_only = [name for name in files if '/' not in name]
        self.assertEqual(deploy.run_in_app(body, files, root_only).returncode, 1)
        self.assertEqual(deploy.run_in_app(body, files, [*root_only, 'core/000_baseline.sql', 'core/001_zip_centroids.sql']).returncode, 0)

    def test_the_gate_accepts_this_tree_over_the_release_before_the_baseline_and_refuses_changing_either_core_file(self):
        if not have_commit(BEFORE_BASELINE):
            self.skipTest('a shallow clone does not hold ' + BEFORE_BASELINE)
        with tempfile.TemporaryDirectory() as folder:
            previous = Path(folder) / 'previous'
            previous.mkdir()
            extract(BEFORE_BASELINE, previous, 'migrations')
            self.assertFalse((previous / 'migrations/core').exists())
            release.compatible(previous, ROOT)
            # Once shipped, the core files are as immutable as the root ones.
            candidate = Path(folder) / 'candidate'
            shutil.copytree(ROOT / 'migrations', candidate / 'migrations')
            release.compatible(ROOT, candidate)
            (candidate / 'migrations/core/000_baseline.sql').write_text('-- edited\n')
            with self.assertRaises(release.ReleaseError):
                release.compatible(ROOT, candidate)


class LoneReleaseCopyTest(unittest.TestCase):
    """tests/operations/test_release.py copies only release.py into a scratch repository and runs its gate there. The
    commit checks must still run, and the migration comparison must refuse rather than pass without the track tool."""
    def lone_copy(self, folder):
        (Path(folder) / 'scripts').mkdir(parents=True)
        shutil.copy2(ROOT / 'scripts/release.py', Path(folder) / 'scripts/release.py')
        return Path(folder) / 'scripts/release.py'

    def test_the_gate_reaches_its_commit_check_from_a_lone_copy(self):
        with tempfile.TemporaryDirectory() as folder:
            repo = Path(folder) / 'repo'
            script = self.lone_copy(repo)
            # A commit hook exports GIT_DIR and GIT_INDEX_FILE; git would then init, configure and stage into the real
            # repository instead of the scratch one.
            env = {key: value for key, value in os.environ.items() if not key.startswith('GIT_')}
            def git(*args):
                return subprocess.check_output(['git', *args], cwd=repo, text=True, env=env).strip()
            git('init', '-q', '-b', 'main')
            git('config', 'user.email', 'fixture@example.test')
            git('config', 'user.name', 'Release fixture')
            (repo / 'fixture').write_text('first')
            git('add', '.'); git('commit', '-q', '-m', 'first')
            previous = git('rev-parse', 'HEAD')
            (repo / 'fixture').write_text('second')
            git('add', '.'); git('commit', '-q', '-m', 'second')
            run = subprocess.run([sys.executable, str(script), 'gate', '--commit', previous, '--main-ref', 'refs/heads/main',
                                  '--store', str(Path(folder) / 'releases'), '--admin-url', 'postgresql://localhost/postgres'],
                                 capture_output=True, text=True, env=env)
            self.assertNotEqual(run.returncode, 0)
            self.assertNotIn('ModuleNotFoundError', run.stderr)
            self.assertIn('Exact main commit required', run.stderr)
            self.assertFalse((Path(folder) / 'releases').exists())

    def test_the_migration_comparison_refuses_without_the_track_tool_instead_of_passing(self):
        with tempfile.TemporaryDirectory() as folder:
            script = self.lone_copy(Path(folder) / 'lone')
            old = tree(Path(folder) / 'old', {'001_a.sql': 'a', 'core/001_x.sql': 'x'}).parent
            new = tree(Path(folder) / 'new', {'001_a.sql': 'a', 'core/001_x.sql': 'changed'}).parent
            code = ('import importlib.util, sys; from pathlib import Path\n'
                    f'spec = importlib.util.spec_from_file_location("lone_release", {str(script)!r}); m = importlib.util.module_from_spec(spec)\n'
                    'spec.loader.exec_module(m)\n'
                    'try:\n    m.compatible(Path(sys.argv[1]), Path(sys.argv[2]))\nexcept m.ReleaseError as error:\n    print(error); sys.exit(7)\n')
            run = subprocess.run([sys.executable, '-I', '-c', code, str(old), str(new)], capture_output=True, text=True, cwd=folder)
            self.assertEqual((run.returncode, run.stdout.strip()), (7, 'migration_tracks.py is missing beside release.py; migrations cannot be compared'), run.stderr)


class ToolGlobTest(unittest.TestCase):
    def test_release_compatibility_covers_every_track(self):
        with tempfile.TemporaryDirectory() as folder:
            old = tree(Path(folder) / 'old', {'001_a.sql': 'a', 'core/001_x.sql': 'x'}).parent
            same = tree(Path(folder) / 'same', {'001_a.sql': 'a', 'core/001_x.sql': 'x', 'core/002_y.sql': 'y'}).parent
            changed = tree(Path(folder) / 'changed', {'001_a.sql': 'a', 'core/001_x.sql': 'changed'}).parent
            removed = tree(Path(folder) / 'removed', {'001_a.sql': 'a'}).parent
            release.compatible(old, same)
            for candidate in (changed, removed):
                with self.assertRaises(release.ReleaseError):
                    release.compatible(old, candidate)

    def test_the_local_runtime_reads_each_games_ledger_against_its_own_tracks(self):
        release_runtime = load('release_runtime', 'scripts/release_runtime.py')
        names = lambda track: {f'{track}/{p.name}' if track else p.name for p in (ROOT / 'migrations' / track).glob('*.sql')}
        ledgers = {'pokemon': names('') | names('core'), 'riftbound': names('core') | names('riftbound')}

        class Rows(list):
            def fetchone(self):
                return (True,)  # the ledger table exists

        class Connection:
            def __init__(self, url, **_):
                self.rows = ledgers[url]
            def __enter__(self):
                return self
            def __exit__(self, *_):
                return False
            def execute(self, query):
                return Rows((name,) for name in self.rows)

        def ready(**env):
            release_runtime.require_schema(ROOT, env, sys.executable)
        with mock.patch.object(release_runtime.psycopg, 'connect', Connection):
            ready(DATABASE_URL='pokemon')
            ready(DATABASE_URL='pokemon', RIFTBOUND_DATABASE_URL='riftbound')
            with self.assertRaisesRegex(ValueError, '^Riftbound database .* lacks riftbound/001_'):
                ready(DATABASE_URL='pokemon', RIFTBOUND_DATABASE_URL='pokemon')
            with self.assertRaisesRegex(ValueError, '^Pokémon database .* lacks 001_'):
                ready(DATABASE_URL='riftbound')

    def test_the_local_runtime_refuses_without_a_pokemon_database_or_migrator(self):
        release_runtime = load('release_runtime', 'scripts/release_runtime.py')
        never = mock.Mock(side_effect=AssertionError('no database is read'))
        with tempfile.TemporaryDirectory() as folder, mock.patch.object(release_runtime.psycopg, 'connect', never):
            for env in ({}, {'DATABASE_URL': ''}, {'RIFTBOUND_DATABASE_URL': 'riftbound'}):
                with self.assertRaisesRegex(ValueError, '^DATABASE_URL is not set$'):
                    release_runtime.require_schema(ROOT, env, sys.executable)
            # A release with migration tracks but no migrate.py cannot say what the Pokémon database needs.
            without_migrate = tree(Path(folder), {'001_a.sql': 'SELECT 1;'}).parent
            (without_migrate / 'scripts').mkdir()
            shutil.copy2(ROOT / 'scripts/migration_tracks.py', without_migrate / 'scripts/migration_tracks.py')
            shutil.copy2(ROOT / 'scripts/migrate_riftbound.py', without_migrate / 'scripts/migrate_riftbound.py')
            with self.assertRaisesRegex(ValueError, "^Release migration tracks cannot be read: .*No module named 'migrate'"):
                release_runtime.require_schema(without_migrate, {'DATABASE_URL': 'pokemon', 'RIFTBOUND_DATABASE_URL': 'riftbound'}, sys.executable)

    def test_the_set_code_guardrail_reads_the_pokemon_track_and_a_core_file_cannot_mask_it(self):
        guardrails = load('guardrails', 'scripts/check_guardrails.py')
        tsv = 'sv01\tSVI\tName\tA\n'
        digest = f'-- set_codes.tsv digest: {hashlib.sha256(tsv.encode()).hexdigest()[:16]}\n'
        # 'core/…' sorts after every number, so by name alone it would have been the "newest" digest file, and a stale one.
        STALE = '-- set_codes.tsv digest: 0000000000000000\n'
        self.assertEqual(guardrails.set_code_migration_violations({'161_codes.sql': digest, 'core/001_x.sql': STALE + 'SELECT 1'}, tsv), [])
        self.assertTrue(guardrails.set_code_migration_violations({'core/001_codes.sql': digest}, tsv))


if __name__ == '__main__':
    unittest.main()
