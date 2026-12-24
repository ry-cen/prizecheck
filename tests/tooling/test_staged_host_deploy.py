"""scripts/staged_host_deploy.py, which decides whether a commit runs the host deploy script's tests. It runs here as the
pre-commit hook runs it, in a temporary repository whose `guardrails:host-deploy` is a fake that logs what it was given."""
import ast
import importlib.util
import json
import os
from pathlib import Path
import re
import shutil
import signal
import subprocess
import sys
import tempfile
import time
import unittest

ROOT = Path(__file__).resolve().parents[2]
SCRIPT = ROOT / 'scripts/staged_host_deploy.py'
CHECK = 'npm run guardrails:host-deploy'
COMPOSE = 'compose.deploy.yml'
UNIT = 'deploy/host/some.service'
UNAFFECTED = 'nothing staged affects them'
ALREADY_PASSED = 'they already passed for this staged content'

# Logs its label (from package.json), folder, the compose file and how many GIT_* variables it got, then exits as told.
FAKE = '''printf '%s|%s|%s|%s\\n' "$1" "$(pwd -P)" "$(cat compose.deploy.yml)" "$(env | grep -c '^GIT_')" >> OUTSIDE/log
[ -e OUTSIDE/meanwhile ] && sh OUTSIDE/meanwhile
[ "$(cat OUTSIDE/exit)" = hang ] && exec sleep 60
exit "$(cat OUTSIDE/exit)"
'''


class StagedHostDeployTest(unittest.TestCase):
    def setUp(self):
        scratch = tempfile.TemporaryDirectory()
        self.addCleanup(scratch.cleanup)
        self.outside = Path(os.path.realpath(scratch.name))
        self.exports = self.outside / 'tmp'
        self.exports.mkdir()
        # The hook that runs these tests exports GIT_DIR and GIT_INDEX_FILE; git must not follow them from here.
        self.env = {key: value for key, value in os.environ.items() if not key.startswith('GIT_')}
        self.env.update(GIT_CONFIG_GLOBAL=os.devnull, GIT_CEILING_DIRECTORIES=str(self.outside), TMPDIR=str(self.exports))
        (self.outside / 'fake.sh').write_text(FAKE.replace('OUTSIDE', f"'{self.outside}'"))
        self.fake_exits(0)
        self.repo = self.outside / 'repo'
        for name, text in ((COMPOSE, 'one'), (UNIT, 'unit'), ('README.md', 'readme'), ('.gitignore', 'node_modules/\n.venv/\n'),
                           ('package.json', self.package('committed'))):
            self.write(name, text)
        (self.repo / 'scripts').mkdir()
        shutil.copy(SCRIPT, self.repo / 'scripts')
        self.install(self.repo)
        self.git('init', '-q', '-b', 'main')
        self.git('add', '.')
        self.git('commit', '-q', '-m', 'base')

    def package(self, label):
        return json.dumps({'scripts': {'test:fast': '.venv/bin/python scripts/staged_host_deploy.py',
                                       'guardrails:host-deploy': f"sh '{self.outside}/fake.sh' {label}"}})

    def install(self, checkout):
        (checkout / 'node_modules').mkdir()
        (checkout / '.venv/bin').mkdir(parents=True)
        (checkout / '.venv/bin/python').symlink_to(sys.executable)

    def write(self, name, text, checkout=None):
        path = (checkout or self.repo) / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text)

    def stage(self, name, text, checkout=None):
        self.write(name, text, checkout)
        self.git('add', name, cwd=checkout)

    def git(self, *args, cwd=None):
        return subprocess.run(['git', '-c', 'user.name=t', '-c', 'user.email=t@example.test', *args], cwd=cwd or self.repo,
                              env=self.env, check=True, capture_output=True, text=True).stdout

    def fake_exits(self, how):
        (self.outside / 'exit').write_text(str(how))

    def runs(self):
        """What the fake logged since the last call: (label, folder, compose file, GIT_* count) per run."""
        log = self.outside / 'log'
        lines = log.read_text().splitlines() if log.exists() else []
        log.unlink(missing_ok=True)
        return [tuple(line.split('|')) for line in lines]

    def record(self, checkout=None):
        checkout = checkout or self.repo
        return checkout / self.git('rev-parse', '--git-path', 'host-deploy-passed', cwd=checkout).strip()

    def script(self, checkout=None):
        return subprocess.run(['.venv/bin/python', 'scripts/staged_host_deploy.py'], cwd=checkout or self.repo, env=self.env,
                              capture_output=True, text=True)

    def assert_runs(self, content, checkout=None):
        """One run, on an export that is gone afterwards and holds `content`; its exit code is the script's."""
        result = self.script(checkout)
        (_, folder, seen, git_variables), = self.runs()
        self.assertEqual((seen, git_variables), (content, '0'))
        self.assertEqual(Path(folder).parent, self.exports)
        self.assertFalse(Path(folder).exists())
        self.assertEqual(result.returncode, int((self.outside / 'exit').read_text()), result.stderr)

    def assert_skips(self, reason, checkout=None):
        result = self.script(checkout)
        self.assertEqual((self.runs(), result.returncode, result.stderr), ([], 0, ''))
        self.assertEqual(result.stdout.count('\n'), 1, result.stdout)
        self.assertIn(reason, result.stdout)
        self.assertIn(CHECK, result.stdout)

    def test_only_a_staged_change_to_a_file_the_tests_use_runs_them(self):
        self.assert_skips(UNAFFECTED)
        self.stage('README.md', 'changed')
        self.assert_skips(UNAFFECTED)
        self.stage(COMPOSE, 'two')
        self.assert_runs('two')

    def test_a_deleted_file_runs_them(self):
        self.git('rm', '-q', UNIT)
        self.assert_runs('one')

    def test_a_changed_mode_runs_them_even_after_the_same_content_passed(self):
        self.stage(COMPOSE, 'two')
        self.assert_runs('two')
        self.git('update-index', '--chmod=+x', UNIT)
        self.assert_runs('two')

    def test_a_file_hidden_from_the_working_tree_is_still_exported(self):
        self.stage(COMPOSE, 'two')
        self.git('update-index', '--skip-worktree', COMPOSE)
        self.assert_runs('two')

    def test_content_that_passed_is_not_tested_again(self):
        self.stage(COMPOSE, 'two')
        self.assert_runs('two')
        self.assert_skips(ALREADY_PASSED)
        self.stage('README.md', 'changed')
        self.assert_skips(ALREADY_PASSED)
        self.stage(COMPOSE, 'three')
        self.assert_runs('three')
        self.stage(COMPOSE, 'two')
        self.assert_skips(ALREADY_PASSED)
        self.assertNotIn('host-deploy-passed', self.git('status', '--porcelain'))

    def test_a_failure_is_returned_and_runs_again(self):
        self.stage(COMPOSE, 'two')
        self.fake_exits(3)
        self.assert_runs('two')
        self.assert_runs('two')
        self.fake_exits(0)
        self.assert_runs('two')
        self.assert_skips(ALREADY_PASSED)

    def test_a_stopped_run_records_nothing(self):
        self.stage(COMPOSE, 'two')
        for stop in (signal.SIGINT, signal.SIGKILL):
            with self.subTest(stop=stop.name):
                self.fake_exits('hang')
                # Its own process group, stopped whole as Ctrl-C does. A background shell's children ignore SIGINT: undo that.
                process = subprocess.Popen(['.venv/bin/python', 'scripts/staged_host_deploy.py'], cwd=self.repo, env=self.env,
                                           stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, start_new_session=True,
                                           preexec_fn=lambda: signal.signal(signal.SIGINT, signal.SIG_DFL))
                deadline = time.monotonic() + 30
                while not (self.outside / 'log').exists() and time.monotonic() < deadline:
                    time.sleep(0.05)
                os.killpg(process.pid, stop)
                self.assertNotEqual(process.wait(30), 0)
                self.assertEqual(len(self.runs()), 1)
                self.assertFalse(self.record().exists())
        self.fake_exits(0)
        self.assert_runs('two')

    def test_the_staged_content_counts_and_not_the_working_tree(self):
        self.write(COMPOSE, 'unstaged')
        self.assert_skips(UNAFFECTED)
        self.stage(COMPOSE, 'staged')
        self.write(COMPOSE, 'one')  # back to HEAD's content, in the working tree only
        self.assert_runs('staged')

    def test_content_staged_while_the_tests_run_stops_the_commit_and_is_tested_next(self):
        self.install_hook()
        self.stage(COMPOSE, 'two')
        meanwhile = self.outside / 'meanwhile'
        meanwhile.write_text(f"cd '{self.repo}' && echo three > {COMPOSE} && git add {COMPOSE}\n")
        with self.assertRaises(subprocess.CalledProcessError) as stopped:
            self.git('commit', '-q', '-m', 'two')
        self.assertIn('Commit again', stopped.exception.stdout + stopped.exception.stderr)
        meanwhile.unlink()
        self.git('commit', '-q', '-m', 'three')
        self.assertEqual([run[2] for run in self.runs()], ['two', 'three'])
        self.stage(COMPOSE, 'two')  # what the stopped commit tested did pass
        self.assert_skips(ALREADY_PASSED)

    def test_content_staged_during_the_export_stops_the_commit(self):
        real, shim = shutil.which('git'), self.outside / 'bin/git'
        shim.parent.mkdir()
        shim.write_text(f"#!/bin/sh\n'{real}' \"$@\" || exit\n"
                        f"[ \"$1\" = checkout-index ] || exit 0\necho three > {COMPOSE} && '{real}' add {COMPOSE}\n")
        shim.chmod(0o755)
        self.stage(COMPOSE, 'two')
        self.env['PATH'] = f'{shim.parent}:{self.env["PATH"]}'
        result = self.script()
        self.assertEqual((self.runs(), result.returncode), ([], 1))
        self.assertIn('Commit again', result.stdout)
        self.assertFalse(self.record().exists())

    def test_npm_runs_the_exported_package_json(self):
        # `npm run test:fast` exports npm_* variables that name this repository; the inner npm must not go back to it.
        self.stage('package.json', self.package('staged'))
        self.write('package.json', self.package('unstaged'))
        subprocess.run(['npm', 'run', 'test:fast'], cwd=self.repo, env=self.env, check=True, capture_output=True)
        (label, folder, _, _), = self.runs()
        self.assertEqual((label, Path(folder).parent), ('staged', self.exports))

    def install_hook(self):
        hook = self.repo / '.git/hooks/pre-commit'
        hook.parent.mkdir(exist_ok=True)
        hook.write_text('#!/bin/sh\nnpm run test:fast\n')
        hook.chmod(0o755)

    def test_a_commit_that_builds_its_own_index_is_judged_by_that_index(self):
        self.install_hook()
        self.write(COMPOSE, 'all')
        self.git('commit', '-q', '-a', '-m', 'all')
        self.assertEqual([run[2] for run in self.runs()], ['all'])
        self.write(COMPOSE, 'path')
        self.git('commit', '-q', '-m', 'path', COMPOSE)
        self.assertEqual([run[2] for run in self.runs()], ['path'])
        self.stage(COMPOSE, 'staged but not in this commit')
        self.write('README.md', 'changed')
        self.git('commit', '-q', '-m', 'readme', 'README.md')
        self.assertEqual(self.runs(), [])

    def test_a_linked_worktree_keeps_its_own_record(self):
        self.install_hook()
        self.stage(COMPOSE, 'two')
        self.assert_runs('two')
        linked = self.outside / 'linked'
        self.git('worktree', 'add', '-q', str(linked))
        self.install(linked)
        self.stage(COMPOSE, 'two', linked)
        self.assert_runs('two', linked)
        self.assert_skips(ALREADY_PASSED, linked)
        self.stage(COMPOSE, 'three', linked)
        self.git('commit', '-q', '-m', 'three', cwd=linked)
        self.assertEqual([run[2] for run in self.runs()], ['three'])
        self.assertEqual(self.git('status', '--porcelain', cwd=linked), '')
        self.assertEqual([len(self.record(checkout).read_text().splitlines()) for checkout in (self.repo, linked)], [1, 2])

    def test_when_git_cannot_answer_the_tests_run_on_the_working_tree_and_nothing_is_recorded(self):
        def unborn():
            self.git('symbolic-ref', 'HEAD', 'refs/heads/unborn')

        def broken_index():
            self.git('symbolic-ref', 'HEAD', 'refs/heads/main')
            (self.repo / '.git/index').write_text('broken')

        def no_repository():
            shutil.rmtree(self.repo / '.git')

        self.stage(COMPOSE, 'two')
        record = self.record()
        for state in (unborn, broken_index, no_repository):
            state()
            for code in (0, 3):
                with self.subTest(state=state.__name__, code=code):
                    self.fake_exits(code)
                    result = self.script()
                    self.assertEqual([run[1] for run in self.runs()], [str(self.repo)])
                    self.assertEqual(result.returncode, code)
                    self.assertIn('no pass recorded', result.stdout)
                    self.assertFalse(record.exists())

    def test_a_pass_that_cannot_be_recorded_is_still_a_pass(self):
        self.stage(COMPOSE, 'two')
        self.record().symlink_to(self.outside / 'missing/record')
        result = self.script()
        self.assertEqual((len(self.runs()), result.returncode), (1, 0))
        self.assertIn('the pass was not recorded', result.stdout)


class RelevantFilesTest(unittest.TestCase):
    """RELEVANT, read against this repository: a file the host deploy tests start to use must join it."""

    @classmethod
    def setUpClass(cls):
        spec = importlib.util.spec_from_file_location('staged_host_deploy', SCRIPT)
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        cls.relevant = module.RELEVANT

    def assert_covered(self, paths):
        self.assertTrue(paths)
        missing = {path for path in paths if not any(f'{path}/'.startswith(f'{entry}/') for entry in self.relevant)}
        self.assertEqual(missing, set(), 'add these to RELEVANT in scripts/staged_host_deploy.py')

    def test_every_entry_exists(self):
        self.assertEqual([entry for entry in self.relevant if not (ROOT / entry).exists()], [])

    def test_what_installs_the_packages_and_what_decides_are_covered(self):
        self.assert_covered({'api/requirements.txt', 'package.json', 'package-lock.json', '.husky/pre-commit',
                             'scripts/staged_host_deploy.py', 'tests/tooling/test_host_deploy_script.py'})

    def test_the_files_the_tests_name_are_covered(self):
        text = (ROOT / 'tests/tooling/test_host_deploy_script.py').read_text()
        # `ROOT / '...'`, up to the first placeholder of an f-string, and the script the fake Docker runs from ROOT.
        named = set(re.findall(r"ROOT / f?'([^'{]+)", text)) | set(re.findall(r"env\['FAKE_GRANTS_REAL'\] \+ '/([^':]+\.py)'", text))
        for loop in ast.walk(ast.parse(text)):  # for name in ('...', '...'): ... ROOT / name
            if isinstance(loop, ast.For) and isinstance(loop.target, ast.Name) and f'ROOT / {loop.target.id})' in ast.unparse(loop):
                named |= {node.value for node in ast.walk(loop.iter) if isinstance(node, ast.Constant)}
        self.assertLessEqual({'compose.riftbound.yml', 'scripts/staging_clone.py'}, named)
        self.assert_covered({path for path in named if not path.startswith('node_modules/')})

    def reachable(self, start, imports):
        found, queue = set(), list(start)
        while queue:
            path = queue.pop()
            if path not in found:
                found.add(path)
                queue += imports(ROOT / path)
        return found

    def test_what_the_signup_module_imports_is_covered(self):
        def imports(path):
            names = re.findall(r'''(?:from|import)\s*\(?\s*["'](\.[^"']+)["']''', path.read_text())
            return [os.path.relpath((path.parent / name).with_suffix('.ts').resolve(), ROOT) for name in names]

        self.assert_covered(self.reachable(['auth/src/signup.ts'], imports))

    def test_what_the_scripts_import_is_covered(self):
        def imports(path):
            names = []
            for node in ast.walk(ast.parse(path.read_text())):
                names += [alias.name for alias in node.names] if isinstance(node, ast.Import) else []
                names += [node.module] if isinstance(node, ast.ImportFrom) else []
            return [f'scripts/{name}.py' for name in names if (ROOT / f'scripts/{name}.py').exists()]

        self.assert_covered(self.reachable(['scripts/staging_clone.py', 'scripts/local_test_db.py'], imports))


if __name__ == '__main__':
    unittest.main()
