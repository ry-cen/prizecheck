import contextlib
import importlib.util
import io
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest import mock

ROOT = Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location('move_modules', ROOT / 'scripts/move_modules.py')
move = importlib.util.module_from_spec(spec)
spec.loader.exec_module(move)

WEB = {
    'web/src/Price.tsx': ('import { b } from "./b";\nimport "./style.css";\nimport { L } from "./lib";\n'
                          'export const w = new URL("./worker.ts", import.meta.url);\nexport const Price = b + L;\n'),
    'web/src/Price.test.tsx': ('import { vi } from "vitest";\nvi.mock("./b", () => ({ b: 2 }));\n'
                               'import { Price } from "./Price";\nconst real = await vi.importActual("./Price");\n'),
    'web/src/Price.local.test.ts': 'import { Price } from "./Price.tsx";\n',
    'web/src/b.ts': 'export const b = 1;\n',
    'web/src/style.css': 'body {}\n',
    'web/src/worker.ts': 'export {};\n',
    'web/src/lib/index.ts': 'export const L = 1;\n',
    'web/src/user.ts': ('import { Price } from "./Price";\n'
                        "import { Price as P2 } from './Price.tsx';\n"
                        'export * from "./Price";\n'
                        'export const lazy = () => import("./Price");\n'
                        'export type T = typeof import("./Price");\n'
                        'const r = require("./Price");\n'
                        'import x = require("./Price");\n'
                        'export const u = new URL("./Price.tsx?url", import.meta.url);\n'
                        'export const price = "🙂"; import { Price as P3 } from "./Price";\n'),
    'web/src/games/pokemon/formats.ts': 'export const F = 1;\n',
    'web/tests/price.spec.ts': ('import { Price } from "../src/Price";\nconst path = "/src/Price.tsx";\n'
                                'export const load = (p: string) => import(p);\n'),
    'web/index.html': '<script type="module" src="/src/Price.tsx"></script>\n',
    'vitest.config.ts': 'export default { include: ["web/src/Price.test.tsx", "web/src/lib/**/*.test.ts"] };\n',
    'scripts/web_boundary_allowlist.txt': 'web/src/Price.tsx -> web/src/games/pokemon/formats.ts\n',
    'docs/prices.md': 'The client (`web/src/Price.tsx`) asks once.\nThe `Price` component and Price.tsx.\n',
}

PYTHON = {
    'api/app/__init__.py': '',
    'api/app/db.py': 'def connect():\n    return 1\n',
    'api/app/alpha.py': ('"""Alpha, in api/app/alpha.py."""\nfrom .db import connect\nfrom . import db\n'
                         'from app.db import connect as c2\nthing = 1\n'),
    'api/app/beta.py': ('from .alpha import thing\nfrom . import alpha, db\nfrom app import alpha as a\n'
                        'from app.pkg.inner import x\n'),
    'api/app/core/__init__.py': '',
    'api/app/core/trading/existing.py': 'from app.alpha import thing\n',
    'api/app/pkg/__init__.py': 'from .inner import x\n',
    'api/app/pkg/inner.py': 'from ..alpha import thing\nx = thing\n',
    'api/tests/test_alpha.py': ('import importlib\nimport app.alpha\nimport app.alpha as al\n'
                                'from app.alpha import thing\n\n\ndef test(monkeypatch):\n'
                                '    monkeypatch.setattr("app.alpha.thing", 2)  # patches app.alpha\n'
                                '    importlib.import_module("app.alpha")\n'
                                '    mock_target = f"app.alpha:{thing}"\n'
                                '    return app.alpha.thing, mock_target\n'),
    'scripts/python_module_owners.txt': ('# owners\napp core\napp.alpha core\napp.beta core\napp.db core\n'
                                         'app.pkg core\napp.pkg.inner core\n'),
    'scripts/python_boundary_allowlist.txt': '[edges]\n\n[sql]\napp.alpha: owner_binding\n',
    'scripts/python_architecture_rules.py': "ALLOWED = {('app', 'alpha'), ('app.alpha', 'thing'), ('app', 'db')}\n",
    'scripts/check_guardrails.py': "FILES = ['api/app/alpha.py', 'api/app/pkg/inner.py']\n",
    'deploy/run.sh': 'python -m app.alpha\n',
}


def git_free_environ():
    """os.environ without GIT_*: under a git hook GIT_DIR and GIT_INDEX_FILE point at the real repository, and a
    fixture's `git init` there sets the shared repository to bare (#281). The user's global and system config are left
    out too."""
    env = {key: value for key, value in os.environ.items() if not key.startswith('GIT_')}
    return dict(env, GIT_CONFIG_GLOBAL=os.devnull, GIT_CONFIG_NOSYSTEM='1')


def git(root, *args):
    return subprocess.run(['git', '-C', str(root), *args], check=True, capture_output=True, text=True,
                          env=git_free_environ()).stdout


class Fixture:
    def __init__(self, files):
        self.directory = tempfile.TemporaryDirectory()
        self.root = Path(self.directory.name)
        for path, text in files.items():
            (self.root / path).parent.mkdir(parents=True, exist_ok=True)
            (self.root / path).write_text(text)
        git(self.root, 'init', '-q')
        git(self.root, 'add', '-A')
        git(self.root, '-c', 'user.name=t', '-c', 'user.email=t@example.test', '-c', 'core.hooksPath=/dev/null',
            'commit', '-qm', 'fixture')

    def run(self, *args):
        out, err = io.StringIO(), io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            code = move.main(['--root', str(self.root), *args])
        return code, out.getvalue(), err.getvalue()

    def manifest(self, text, name='wave.moves'):
        (self.root / name).write_text(text)
        return str(self.root / name)

    def read(self, path):
        return (self.root / path).read_text()

    def exists(self, path):
        return (self.root / path).exists()

    def snapshot(self):
        return {p.relative_to(self.root).as_posix(): p.read_bytes() for p in sorted(self.root.rglob('*'))
                if p.is_file() and '.git' not in p.relative_to(self.root).parts}

    def status(self):
        return git(self.root, 'status', '--porcelain')

    def index(self):
        return git(self.root, 'ls-files').split()


class WebMoveTest(unittest.TestCase):
    def setUp(self):
        self.tree = Fixture(WEB)
        self.addCleanup(self.tree.directory.cleanup)
        self.code, self.out, self.err = self.tree.run('web/src/Price.tsx', 'web/src/games/pokemon/Price.tsx')

    def test_the_file_and_its_sibling_tests_move_and_are_staged_as_renames(self):
        self.assertEqual((self.code, self.err), (0, ''))
        for old in ('web/src/Price.tsx', 'web/src/Price.test.tsx', 'web/src/Price.local.test.ts'):
            self.assertFalse(self.tree.exists(old))
        self.assertTrue(self.tree.exists('web/src/games/pokemon/Price.test.tsx'))
        self.assertTrue(self.tree.exists('web/src/games/pokemon/Price.local.test.ts'))
        index = self.tree.index()
        self.assertIn('web/src/games/pokemon/Price.tsx', index)
        self.assertNotIn('web/src/Price.tsx', index)
        self.assertIn('R  web/src/Price.test.tsx -> web/src/games/pokemon/Price.test.tsx', self.tree.status())

    def test_the_moved_file_reads_its_neighbours_from_its_new_place(self):
        self.assertEqual(self.tree.read('web/src/games/pokemon/Price.tsx'),
                         'import { b } from "../../b";\nimport "../../style.css";\nimport { L } from "../../lib";\n'
                         'export const w = new URL("../../worker.ts", import.meta.url);\nexport const Price = b + L;\n')

    def test_moved_tests_keep_references_to_each_other_and_mock_from_the_new_place(self):
        self.assertEqual(self.tree.read('web/src/games/pokemon/Price.test.tsx'),
                         'import { vi } from "vitest";\nvi.mock("../../b", () => ({ b: 2 }));\n'
                         'import { Price } from "./Price";\nconst real = await vi.importActual("./Price");\n')
        self.assertEqual(self.tree.read('web/src/games/pokemon/Price.local.test.ts'),
                         'import { Price } from "./Price.tsx";\n')

    def test_every_reference_kind_in_an_importer_follows_with_its_quotes_extension_and_query(self):
        self.assertEqual(self.tree.read('web/src/user.ts'),
                         'import { Price } from "./games/pokemon/Price";\n'
                         "import { Price as P2 } from './games/pokemon/Price.tsx';\n"
                         'export * from "./games/pokemon/Price";\n'
                         'export const lazy = () => import("./games/pokemon/Price");\n'
                         'export type T = typeof import("./games/pokemon/Price");\n'
                         'const r = require("./games/pokemon/Price");\n'
                         'import x = require("./games/pokemon/Price");\n'
                         'export const u = new URL("./games/pokemon/Price.tsx?url", import.meta.url);\n'
                         'export const price = "🙂"; import { Price as P3 } from "./games/pokemon/Price";\n')

    def test_specs_served_paths_configs_allow_list_and_docs_follow(self):
        self.assertEqual(self.tree.read('web/tests/price.spec.ts'),
                         'import { Price } from "../src/games/pokemon/Price";\n'
                         'const path = "/src/games/pokemon/Price.tsx";\n'
                         'export const load = (p: string) => import(p);\n')
        self.assertEqual(self.tree.read('web/index.html'),
                         '<script type="module" src="/src/games/pokemon/Price.tsx"></script>\n')
        self.assertIn('"web/src/games/pokemon/Price.test.tsx", "web/src/lib/**/*.test.ts"',
                      self.tree.read('vitest.config.ts'))
        self.assertEqual(self.tree.read('scripts/web_boundary_allowlist.txt'),
                         'web/src/games/pokemon/Price.tsx -> web/src/games/pokemon/formats.ts\n')
        self.assertTrue(self.tree.read('docs/prices.md').startswith('The client (`web/src/games/pokemon/Price.tsx`)'))

    def test_it_lists_the_doc_mentions_it_left_and_the_follow_up_commands(self):
        self.assertIn('docs/prices.md:2: `Price`', self.out)
        self.assertIn('docs/prices.md:2: Price.tsx', self.out)
        self.assertNotIn('docs/prices.md:1', self.out)
        self.assertIn('npm run check', self.out)
        self.assertIn('npx vitest run web/src/games/pokemon/Price.local.test.ts web/src/games/pokemon/Price.test.tsx',
                      self.out)

    def test_an_untracked_file_is_left_alone(self):
        tree = Fixture(WEB)
        self.addCleanup(tree.directory.cleanup)
        (tree.root / 'notes.md').write_text('See web/src/Price.tsx.\n')
        self.assertEqual(tree.run('web/src/Price.tsx', 'web/src/games/pokemon/Price.tsx')[0], 0)
        self.assertEqual(tree.read('notes.md'), 'See web/src/Price.tsx.\n')

    def test_a_rerun_and_a_check_change_nothing(self):
        before = self.tree.snapshot()
        self.assertEqual(self.tree.run('web/src/Price.tsx', 'web/src/games/pokemon/Price.tsx')[0], 0)
        self.assertEqual(self.tree.run('--check', 'web/src/Price.tsx', 'web/src/games/pokemon/Price.tsx')[0], 0)
        self.assertEqual(self.tree.snapshot(), before)


class WebFolderTest(unittest.TestCase):
    def test_a_folder_moves_whole_and_a_folder_import_keeps_its_form(self):
        tree = Fixture(WEB)
        self.addCleanup(tree.directory.cleanup)
        manifest = tree.manifest('# lib is Pokémon-only\nweb/src/lib -> web/src/games/pokemon/lib\n')
        code, out, err = tree.run(manifest)
        self.assertEqual((code, err), (0, ''))
        self.assertTrue(tree.exists('web/src/games/pokemon/lib/index.ts'))
        self.assertFalse(tree.exists('web/src/lib'))
        self.assertIn('import { L } from "./games/pokemon/lib";', tree.read('web/src/Price.tsx'))
        self.assertIn('"web/src/games/pokemon/lib/**/*.test.ts"', tree.read('vitest.config.ts'))
        self.assertIn('web/src/lib -> web/src/games/pokemon/lib', tree.read('wave.moves'))


class WebOwnersTest(unittest.TestCase):
    OWNERS = '# Pokémon\'s\nweb/src/Price.tsx\nweb/src/b.ts\nweb/src/lib/\n'

    def moved(self, manifest, files=None):
        tree = Fixture({**WEB, **(files or {}), 'scripts/web_module_owners.txt': self.OWNERS})
        self.addCleanup(tree.directory.cleanup)
        code, _, err = tree.run(tree.manifest(manifest))
        self.assertEqual((code, err), (0, ''))
        owners = tree.read('scripts/web_module_owners.txt')
        self.assertEqual(tree.run(tree.manifest(manifest))[0], 0)
        self.assertEqual(tree.read('scripts/web_module_owners.txt'), owners)
        return owners

    def test_lines_that_move_into_pokemon_drop_and_the_rest_stay(self):
        self.assertEqual(self.moved('web/src/Price.tsx -> web/src/games/pokemon/Price.tsx\n'
                                    'web/src/lib -> web/src/games/pokemon/lib\n'),
                         '# Pokémon\'s\nweb/src/b.ts\n')

    def test_a_folder_line_stays_while_it_holds_a_file_and_drops_when_it_holds_none(self):
        extra = {'web/src/lib/extra.ts': 'export const E = 1;\n'}
        self.assertEqual(self.moved('web/src/lib/index.ts -> web/src/games/pokemon/lib/index.ts\n', extra),
                         self.OWNERS)
        self.assertEqual(self.moved('web/src/lib/index.ts -> web/src/games/pokemon/lib/index.ts\n'
                                    'web/src/lib/extra.ts -> web/src/games/pokemon/lib/extra.ts\n', extra),
                         '# Pokémon\'s\nweb/src/Price.tsx\nweb/src/b.ts\n')

    def test_a_line_that_moves_elsewhere_is_rewritten(self):
        self.assertEqual(self.moved('web/src/Price.tsx -> web/src/pricing/Price.tsx\nweb/src/lib -> web/src/library\n'),
                         '# Pokémon\'s\nweb/src/pricing/Price.tsx\nweb/src/b.ts\nweb/src/library/\n')


class PythonMoveTest(unittest.TestCase):
    def setUp(self):
        self.tree = Fixture(PYTHON)
        self.addCleanup(self.tree.directory.cleanup)
        manifest = self.tree.manifest('app.alpha -> app.core.trading.alpha\n')
        self.code, self.out, self.err = self.tree.run(manifest)

    def test_the_module_moves_and_its_relative_imports_start_from_its_new_package(self):
        self.assertEqual((self.code, self.err), (0, ''))
        self.assertFalse(self.tree.exists('api/app/alpha.py'))
        self.assertEqual(self.tree.read('api/app/core/trading/alpha.py'),
                         '"""Alpha, in api/app/core/trading/alpha.py."""\nfrom ...db import connect\n'
                         'from ... import db\nfrom app.db import connect as c2\nthing = 1\n')

    def test_relative_absolute_and_from_app_imports_follow_and_a_mixed_import_splits(self):
        self.assertEqual(self.tree.read('api/app/beta.py'),
                         'from .core.trading.alpha import thing\nfrom .core.trading import alpha\nfrom . import db\n'
                         'from app.core.trading import alpha as a\nfrom app.pkg.inner import x\n')
        self.assertEqual(self.tree.read('api/app/pkg/inner.py'), 'from ..core.trading.alpha import thing\nx = thing\n')
        self.assertEqual(self.tree.read('api/app/core/trading/existing.py'),
                         'from app.core.trading.alpha import thing\n')

    def test_plain_imports_attribute_chains_patch_targets_and_comments_follow(self):
        self.assertEqual(self.tree.read('api/tests/test_alpha.py'),
                         'import importlib\nimport app.core.trading.alpha\nimport app.core.trading.alpha as al\n'
                         'from app.core.trading.alpha import thing\n\n\ndef test(monkeypatch):\n'
                         '    monkeypatch.setattr("app.core.trading.alpha.thing", 2)'
                         '  # patches app.core.trading.alpha\n'
                         '    importlib.import_module("app.core.trading.alpha")\n'
                         '    mock_target = f"app.core.trading.alpha:{thing}"\n'
                         '    return app.core.trading.alpha.thing, mock_target\n')

    def test_the_guardrail_files_and_deploy_scripts_follow(self):
        self.assertEqual(self.tree.read('scripts/python_module_owners.txt'),
                         '# owners\napp core\napp.beta core\napp.db core\napp.pkg core\napp.pkg.inner core\n')
        self.assertEqual(self.tree.read('scripts/python_boundary_allowlist.txt'),
                         '[edges]\n\n[sql]\napp.core.trading.alpha: owner_binding\n')
        self.assertEqual(self.tree.read('scripts/python_architecture_rules.py'),
                         "ALLOWED = {('app.core.trading', 'alpha'), ('app.core.trading.alpha', 'thing'), "
                         "('app', 'db')}\n")
        self.assertEqual(self.tree.read('scripts/check_guardrails.py'),
                         "FILES = ['api/app/core/trading/alpha.py', 'api/app/pkg/inner.py']\n")
        self.assertEqual(self.tree.read('deploy/run.sh'), 'python -m app.core.trading.alpha\n')

    def test_a_rerun_is_a_no_op(self):
        before = self.tree.snapshot()
        code, out, _ = self.tree.run(str(self.tree.root / 'wave.moves'))
        self.assertEqual(code, 0)
        self.assertIn('Nothing to do', out)
        self.assertEqual(self.tree.snapshot(), before)


class PythonPackageTest(unittest.TestCase):
    def test_a_package_moves_whole_and_its_owner_lines_drop(self):
        tree = Fixture(PYTHON)
        self.addCleanup(tree.directory.cleanup)
        code, _, err = tree.run('api/app/pkg', 'api/app/core/pkg')
        self.assertEqual((code, err), (0, ''))
        self.assertFalse(tree.exists('api/app/pkg'))
        self.assertEqual(tree.read('api/app/core/pkg/__init__.py'), 'from .inner import x\n')
        self.assertEqual(tree.read('api/app/core/pkg/inner.py'), 'from ...alpha import thing\nx = thing\n')
        self.assertIn('from app.core.pkg.inner import x\n', tree.read('api/app/beta.py'))
        self.assertEqual(tree.read('scripts/check_guardrails.py'),
                         "FILES = ['api/app/alpha.py', 'api/app/core/pkg/inner.py']\n")
        self.assertNotIn('app.pkg', tree.read('scripts/python_module_owners.txt'))


class ShimTest(unittest.TestCase):
    def test_a_shim_line_leaves_a_root_alias_and_reruns_cleanly(self):
        files = dict(PYTHON)
        files['scripts/python_module_owners.txt'] = files['scripts/python_module_owners.txt'].replace(
            'app.beta core', 'app.beta pokemon')
        tree = Fixture(files)
        self.addCleanup(tree.directory.cleanup)
        manifest = tree.manifest('app.beta -> app.games.pokemon.beta shim: the host cron runs python -m app.beta\n')
        self.assertEqual(tree.run(manifest)[0], 0)
        self.assertEqual(tree.read('api/app/beta.py'),
                         '"""Compatibility shim: the module lives in app.games.pokemon.beta. the host cron runs '
                         'python -m app.beta"""\nimport runpy\nimport sys\n\nif __name__ == "__main__":\n'
                         '    runpy.run_module("app.games.pokemon.beta", run_name="__main__", alter_sys=True)\n'
                         'else:\n    from app.games.pokemon import beta\n\n    sys.modules[__name__] = beta\n')
        self.assertIn('from ...alpha import thing', tree.read('api/app/games/pokemon/beta.py'))
        self.assertIn('\napp.beta root\n', tree.read('scripts/python_module_owners.txt'))
        before = tree.snapshot()
        self.assertEqual(tree.run(manifest)[0], 0)
        self.assertEqual(tree.snapshot(), before)

    def job_tree(self):
        job = ('import sys\n\n\ndef main():\n    print("ran", __name__)\n    return 3\n\n\n'
               'if __name__ == "__main__":\n    sys.exit(main())\n')
        files = {**PYTHON, 'api/app/job.py': job}
        tree = Fixture(files)
        self.addCleanup(tree.directory.cleanup)
        return tree, tree.manifest('app.job -> app.games.pokemon.job shim: the host cron runs python -m app.job\n')

    def python(self, tree, *args):
        return subprocess.run([sys.executable, *args], cwd=tree.root / 'api', capture_output=True, text=True,
                              env=dict(git_free_environ(), PYTHONPATH=''))

    def test_python_m_on_the_old_name_runs_the_module_and_an_import_is_the_module_itself(self):
        tree, manifest = self.job_tree()
        self.assertEqual(tree.run(manifest)[0], 0)
        ran = self.python(tree, '-m', 'app.job')
        self.assertEqual((ran.returncode, ran.stdout), (3, 'ran __main__\n'))
        imported = self.python(tree, '-c', 'import app.job, app.games.pokemon.job as j; print(app.job is j, j.main())')
        self.assertEqual(imported.stdout, 'ran app.games.pokemon.job\nTrue 3\n')

    def test_a_shim_wave_stopped_before_staging_restages_on_rerun(self):
        clean, manifest = self.job_tree()
        self.assertEqual(clean.run(manifest)[0], 0)
        tree, manifest = self.job_tree()
        real = subprocess.run

        def stop_at_add(command, *args, **kwargs):
            if 'add' in command:
                raise KeyboardInterrupt
            return real(command, *args, **kwargs)

        with mock.patch.object(move.subprocess, 'run', stop_at_add), self.assertRaises(KeyboardInterrupt):
            tree.run(manifest)
        self.assertEqual(tree.run('--check', manifest)[0], 1)
        self.assertEqual(tree.run(manifest)[0], 0)
        self.assertEqual(tree.status(), clean.status())
        self.assertEqual(tree.index(), clean.index())
        self.assertEqual(tree.run('--check', manifest)[0], 0)


class EscapeTest(unittest.TestCase):
    def test_names_right_after_an_escape_in_a_string_follow_and_identifiers_ending_in_app_do_not(self):
        files = {**PYTHON, 'api/tests/test_site.py': ('SITE = "import app.alpha\\napp.alpha.thing = 2\\n"\n'
                                                      'FILES = "x\\tapi/app/alpha.py"\nOTHER = "myapp.alpha"\n'),
                 'web/src/site.ts': 'export const s = "a\\napi/app/alpha.py\\tapp.alpha";\n'}
        tree = Fixture(files)
        self.addCleanup(tree.directory.cleanup)
        self.assertEqual(tree.run('app.alpha', 'app.core.trading.alpha')[0], 0)
        self.assertEqual(tree.read('api/tests/test_site.py'),
                         'SITE = "import app.core.trading.alpha\\napp.core.trading.alpha.thing = 2\\n"\n'
                         'FILES = "x\\tapi/app/core/trading/alpha.py"\nOTHER = "myapp.alpha"\n')
        self.assertEqual(tree.read('web/src/site.ts'),
                         'export const s = "a\\napi/app/core/trading/alpha.py\\tapp.core.trading.alpha";\n')


class ImportTextTest(unittest.TestCase):
    """`from app import x` written as text: Python source in a string or a spec's template, run with python -c."""

    def run_move(self, files):
        tree = Fixture({**PYTHON, **files})
        self.addCleanup(tree.directory.cleanup)
        code, out, err = tree.run('app.alpha', 'app.core.trading.alpha')
        self.assertEqual((code, err), (0, ''))
        return tree, out

    def test_a_python_c_string_follows(self):
        tree, _ = self.run_move({'api/tests/test_run.py': (
            "subprocess.run([sys.executable, '-c',\n"
            "    'from app import alpha; assert alpha.thing'], check=True)\n"
            "SCRIPT = 'import sys\\nfrom app import alpha as a, db\\nfrom app.alpha import thing\\n'\n")})
        self.assertEqual(tree.read('api/tests/test_run.py'), (
            "subprocess.run([sys.executable, '-c',\n"
            "    'from app.core.trading import alpha; assert alpha.thing'], check=True)\n"
            "SCRIPT = 'import sys\\nfrom app.core.trading import alpha as a; from app import db\\n"
            "from app.core.trading.alpha import thing\\n'\n"))

    def test_a_mixed_parenthesized_import_in_a_string_or_a_template_splits(self):
        tree, _ = self.run_move({
            'api/tests/test_mixed.py': ("ONE = 'from app import (db, alpha); print(alpha)'\n"
                                        'SITE = """\nif True:\n    from app import (\n        db,\n'
                                        '        alpha,\n    )\n"""\n'),
            'web/tests/seed.spec.ts': ('await python(`from app import (alpha, db)\nfrom app.db import connect\n'
                                       'alpha.thing`);\n')})
        self.assertEqual(tree.read('api/tests/test_mixed.py'), (
            "ONE = 'from app import db; from app.core.trading import alpha; print(alpha)'\n"
            'SITE = """\nif True:\n    from app import db\n    from app.core.trading import alpha\n"""\n'))
        self.assertEqual(tree.read('web/tests/seed.spec.ts'), (
            'await python(`from app.core.trading import alpha; from app import db\nfrom app.db import connect\n'
            'alpha.thing`);\n'))

    def test_an_import_it_cannot_read_whole_is_listed_and_left(self):
        files = {'api/tests/test_split.py': ("SPLIT = ('from app import '\n         'alpha')\n"
                                             "NAMED = f'from app import {name}'\n"
                                             "OTHER = 'from app.db import ' + name\n")}
        tree, out = self.run_move(files)
        self.assertEqual(tree.read('api/tests/test_split.py'), files['api/tests/test_split.py'])
        self.assertIn('api/tests/test_split.py:1: from app import\n', out)
        self.assertIn('api/tests/test_split.py:3: from app import\n', out)
        self.assertNotIn('api/tests/test_split.py:4', out)


class AnchoredPathTest(unittest.TestCase):
    """Paths written from web/, api/ or api/app rather than from the repository root."""

    FILES = {**WEB, **PYTHON,
             'scripts/check_bundle.py': "PAGES = ['src/Price.tsx', 'src/lib/index.ts', '../src/Price.tsx']\n",
             'api/tests/test_paths.py': ("API = 'api'\nAPP = 'app'\nA = API + 'app/alpha.py'\n"
                                         "B = APP + 'alpha.py'\nC = APP + 'pkg/inner.py'\n"),
             'api/tests/test_other.py': "D = 'app/other/alpha.py'\n",
             'scripts/routes.py': "ROUTES = ['/lib/settings', '/src/lib/index.ts']\n"}

    def run_wave(self, text):
        tree = Fixture(self.FILES)
        self.addCleanup(tree.directory.cleanup)
        code, out, err = tree.run(tree.manifest(text))
        self.assertEqual((code, err), (0, ''))
        return tree, out

    def test_paths_from_web_and_api_follow_a_file_move(self):
        tree, out = self.run_wave('web/src/Price.tsx -> web/src/games/pokemon/Price.tsx\n'
                                  'app.alpha -> app.core.trading.alpha\n')
        self.assertEqual(tree.read('scripts/check_bundle.py'),
                         "PAGES = ['src/games/pokemon/Price.tsx', 'src/lib/index.ts', '../src/Price.tsx']\n")
        self.assertIn("A = API + 'app/core/trading/alpha.py'\n", tree.read('api/tests/test_paths.py'))
        self.assertIn("B = APP + 'alpha.py'\n", tree.read('api/tests/test_paths.py'))
        self.assertIn('scripts/check_bundle.py:1: ../src/Price.tsx', out)
        self.assertIn('api/tests/test_paths.py:4: alpha.py', out)
        self.assertNotIn('scripts/check_bundle.py:1: src/games', out)
        self.assertNotIn('api/tests/test_paths.py:3', out)
        self.assertNotIn('api/tests/test_other.py', out)

    def test_paths_from_web_and_api_follow_a_folder_move_or_are_listed(self):
        tree, out = self.run_wave('web/src/lib -> web/src/games/pokemon/lib\napi/app/pkg -> api/app/core/pkg\n')
        self.assertEqual(tree.read('scripts/check_bundle.py'),
                         "PAGES = ['src/Price.tsx', 'src/games/pokemon/lib/index.ts', '../src/Price.tsx']\n")
        self.assertIn('api/tests/test_paths.py:5: pkg/', out)
        self.assertIn('scripts/routes.py:1: /src/lib\n', out)
        self.assertNotIn('scripts/check_bundle.py:', out)
        self.assertNotIn('/lib/settings', out)


class FolderAndFixtureTextTest(unittest.TestCase):
    """A test that builds a web tree as fixture text: a folder made by name, and a file written with its imports."""

    FILES = {'web/src/public/Landing.tsx': 'import { pages } from "../shell/lazyPages";\nexport const L = pages;\n',
             'web/src/public/Published.tsx': 'export const P = 1;\n',
             'web/src/public/Invite.tsx': 'export const I = 1;\n',
             'web/src/shell/lazyPages.ts': 'export const pages = [];\n',
             'web/src/shell/index.ts': 'export const label = "./lazyPages";\n',
             'tests/tooling/test_boundary.py': (
                 "(web / 'src/public').mkdir()\n"
                 "(web / 'src/public/Landing.tsx').write_text('import { X } from \"../shell/lazyPages\";')\n"
                 "(web / 'src/public/Invite.tsx').write_text('export {};')\n"
                 "OTHER = ['src/publicity', 'web/src/public/Invite.tsx', '../a/APage', '../shell/missing']\n"
                 "(web / 'src/x/Y.tsx').write_text('import { P } from \"../public/Published\";')\n"),
             'docs/public.md': 'Public pages live in `web/src/public/`, served from /src/public.\n'}

    def run_wave(self, text):
        tree = Fixture(self.FILES)
        self.addCleanup(tree.directory.cleanup)
        code, out, err = tree.run(tree.manifest(text))
        self.assertEqual((code, err), (0, ''))
        return tree, out

    def test_a_folder_some_files_leave_and_a_moved_files_imports_in_fixture_text_are_listed(self):
        tree, out = self.run_wave('web/src/public/Landing.tsx -> web/src/games/pokemon/public/Landing.tsx\n'
                                  'web/src/public/Published.tsx -> web/src/games/pokemon/public/Published.tsx\n')
        test = tree.read('tests/tooling/test_boundary.py')
        self.assertIn("(web / 'src/public').mkdir()\n", test)
        self.assertIn("(web / 'src/games/pokemon/public/Landing.tsx')", test)
        for line, needle in ((1, 'src/public'), (2, '../shell/lazyPages'), (5, '../public/Published')):
            self.assertIn(f'tests/tooling/test_boundary.py:{line}: {needle}\n', out)
        self.assertIn('docs/public.md:1: web/src/public/\n', out)
        self.assertNotIn('tests/tooling/test_boundary.py:3', out)
        self.assertNotIn('tests/tooling/test_boundary.py:4', out)
        self.assertNotIn('web/src/shell/index.ts', out)
        self.assertNotIn('web/src/games/pokemon/public/Landing.tsx:', out)

    def test_a_folder_whose_files_all_move_to_one_place_follows_and_one_they_scatter_from_is_listed(self):
        tree, out = self.run_wave('web/src/public/Landing.tsx -> web/src/games/pokemon/public/Landing.tsx\n'
                                  'web/src/public/Published.tsx -> web/src/games/pokemon/public/Published.tsx\n'
                                  'web/src/public/Invite.tsx -> web/src/games/pokemon/public/Invite.tsx\n')
        test = tree.read('tests/tooling/test_boundary.py')
        self.assertIn("(web / 'src/games/pokemon/public').mkdir()\n", test)
        self.assertIn("'web/src/games/pokemon/public/Invite.tsx'", test)
        self.assertIn("'src/publicity'", test)
        self.assertEqual(tree.read('docs/public.md'), 'Public pages live in `web/src/games/pokemon/public/`, '
                                                      'served from /src/public.\n')
        self.assertIn('docs/public.md:1: /src/public\n', out)
        self.assertIn('tests/tooling/test_boundary.py:2: ../shell/lazyPages\n', out)
        self.assertNotIn('tests/tooling/test_boundary.py:1', out)
        tree, out = self.run_wave('web/src/public/Landing.tsx -> web/src/games/pokemon/public/Landing.tsx\n'
                                  'web/src/public/Published.tsx -> web/src/games/pokemon/public/Published.tsx\n'
                                  'web/src/public/Invite.tsx -> web/src/invite/Invite.tsx\n')
        self.assertIn("(web / 'src/public').mkdir()\n", tree.read('tests/tooling/test_boundary.py'))
        self.assertIn('tests/tooling/test_boundary.py:1: src/public\n', out)


class FolderPlaceTest(unittest.TestCase):
    """What a folder named whole becomes when a wave moves its files one line each."""

    def run_wave(self, files, text):
        tree = Fixture(files)
        self.addCleanup(tree.directory.cleanup)
        code, out, err = tree.run(tree.manifest(text))
        return tree, code, out, err

    def test_a_folder_moved_into_one_that_holds_other_files_stays_and_is_listed(self):
        files = {'web/src/x/A.ts': 'export const A = 1;\n', 'web/src/shared/B.ts': 'export const B = 1;\n',
                 'scripts/rules.txt': 'web/src/x/ -> no-shell\n',
                 'vitest.config.ts': 'export default { include: ["web/src/x/**/*.test.ts"] };\n'}
        tree, code, out, err = self.run_wave(files, 'web/src/x/A.ts -> web/src/shared/A.ts\n')
        self.assertEqual((code, err), (0, ''))
        self.assertEqual(tree.read('scripts/rules.txt'), files['scripts/rules.txt'])
        self.assertEqual(tree.read('vitest.config.ts'), files['vitest.config.ts'])
        self.assertIn('scripts/rules.txt:1: web/src/x/\n', out)
        self.assertIn('vitest.config.ts:1: web/src/x/\n', out)
        _, code, _, err = self.run_wave(files, 'web/src/x -> web/src/shared\n')
        self.assertEqual(code, 2)
        self.assertIn('web/src/shared already holds web/src/shared/B.ts', err)

    def test_a_folder_flattened_into_its_parent_stays_and_is_listed(self):
        files = {'web/src/games/pokemon/x/A.ts': 'export const A = 1;\n',
                 'vitest.config.ts': 'export default { include: ["web/src/games/pokemon/x/**/*.test.ts"] };\n'}
        tree, code, out, err = self.run_wave(files, 'web/src/games/pokemon/x/A.ts -> web/src/games/pokemon/A.ts\n')
        self.assertEqual((code, err), (0, ''))
        self.assertTrue(tree.exists('web/src/games/pokemon/A.ts'))
        self.assertEqual(tree.read('vitest.config.ts'), files['vitest.config.ts'])
        self.assertIn('vitest.config.ts:1: web/src/games/pokemon/x/\n', out)

    def test_a_short_specifier_is_listed_only_where_it_is_read_from(self):
        files = {'web/src/x/index.ts': 'export const I = 1;\n',
                 'web/src/x/keep.ts': 'export const label = "./index";\n',
                 'web/src/other/use.ts': 'export const s = "./index";\n',
                 'tests/t.py': "S = './index'\n"}
        _, code, out, err = self.run_wave(files, 'web/src/x/index.ts -> web/src/z/index.ts\n')
        self.assertEqual((code, err), (0, ''))
        self.assertIn('web/src/x/keep.ts:1: ./index\n', out)
        self.assertNotIn('web/src/other/use.ts', out)
        self.assertNotIn('tests/t.py', out)

    def test_a_moved_folders_name_is_listed_only_written_as_a_path(self):
        files = {'web/src/owner/Queue.tsx': 'export const Q = 1;\n',
                 'web/tests/support/owner.ts': 'export const o = 1;\n',
                 'web/tests/support/scanner.ts': 'import { o } from "./owner";\nexport const s = o;\n',
                 'api/app/trades.py': '# Pure owner/key receipt presence.\n',
                 'docs/owner.md': 'The `owner` pages.\n',
                 'web/tests/owner.spec.ts': 'export const dir = "../src/owner";\n',
                 'web/src/shell/nav.ts': '// The queue (owner/Queue) opens here.\n'}
        _, code, out, err = self.run_wave(files, 'web/src/owner/Queue.tsx -> web/src/games/pokemon/owner/Queue.tsx\n')
        self.assertEqual((code, err), (0, ''))
        self.assertIn('web/tests/owner.spec.ts:1: ../src/owner\n', out)
        self.assertIn('web/src/shell/nav.ts:1: owner/Queue\n', out)
        for path in ('web/tests/support/scanner.ts', 'api/app/trades.py', 'docs/owner.md'):
            self.assertNotIn(path, out)

    def test_a_moved_folders_file_written_after_a_relative_folder_is_listed_in_any_file(self):
        files = {'web/src/owner/Queue.tsx': 'export const Q = 1;\n',
                 'tests/t.py': 'A = "../owner/Queue"\nB = "./owner/Queue.tsx"\nC = "./owner/Nothing"\n',
                 'web/src/games/pokemon/x/use.ts': 'export const s = "../owner/Queue";\n'}
        _, code, out, err = self.run_wave(files, 'web/src/owner -> web/src/games/pokemon/owner\n')
        self.assertEqual((code, err), (0, ''))
        self.assertIn('tests/t.py:1: ../owner/Queue\n', out)
        self.assertIn('tests/t.py:2: ./owner/Queue.tsx\n', out)
        self.assertNotIn('tests/t.py:3:', out)
        self.assertNotIn('use.ts', out)


class JoinedPathTest(unittest.TestCase):
    """Paths joined from quoted segments: `ROOT / "web" / "src" / "scanner"`, `join(root, "src", "scanner")`."""

    # The two lines of api/tests/test_scanner_index_job.py that #801's scanner move (W3) broke.
    JOB = ('FIXTURE = ROOT / "web" / "src" / "scanner" / "fixtures" / "parity" / "pcfp5.bin"\n'
           'declared = re.search(r\'SCANNER_MODEL_ID = "([^"]+)"\', (ROOT / "web" / "src" / "scanner" / "models.ts")'
           '.read_text())\n')
    SCANNER = {'web/src/scanner/models.ts': 'export const SCANNER_MODEL_ID = "x";\n',
               'web/src/scanner/fixtures/parity/pcfp5.bin': 'x\n',
               'web/src/shell/Shell.tsx': 'export const S = 1;\n'}
    WAVE = 'web/src/scanner -> web/src/games/pokemon/scanner\n'

    def run_wave(self, files, text):
        tree = Fixture(files)
        self.addCleanup(tree.directory.cleanup)
        manifest = tree.manifest(text)
        code, out, err = tree.run(manifest)
        self.assertEqual((code, err), (0, ''))
        code, again, _ = tree.run('--check', manifest)
        self.assertEqual(code, 0, again)
        return tree, out

    def test_the_lines_the_scanner_move_broke_follow_it(self):
        tree, out = self.run_wave({**self.SCANNER, 'api/tests/test_job.py': self.JOB}, self.WAVE)
        self.assertEqual(tree.read('api/tests/test_job.py'),
                         self.JOB.replace('"src" / "scanner"', '"src" / "games" / "pokemon" / "scanner"'))
        self.assertNotIn('api/tests/test_job.py:', out)

    def test_every_spelling_of_a_join_follows_the_move_in_its_own_style(self):
        tree, out = self.run_wave({
            **self.SCANNER, **PYTHON,
            'scripts/joins.py': ("A = os.path.join(root, 'web', 'src', 'scanner', name)\n"
                                 "B = ROOT/'web/src'/'scanner'/'models.ts'\n"
                                 "C = web.joinpath('src', 'scanner')\n"
                                 "D = (ROOT / 'web'\n     / 'src'\n     / 'scanner')\n"
                                 "E = API / 'app/pkg' / 'inner.py'\n"
                                 "F = 'p = web / \"src\" / \"scanner\"'\n"
                                 "G = ROOT / 'web' / 'src' / 'scanner' / f'{name}.ts'\n"),
            'web/tests/joins.ts': ('const a = path.join(root(), "src", "scanner", "models.ts");\n'
                                   "const b = resolve('web', 'src', 'scanner');\n")},
            self.WAVE + 'app.pkg.inner -> app.core.pkg.inner\n')
        self.assertEqual(tree.read('scripts/joins.py'), (
            "A = os.path.join(root, 'web', 'src', 'games', 'pokemon', 'scanner', name)\n"
            "B = ROOT/'web/src'/'games'/'pokemon'/'scanner'/'models.ts'\n"
            "C = web.joinpath('src', 'games', 'pokemon', 'scanner')\n"
            "D = (ROOT / 'web'\n     / 'src'\n     / 'games' / 'pokemon' / 'scanner')\n"
            "E = API / 'app/core/pkg' / 'inner.py'\n"
            "F = 'p = web / \"src\" / \"games\" / \"pokemon\" / \"scanner\"'\n"
            "G = ROOT / 'web' / 'src' / 'games' / 'pokemon' / 'scanner' / f'{name}.ts'\n"))
        self.assertEqual(tree.read('web/tests/joins.ts'), (
            'const a = path.join(root(), "src", "games", "pokemon", "scanner", "models.ts");\n'
            "const b = resolve('web', 'src', 'games', 'pokemon', 'scanner');\n"))
        self.assertNotIn('scanner', out.partition('Mentions left')[2].partition('Moved ')[0])

    def test_a_join_it_cannot_rewrite_cleanly_is_listed_and_left(self):
        files = {**self.SCANNER, 'web/src/Price.tsx': 'export const P = 1;\n',
                 'web/src/public/A.tsx': 'export const A = 1;\n', 'web/src/public/B.tsx': 'export const B = 1;\n',
                 'tests/t.py': ("A = ROOT / 'web' / 'src' / 'Price.tsx'\n"
                                "B = SRC / 'scanner' / 'models.ts'\n"
                                "C = web / 'src' / 'public'\n"
                                "D = os.path.join(here, '../src', 'scanner')\n"
                                "PAIR = ('src', 'scanner')\n"
                                "E = web / 'src' / 'shell'\n")}
        tree, out = self.run_wave(files, self.WAVE + 'web/src/Price.tsx -> web/src/games/pokemon/Cost.tsx\n'
                                                     'web/src/public/A.tsx -> web/src/games/pokemon/public/A.tsx\n')
        self.assertEqual(tree.read('tests/t.py'), files['tests/t.py'])
        for line, needle in ((1, 'web/src/Price.tsx'), (2, 'scanner/models.ts'), (3, 'src/public'),
                             (4, '../src/scanner')):
            self.assertIn(f'tests/t.py:{line}: {needle}\n', out)
        self.assertNotIn('tests/t.py:5', out)
        self.assertNotIn('tests/t.py:6', out)

    def assert_listed_and_left(self, files, wave, path, expected):
        """expected: (line, mention) for each join in `path` that the run must list and not change."""
        tree, out = self.run_wave(files, wave)
        self.assertEqual(tree.read(path), files[path])
        for line, needle in expected:
            self.assertIn(f'  {path}:{line}: {needle}\n', out)

    def test_a_join_in_a_moved_file_that_cannot_follow_is_listed(self):
        tree, out = self.run_wave(
            {'web/src/Cost.ts': 'export const p = join(root, "web", "src", "Price.tsx");\n',
             'web/src/Price.tsx': 'export const P = 1;\n', 'web/src/main.ts': 'export {};\n'},
            'web/src/Cost.ts -> web/src/games/pokemon/Cost.ts\n'
            'web/src/Price.tsx -> web/src/games/pokemon/Fee.tsx\n')
        self.assertIn('  web/src/games/pokemon/Cost.ts:1: web/src/Price.tsx\n', out)

    def test_a_spelling_it_can_read_but_not_rewrite_is_listed(self):
        self.assert_listed_and_left(
            {**self.SCANNER, 't.py': ('A = ROOT / "web" / "src" / f"scanner/{name}.ts"\n'
                                      'B = Path("web/src") / "scanner"\n'
                                      'C = ROOT.joinpath("web").joinpath("src").joinpath("scanner")\n'
                                      'D = (ROOT / "web" / "src"  # the "app" code\n     / "scanner")\n'
                                      'E = ROOT / "web" / "src" \\\n    / "scanner"\n'
                                      'F = os.path.join(os.path.join(ROOT, "web", "src"), "scanner")\n'
                                      'G = Path("web", "src") / "scanner"\n')},
            self.WAVE, 't.py', [(n, 'web/src/scanner') for n in (1, 2, 3, 4, 6, 8, 9)])
        self.assert_listed_and_left(
            {**self.SCANNER, 'web/tests/t.ts': ('const a = join(root, "src", `scanner/${n}.ts`);\n'
                                                'const b = join(root, "src", // the code\n  "scanner");\n')},
            self.WAVE, 'web/tests/t.ts', [(1, 'src/scanner'), (2, 'src/scanner')])

    def test_a_segment_with_a_glob_placeholder_space_or_two_letter_prefix_is_listed(self):
        self.assert_listed_and_left(
            {**self.SCANNER, 't.py': ('A = ROOT / "web" / "src" / "scanner/*.ts"\n'
                                      'B = ROOT / "web/src" / "scanner/%s.ts" % name\n'
                                      'C = ROOT / "web" / "src" / f"scanner/{n} copy.ts"\n'
                                      'D = ROOT / "web" / "src" / fr"scanner/{n}"\n'
                                      'E = Path(ROOT, "web", "src",) / "scanner"\n'
                                      'F = (ROOT / "web" / "src").glob("scanner/*.ts")\n'
                                      'G = ROOT / kind / fr"web" / "src" / "scanner"\n'
                                      'H = os.path.join(b"web", b"src", rb"scanner")\n')},
            self.WAVE, 't.py', [(n, 'web/src/scanner') for n in range(1, 9)])
        self.assert_listed_and_left(
            {**self.SCANNER, 'web/tests/t.ts': ('const a = join(root, "src", "scanner/**/*.ts");\n'
                                                'const b = join(root, "src", `scanner/${f({})}.ts`);\n')},
            self.WAVE, 'web/tests/t.ts', [(1, 'src/scanner'), (2, 'src/scanner')])

    def test_quoted_segments_that_no_join_holds_are_not_listed(self):
        tree, out = self.run_wave(
            {**self.SCANNER, 't.py': ('A = ("src", "scanner")\nB = f(Path("web/src"), "scanner")\n'
                                      'C = [join(a, "src"), "scanner"]\n')}, self.WAVE)
        self.assertNotIn('t.py:', out)

    def test_a_join_under_another_root_is_listed_and_not_rewritten(self):
        self.assert_listed_and_left(
            {**self.SCANNER, 't.py': ('A = ROOT / "mobile" / kind / "src" / "scanner"\n'
                                      'B = (ROOT / "mobile") / "src" / "scanner"\n'
                                      'C = os.path.join(ROOT, "mobile", f"{x}", "src", "scanner")\n'
                                      'D = ROOT / kind / "web" / "src" / "scanner"\n'
                                      'E = join(ROOT, kind, "web", "src", "scanner")\n'
                                      'F = ROOT / "copy" / "web" / "src" / "scanner"\n'
                                      'G = ROOT.joinpath("mobile").joinpath("src", "scanner")\n'
                                      'H = (ROOT / kind  # beside web\n     / "web" / "src" / "scanner")\n'
                                      'I = root / "src" / "scanner"\n'
                                      'J = ROOT / kind / Path("web", "src", "scanner")\n')},
            self.WAVE, 't.py', [*((n, 'src/scanner') for n in (1, 2, 3, 7, 10)),
                                *((n, 'web/src/scanner') for n in (4, 5, 6, 9, 11))])
        self.assert_listed_and_left(
            {**self.SCANNER, 'auth/t.ts': 'const a = join(authRoot, "src", "scanner");\n'},
            self.WAVE, 'auth/t.ts', [(1, 'src/scanner')])

    def test_a_join_whose_root_is_not_surely_the_repository_is_listed(self):
        self.assert_listed_and_left(
            {**self.SCANNER, 't.py': ('A = ROOT.joinpath(kind) / "web" / "src" / "scanner"\n'
                                      'B = ROOT.joinpath(kind).joinpath("web", "src", "scanner")\n'
                                      'C = join(*parts, "web", "src", "scanner")\n'
                                      'D = join(ROOT + kind, "web", "src", "scanner")\n'
                                      'E = join(*parts, "..", "web", "src", "scanner")\n'
                                      'F = mobile / "web" / "src" / "scanner"\n'
                                      'G = api / "src" / "scanner"\n')},
            self.WAVE, 't.py', [*((n, 'web/src/scanner') for n in range(1, 7)), (7, 'src/scanner')])
        self.assert_listed_and_left(
            {**self.SCANNER, 'web/t.ts': ('const a = join(...parts, "web", "src", "scanner");\n'
                                          'const b = join(...parts, "..", "web", "src", "scanner");\n')},
            self.WAVE, 'web/t.ts', [(1, 'web/src/scanner'), (2, 'web/src/scanner')])
        self.assert_listed_and_left(
            {**self.SCANNER, 'api/t.py': 'A = root / "src" / "scanner"\n'},
            self.WAVE, 'api/t.py', [(1, 'src/scanner')])

    def test_a_join_from_a_known_root_follows(self):
        text = ('A = Path(__file__).resolve().parents[1] / "web" / "src" / "scanner"\n'
                'B = join(repo_root(), "web", "src", "scanner")\n'
                'C = join(here, "..", "web", "src", "scanner")\n'
                'D = web_root / "src" / "scanner"\n'
                'E = REPO.joinpath("web", "src", "scanner")\n')
        tree, out = self.run_wave({**self.SCANNER, 't.py': text}, self.WAVE)
        self.assertEqual(tree.read('t.py'), text.replace('"scanner"', '"games" / "pokemon" / "scanner"', 1)
                         .replace(', "scanner"', ', "games", "pokemon", "scanner"')
                         .replace('D = web_root / "src" / "scanner"',
                                  'D = web_root / "src" / "games" / "pokemon" / "scanner"'))
        self.assertNotIn('t.py:', out)


class LeftAloneTest(unittest.TestCase):
    """Files that hold old paths for good: shipped migrations, and records a manifest's `keep:` line names."""

    FILES = {**PYTHON, 'migrations/145_alpha.sql': '-- Only api/app/alpha.py (app.alpha) names these.\nSELECT 1;\n',
             'migrations/core/001_base.manifest': 'app.alpha\n',
             'api/tests/legacy.json': '{"files": {"api/app/alpha.py": "dda474a2"}}\n'}
    MOVE = 'app.alpha -> app.core.trading.alpha\n'
    KEEP = 'keep: api/tests/legacy.json  records the path at an old commit\n'

    def run_wave(self, text):
        tree = Fixture(self.FILES)
        self.addCleanup(tree.directory.cleanup)
        manifest = tree.manifest(text)
        code, out, err = tree.run(manifest)
        self.assertEqual((code, err), (0, ''))
        code, again, _ = tree.run('--check', manifest)
        self.assertEqual((code, again.splitlines()[-1]), (0, 'Nothing to do.'))
        return tree, out, again

    def fails(self, text, files=None):
        tree = Fixture(files or self.FILES)
        self.addCleanup(tree.directory.cleanup)
        manifest = tree.manifest(text)
        before = tree.snapshot()
        code, _, err = tree.run(manifest)
        self.assertEqual((code, tree.snapshot()), (2, before))
        return err

    def test_a_migration_is_listed_and_never_rewritten(self):
        tree, *outs = self.run_wave(self.MOVE)
        for path in ('migrations/145_alpha.sql', 'migrations/core/001_base.manifest'):
            self.assertEqual(tree.read(path), self.FILES[path])
        for out in outs:
            self.assertIn('  migrations/145_alpha.sql:1: api/app/alpha.py\n', out)
            self.assertIn('  migrations/145_alpha.sql:1: app.alpha\n', out)
            self.assertIn('  migrations/core/001_base.manifest:1: app.alpha\n', out)

    def test_a_kept_file_is_listed_with_its_reason_and_left(self):
        tree, *outs = self.run_wave(self.MOVE + self.KEEP)
        self.assertEqual(tree.read('api/tests/legacy.json'), self.FILES['api/tests/legacy.json'])
        self.assertIn('from app.core.trading.alpha import thing', tree.read('api/tests/test_alpha.py'))
        for out in outs:
            self.assertIn('  api/tests/legacy.json:1: api/app/alpha.py (kept: records the path at an old commit)\n',
                          out)

    def test_a_finished_wave_reruns_clean_when_a_kept_folder_gains_a_file(self):
        tree = Fixture({'web/src/decks/A.ts': 'export {};\n', 'web/src/decks/B.ts': 'export {};\n',
                        'web/src/main.ts': 'export {};\n', 'docs/record.json': '{"folder": "web/src/decks"}\n'})
        self.addCleanup(tree.directory.cleanup)
        manifest = tree.manifest(''.join(f'web/src/decks/{n}.ts -> web/src/games/pokemon/decks/{n}.ts\n' for n in 'AB')
                                 + 'keep: docs/record.json  an old commit\n')
        self.assertEqual(tree.run(manifest)[::2], (0, ''))
        (tree.root / 'web/src/games/pokemon/decks/C.ts').write_text('export {};\n')
        git(tree.root, 'add', '-A')
        code, out, err = tree.run('--check', manifest)
        self.assertEqual((code, err, out.splitlines()[-1]), (0, '', 'Nothing to do.'))
        self.assertIn('  docs/record.json:1: web/src/decks (kept: an old commit)\n', out)

    def test_a_finished_wave_refuses_a_keep_line_whose_file_is_gone(self):
        tree = Fixture(self.FILES)
        self.addCleanup(tree.directory.cleanup)
        manifest = tree.manifest(self.MOVE + self.KEEP)
        self.assertEqual(tree.run(manifest)[::2], (0, ''))
        git(tree.root, 'mv', 'api/tests/legacy.json', 'api/tests/old.json')
        before = tree.snapshot()
        code, _, err = tree.run(manifest)
        self.assertEqual((code, tree.snapshot()), (2, before))
        self.assertIn('line 2: api/tests/legacy.json is not a file git tracks', err)

    def test_two_keep_lines_for_one_file(self):
        self.assertIn('line 3: line 2 already keeps api/tests/legacy.json', self.fails(self.MOVE + self.KEEP * 2))

    def test_a_keep_line_without_a_reason(self):
        self.assertIn('line 2 is not `keep: <path> <reason>`: keep: api/tests/legacy.json',
                      self.fails(self.MOVE + 'keep: api/tests/legacy.json\n'))

    def test_a_keep_line_that_keeps_nothing(self):
        self.assertIn('line 2: api/tests/gone.json is not a file git tracks',
                      self.fails(self.MOVE + 'keep: api/tests/gone.json  why\n'))
        for path in ('deploy/none.sh', 'migrations/145_alpha.sql'):
            files = {**self.FILES, 'deploy/none.sh': 'true\n'}
            self.assertIn(f'line 2: {path} holds no old path or module name this wave would rewrite',
                          self.fails(self.MOVE + f'keep: {path}  why\n', files))
        self.assertIn('line 2: api/app/alpha.py is a file this wave moves',
                      self.fails(self.MOVE + 'keep: api/app/alpha.py  why\n'))


class SelfTest(unittest.TestCase):
    def test_the_tool_and_its_tests_keep_their_examples(self):
        files = {**PYTHON, 'scripts/move_modules.py': '"""app.alpha -> app.core.alpha"""\n',
                 'tests/tooling/test_move_modules.py': "FILES = {'api/app/alpha.py': 'import app.alpha\\n'}\n"}
        tree = Fixture(files)
        self.addCleanup(tree.directory.cleanup)
        self.assertEqual(tree.run('app.alpha', 'app.core.trading.alpha')[0], 0)
        for path in ('scripts/move_modules.py', 'tests/tooling/test_move_modules.py'):
            self.assertEqual(tree.read(path), files[path])


class SiblingTestTest(unittest.TestCase):
    def test_a_test_of_a_dotted_sibling_stays_with_that_sibling(self):
        files = {**WEB, 'web/src/Price.utils.ts': 'export const u = 1;\n',
                 'web/src/Price.utils.test.ts': 'import { u } from "./Price.utils";\n'}
        tree = Fixture(files)
        self.addCleanup(tree.directory.cleanup)
        self.assertEqual(tree.run('web/src/Price.tsx', 'web/src/games/pokemon/Price.tsx')[0], 0)
        self.assertEqual(tree.read('web/src/Price.utils.test.ts'), files['web/src/Price.utils.test.ts'])
        self.assertTrue(tree.exists('web/src/games/pokemon/Price.local.test.ts'))


class CheckAndConvergenceTest(unittest.TestCase):
    def test_check_prints_the_plan_exits_1_and_changes_nothing(self):
        tree = Fixture(WEB)
        self.addCleanup(tree.directory.cleanup)
        before = tree.snapshot()
        code, out, _ = tree.run('--check', 'web/src/Price.tsx', 'web/src/games/pokemon/Price.tsx')
        self.assertEqual(code, 1)
        self.assertIn('move web/src/Price.tsx -> web/src/games/pokemon/Price.tsx', out)
        self.assertIn('\n-import { Price } from "./Price";\n', out)
        self.assertIn('\n+import { Price } from "./games/pokemon/Price";\n', out)
        self.assertEqual(tree.snapshot(), before)

    def test_an_interrupted_run_converges_to_the_clean_result(self):
        files = {**WEB, **PYTHON}
        text = 'web/src/Price.tsx -> web/src/games/pokemon/Price.tsx\napp.alpha -> app.core.trading.alpha\n'
        clean = Fixture(files)
        self.addCleanup(clean.directory.cleanup)
        writes, real = [], move.write_atomic
        with mock.patch.object(move, 'write_atomic', lambda *args: writes.append(args) or real(*args)):
            self.assertEqual(clean.run(clean.manifest(text))[0], 0)
        for stop in sorted({1, 2, 3, len(writes) // 2, len(writes)}):
            with self.subTest(stop=stop):
                tree = Fixture(files)
                self.addCleanup(tree.directory.cleanup)
                manifest = tree.manifest(text)
                calls = []

                def crash(*args):
                    calls.append(args)
                    if len(calls) == stop:
                        raise KeyboardInterrupt
                    real(*args)

                with mock.patch.object(move, 'write_atomic', crash), self.assertRaises(KeyboardInterrupt):
                    tree.run(manifest)
                self.assertEqual(tree.run(manifest)[0], 0)
                self.assertEqual(tree.snapshot(), clean.snapshot())
                self.assertEqual(tree.index(), clean.index())

    def test_files_moved_by_hand_are_read_from_their_old_place(self):
        tree = Fixture({**WEB, **PYTHON})
        self.addCleanup(tree.directory.cleanup)
        (tree.root / 'web/src/games/pokemon').mkdir(parents=True, exist_ok=True)
        (tree.root / 'api/app/core/trading').mkdir(parents=True, exist_ok=True)
        git(tree.root, 'mv', 'web/src/Price.tsx', 'web/src/games/pokemon/Price.tsx')
        git(tree.root, 'mv', 'api/app/alpha.py', 'api/app/core/trading/alpha.py')
        code, _, err = tree.run(tree.manifest('web/src/Price.tsx -> web/src/games/pokemon/Price.tsx\n'
                                              'app.alpha -> app.core.trading.alpha\n'))
        self.assertEqual((code, err), (0, ''))
        self.assertIn('import { b } from "../../b";', tree.read('web/src/games/pokemon/Price.tsx'))
        self.assertIn('from ...db import connect', tree.read('api/app/core/trading/alpha.py'))
        self.assertIn('from ..core.trading.alpha import thing', tree.read('api/app/pkg/inner.py'))


class HookEnvironmentTest(unittest.TestCase):
    def test_git_variables_a_hook_exports_reach_neither_the_fixture_nor_the_hooks_repository(self):
        # The commit hook runs these tests with GIT_DIR and GIT_INDEX_FILE set. Followed, they once committed fixtures
        # onto the hook's branch and set the shared repository to bare (#281).
        with tempfile.TemporaryDirectory() as directory:
            hooked = Path(directory)
            git(hooked, 'init', '-q')
            exported = {'GIT_DIR': str(hooked / '.git'), 'GIT_INDEX_FILE': str(hooked / '.git/index'),
                        'GIT_WORK_TREE': str(hooked)}
            with mock.patch.dict(os.environ, exported):
                tree = Fixture(WEB)
                self.addCleanup(tree.directory.cleanup)
                code, _, err = tree.run('web/src/Price.tsx', 'web/src/games/pokemon/Price.tsx')
            self.assertEqual((code, err), (0, ''))
            index = tree.index()
            self.assertIn('web/src/games/pokemon/Price.tsx', index)
            self.assertNotIn('web/src/Price.tsx', index)
            self.assertEqual(git(hooked, 'config', 'core.bare').strip(), 'false')
            self.assertEqual(git(hooked, 'ls-files'), '')
            self.assertEqual(subprocess.run(['git', '-C', str(hooked), 'rev-parse', '--verify', '-q', 'HEAD'],
                                            capture_output=True, env=git_free_environ()).returncode, 1)


class FailureTest(unittest.TestCase):
    def fails(self, files, *args, manifest=None):
        tree = Fixture(files)
        self.addCleanup(tree.directory.cleanup)
        args = args or [tree.manifest(manifest)]
        before = tree.snapshot()
        code, _, err = tree.run(*args)
        self.assertEqual(code, 2)
        self.assertEqual(tree.snapshot(), before)
        return err

    def test_a_missing_source(self):
        self.assertIn('FAILED: web/src/Nope.tsx is missing, and so is its destination',
                      self.fails(WEB, 'web/src/Nope.tsx', 'web/src/games/pokemon/Nope.tsx'))

    def test_an_existing_destination(self):
        files = {**WEB, 'web/src/games/pokemon/Price.tsx': 'export const Other = 1;\n'}
        self.assertIn('FAILED: web/src/games/pokemon/Price.tsx exists',
                      self.fails(files, 'web/src/Price.tsx', 'web/src/games/pokemon/Price.tsx'))

    def test_a_folder_moved_into_an_existing_folder(self):
        files = {**WEB, 'web/src/games/pokemon/lib/other.ts': 'export const O = 1;\n'}
        self.assertIn('web/src/games/pokemon/lib already holds web/src/games/pokemon/lib/other.ts',
                      self.fails(files, 'web/src/lib', 'web/src/games/pokemon/lib'))

    def test_a_malformed_or_impossible_line(self):
        err = self.fails(WEB, manifest='web/src/Price.tsx => web/src/x.tsx\nweb/src/b.ts -> api/app/b.py\n'
                                       'web/src/lib -> web/src/lib/inner\nweb/src/b.ts -> web/src/c.tsx\n')
        self.assertIn('line 1 is not `<source> -> <destination>`', err)
        self.assertIn('line 2 (web/src/b.ts -> api/app/b.py): both sides must be under web/src or both under api/app',
                      err)
        self.assertIn('line 3 (web/src/lib -> web/src/lib/inner): a move must name two separate places', err)
        self.assertIn('line 4 (web/src/b.ts -> web/src/c.tsx): a file keeps its extension', err)

    def test_a_reference_in_a_moved_file_that_resolves_to_nothing(self):
        files = {**WEB, 'web/src/Price.tsx': 'import { gone } from "./gone";\n'}
        self.assertIn("web/src/Price.tsx line 1: cannot resolve the static reference './gone'",
                      self.fails(files, 'web/src/Price.tsx', 'web/src/games/pokemon/Price.tsx'))

    def test_a_reference_elsewhere_that_looks_like_the_moved_file_but_resolves_to_nothing(self):
        files = {**WEB, 'web/src/other.ts': 'import { Price } from "./Price.js";\n'}
        self.assertIn("web/src/other.ts line 1: cannot resolve the static reference './Price.js'",
                      self.fails(files, 'web/src/Price.tsx', 'web/src/games/pokemon/Price.tsx'))

    def test_a_dynamic_import_it_cannot_see_through(self):
        web = {**WEB, 'web/src/load.ts': 'const name = "Price";\nexport const m = import(`./${name}`);\n'}
        self.assertIn("web/src/load.ts line 2: './' may start a path to web/src/Price.tsx",
                      self.fails(web, 'web/src/Price.tsx', 'web/src/games/pokemon/Price.tsx'))
        python = {**PYTHON, 'scripts/load.py': 'import importlib\nNAME = "app." + "alpha"\n'
                                                'module = importlib.import_module(NAME)\n'}
        self.assertIn("scripts/load.py line 2: 'app.' may start a path to app.alpha",
                      self.fails(python, 'app.alpha', 'app.core.trading.alpha'))

    def test_an_old_module_name_left_in_code(self):
        files = {**PYTHON, 'api/tests/odd.py': 'from app.main import app\nprint(app.alpha)\n'}
        self.assertIn('api/tests/odd.py: code still names a moved module',
                      self.fails(files, 'app.alpha', 'app.core.trading.alpha'))

    def test_a_split_around_a_comment(self):
        files = {**PYTHON, 'api/app/beta.py': 'from . import (\n    alpha,  # the moved one\n    db,\n)\n'}
        self.assertIn('api/app/beta.py line 1: this import names moved and unmoved modules together',
                      self.fails(files, 'app.alpha', 'app.core.trading.alpha'))

    def test_an_owner_line_the_move_would_contradict(self):
        files = {**PYTHON, 'scripts/python_module_owners.txt': 'app core\napp.alpha mixed\napp.beta core\n'}
        self.assertIn('app.alpha is `mixed`, and app.core.trading.alpha would make it core',
                      self.fails(files, 'app.alpha', 'app.core.trading.alpha'))


    def test_a_web_owner_line_the_move_would_contradict(self):
        files = {**WEB, 'web/src/lib/extra.ts': 'export const E = 1;\n',
                 'scripts/web_module_owners.txt': 'web/src/Price.tsx\nweb/src/lib/\n'}
        err = self.fails(files, manifest='web/src/Price.tsx -> web/src/games/riftbound/Price.tsx\n'
                                         'web/src/lib/extra.ts -> web/src/extra.ts\n')
        self.assertIn("web/src/Price.tsx is Pokémon's, and web/src/games/riftbound/Price.tsx would make it "
                      "riftbound's", err)
        self.assertIn("web/src/lib/extra.ts is Pokémon's (web/src/lib/), and web/src/extra.ts would make it shared",
                      err)


if __name__ == '__main__':
    unittest.main()
