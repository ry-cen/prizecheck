"""The deployment pipeline's wiring (spec: docs/deployment-oracle.md, docs/deployment-dev.md): one shared build
checks the commit, builds each architecture natively and joins them, dev deploys only by hand, production reuses a dev
build or runs the same shared build itself, and the addresses that make
up the client-IP chain (compose.prod.yml, deploy/docker/nginx.conf, deploy/oracle/Caddyfile) agree. Text and regex only:
no YAML library is available to the tooling tests."""
import importlib.util
import ipaddress
import json
import os
from pathlib import Path
import re
import shutil
import socket
import subprocess
import sys
import tempfile
import textwrap
import unittest

ROOT = Path(__file__).resolve().parents[2]
DEV = (ROOT / '.github/workflows/deploy-dev.yml').read_text()
BUILD = (ROOT / '.github/workflows/build-images.yml').read_text()
PROD = (ROOT / '.github/workflows/deploy-prod.yml').read_text()
VERIFY = (ROOT / '.github/workflows/verify.yml').read_text()
SCRIPT = (ROOT / 'deploy/host/prizecheck-deploy.sh').read_text()
COMPOSE_DEV = (ROOT / 'compose.deploy.yml').read_text()
COMPOSE_PROD = (ROOT / 'compose.prod.yml').read_text()
NGINX = (ROOT / 'deploy/docker/nginx.conf').read_text()
UNIT_SERVICE = (ROOT / 'deploy/host/prizecheck-catalog-refresh.service').read_text()
UNIT_TIMER = (ROOT / 'deploy/host/prizecheck-catalog-refresh.timer').read_text()
CADDYFILE = (ROOT / 'deploy/oracle/Caddyfile').read_text()
PROD_ENV = (ROOT / 'deploy/host/prizecheck-prod.env.example').read_text()


def uncommented(text):
    return re.sub(r'(?m)^\s*#.*$', '', text)


def between(text, start, end):
    return text[text.index(start):text.index(end)]


RELEASE_PR = "github.event_name == 'pull_request' && github.base_ref == 'main'"


def job_body(name):
    """The text of one verify.yml job, from its key to the next job's key."""
    jobs = VERIFY[VERIFY.index('\njobs:'):]
    start = jobs.index(f'\n  {name}:\n') + 1
    following = re.search(r'(?m)^  [a-z][a-z-]*:$', jobs[start + 1 + len(name) + 3:])
    end = start + 1 + len(name) + 3 + following.start() if following else len(jobs)
    body = jobs[start:end].rstrip('\n')
    # Drop the comment block that introduces the next job.
    return re.sub(r'(\n  #[^\n]*)+$', '', body) + '\n'


def one(pattern, text):
    found = re.findall(pattern, text)
    assert len(found) == 1, (pattern, found)
    return found[0]


DB_SUBSTITUTION = '/${PRIZECHECK_DB:-prizecheck}'
STORE_SUBSTITUTION = '/${PRIZECHECK_PUBLIC_DIR:-public}:'


def without_dataset_substitutions(text):
    """compose.deploy.yml as it was before the dataset pointer: the two substitutions undone."""
    return text.replace(DB_SUBSTITUTION, '/prizecheck').replace(STORE_SUBSTITUTION, '/public:')



class DeployPipelineTest(unittest.TestCase):
    def test_every_deploy_action_is_pinned_to_a_commit(self):
        for name, text in (('deploy-dev.yml', DEV), ('build-images.yml', BUILD), ('deploy-prod.yml', PROD)):
            uses = re.findall(r'(?m)^\s*-?\s*uses:\s*(\S.*)$', text)
            self.assertTrue(uses, name)
            for line in uses:
                if line.startswith('./'):
                    continue
                self.assertRegex(line, r'@[0-9a-f]{40} # v\d', f'{name}: {line}')

    def test_the_shared_build_builds_each_architecture_natively_then_joins_them(self):
        self.assertIn('runner: ubuntu-24.04-arm', BUILD)
        self.assertIn('platforms: linux/${{ matrix.arch }}', BUILD)
        self.assertIn('arch: [amd64, arm64]', BUILD)
        create = one(r'(?m)^.*imagetools create.*$', BUILD)
        for part in ('-t "$repo:$GITHUB_SHA"', '-t "$repo:$POINTER"', '"$repo:$GITHUB_SHA-amd64"', '"$repo:$GITHUB_SHA-arm64"'):
            self.assertIn(part, create)
        self.assertRegex(BUILD, r'(?m)^  workflow_call:$')
        # A caller's env doesn't reach a called workflow, so the build names its own registry.
        self.assertRegex(BUILD, r'(?m)^  REGISTRY: ghcr\.io/ry-cen$')
        self.assertNotRegex(BUILD, r'(?m)^  (push|pull_request|workflow_dispatch):')

    def test_dev_deploys_only_when_run_by_hand(self):
        trigger = between(DEV, '\non:', '\npermissions:')
        self.assertIn('workflow_dispatch:', trigger)
        self.assertNotIn('push:', trigger)
        self.assertRegex(between(DEV, '\n  build:', '\n  deploy:'), r'uses: \./\.github/workflows/build-images\.yml')
        self.assertRegex(between(DEV, '\n  deploy:', '\n  rollback:'), r'(?m)^    needs: build$')
        for forbidden in ('build-push-action', 'imagetools create'):
            self.assertNotIn(forbidden, DEV)
        self.assertIn('pointer: dev', DEV)

    def test_the_scanner_index_image_builds_on_both_architectures_without_the_real_model_test(self):
        job = job_body('scanner-index-image')
        self.assertIn('ubuntu-24.04-arm', job)
        self.assertIn('runs-on: ${{ matrix.runner }}', job)
        self.assertIn('push: false', job)
        self.assertNotIn('target: test', job)
        self.assertNotIn('docker run', job)

    def test_the_scanner_real_model_test_is_an_optional_integration_job_on_both_architectures(self):
        job = job_body('integration-scanner-model')
        self.assertIn('ubuntu-24.04-arm', job)
        self.assertIn('target: test', job)
        self.assertIn('docker run --rm prizecheck-scanner-index-test', job)
        self.assertIn("inputs.integration == 'sharded' || inputs.integration == 'full' || (" + RELEASE_PR + ')', job)

    def test_the_default_checks_need_no_database_and_no_browser(self):
        for name, steps in (('checks', ('npx prettier --check .', 'npm run guardrails:main', 'npm run check',
                                        'compileall -q api scripts', 'vite build', 'npm run check:bundle',
                                        'npm run test:unit')),
                            ('host-deploy-tests', ('npm run guardrails:host-deploy',))):
            job = job_body(name)
            for required in ('npm ci', 'api/requirements.txt', *steps):
                self.assertIn(required, job)
            # GitHub reports a job as success when `if` skips a step or `continue-on-error` hides a failure.
            self.assertNotRegex(uncommented(job), r'(?m)^\s+(- )?(if|continue-on-error):')
            for forbidden in ('postgres', 'playwright', 'npm run verify', 'TEST_ADMIN_DATABASE_URL', 'services:'):
                self.assertNotIn(forbidden, job.lower() if forbidden.islower() else job)

    def test_the_two_default_jobs_split_the_guardrails_with_nothing_left_out_or_run_twice(self):
        scripts = json.loads((ROOT / 'package.json').read_text())['scripts']
        self.assertEqual(scripts['guardrails'], 'npm run guardrails:main && npm run guardrails:host-deploy')
        left_out = one(r'scripts/tooling_tests\.py --except (\S+)', scripts['guardrails:main'])
        self.assertEqual(one(r'unittest discover -s tests/tooling -p (\S+) -v$', scripts['guardrails:host-deploy']), left_out)
        for script in ('check_guardrails.py', 'check_python_boundaries.py', 'check_web_boundaries.py', 'title_case_labels.mjs'):
            self.assertIn(script, scripts['guardrails:main'])
        spec = importlib.util.spec_from_file_location('tooling_tests', ROOT / 'scripts/tooling_tests.py')
        tooling_tests = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(tooling_tests)
        # Nested folders too: neither half looks in one, so a test file there fails here.
        every = sorted(path.name for path in Path(__file__).parent.rglob('test_*.py'))
        self.assertEqual(sorted([*tooling_tests.files_except(left_out), left_out]), every)
        with self.assertRaises(SystemExit):
            tooling_tests.files_except('test_renamed_away.py')
        steps = re.findall(r'(?m)^        run: (npm run guardrails\S*)$', job_body('checks') + job_body('host-deploy-tests'))
        self.assertEqual(steps, ['npm run guardrails:main', 'npm run guardrails:host-deploy'])

    def test_only_the_auth_leg_and_the_operations_job_leave_the_host_deploy_tests_that_need_no_database_to_their_own_job(self):
        flag = '--only-database-host-deploy-tests'
        commands = {path.name: uncommented(path.read_text()) for path in (ROOT / '.github/workflows').iterdir()}
        self.assertEqual({name: text.count(flag) for name, text in commands.items() if flag in text}, {'verify.yml': 2})
        self.assertIn(f'            args: --suite auth --fast {flag}\n', job_body('integration-legs'))
        self.assertIn(f'run: npm run verify -- --suite operations {flag}\n', job_body('integration-operations'))
        self.assertNotIn(flag, (ROOT / 'package.json').read_text())
        # Their own job has no database: every test that needs one must match the names those two run, and no other may.
        names = re.findall(r'-k (\S+)', one(r'(?m)^ +\.venv/bin/python -m unittest .*test_host_deploy_script.*$', (ROOT / 'scripts/ci.sh').read_text()))
        tests = re.split(r'(?m)^    def (?=\w+\()', (ROOT / 'tests/tooling/test_host_deploy_script.py').read_text())[1:]
        needs = re.compile(r'self\.(pg_admin|private_pg16)\(|(TEST_ADMIN|RECOVERY_TEST)_DATABASE_URL')
        tests = {body[:body.index('(')]: bool(needs.search(body)) for body in tests if body.startswith('test_')}
        self.assertTrue(any(tests.values()))
        self.assertEqual({name for name, database in tests.items() if database},
                         {name for name in tests if any(part in name for part in names)})
        # It runs for every trigger and choice: it has no condition of its own and waits for nothing.
        self.assertNotRegex(job_body('host-deploy-tests'), r'(?m)^    (if|needs):')

    def test_the_handover_test_fails_without_psql_or_a_server_where_a_database_is_required(self):
        with tempfile.TemporaryDirectory() as scratch, socket.socket() as closed:
            psql = Path(scratch) / 'psql'
            psql.write_text('#!/bin/sh\nexit 1\n')
            psql.chmod(0o755)
            closed.bind(('127.0.0.1', 0))  # bound but not listening: a connection is refused
            url = f'postgresql://nobody@127.0.0.1:{closed.getsockname()[1]}/none'
            for required, path, server, reason in (('1', scratch, {}, 'needs a disposable server'),
                                                   ('1', '/nonexistent', {'RECOVERY_TEST_DATABASE_URL': url}, 'needs psql on PATH'),
                                                   ('1', scratch, {'RECOVERY_TEST_DATABASE_URL': url}, 'is not reachable'),
                                                   ('', scratch, {}, 'needs a disposable server')):
                with self.subTest(required=required, reason=reason):
                    env = {key: value for key, value in os.environ.items() if key not in ('TEST_ADMIN_DATABASE_URL', 'RECOVERY_TEST_DATABASE_URL')}
                    env.update(server, PATH=path, PRIZECHECK_REQUIRE_TEST_DATABASE=required)
                    result = subprocess.run([sys.executable, '-m', 'unittest', 'discover', '-s', 'tests/tooling', '-p', 'test_host_deploy_script.py',
                                             '-k', 'test_the_handover_sql_against_a_real_server', '-v'], cwd=ROOT, env=env, capture_output=True, text=True)
                    self.assertIn(reason, result.stderr)
                    self.assertIn('FAILED (failures=1)' if required else 'OK (skipped=1)', result.stderr)

    def test_only_the_local_hook_leaves_the_host_deploy_tests_to_what_is_staged(self):
        self.assertEqual(json.loads((ROOT / 'package.json').read_text())['scripts']['test:fast'],
                         'npm run guardrails:main && .venv/bin/python scripts/staged_host_deploy.py')
        self.assertIn('npm run test:fast', (ROOT / '.husky/pre-commit').read_text())
        for path in (*sorted((ROOT / '.github/workflows').iterdir()), ROOT / 'scripts/ci.sh'):
            for local_only in ('test:fast', 'staged_host_deploy'):
                self.assertNotIn(local_only, path.read_text(), path.name)

    def test_the_unit_test_script_leaves_out_integration_and_model_tests(self):
        script = json.loads((ROOT / 'package.json').read_text())['scripts']['test:unit']
        self.assertIn('web/src', script)
        self.assertNotIn('auth/tests', script)
        for excluded in ('**/*.local.test.ts', '**/*.models.test.ts'):
            self.assertIn(f'--exclude "{excluded}"', script)

    def test_the_integration_jobs_run_only_when_a_dispatch_asks_for_them(self):
        on = VERIFY[:VERIFY.index('\njobs:')]
        self.assertRegex(on, r'(?m)^  workflow_dispatch:$')
        self.assertRegex(on, r'(?m)^      integration:$')
        self.assertRegex(on, r'(?m)^        options:\n          - none\n          - sharded\n          - full\n          - operations\n        default: none$')
        self.assertNotIn('inputs.full', VERIFY)
        # Sharded is also due on every pull request to main (a release); the unsharded full gate only on request.
        self.assertIn(f"    if: ${{{{ inputs.integration == 'sharded' || ({RELEASE_PR}) }}}}", job_body('integration-legs'))
        self.assertIn("    if: ${{ inputs.integration == 'full' }}", job_body('integration-full'))
        self.assertNotIn('pull_request', job_body('integration-full'))
        self.assertNotIn('pull_request', job_body('checks'))
        self.assertNotIn('pull_request', job_body('host-deploy-tests'))
        self.assertNotIn('pull_request', job_body('scanner-index-image'))
        # The deep suites live only in the optional jobs.
        for name in ('checks', 'host-deploy-tests', 'scanner-index-image', 'verify'):
            body = job_body(name)
            for deep in ('playwright', 'postgres', 'npm run verify'):
                self.assertNotIn(deep, body.lower(), f'{name} must not run {deep}')
        legs = job_body('integration-legs')
        for arg in ('--suite api --fast --shard 1/3', '--suite api --fast --shard 3/3', '--suite auth --fast',
                    *(f'--suite browser --fast --shard {n}/12\n' for n in range(1, 13))):
            self.assertIn(arg, legs)
        self.assertEqual(len(re.findall(r'(?m)^          - leg: ', legs)), 16)
        self.assertIn('run: npm run verify\n', job_body('integration-full'))

    def test_each_integration_leg_has_its_own_job_timeout(self):
        job = job_body('integration-legs')
        self.assertIn('    timeout-minutes: ${{ matrix.timeout }}\n', job)
        entries = re.findall(r'(?ms)^          - leg: ([^\n]+)\n(.*?)(?=^          - leg:|^    services:)', job)
        expected = {**{f'api-{n}': 25 for n in range(1, 4)}, 'auth': 25,
                    **{f'browser-{n}': 25 for n in range(1, 13)}}
        self.assertEqual({name for name, _ in entries}, set(expected))
        for name, entry in entries:
            with self.subTest(leg=name):
                self.assertEqual(int(one(r'(?m)^            timeout: (\d+)$', entry)), expected[name])

    def test_the_operations_choice_runs_only_the_operations_suite_on_its_own_job(self):
        job = job_body('integration-operations')
        self.assertIn("    if: ${{ inputs.integration == 'operations' }}", job)
        self.assertNotIn('pull_request', job)
        self.assertIn('run: npm run verify -- --suite operations --only-database-host-deploy-tests\n', job)
        # The same database service and client the full job uses, and the history the runtime fixtures need.
        for required in ('image: postgres:16', 'postgresql-client-16', 'fetch-depth: 0', 'TEST_ADMIN_DATABASE_URL: postgresql://postgres:test-only-password@127.0.0.1:5432/postgres'):
            self.assertIn(required, job)
            self.assertIn(required, job_body('integration-full'))
        self.assertNotIn('playwright', job.lower())
        # Its own cap, below the full gate's 75 minutes.
        minutes = int(one(r'(?m)^    timeout-minutes: (\d+)$', job))
        self.assertLessEqual(minutes, 25)
        self.assertLess(minutes, int(one(r'(?m)^    timeout-minutes: (\d+)$', job_body('integration-full'))))
        # No other deep job runs for it; the default checks and the scanner index image still do.
        for name in ('integration-legs', 'integration-full', 'integration-scanner-model'):
            self.assertNotIn("inputs.integration == 'operations'", job_body(name), name)
        self.assertIn("inputs.integration == 'full'", job_body('integration-scanner-model'))

    def test_a_verify_run_requires_the_operations_job_only_for_the_operations_choice(self):
        script = job_body('verify')
        cases = dict(re.findall(r'(?m)^\s+(none|sharded|full|operations)\) (.*) ;;$', script))
        self.assertEqual(set(cases), {'none', 'sharded', 'full', 'operations'})
        for choice, assignments in cases.items():
            self.assertIn('operations=success' if choice == 'operations' else 'operations=skipped', assignments, choice)
        # With the operations choice nothing else deep is required: legs, full and the scanner model must be skipped.
        self.assertEqual(cases['operations'], 'legs=skipped; full=skipped; operations=success; model=skipped')

    def test_the_verify_aggregator_requires_the_default_checks_and_every_requested_job(self):
        verify = job_body('verify')
        jobs = ['checks', 'host-deploy-tests', 'scanner-index-image', 'integration-legs', 'integration-full',
                'integration-operations', 'integration-scanner-model']
        needs = re.search(r'needs:\s*\[([^\]]*)\]', verify).group(1)
        self.assertEqual([n.strip() for n in needs.split(',') if n.strip()], jobs)
        # always() keeps it from being skipped with a failed or cancelled job; a skipped check counts as passing.
        self.assertRegex(verify, r'(?m)^    if: \$\{\{ always\(\) \}\}$')
        for name in jobs:
            self.assertIn(f'needs.{name}.result', verify)
        script = verify[verify.index('run: |'):]
        for required in ('test "$CHECKS_RESULT" = success', 'test "$HOST_DEPLOY_RESULT" = success',
                         'test "$SCANNER_INDEX_RESULT" = success',
                         'none) legs=skipped; full=skipped; operations=skipped; model=skipped ;;',
                         'sharded) legs=success; full=skipped; operations=skipped; model=success ;;',
                         'full) legs=skipped; full=success; operations=skipped; model=success ;;',
                         'operations) legs=skipped; full=skipped; operations=success; model=skipped ;;',
                         'test "$LEGS_RESULT" = "$legs"', 'test "$FULL_RESULT" = "$full"',
                         'test "$OPERATIONS_RESULT" = "$operations"', 'test "$SCANNER_MODEL_RESULT" = "$model"'):
            self.assertIn(required, script)
        # A pull request to main is due the sharded jobs even with no input, so skipped legs cannot pass there.
        self.assertIn("RELEASE_PR: ${{ " + RELEASE_PR + " && 'true' || 'false' }}", verify)
        self.assertIn('if [ "$RELEASE_PR" = true ] && [ "$INTEGRATION" = none ]; then INTEGRATION=sharded; fi', script)
        self.assertLess(script.index('RELEASE_PR" = true'), script.index('case "$INTEGRATION"'))
        # An unrecognised choice fails instead of passing with everything skipped.
        self.assertIn('exit 1', script)

    def test_the_verify_script_passes_only_when_every_default_job_succeeded(self):
        step = job_body('verify')
        script = textwrap.dedent(step[step.index('run: |\n') + len('run: |\n'):])
        passing = {'PATH': os.environ['PATH'], 'INTEGRATION': 'none', 'RELEASE_PR': 'false', 'CHECKS_RESULT': 'success',
                   'HOST_DEPLOY_RESULT': 'success', 'SCANNER_INDEX_RESULT': 'success', 'LEGS_RESULT': 'skipped',
                   'FULL_RESULT': 'skipped', 'OPERATIONS_RESULT': 'skipped', 'SCANNER_MODEL_RESULT': 'skipped'}

        def code(**changed):
            # GitHub's default shell for a run step is bash -e.
            return subprocess.run(['bash', '-e', '-c', script], env={**passing, **changed}, capture_output=True).returncode

        self.assertEqual(code(), 0)
        for name in ('CHECKS_RESULT', 'HOST_DEPLOY_RESULT', 'SCANNER_INDEX_RESULT'):
            for result in ('failure', 'cancelled', 'skipped', ''):  # a job stopped at its time limit reports cancelled
                with self.subTest(job=name, result=result):
                    self.assertNotEqual(code(**{name: result}), 0)
        # The auth leg and the operations job skip the host deploy tests that need no database, so their job must pass whatever the run was asked for.
        sharded = {'LEGS_RESULT': 'success', 'SCANNER_MODEL_RESULT': 'success'}
        for asked in ({'INTEGRATION': 'sharded', **sharded}, {'RELEASE_PR': 'true', **sharded},
                      {'INTEGRATION': 'full', 'FULL_RESULT': 'success', 'SCANNER_MODEL_RESULT': 'success'},
                      {'INTEGRATION': 'operations', 'OPERATIONS_RESULT': 'success'}):
            self.assertEqual(code(**asked), 0, asked)
            for result in ('failure', 'cancelled', 'skipped', ''):
                with self.subTest(asked=asked, host_deploy=result):
                    self.assertNotEqual(code(**asked, HOST_DEPLOY_RESULT=result), 0)

    def test_the_shared_build_gates_its_images_on_the_verify_check(self):
        self.assertRegex(between(BUILD, '\n  verify:', '\n  images:'), r'uses: \./\.github/workflows/verify\.yml')
        self.assertRegex(between(BUILD, '\n  images:', '\n    runs-on'), r'(?m)^    needs: verify$')
        self.assertNotRegex(PROD, r'verify\.yml')

    def test_prod_builds_only_through_the_shared_build_when_images_are_missing(self):
        for forbidden in ('build-push-action', 'imagetools create'):
            self.assertNotIn(forbidden, PROD)
        for required in ('branches: [main]', 'linux/arm64', 'missing=true', 'missing=false'):
            self.assertIn(required, PROD)
        build = between(PROD, '\n  build:', '\n  deploy:')
        self.assertRegex(build, r'uses: \./\.github/workflows/build-images\.yml')
        self.assertIn('pointer: main', build)
        # Only the build may push; finding and deploying the images only read them.
        self.assertEqual(PROD.count('packages: write'), 1)
        self.assertIn('packages: write', build)
        self.assertIn('packages: read', between(PROD, '\n  images:', '\n  build:'))
        self.assertIn("needs.images.outputs.missing == 'true'", build)
        deploy = between(PROD, '\n  deploy:', '\n  rollback:')
        self.assertRegex(deploy, r'(?m)^    needs: \[images, build\]$')
        for required in ("needs.images.result == 'success'", "needs.build.result == 'success'",
                         "needs.build.result == 'skipped'", '!cancelled()'):
            self.assertIn(required, deploy)

    def test_every_prod_job_is_gated_and_scoped_to_prod(self):
        jobs = PROD[PROD.index('\njobs:'):]
        names = re.findall(r'(?m)^  ([a-z-]+):$', jobs)
        self.assertEqual(names, ['images', 'build', 'deploy', 'rollback'])
        bodies = re.split(r'(?m)^  [a-z-]+:$', jobs)[1:]
        for name, body in zip(names, bodies):
            gates = re.findall(r"(?m)^    if: .*vars\.PROD_DEPLOY_ENABLED == 'true'.*$", body)
            self.assertEqual(len(gates), 1, f'{name} needs its own PROD_DEPLOY_ENABLED gate')
        for required in ('name: prod', 'group: deploy-prod', 'tags: tag:ci-prod', 'secrets.PROD_SSH_PRIVATE_KEY',
                         'vars.PROD_SSH_KNOWN_HOSTS'):
            self.assertIn(required, PROD)
        self.assertNotIn('UNRAID_', PROD)
        self.assertEqual(set(re.findall(r'tag:ci[\w-]*', PROD)), {'tag:ci-prod'})

    def test_no_expression_is_interpolated_inside_a_run_script(self):
        for name, text in (('deploy-dev.yml', DEV), ('build-images.yml', BUILD), ('deploy-prod.yml', PROD)):
            indent = None
            for line in text.splitlines():
                if indent is not None and (not line.strip() or len(line) - len(line.lstrip()) > indent):
                    self.assertNotIn('${{', line, f'{name}: {line}')
                    continue
                indent = None
                if re.match(r'^\s*(- )?run: \|$', line):
                    indent = len(line) - len(line.lstrip()) + (2 if line.lstrip().startswith('- ') else 0)
                elif re.match(r'^\s*(- )?run: ', line):
                    self.assertNotIn('${{', line, f'{name}: {line}')

    def test_dev_ssh_names_and_legacy_guide_mapping(self):
        self.assertNotIn('UNRAID_', DEV)
        for name in ('HOST', 'USER', 'KNOWN_HOSTS', 'PRIVATE_KEY'):
            self.assertEqual(DEV.count(f'DEV_SSH_{name}'), 4 if name == 'HOST' else 2)
        self.assertEqual(DEV.count("vars.DEV_SSH_USER || 'root'"), 2)
        self.assertIn('Deploy on dev host', DEV)
        self.assertIn('Roll back on dev host', DEV)
        guide = (ROOT / 'docs/deployment-dev.md').read_text()
        stub = (ROOT / 'docs/deployment-unraid.md').read_text()
        for reference in ('step 1', 'step 2', 'step 4', 'Create the env file',
                          'Updating the host files', 'Perform the initial deployment', 'Apply the catalog rules'):
            self.assertIn(reference, stub)
        for anchor in re.findall(r'deployment-dev.md#([a-z0-9-]+)', stub):
            headings = {re.sub(r'[^a-z0-9 -]', '', h.lower()).strip().replace(' ', '-')
                        for h in re.findall(r'(?m)^#{1,6} (.+)$', guide)}
            self.assertIn(anchor, headings)
        self.assertIn('from="100.64.0.0/10,fd7a:115c:a1e0::/48",restrict,command=', guide)
        self.assertIn('## Moving dev to a new host', guide)
        self.assertIn('tar --numeric-owner', guide)

    def host_units(self):
        """HOST_UNITS from the script, in order: the unit variable names resolved to their file names."""
        names = dict(re.findall(r'(?m)^([A-Z_]+_(?:SERVICE|TIMER))=(\S+)$', SCRIPT))
        body = re.search(r'(?s)^HOST_UNITS=\((.*?)\)$', SCRIPT, re.M).group(1)
        return [names[variable] for variable in re.findall(r'"\$([A-Z_]+)"', body)]

    def test_digest_lists_follow_host_units(self):
        units = self.host_units()
        self.assertEqual(len(units), 12)
        self.assertEqual(units, [f'prizecheck-{job}.{kind}' for job in ('catalog-refresh', 'backup', 'clone-export', 'clone-import', 'clone-prune',
                                                                   'riftbound-refresh')
                                 for kind in ('service', 'timer')])
        paths = [f'deploy/host/{unit}' for unit in units]
        recipe = ' '.join(paths)
        # Both workflows' digest lines.
        self.assertIn(f'cat compose.deploy.yml compose.riftbound.yml deploy/host/prizecheck-deploy.sh {recipe} | sha256sum', DEV)
        self.assertIn(f'cat compose.deploy.yml compose.prod.yml deploy/host/prizecheck-deploy.sh {recipe} | sha256sum', PROD)
        # The host script concatenates in the same order.
        self.assertIn('cat "${BUNDLE_FILES[@]}" "$SCRIPT_PATH" "${files[@]}" | sha256sum', SCRIPT)
        self.assertIn('"$PRIZECHECK_HOME/compose.prod.yml"', SCRIPT)
        oracle = (ROOT / 'docs/deployment-oracle.md').read_text()
        dev = (ROOT / 'docs/deployment-dev.md').read_text()
        self.assertIn(f'cat compose.deploy.yml compose.prod.yml deploy/host/prizecheck-deploy.sh {recipe} | sha256sum', oracle)
        self.assertIn(f'cat compose.deploy.yml compose.riftbound.yml deploy/host/prizecheck-deploy.sh {recipe} | sha256sum', dev)
        # The guides' scp and install lists name the same units in the same order (and the pull helper, which is not digested).
        for guide in (oracle, dev):
            scp = next(line for line in guide.splitlines() if line.startswith('scp ') and 'prizecheck-deploy.sh' in line)
            self.assertEqual(re.findall(r'deploy/host/(prizecheck-[a-z-]+\.(?:service|timer))', scp), units)
        self.assertIn('deploy/host/prizecheck-export-pull.sh', oracle)
        install = next(line for line in oracle.splitlines() if line.startswith('sudo install -m 0644 prizecheck-catalog-refresh.service'))
        self.assertEqual(re.findall(r'(prizecheck-[a-z-]+\.(?:service|timer))', install), units)
        self.assertNotIn('prizecheck-export-pull.sh', recipe)

    @staticmethod
    def service_block(name):
        """The lines of one service of compose.deploy.yml, parsed as a small YAML subset (maps, lists, inline lists, scalars)."""
        start = COMPOSE_DEV.index(f'\n  {name}:\n') + 1
        end = re.search(r'(?m)^\S', COMPOSE_DEV[start:]).start() + start if re.search(r'(?m)^\S', COMPOSE_DEV[start:]) else len(COMPOSE_DEV)
        lines = [line for line in COMPOSE_DEV[start:end].splitlines() if line.strip() and not line.strip().startswith('#')][1:]

        def value(text):
            text = text.strip()
            if text.startswith('['):
                return [part.strip().strip('"') for part in text[1:-1].split(',') if part.strip()]
            return text.strip('"')

        def parse(i, indent):
            result = None
            while i < len(lines):
                line = lines[i]
                depth = len(line) - len(line.lstrip())
                if depth < indent:
                    break
                text = line.strip()
                if text.startswith('- '):
                    result = [] if result is None else result
                    result.append(value(text[2:]))
                    i += 1
                    continue
                key, _, rest = text.partition(':')
                result = {} if result is None else result
                if rest.strip():
                    result[key] = value(rest)
                    i += 1
                else:
                    result[key], i = parse(i + 1, depth + 1)
            return result, i
        return parse(0, 4)[0]

    def test_clone_export_service_is_isolated(self):
        service = self.service_block('clone-export')
        self.assertEqual(service, {
            'image': '${PRIZECHECK_REGISTRY:-ghcr.io/ry-cen}/prizecheck-api:${PRIZECHECK_IMAGE_TAG}', 'profiles': ['export'], 'init': 'true',
            'read_only': 'true', 'tmpfs': ['/tmp'], 'entrypoint': ['python'], 'command': ['/app/scripts/staging_clone.py', 'export'],
            'labels': {'prizecheck.job': 'clone-export'},
            'environment': {'DATABASE_URL': 'postgresql://prizecheck_export:${PRIZECHECK_EXPORT_PASSWORD:-}@db:5432/prizecheck',
                            'RELEASE_COMMIT': '${PRIZECHECK_IMAGE_TAG:-}', 'TMPDIR': '/var/tmp/clone-export', 'PYTHONDONTWRITEBYTECODE': '1'},
            'volumes': ['${PRIZECHECK_DATA_DIR}/clone-export-tmp:/var/tmp/clone-export'], 'networks': ['backend'],
            'logging': {'driver': 'none'}, 'security_opt': ['no-new-privileges:true'], 'cap_drop': ['ALL']})
        # No other service is in the export profile or discards its logs, and nothing else mounts the scratch directory.
        self.assertEqual(re.findall(r'(?m)^\s+profiles: \[export\]$', COMPOSE_DEV).__len__(), 1)
        self.assertEqual(COMPOSE_DEV.count('driver: none'), 2)   # the export and the import services
        self.assertEqual(COMPOSE_DEV.count('clone-export-tmp'), 1)
        self.assertEqual(COMPOSE_DEV.count('PRIZECHECK_EXPORT_PASSWORD'), 1)

    def test_clone_import_service_is_isolated(self):
        service = self.service_block('clone-import')
        self.assertEqual(service, {
            'image': '${PRIZECHECK_REGISTRY:-ghcr.io/ry-cen}/prizecheck-api:${PRIZECHECK_IMAGE_TAG}', 'profiles': ['import'], 'init': 'true',
            'read_only': 'true', 'tmpfs': ['/tmp'], 'entrypoint': ['python'], 'command': ['--version'],
            'labels': {'prizecheck.job': 'clone-import'},
            'environment': {'<<': '*api-environment',
                            'DATABASE_URL': 'postgresql://prizecheck_import:${PRIZECHECK_IMPORT_PASSWORD:-}@db:5432/${PRIZECHECK_DB:-prizecheck}',
                            'OWNER_EMAIL': '${OWNER_EMAIL:-}', 'STAGING_CLONE_PREFLIGHT': 'import', 'PYTHONDONTWRITEBYTECODE': '1'},
            'volumes': ['${PRIZECHECK_DATA_DIR}/art:/var/lib/prizecheck/art',
                        '${PRIZECHECK_DATA_DIR}/${PRIZECHECK_PUBLIC_DIR:-public}:/var/lib/prizecheck/public',
                        '${PRIZECHECK_DATA_DIR}/clone-import-tmp:/var/tmp/clone-import:ro'],
            'networks': ['backend'], 'logging': {'driver': 'none'}, 'security_opt': ['no-new-privileges:true'], 'cap_drop': ['ALL']})
        self.assertEqual(len(re.findall(r'(?m)^\s+profiles: \[import\]$', COMPOSE_DEV)), 1)
        self.assertEqual(COMPOSE_DEV.count('clone-import-tmp'), 1)
        self.assertEqual(COMPOSE_DEV.count('PRIZECHECK_IMPORT_PASSWORD'), 1)
        self.assertNotIn('ports:', COMPOSE_DEV[COMPOSE_DEV.index('\n  clone-import:\n'):COMPOSE_DEV.index('\nnetworks:\n')])

    def test_dev_deploy_timeout_covers_the_lock_wait(self):
        # The host script waits up to 420 s for a dataset switch, so the job's cap must exceed the old 30 minutes.
        job = DEV[DEV.index('\n  deploy:\n'):]
        job = job[:job.index('\n  rollback:\n')] if '\n  rollback:\n' in job else job
        self.assertGreaterEqual(int(one(r'(?m)^    timeout-minutes: (\d+)$', job)), 35)

    def test_the_new_units(self):
        prefix = 'ExecStart=/bin/bash /opt/prizecheck-prod/bin/prizecheck-deploy.sh '
        for job, timeout in (('export', '20min'), ('import', '4h'), ('prune', '10min')):
            service = (ROOT / f'deploy/host/prizecheck-clone-{job}.service').read_text()
            self.assertIn(f'{prefix}clone-{job}\n', service)
            for line in ('Wants=docker.service', 'After=docker.service', 'Type=oneshot', 'User=root', 'Environment=HOME=/root',
                         'StandardOutput=journal', 'StandardError=journal', 'KillMode=control-group', f'TimeoutStartSec={timeout}'):
                self.assertIn(line + '\n', service, (job, line))
            timer = (ROOT / f'deploy/host/prizecheck-clone-{job}.timer').read_text()
            self.assertIn('Persistent=true\n', timer)
            self.assertIn('WantedBy=timers.target\n', timer)
            self.assertNotRegex(timer, r'(?m)^(OnBootSec|OnStartupSec|OnActiveSec)=')
            calendar = one(r'(?m)^OnCalendar=(.*)$', timer)
            if job == 'prune':
                self.assertEqual(calendar, 'daily')
                self.assertIn('RandomizedDelaySec=1h\n', timer)
            else:
                token = '@STAGING_EXPORT_AT@' if job == 'export' else '@STAGING_CLONE_AT@'
                self.assertEqual(calendar, f'*-*-* {token}:00 UTC')
                self.assertNotRegex(timer, r'\d\d:\d\d')

    def test_the_prod_edge_addresses_agree(self):
        compose = uncommented(COMPOSE_PROD)
        subnet = ipaddress.ip_network(one(r'subnet:\s*(\S+)', compose))
        ip_range = ipaddress.ip_network(one(r'ip_range:\s*(\S+)', compose))
        gateway = ipaddress.ip_address(one(r'gateway:\s*(\S+)', compose))
        web = ipaddress.ip_address(one(r'ipv4_address:\s*(\S+)', compose))
        trusted = ipaddress.ip_address(one(r'TRUSTED_PROXY_IPS:\s*(\S+)', compose))
        self.assertTrue(ip_range.subnet_of(subnet))
        self.assertIn(web, subnet)
        self.assertNotIn(web, ip_range)
        self.assertEqual(web, trusted)
        self.assertIn(gateway, subnet)
        self.assertNotIn(gateway, ip_range)
        realip = ipaddress.ip_address(one(r'set_real_ip_from\s+(\S+);', uncommented(NGINX)))
        self.assertEqual(gateway, realip)

    def test_dev_compose_keeps_dev_behaviour(self):
        for kept in ('TRUSTED_PROXY_IPS: ""', 'SIGNUP_MODE: ${PRIZECHECK_SIGNUP_MODE:-owner-only}',
                     '"${PRIZECHECK_WEB_BIND:-127.0.0.1}:${PRIZECHECK_WEB_PORT:-8088}:8080"'):
            self.assertIn(kept, COMPOSE_DEV)
        self.assertNotIn('ipam', COMPOSE_DEV)

    def test_the_only_compose_changes_for_the_dataset_pointer_are_two_substitutions(self):
        # Four connection strings name the database (the import service's is the fourth); the api, tools and import services mount
        # the public store directory.
        self.assertEqual(COMPOSE_DEV.count(DB_SUBSTITUTION), 4)
        self.assertEqual(COMPOSE_DEV.count(STORE_SUBSTITUTION), 3)
        old = without_dataset_substitutions(COMPOSE_DEV)
        self.assertNotIn('PRIZECHECK_DB', old)
        self.assertNotIn('PRIZECHECK_PUBLIC_DIR', old)
        # The clone-export service's own string keeps the literal name: it always reads the production database.
        self.assertEqual(len(re.findall(r'(?m)@db:5432/prizecheck$', old)), 5)
        self.assertEqual(old.count('${PRIZECHECK_DATA_DIR}/public:/var/lib/prizecheck/public'), 3)
        # The database service's own name, its health check and the in-container directory stay as they were.
        self.assertIn('POSTGRES_DB: prizecheck\n', COMPOSE_DEV)
        self.assertIn('pg_isready -h 127.0.0.1 -U prizecheck -d prizecheck"', COMPOSE_DEV)
        self.assertEqual(COMPOSE_DEV.count('PUBLIC_PROJECTION_DIR: /var/lib/prizecheck/public'), 1)
        # Against the slice-2 commit's file: the only addition since is the clone-export service block.
        if shutil.which('git'):
            base = subprocess.run(['git', 'show', '51843da9:compose.deploy.yml'], cwd=ROOT, capture_output=True, text=True)
            if base.returncode == 0:
                start = COMPOSE_DEV.index('  # Production only, run by `prizecheck-deploy.sh clone-export`')
                end = COMPOSE_DEV.index('networks:\n  # PostgreSQL and the API')
                self.assertEqual(COMPOSE_DEV[:start] + COMPOSE_DEV[end:], base.stdout)

    def real_compose(self):
        """The command for a real Compose: the plugin, or the standalone binary. Skips only where neither it nor docker exists;
        docker without Compose is a failure."""
        if shutil.which('docker') and subprocess.run(['docker', 'compose', 'version'], capture_output=True).returncode == 0:
            return ['docker', 'compose']
        if shutil.which('docker-compose'):
            return ['docker-compose']
        if shutil.which('docker'):
            self.fail('docker is installed but has no Compose (the plugin or docker-compose): the render comparison cannot run')
        self.skipTest('needs Compose (docker compose or docker-compose)')

    def test_docker_renders_the_same_production_and_dev_model_as_before(self):
        compose = self.real_compose()
        env_text = ('PRIZECHECK_DATA_DIR=/srv/prizecheck-test\nPOSTGRES_PASSWORD=' + 'a1b2c3d4e5' * 4 + '\nBETTER_AUTH_SECRET=' + 'f6e5d4c3b2' * 4
                    + '\nINTERNAL_AUTH_SECRET=' + 'f6e5d4c3b2' * 4 + '\nOWNER_EMAIL=o@example.com\nPUBLIC_ORIGIN=https://prizecheck.example.com\n'
                    'PRIZECHECK_PROJECT=prizecheck-prod\nMAIL_MODE=http\nPRIZECHECK_WEB_BIND=127.0.0.1\n')
        # The baseline is the compose file at the slice-2 commit. This slice adds exactly the clone-export service (profile export),
        # so the file without that block must equal it, and the --profile tools model of the new file must equal the old one.
        service_start = COMPOSE_DEV.index('  # Production only, run by `prizecheck-deploy.sh clone-export`')
        service_end = COMPOSE_DEV.index('networks:\n  # PostgreSQL and the API')
        without_export = COMPOSE_DEV[:service_start] + COMPOSE_DEV[service_end:]
        shown = subprocess.run(['git', 'show', '51843da9:compose.deploy.yml'], cwd=ROOT, capture_output=True, text=True) if shutil.which('git') else None
        if shown is not None and shown.returncode == 0:
            self.assertEqual(shown.stdout, without_export)
            baseline = shown.stdout
        else:
            baseline = without_export
        with tempfile.TemporaryDirectory() as scratch:
            scratch = Path(scratch)
            project = scratch / 'project'
            project.mkdir()
            (project / 'prizecheck.env').write_text(env_text)
            (scratch / 'old.yml').write_text(baseline)
            (scratch / 'new.yml').write_text(COMPOSE_DEV)
            (scratch / 'prod.yml').write_text(COMPOSE_PROD)
            clean = {key: value for key, value in os.environ.items() if not key.startswith(('PRIZECHECK_', 'COMPOSE_', 'MAIL_'))}

            def render(*files, **extra):
                command = [*compose, '--project-directory', str(project), '--env-file', str(project / 'prizecheck.env'), '--profile', 'tools']
                for file in files:
                    command += ['-f', str(scratch / file)]
                result = subprocess.run([*command, 'config', '--format', 'json'], capture_output=True, text=True, timeout=120,
                                        env={**clean, 'PRIZECHECK_IMAGE_TAG': 'ab' * 20, 'PRIZECHECK_SIGNUP_MODE': 'owner-only', **extra})
                self.assertEqual(result.returncode, 0, result.stderr)
                model = json.loads(result.stdout)
                # The tools profile is active: the services that name the database and the store are all there.
                for service in ('api', 'auth', 'web', 'db', 'tools', 'scanner-index'):
                    self.assertIn(service, model['services'], (files, sorted(model['services'])))
                return model

            for old_files, new_files in ((('old.yml', 'prod.yml'), ('new.yml', 'prod.yml')), (('old.yml',), ('new.yml',))):
                old = render(*old_files)
                # Unset (the defaults), or set to the base pair as the host script does: the same model.
                self.assertEqual(render(*new_files), old, new_files)
                self.assertEqual(render(*new_files, PRIZECHECK_DB='prizecheck', PRIZECHECK_PUBLIC_DIR='public'), old, new_files)
            # The script's rendered-model check reads these fields, so a real Compose must print each one.
            real = render('new.yml')
            for service in ('api', 'auth'):
                self.assertTrue(real['services'][service]['environment']['DATABASE_URL'].endswith('@db:5432/prizecheck'), service)
            targets = {(service, volume['target']): volume['source'] for service, spec in real['services'].items()
                       for volume in spec.get('volumes', []) if volume.get('type') == 'bind'}
            for key, source in ((('api', '/var/lib/prizecheck/public'), 'public'), (('api', '/var/lib/prizecheck/art'), 'art'),
                                (('auth', '/var/lib/prizecheck/mail'), 'mail'), (('db', '/var/lib/postgresql/data'), 'postgres')):
                self.assertEqual(targets[key], '/srv/prizecheck-test/' + source, key)
            self.assertTrue(all(port.get('host_ip') == '127.0.0.1' for port in real['services']['web']['ports']))
            self.assertEqual(real['services']['auth']['environment']['MAIL_MODE'], 'http')
            # A project name given after the subcommand is either rejected by this Compose or wins over the one given before it; it
            # is never ignored. Other versions may take the second path, which is why a clone refuses forwarded Compose arguments altogether.
            command = [*compose, '--project-directory', str(project), '--env-file', str(project / 'prizecheck.env'), '--project-name',
                       'prizecheck-dev', '-f', str(scratch / 'new.yml'), '--profile', 'tools', 'config', '--project-name', 'late-name', '--format', 'json']
            late = subprocess.run(command, capture_output=True, text=True, timeout=120,
                                  env={**clean, 'PRIZECHECK_IMAGE_TAG': 'ab' * 20, 'PRIZECHECK_SIGNUP_MODE': 'owner-only'})
            if late.returncode == 0:
                self.assertEqual(json.loads(late.stdout)['name'], 'late-name')
            else:
                self.assertIn('unknown flag', late.stderr)
            # The import profile: the one service, with the isolation the host script's model check reads.
            command = [*compose, '--project-directory', str(project), '--env-file', str(project / 'prizecheck.env'), '--project-name',
                       'prizecheck-dev', '-f', str(scratch / 'new.yml'), '--profile', 'import', 'config', '--format', 'json']
            imported = subprocess.run(command, capture_output=True, text=True, timeout=120,
                                      env={**clean, 'PRIZECHECK_IMAGE_TAG': 'ab' * 20, 'PRIZECHECK_SIGNUP_MODE': 'owner-only',
                                           'PRIZECHECK_DB': 'prizecheck_c20260101t000000', 'PRIZECHECK_PUBLIC_DIR': 'public_c20260101t000000'})
            self.assertEqual(imported.returncode, 0, imported.stderr)
            service = json.loads(imported.stdout)['services']['clone-import']
            self.assertTrue(service['environment']['DATABASE_URL'].startswith('postgresql://prizecheck_import:@db:5432/prizecheck_c2026'))
            self.assertEqual(service['entrypoint'], ['python'])
            self.assertTrue(service['read_only'])
            self.assertEqual(sorted(service['networks']), ['backend'])
            self.assertEqual(service['logging']['driver'], 'none')
            self.assertEqual(service['cap_drop'], ['ALL'])
            self.assertNotIn('ports', service)
            mounts = {v['target']: (v['source'], v.get('read_only', False)) for v in service['volumes']}
            self.assertEqual(mounts['/var/lib/prizecheck/public'][0], '/srv/prizecheck-test/public_c20260101t000000')
            self.assertEqual(mounts['/var/tmp/clone-import'], ('/srv/prizecheck-test/clone-import-tmp', True))
            self.assertNotIn('clone-import', render('new.yml')['services'])
            # And the variables reach exactly the services that name a database or a store.
            clone = render('new.yml', PRIZECHECK_DB='prizecheck_c20260101t000000', PRIZECHECK_PUBLIC_DIR='public_c20260101t000000')
            base = render('new.yml')
            for service in ('api', 'auth', 'scanner-index'):
                url = clone['services'][service]['environment']['DATABASE_URL']
                self.assertTrue(url.endswith('@db:5432/prizecheck_c20260101t000000'), (service, url))
                self.assertTrue(base['services'][service]['environment']['DATABASE_URL'].endswith('@db:5432/prizecheck'), service)
            for service in ('api', 'tools'):
                sources = [volume['source'] for volume in clone['services'][service]['volumes'] if volume['target'] == '/var/lib/prizecheck/public']
                self.assertEqual(sources, ['/srv/prizecheck-test/public_c20260101t000000'], service)
                base_sources = [volume['source'] for volume in base['services'][service]['volumes'] if volume['target'] == '/var/lib/prizecheck/public']
                self.assertEqual(base_sources, ['/srv/prizecheck-test/public'], service)

    def test_the_dollar_rule_matches_what_a_real_compose_interpolates(self):
        compose = self.real_compose()
        # (value as written in the env file, whether the host script refuses it). Compose prints a literal `$` as `$$`.
        cases = (('synthetic$5example', False), ('synthetic-example$', False), ('a$-b', False), ('a$.b', False), ('a$ b', False),
                 ('a$:b', False), ('a$$b', False), ('"a$5b"', False), ('"a$-b"', False), ('a$x', True), ('a$_x', True),
                 ('a${x}', True), ('"a$x"', True), ('a$$$b', True), ("'a$x'", False), ('a$\u212Asuffix', True),
                 ('a$\u017Fsuffix', True), ('a$\u00e9b', True), ('a$\u00a3b', True))
        with tempfile.TemporaryDirectory() as scratch:
            scratch = Path(scratch)
            (scratch / 'd.yml').write_text('services:\n  a:\n    image: x\n    environment:\n      V: ${V-UNSET}\n')
            for value, refused in cases:
                (scratch / 'e.env').write_text(f'V={value}\n')
                result = subprocess.run([*compose, '--env-file', str(scratch / 'e.env'), '-f', str(scratch / 'd.yml'), 'config', '--format', 'json'],
                                        capture_output=True, text=True, timeout=60, env={k: v for k, v in os.environ.items() if k != 'V'})
                self.assertEqual(result.returncode, 0, (value, result.stderr))
                rendered = json.loads(result.stdout)['services']['a']['environment']['V']
                inner = value[1:-1] if value[0] in '"\'' else value
                literal = inner if value[0] == "'" else inner.replace('$$', '$')
                interpolated = rendered != literal.replace('$', '$$')
                if interpolated:
                    self.assertTrue(refused, (value, rendered))  # the rule never lets a real reference through
                else:
                    # The script may refuse more than Compose reads: any $ before a non-ASCII byte is refused as a precaution.
                    self.assertTrue(not refused or any(ord(c) > 127 for c in value), (value, rendered))

    def test_the_host_script_orders_its_locks_and_admits_the_dataset_commands(self):
        def body(start, end):
            return SCRIPT[SCRIPT.index(start):SCRIPT.index(end)]

        # deploy.lock (take_lock) comes before dataset.lock in every command that takes both.
        for start, end in (('cmd_deploy() {', 'restore_rules() {'), ('cmd_rollback() {', 'cmd_status() {'),
                           ('cmd_backup() {', 'cmd_init_store() {'), ('cmd_init_store() {', 'cmd_sign_in_code() {'),
                           ('cmd_signup_apply() {', 'cmd_tool() {'), ('cmd_clone_recover() {', 'usage() {'), ('cmd_db_restore() {', 'cmd_clone_recover() {')):
            text = body(start, end)
            self.assertLess(text.index('take_lock'), min(text.index(name) for name in ('take_dataset_after_deploy_lock', 'dataset_lock_exclusive') if name in text), start)
        self.assertIn('admit\n', body('cmd_tool() {', 'cmd_catalog_refresh() {'))
        compose = body('cmd_compose() {', 'cmd_clone_recover() {')
        self.assertIn('ps|logs|config|images|top|version) bind_dataset_problem || die', compose)
        self.assertLess(compose.index('admit'), compose.index('resolve_signup_mode'))
        # `compose` is admitted on its first word only; a clone refuses it after admission and before anything reaches Docker.
        self.assertIn('is not available while dataset', compose)
        self.assertLess(compose.index('*)\n      admit'), compose.index('is not available while dataset'))
        self.assertLess(compose.index('is not available while dataset'), compose.index('compose "$@"'))
        self.assertNotIn('compose_passthrough_problem', SCRIPT)
        self.assertIn('flock -x -w "$DATASET_EXCLUSIVE_WAIT" 7', SCRIPT)
        self.assertIn('DATASET_EXCLUSIVE_WAIT=60', SCRIPT)
        self.assertIn('clone-recover) cmd_clone_recover ;;', SCRIPT)
        self.assertIn('clone-recover ', body('usage() {', 'ssh_gate() {'))
        # The forced SSH command still reaches only deploy, rollback and status.
        self.assertNotIn('clone-recover', body('ssh_gate() {', 'main() {'))
        # The guard is called by the callers once they hold the lock, never from load_config or validate_config.
        self.assertNotIn('dataset_guard', body('validate_config() {', 'load_config() {'))
        self.assertNotIn('dataset_guard', body('load_config() {', 'compose() {'))
        # Admission wraps the dataset commands, and the lock-taking commands never go through it at dispatch.
        main = body('main() {', 'main "$@"')
        self.assertNotIn('admit', main)

    def test_the_dev_guide_documents_the_pointer_the_marker_recover_and_admission(self):
        guide = (ROOT / 'docs/deployment-dev.md').read_text()
        section = guide[guide.index('## Datasets, the closed marker and `clone-recover`'):guide.index('## Rolling back')]
        for text in ('state/dataset', 'state/clone-closed', 'clone-recover', 'PRIZECHECK_DB', 'PRIZECHECK_PUBLIC_DIR', 'Admission',
                     'Raw `docker` commands bypass all of this', 'ps', 'logs', 'config', 'images', 'top', 'version', 'MAIL_RELAY_*',
                     'MAIL_MODE', 'owner-only', '`catalog-refresh` repeats the checks'):
            self.assertIn(text, section)
        self.assertNotRegex(section, r'\b\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}\b')

    def test_signup_mode_comes_only_from_the_host_script(self):
        compose = uncommented(COMPOSE_DEV)
        # The default is owner-only; the env file's own SIGNUP_MODE is never interpolated, and the script refuses a
        # PRIZECHECK_SIGNUP_MODE there.
        self.assertEqual(re.findall(r'\$\{[^}]*SIGNUP_(?:MODE|READINESS)[^}]*\}', compose), ['${PRIZECHECK_SIGNUP_MODE:-owner-only}'])
        self.assertIn('RELEASE_COMMIT: ${PRIZECHECK_IMAGE_TAG:-}', compose)
        self.assertIn('SIGNUP_READINESS_FILE: /run/prizecheck/signup/${PRIZECHECK_IMAGE_TAG:-none}.json', compose)
        # Only production mounts the validated proof copy, as a read-only directory (a missing file would become a directory).
        self.assertIn('- ./signup-active:/run/prizecheck/signup:ro', uncommented(COMPOSE_PROD))
        self.assertIn('PRIZECHECK_SIGNUP_MODE="$mode"', SCRIPT)
        self.assertIn('"${COMPOSE[@]}" "${COMPOSE_ARGS[@]}" "$@"', SCRIPT)
        self.assertIn('SIGNUP_MODE=owner-only', PROD_ENV)

    def test_the_tools_service_gets_the_price_import_contact(self):
        # The price import refuses to run without a contact; only `tools` runs it (prizecheck-deploy.sh tool ...).
        tools = COMPOSE_DEV[COMPOSE_DEV.index('\n  tools:\n'):]
        tools = tools[:tools.index('    depends_on:')]
        self.assertIn('<<: *api-environment', tools)
        self.assertIn('PRICE_IMPORT_CONTACT: ${PRICE_IMPORT_CONTACT:-${OWNER_EMAIL}}', tools)
        self.assertEqual(len(re.findall(r'(?m)^\s*PRICE_IMPORT_CONTACT:', COMPOSE_DEV)), 1)
        for example in ('prizecheck-dev.env.example', 'prizecheck-prod.env.example'):
            text = (ROOT / 'deploy/host' / example).read_text()
            self.assertRegex(uncommented(text), r'(?m)^OWNER_EMAIL=')
            self.assertIn('PRICE_IMPORT_CONTACT', text)

    def test_native_sign_in_is_passed_to_auth_off_by_default_and_only_the_dev_env_names_it(self):
        auth = COMPOSE_DEV[COMPOSE_DEV.index('\n  auth:\n'):]
        auth = auth[:auth.index('    depends_on:')]
        self.assertIn('NATIVE_SIGN_IN: ${NATIVE_SIGN_IN:-off}', auth)
        self.assertEqual(len(re.findall(r'(?m)^\s*NATIVE_SIGN_IN:', COMPOSE_DEV)), 1)
        self.assertNotIn('NATIVE_SIGN_IN', (ROOT / 'compose.prod.yml').read_text())
        self.assertNotIn('NATIVE_SIGN_IN', (ROOT / 'deploy/host/prizecheck-prod.env.example').read_text())
        self.assertIn('# NATIVE_SIGN_IN=on', (ROOT / 'deploy/host/prizecheck-dev.env.example').read_text())

    def test_the_catalog_importer_and_check_get_the_same_user_agent_contact(self):
        # api (owner-started imports) and tools (the daily check) share the anchor that carries the contact.
        anchor = COMPOSE_DEV[COMPOSE_DEV.index('x-api-environment:'):COMPOSE_DEV.index('\nservices:')]
        self.assertIn('SCANNER_INDEX_CONTACT: ${SCANNER_INDEX_CONTACT:-${OWNER_EMAIL}}', anchor)
        for service in ('api', 'tools'):
            block = COMPOSE_DEV[COMPOSE_DEV.index(f'\n  {service}:\n'):]
            block = block[:block.index('    depends_on:')]
            self.assertTrue('environment: *api-environment' in block or '<<: *api-environment' in block, service)

    def test_catalog_refresh_is_a_subcommand_with_its_own_lock(self):
        body = SCRIPT[SCRIPT.index('cmd_catalog_refresh() {'):SCRIPT.index('cmd_compose() {')]
        self.assertIn('catalog-refresh) cmd_catalog_refresh ;;', SCRIPT)
        self.assertIn('catalog-refresh ', SCRIPT[SCRIPT.index('usage() {'):SCRIPT.index('ssh_gate() {')])
        # Its own non-blocking lock on fd 8; deploy.lock (take_lock, fd 9), which a deploy waits only 120 s for, is only
        # probed without waiting and never held.
        self.assertIn('exec 8>"$STATE_DIR/catalog-refresh.lock"', body)
        self.assertIn('flock -n 8', body)
        self.assertNotIn('take_lock', body)
        self.assertNotIn('9>', body)
        self.assertNotIn('flock -w', body)  # nothing here waits for or holds deploy.lock; the helper only probes it
        self.assertGreaterEqual(body.count('deploy_lock_held'), 4)  # at the start, before the check, before the index, before the record call
        probe = SCRIPT[SCRIPT.index('deploy_lock_held() {'):SCRIPT.index('cmd_catalog_refresh() {')]
        self.assertIn('flock -n "$STATE_DIR/deploy.lock" true', probe)
        self.assertIn('1) return 0', probe)  # only status 1 is "held"; anything else dies
        self.assertIn('-m app.catalog_refresh', body)
        self.assertIn('--record-index', body)
        # The price import (ADR 0019) is the first container run, labelled like the others, ahead of the check.
        price = 'tools /app/scripts/price_import_job.py </dev/null'
        self.assertIn(price, body)
        self.assertIn('-l "$CATALOG_REFRESH_LABEL" ' + price, body)
        self.assertLess(body.index(price), body.index('-m app.catalog_refresh'))
        self.assertLess(body.index(price), body.index('scanner-index'))

    def test_the_catalog_refresh_units_run_the_subcommand_daily_and_not_on_boot(self):
        self.assertIn('Type=oneshot', UNIT_SERVICE)
        self.assertRegex(UNIT_SERVICE, r'(?m)^Description=.*price import.*catalog change check.*scanner index')
        self.assertIn('ExecStart=/bin/bash /opt/prizecheck-prod/bin/prizecheck-deploy.sh catalog-refresh\n', UNIT_SERVICE)
        self.assertIn('TimeoutStartSec=infinity', UNIT_SERVICE)
        self.assertNotIn('Restart=', UNIT_SERVICE)
        self.assertNotIn('[Install]', UNIT_SERVICE)  # only the timer is enabled
        self.assertIn('OnCalendar=*-*-* 04:00:00 UTC\n', UNIT_TIMER)
        self.assertRegex(UNIT_TIMER, r'(?m)^RandomizedDelaySec=\d+min$')
        self.assertIn('Persistent=true', UNIT_TIMER)
        self.assertIn('WantedBy=timers.target', UNIT_TIMER)
        self.assertNotRegex(UNIT_TIMER, r'(?m)^(OnBootSec|OnStartupSec|OnActiveSec)=')
        self.assertIn('catalog-refresh) cmd_catalog_refresh ;;', SCRIPT)

    def test_the_guides_name_only_files_commands_and_anchors_that_exist(self):
        usage = SCRIPT[SCRIPT.index('usage() {'):SCRIPT.index('ssh_gate() {')]
        commands = set(re.findall(r'(?m)^  ([a-z][a-z-]+)\b', usage))
        self.assertIn('readiness', commands)
        for guide in ('deployment-oracle.md', 'deployment-dev.md'):
            text = (ROOT / 'docs' / guide).read_text()
            for path in set(re.findall(r'(?<![\w/.-])((?:deploy|scripts|docs|api|compose)[\w./-]*\.(?:sh|py|md|yml|service|timer|example)|deploy/oracle/Caddyfile)\b', text)):
                if path.startswith('docs/'):
                    self.assertTrue((ROOT / path).exists() or (ROOT / 'docs' / path[5:]).exists(), f'{guide}: {path}')
                elif '/' in path or path.endswith(('.yml', '.service', '.timer')):
                    self.assertTrue((ROOT / path).exists(), f'{guide}: {path}')
            for command in re.findall(r'(?m)^\s*(?:sudo )?bash \S*prizecheck-deploy\.sh ([a-z][a-z-]+)', text):
                self.assertIn(command, commands, f'{guide}: {command}')
            headings = {re.sub(r'[^a-z0-9 -]', '', h.lower()).strip().replace(' ', '-')
                        for h in re.findall(r'(?m)^#{1,6} (.+)$', text)}
            for anchor in re.findall(r'\]\(#([a-z0-9-]+)\)', text):
                self.assertIn(anchor, headings, f'{guide}: #{anchor}')
        # Each guide creates the bin/ directory before anything is installed or copied into it, and the deploy key (which
        # forces the installed script) is tested only after `setup` has run.
        for guide, creator in (('deployment-oracle.md', r'(?m)^sudo install -d -m 0755 /opt/prizecheck-prod /opt/prizecheck-prod/bin\b'),
                               ('deployment-dev.md', r"(?m)^ssh root@ryan-dev-vm 'mkdir -p /srv/prizecheck-dev/bin'")):
            text = (ROOT / 'docs' / guide).read_text()
            created = re.search(creator, text)
            self.assertIsNotNone(created, guide)
            for use in re.finditer(r'(?m)^(?:sudo install -m|scp) .*(?:/bin/?(?:\s|$)|prizecheck-deploy\.sh)', text):
                self.assertLess(created.start(), use.start(), f'{guide}: {use.group(0)[:60]}')
        # The API image carries the lock file the readiness report reads the pinned model id from.
        self.assertIn('COPY web/scanner-models.lock.json /app/web/scanner-models.lock.json', (ROOT / 'deploy/docker/api.Dockerfile').read_text())
        oracle = (ROOT / 'docs/deployment-oracle.md').read_text()
        self.assertLess(oracle.index('prizecheck-deploy.sh setup\n'), oracle.index('ssh -i prizecheck-prod-deploy root@100.x.y.z status'))
        # The three-part layout, and none of the hand-written pieces it replaces.
        for guide in ('deployment-oracle.md', 'deployment-dev.md'):
            text = (ROOT / 'docs' / guide).read_text()
            parts = re.findall(r'(?m)^## (Part [123])\.', text)
            self.assertEqual(parts, ['Part 1', 'Part 2', 'Part 3'], guide)
            self.assertNotIn('| sudo tee /etc/cron.d', text)
        self.assertNotIn('Install the daily catalog refresh timer', (ROOT / 'docs/deployment-oracle.md').read_text())

    def test_the_backup_units_run_the_subcommand_nightly_and_the_script_lists_readiness(self):
        service = (ROOT / 'deploy/host/prizecheck-backup.service').read_text()
        timer = (ROOT / 'deploy/host/prizecheck-backup.timer').read_text()
        self.assertIn('ExecStart=/bin/bash /opt/prizecheck-prod/bin/prizecheck-deploy.sh backup\n', service)
        self.assertIn('OnCalendar=*-*-* 03:17:00 UTC\n', timer)
        self.assertIn('backup) cmd_backup ;;', SCRIPT)
        self.assertIn('readiness) cmd_readiness ;;', SCRIPT)
        # Neither is reachable through the CI gate.
        gate = SCRIPT[SCRIPT.index('ssh_gate() {'):SCRIPT.index('main() {')]
        self.assertNotIn('readiness', gate)
        self.assertNotIn('backup', gate)

    def test_the_prod_overlay_forces_production(self):
        compose = uncommented(COMPOSE_PROD)
        self.assertEqual(compose.count('NODE_ENV: production'), 3)
        self.assertIn('MAIL_MODE: ${MAIL_MODE:-http}', compose)
        self.assertNotIn('MARKETPLACE_MATCHING', compose)
        self.assertNotIn('automatic', compose)

    def test_api_and_tools_get_the_release_commit(self):
        # The API applies its release's newest catalog rules at startup and the tools image restores them on a rollback
        # (ADR 0021); both read the release commit from the image tag.
        block = COMPOSE_DEV[COMPOSE_DEV.index('x-api-environment: &api-environment'):COMPOSE_DEV.index('\nservices:')]
        self.assertIn('RELEASE_COMMIT: ${PRIZECHECK_IMAGE_TAG:-}', block)
        tools = COMPOSE_DEV[COMPOSE_DEV.index('\n  tools:\n'):]
        self.assertIn('<<: *api-environment', tools[:tools.index('    depends_on:')])
        api = re.search(r'(?s)\n  api:\n(.*?)\n  [a-z]+:\n', COMPOSE_DEV).group(1)
        self.assertIn('environment: *api-environment', api)

    def test_marketplace_matching_is_gone(self):
        paths = [*ROOT.glob('compose*.yml'), *(ROOT / 'deploy/host').glob('*.env.example'), ROOT / '.env.example',
                 *(ROOT / 'api/app').rglob('*.py'),
                 *(path for path in (ROOT / 'docs').rglob('*.md') if not {'planning', 'adr'} & set(path.relative_to(ROOT / 'docs').parts))]
        self.assertTrue(paths)
        self.assertEqual([str(path.relative_to(ROOT)) for path in paths if 'MARKETPLACE_MATCHING' in path.read_text()], [])

    def test_rollback_restores_the_rules_before_starting_the_previous_release(self):
        helper = SCRIPT[SCRIPT.index('restore_rules() {'):SCRIPT.index('cmd_rollback() {')]
        self.assertLess(helper.index('compose stop api'), helper.index('rule_rollout.py restore --to "$target"'))
        rollback = SCRIPT[SCRIPT.index('cmd_rollback() {'):SCRIPT.index('cmd_status() {')]
        self.assertLess(rollback.index('restore_rules "$current" "$previous"'), rollback.index('start_release "$previous"'))

    def test_a_failed_deploy_restores_the_running_releases_rules_before_restarting_it(self):
        deploy = SCRIPT[SCRIPT.index('failed its health checks; rolling back'):SCRIPT.index('Deployment of $commit failed; see the log above')]
        self.assertLess(deploy.index('restore_rules "$commit" "$current"'), deploy.index('restore_unless_marked "$current"'))

    def test_caddy_forwards_the_visitor_address_and_logs_no_requests(self):
        caddy = uncommented(CADDYFILE)
        self.assertIn('reverse_proxy 127.0.0.1:8088', caddy)
        self.assertIn('header_up X-Real-IP {remote_host}', caddy)
        env = {key: value for key, value in re.findall(r'(?m)^([A-Z_]+)=(.*)$', PROD_ENV)}
        self.assertIn(f"reverse_proxy {env['PRIZECHECK_WEB_BIND']}:{env['PRIZECHECK_WEB_PORT']}", caddy)
        self.assertIn('Strict-Transport-Security', caddy)
        # The only `log` allowed is the global default logger that excludes the request-carrying error loggers.
        self.assertEqual(re.findall(r'(?m)^\s*log\b.*$', caddy), ['\tlog default {'])
        self.assertRegex(caddy, r'(?s)\A\s*\{\s*log default \{\s*exclude http\.log\.error http\.handlers\.reverse_proxy\s*\}\s*\}')
        self.assertNotIn('output', caddy)
        self.assertNotIn('Cross-Origin', caddy)
        self.assertNotIn('encode', caddy)


class RealComposeStopSurvivesRestartTest(unittest.TestCase):
    """Opt in with PRIZECHECK_REAL_DOCKER_RESTART=1 where a Docker daemon is available: a stopped container stays stopped."""

    @unittest.skipUnless(os.environ.get('PRIZECHECK_REAL_DOCKER_RESTART') == '1' and shutil.which('docker'),
                         'needs PRIZECHECK_REAL_DOCKER_RESTART=1 and a Docker daemon')
    def test_a_stopped_container_stays_stopped(self):
        name = 'prizecheck-restart-probe'

        def docker(*args):
            return subprocess.run(['docker', *args], capture_output=True, text=True, timeout=120)
        self.addCleanup(docker, 'rm', '-f', name)
        self.assertEqual(docker('run', '-d', '--restart', 'no', '--name', name, 'busybox', 'sleep', '3600').returncode, 0)
        self.assertEqual(docker('stop', name).returncode, 0)
        self.assertEqual(docker('inspect', '--format', '{{.State.Running}}', name).stdout.strip(), 'false')


if __name__ == '__main__':
    unittest.main()
