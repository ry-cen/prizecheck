"""Run the tooling tests (tests/tooling) except one file: `scripts/tooling_tests.py --except test_host_deploy_script.py`.

`npm run guardrails` is `guardrails:main`, which runs this, then `guardrails:host-deploy`, which runs the file left out
here. CI gives each half its own job (.github/workflows/verify.yml). The files are listed at run time, so a new test file
runs in the main half without being named anywhere."""
import argparse
from pathlib import Path
import sys
import unittest

TOOLING = Path(__file__).resolve().parents[1] / 'tests/tooling'


def files_except(excluded, folder=TOOLING):
    """Every test file but `excluded`, which must exist: a stale name would run its tests in both halves."""
    names = sorted(path.name for path in folder.glob('test_*.py'))
    if excluded not in names:
        raise SystemExit(f'{excluded} is not a test file in {folder}')
    names.remove(excluded)
    return names


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--except', dest='excluded', required=True, metavar='FILE')
    names = files_except(parser.parse_args().excluded)
    loader = unittest.TestLoader()
    suite = unittest.TestSuite(loader.discover(str(TOOLING), pattern=name) for name in names)
    result = unittest.TextTestRunner(verbosity=2, warnings=None if sys.warnoptions else 'default').run(suite)
    return 0 if result.testsRun and result.wasSuccessful() else 1


if __name__ == '__main__':
    sys.exit(main())
