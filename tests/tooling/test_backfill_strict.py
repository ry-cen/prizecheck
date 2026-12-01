"""scripts/backfill_public_catalog.py --strict: a recovery conflict or an undelivered target fails the run, naming only counts."""
import contextlib
import importlib.util
import io
from pathlib import Path
import sys
import unittest

ROOT = Path(__file__).resolve().parents[2]


class BackfillStrictTest(unittest.TestCase):
    def load(self):
        sys.path.insert(0, str(ROOT / 'api'))
        self.addCleanup(sys.path.remove, str(ROOT / 'api'))
        spec = importlib.util.spec_from_file_location('backfill_script_under_test', ROOT / 'scripts/backfill_public_catalog.py')
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        return module

    def test_strict_fails_on_conflicts_or_pending_and_the_default_does_not(self):
        module = self.load()
        result_type = sys.modules['app.games.pokemon.catalog.public_catalog'].RebuildResult
        cases = ((result_type(1, 2, 3, 0), ['--strict'], 0), (result_type(1, 2, 3, 2), ['--strict'], 1),
                 (result_type(1, 2, 3, 0, pending=1), ['--strict'], 1), (result_type(1, 2, 3, 2, pending=1), [], 0))
        for result, argv, expected in cases:
            module.backfill = lambda result=result: result
            err = io.StringIO()
            with contextlib.redirect_stderr(err), contextlib.redirect_stdout(io.StringIO()):
                code = module.main(argv)
            self.assertEqual(code, expected, (result, argv))
            self.assertEqual('Strict:' in err.getvalue(), expected == 1)
            if expected == 1:
                self.assertEqual(err.getvalue().count('\n'), 1)
                self.assertRegex(err.getvalue(), r'^Strict: \d+ recovery conflicts and \d+ undelivered targets remain\.\n$')


if __name__ == '__main__':
    unittest.main()
