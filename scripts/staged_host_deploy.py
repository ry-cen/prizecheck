"""Run the host deploy script's tests when a commit needs them: the last step of `npm run test:fast`, the pre-commit hook.

They take about 18 minutes, so they run only when the staged content of a file in RELEVANT differs from HEAD, and only
until they pass once for that content. They run on an export of the index, not on the working tree, so a recorded pass is
always about what the commit holds. `npm run guardrails:host-deploy` runs them whatever is staged, as CI does."""
import hashlib
import os
from pathlib import Path
import subprocess
import sys
import tempfile

ROOT = Path(__file__).resolve().parents[1]
CHECK = 'npm run guardrails:host-deploy'
# What test_host_deploy_script.py reads or runs. test_staged_host_deploy.py fails when it names or imports another file.
RELEVANT = (
    # The tests, and what they copy into each scratch host.
    'tests/tooling/test_host_deploy_script.py', 'deploy/host',
    'compose.deploy.yml', 'compose.prod.yml', 'compose.riftbound.yml',
    # The gateway's signup module, which the fake Docker runs for the readiness check.
    'auth/src/signup.ts', 'auth/src/providers.ts',
    # The export role's real grants, applied by staging_clone.py, and the search for PostgreSQL 16; with what they import.
    'scripts/local_test_db.py', 'scripts/staging_clone.py', 'scripts/staging_clone_policy.py',
    'scripts/migration_tracks.py', 'scripts/migrate.py', 'scripts/set_code_migration.py',
    # The packages the tests need, and how the hook starts them.
    'api/requirements.txt', 'package.json', 'package-lock.json', '.husky/pre-commit', 'scripts/staged_host_deploy.py',
)


class Undecided(Exception):
    """Git could not say what is staged."""


def git(*args, allowed=(0,)):
    """Keeps the hook's GIT_DIR and GIT_INDEX_FILE: `git commit -a` and `git commit <path>` build their own index."""
    result = subprocess.run(['git', *args], cwd=ROOT, stdout=subprocess.PIPE)
    if result.returncode not in allowed:
        raise Undecided(f'git {args[0]} exited with {result.returncode}')
    return result


def staged_key():
    """A digest of RELEVANT's staged modes, contents and paths, or None when they are the same as in HEAD."""
    if git('diff-index', '--cached', '--quiet', 'HEAD', '--', *RELEVANT, allowed=(0, 1)).returncode == 0:
        return None
    listing = git('ls-files', '-s', '-z', '--', *RELEVANT).stdout
    if not listing:
        raise Undecided('the index holds none of the files the tests need')
    return hashlib.sha256(listing).hexdigest().encode()


def run_check(folder):
    """Without the hook's GIT_* variables, which would point git at this repository from any folder."""
    env = {key: value for key, value in os.environ.items() if not key.startswith('GIT_')}
    return subprocess.run(CHECK.split(), cwd=folder, env=env).returncode


def main():
    try:
        key = staged_key()
        if key is None:
            print(f'Host deploy tests skipped: nothing staged affects them. To run them anyway: {CHECK}')
            return 0
        # In the worktree's own git directory: untracked, and apart from worktrees with other installs.
        passed = ROOT / os.fsdecode(git('rev-parse', '--git-path', 'host-deploy-passed').stdout).rstrip('\n')
        if passed.exists() and key in passed.read_bytes().splitlines():
            print(f'Host deploy tests skipped: they already passed for this staged content. To run them anyway: {CHECK}')
            return 0
        with tempfile.TemporaryDirectory(prefix='prizecheck-host-deploy-', ignore_cleanup_errors=True) as folder:
            git('checkout-index', '--all', '--ignore-skip-worktree-bits', f'--prefix={folder}/')
            if staged_key() != key:  # another process staged something in between
                print('Host deploy tests not run: the staged content changed while it was read. Commit again to check it.')
                return 1
            for installed in ('node_modules', '.venv'):
                (Path(folder) / installed).symlink_to(ROOT / installed)
            print('Host deploy tests running on the staged content, about 18 minutes: a file they use is staged and this '
                  'content has not passed yet.', flush=True)
            code = run_check(folder)
    except (OSError, Undecided) as error:
        print(f'Host deploy tests running on the working tree, with no pass recorded: cannot use the staged content ({error}).',
              flush=True)
        return run_check(ROOT)
    if code == 0:
        try:
            with passed.open('ab') as record:
                record.write(key + b'\n')
        except OSError as error:
            print(f'Host deploy tests passed, but the pass was not recorded, so they will run again: {error}')
        # `git commit` reads the index again after the hook, so what was staged meanwhile would be committed untested.
        try:
            changed = staged_key() != key
        except (OSError, Undecided):
            changed = True
        if changed:
            print('Host deploy tests passed, but the staged content changed while they ran. Commit again to check it.')
            return 1
    return code


if __name__ == '__main__':
    sys.exit(main())
