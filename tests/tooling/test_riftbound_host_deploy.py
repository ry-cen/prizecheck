"""Riftbound on the dev host (#772, #786, #1084): deploy/host/prizecheck-deploy.sh with PRIZECHECK_RIFTBOUND on and off, and
compose.riftbound.yml. The script runs whole, in a scratch PRIZECHECK_HOME, against a fake Docker that keeps the stack's
state. The last class runs the database commands against a real, disposable PostgreSQL."""
from datetime import datetime, timedelta, timezone
import http.server
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
import threading
import unittest
from unittest import mock

sys.path.insert(0, str(Path(__file__).parent))
import test_host_deploy_script as host  # noqa: E402

ROOT = host.ROOT
OLD, GOOD, NEW = 'aa11' * 10, 'bb22' * 10, 'cc33' * 10
KEY, PASSWORD = 'Rk9' * 14, 'Rp7' * 14
OFF = [line for line in host.DEV if not line.startswith('BETTER_AUTH_SECRET')] + ['BETTER_AUTH_SECRET=' + 'b7c6' * 12]
ON = [*OFF, 'PRIZECHECK_RIFTBOUND=on', f'RIFTBOUND_POSTGRES_PASSWORD={PASSWORD}', f'RIFTBOUND_INTERNAL_AUTH_SECRET={KEY}']
CLONE_ON = ['STAGING_CLONE=on', *host.PULL_SETTINGS]
LEDGER = 'riftbound/008_standard_target_format.sql'
STORE = '/app/scripts/riftbound_public_store.py'
PUBLIC = '/var/lib/prizecheck/riftbound-public'
MOUNT = ['riftbound-public', PUBLIC, {}]

# $FAKE_STATE holds {containers: {service: {tag, riftbound}}, pending: [Riftbound migrations], schema, provisioned, broken: [tags whose
# Riftbound does not start], fail: words of a command that fails, load: [exit status, output] of the card job, jobs: [running riftbound-tools container ids]}. Every call that
# is not a version probe or a render is logged, with the restore marker as it was: [mode, text], or null. The public-folder script is
# played on the host's folder, by these: older: [tags without the script], publishing, untaken: take-downs the live database saved
# but the public file lacks, swap: 'lost' when the swap goes through but its client dies, swapped, public: the API's answer for a
# link that doesn't exist. With FAKE_PG_URL, database tools and Riftbound's own scripts run for real there.
FAKE_DOCKER = r'''#!PYTHON
import json, os, re, subprocess, sys
from urllib.parse import urlsplit
#RENDER
args, env = sys.argv[1:], os.environ
if 'version' in args:
    print('v2'); sys.exit(0)
if 'config' in args:
    print(json.dumps(render_model(args, env))); sys.exit(0)
files, profiles, i = [], [], 0
if args[0] == 'compose':
    i = 1
    while args[i].startswith('-'):
        if args[i] == '-f': files.append(os.path.basename(args[i + 1]))
        if args[i] == '--profile': profiles.append(args[i + 1])
        i += 2
sub, rest = args[i], args[i + 1:]
words = ' '.join([sub, *rest])
sql = sys.stdin.read() if 'psql' in rest else ''
data = next(line.split('=', 1)[1] for line in open(env['FAKE_ENV_FILE']).read().splitlines() if line.startswith('PRIZECHECK_DATA_DIR='))
folder = os.path.join(data, 'riftbound-public')
marker, published = os.path.join(folder, 'restore-pending'), os.path.join(folder, 'current.json')
waiting = [oct(os.lstat(marker).st_mode)[-3:], open(marker).read()] if os.path.lexists(marker) else None
with open(env['FAKE_LOG'], 'a') as log:
    log.write(json.dumps({'call': words, 'files': files, 'profiles': profiles, 'tag': env.get('PRIZECHECK_IMAGE_TAG'), 'sql': sql, 'marker': waiting,
                          'leaked': [k for k, v in env.items() if v == 'canary']}) + '\n')
state = json.load(open(env['FAKE_STATE']))
def save():
    json.dump(state, open(env['FAKE_STATE'], 'w'))
if any(fail in words + sql for fail in state.get('fail', [])):
    sys.exit(1)
running = state['containers']
if 'riftbound_public_store.py' in words and '-c' in rest and env['PRIZECHECK_IMAGE_TAG'] in state.get('older', []):
    sys.exit(3)
def real(argv, stdin, **extra):
    # Through pipes, as `docker exec` does: pg_dump writes a different file when its output is a regular file.
    done = subprocess.run(argv, input=stdin, stdout=subprocess.PIPE, env={**env, **extra})
    sys.stdout.buffer.write(done.stdout)
    sys.exit(1 if 'RENAME' in sql and state.get('swap') == 'lost' else done.returncode)
if env.get('FAKE_PG_URL'):
    url = urlsplit(env['FAKE_PG_URL'])
    if sub == 'exec' and 'db' in rest:
        tool = [a for n, a in enumerate(rest[rest.index('db') + 1:], rest.index('db') + 1) if a != '-U' and rest[n - 1] != '-U']
        real(tool, sql.encode() or sys.stdin.buffer.read(), PGHOST=url.hostname, PGPORT=str(url.port), PGUSER=url.username, PGPASSWORD=url.password or '')
    if sub in ('run', 'exec') and ('riftbound-tools' in rest or 'python' in rest or 'tools' in rest):
        service = next(s for s in ('riftbound-tools', 'riftbound-api', 'tools', 'api') if s in rest)
        operands = [a for a in rest[rest.index(service) + 1:] if a != 'python']
        settings = dict(line.split('=', 1) for line in open(env['FAKE_ENV_FILE']).read().splitlines() if '=' in line)
        own = {k: v for k, v in env.items() if k != 'DATABASE_URL'}
        if service.startswith('riftbound'):
            own['RIFTBOUND_DATABASE_URL'] = 'postgresql://prizecheck_riftbound:%s@%s:%s/prizecheck_riftbound' % (
                settings['RIFTBOUND_POSTGRES_PASSWORD'], url.hostname, url.port)
            own['RIFTBOUND_PUBLIC_DIR'] = folder
        else:
            own['DATABASE_URL'] = url._replace(path='/prizecheck').geturl()
        code = sys.stdin.read().replace('/app/', env['FAKE_ROOT'] + '/') if operands == ['-'] else None
        if service.startswith('riftbound') or code:
            done = subprocess.run([sys.executable, *[o.replace('/app/', env['FAKE_ROOT'] + '/') for o in operands]], input=code, text=True, env=own)
            sys.exit(done.returncode)
if 'psql' in rest:
    if 'CREATE ROLE prizecheck_riftbound' in sql:
        state['provisioned'] = True; save()
    elif 'has_database_privilege' in sql:
        print('1 1 0' if state['provisioned'] else '0 0 0')
    elif 'query_to_xml' in sql:
        print('ledger head LEDGER, 9 tables, 42 rows')
    elif 'schema_migration' in sql:
        print('LEDGER')
    elif 'NOT projected' in sql:
        print(state.get('untaken', 0))
    elif 'RENAME' in sql:
        state['swapped'] = True; save()
        sys.exit(1 if state.get('swap') == 'lost' else 0)
    elif 'LOCK TABLE pg_database' in sql:
        print(int(state.get('swapped', False)))
    elif 'prizecheck_export' in sql:
        print(0)
elif sub == 'ps' and any('prizecheck.job=riftbound' in a for a in args):
    print('\n'.join((['riftbound-api'] if 'riftbound-api' in running else []) + state['jobs']))
elif sub == 'ps' and '--format' in args:
    for job in state['jobs']: print(job, 'riftbound-tools', 'True')
    for service in running: print(service, service, 'False')
elif sub == 'ps' and '-q' in rest:
    print(rest[-1])
elif sub == 'inspect' and '{{.Config.Image}}' in args:
    print('registry/image:' + running[args[-1]]['tag'])
elif sub == 'inspect':
    print('true' if args[-1] in running or args[-1] in state['jobs'] else 'false')
elif sub == 'image' and rest[0] == 'ls':
    print('\n'.join('ghcr.io/ry-cen/prizecheck-%s:%s' % (i, t) for t in state.get('images', []) for i in ('api', 'web')))
elif sub == 'stop':
    for name in rest:
        running.pop(name, None)
        if name in state['jobs']: state['jobs'].remove(name)
    save()
elif sub == 'down':
    gone = ['api', 'auth', 'web', 'db'] + (['riftbound-api'] if 'riftbound' in profiles or '--remove-orphans' in rest else [])
    for service in gone: running.pop(service, None)
    save()
elif sub == 'up':
    services = [a for a in rest if a in ('db', 'api', 'auth', 'web', 'riftbound-api')]
    if '--remove-orphans' in rest and 'compose.riftbound.yml' not in files: running.pop('riftbound-api', None)
    if 'riftbound-api' in services and env['PRIZECHECK_IMAGE_TAG'] in state.get('broken', []): sys.exit(1)
    for service in services: running[service] = {'tag': env['PRIZECHECK_IMAGE_TAG'], 'riftbound': 'compose.riftbound.yml' in files}
    save()
elif 'pg_dump' in rest:
    sys.stdout.write('dump of ' + rest[rest.index('-d') + 1])
elif 'pg_restore' in rest and '--data-only' in rest:
    text = sys.stdin.read()
    print('COPY public.schema_migration (name) FROM stdin;\n' + ('LEDGER' if 'riftbound' in text else '001_accounts.sql') + '\n\\.')
elif sub == 'exec' and 'web' in rest:
    sys.stdout.write(open(env['FAKE_INDEX']).read())
elif sub == 'exec' and 'node' in rest:
    answers = 'riftbound-api' in running and running['auth']['riftbound']
    sys.exit(0 if answers and ('/api/public/decks/' not in words or state.get('public', 404) == 404) else 1)
elif sub == 'run' and rest[-1] == '-' and 'riftbound-tools' in rest or sub == 'exec' and 'riftbound-api' in rest:
    # A release sees only the migrations it ships: the pending ones came with the release being deployed, not the good one before it.
    if sub == 'exec' and state['schema'] and running['riftbound-api']['tag'] != 'NEWEST': state['pending'] = []
    print('\n'.join(['schema' if state['schema'] else 'empty', *state['pending']]))
elif sub == 'run' and rest[-1] == '-':
    print('\n'.join(['schema', *state.get('pokemon_pending', [])]))
elif '/app/scripts/migrate_riftbound.py' in rest:
    state.update(pending=[], schema=True); save()
elif '/app/scripts/migrate.py' in rest:
    state['pokemon_pending'] = []; save()
elif '/app/scripts/riftbound_catalog_job.py' in rest:
    status, output = state.get('load', [0, 'riftbound-catalog: no change'])
    print(output); sys.exit(status)
elif 'riftbound_public_store.py' in words and '-c' not in rest:
    # What scripts/riftbound_public_store.py promises the deploy script, without a database.
    def say(text, status=0):
        print('riftbound-public: ' + text); sys.exit(status)
    if not os.path.isdir(folder): say('the folder is missing', 1)
    if rest[-1] == 'finish-take-downs':
        state['untaken'] = 0; save()
        say('every saved command has reached the public file')
    if rest[-1] == '--after-restore':
        if not waiting: say('no database restore is waiting', 1)
        state['publishing'] = False; save(); os.unlink(marker)
        say('publishing is off')
    if waiting: say('a database restore is waiting', 1)
    if rest[-1] == 'rebuild':
        open(published, 'w').write('{}'); say('both files are written')
    open(os.path.join(folder, 'cards.json'), 'w').write(env['PRIZECHECK_IMAGE_TAG'])
    if os.path.exists(published): say('the public files are ready')
    say('current.json is missing', 1 if state.get('publishing') else 0)
'''.replace('#!PYTHON', '#!' + sys.executable).replace('#RENDER', host.RENDER).replace('LEDGER', LEDGER).replace('NEWEST', NEW)
FAKE_CURL = r'''#!PYTHON
import json, os, sys
url = sys.argv[-1]
if '-w' not in sys.argv:
    sys.stdout.write(open(os.environ['FAKE_INDEX']).read()); sys.exit(0)
on = json.load(open(os.environ['FAKE_STATE']))['containers'].get('auth', {}).get('riftbound')
print('404' if 'unknown-smoke-token' in url else ('401' if on else '404') if 'riftbound' in url else '401' if 'locations' in url else '200', end='')
'''.replace('#!PYTHON', '#!' + sys.executable)
# The two GNU find options the script uses to keep the newest dumps, which a Mac's find lacks.
FAKE_FIND = r'''#!PYTHON
import fnmatch, os, sys
folder, pattern = sys.argv[1], sys.argv[sys.argv.index('-name') + 1]
for name in os.listdir(folder):
    if fnmatch.fnmatch(name, pattern): print(os.stat(os.path.join(folder, name)).st_mtime, os.path.join(folder, name))
'''.replace('#!PYTHON', '#!' + sys.executable)


class RiftboundHost(unittest.TestCase):
    """A dev host whose Pokémon stack runs release OLD."""

    def home(self, lines=ON, pointer=None, riftbound=None, previous=None, folder=True, **state):
        home = host.HostDeployScriptTest.make_home(self, lines)
        if folder and 'PRIZECHECK_RIFTBOUND=on' in lines:
            (home / 'data/riftbound-public').mkdir(mode=0o700)
        (home / 'state').mkdir()
        (home / 'backups').mkdir()
        (home / 'state/current').write_text(OLD + '\n')
        if previous:
            (home / 'state/previous').write_text(previous + '\n')
        if riftbound:
            (home / 'state/riftbound-current').write_text(riftbound + '\n')
        if pointer:
            (home / 'state/dataset').write_text(pointer)
            (home / f'data/public_{pointer.split()[0]}').mkdir()
        for store in ('public', f'public_{host.CLONE}'):
            if (home / 'data' / store).is_dir():
                (home / 'data' / store / 'records').mkdir()
                for file in ('current.json', 'records/current.json'):
                    (home / 'data' / store / file).write_text('{}')
        containers = {name: {'tag': OLD, 'riftbound': bool(riftbound)} for name in ('api', 'auth', 'web', 'db')}
        if riftbound:
            containers['riftbound-api'] = {'tag': riftbound, 'riftbound': True}
        scratch = tempfile.TemporaryDirectory()
        self.addCleanup(scratch.cleanup)
        self.bin = Path(scratch.name)
        self.log, self.state = self.bin / 'calls.jsonl', self.bin / 'state.json'
        self.state.write_text(json.dumps({'containers': containers, 'jobs': [], 'provisioned': True, 'schema': bool(riftbound),
                                          'pending': [] if riftbound else ['core/000_baseline.sql', LEDGER], **state}))
        (self.bin / 'index.html').write_text('<script src="/assets/app.js"></script>\n')
        for name, body in (('docker', FAKE_DOCKER), ('curl', FAKE_CURL), ('find', FAKE_FIND), ('sha256sum', host.FAKE_SHA256SUM),
                           ('flock', '#!/bin/sh\n[ -z "$FAKE_FLOCK_HELD" ] || case "$*" in *"$FAKE_FLOCK_HELD"*) exit 1 ;; esac\nexit ${FAKE_FLOCK_EXIT:-0}\n'), ('sleep', '#!/bin/sh\n'), ('sync', '#!/bin/sh\n')):
            (self.bin / name).write_text(body)
            (self.bin / name).chmod(0o755)
        self.root = home
        return home

    def run_script(self, *command, **extra):
        self.log.write_text('')
        result = subprocess.run(['bash', str(self.root / 'bin/prizecheck-deploy.sh'), *command], capture_output=True, text=True, timeout=120,
                                stdin=subprocess.DEVNULL,
                                env={**os.environ, 'HOME': str(self.root), 'PATH': f'{self.bin}:{os.environ["PATH"]}',
                                     'PRIZECHECK_SYSTEMD_RUN_DIR': str(self.root / 'no-systemd'), 'FAKE_LOG': str(self.log),
                                     'FAKE_STATE': str(self.state), 'FAKE_INDEX': str(self.bin / 'index.html'), 'FAKE_ROOT': str(ROOT),
                                     'FAKE_ENV_FILE': str(self.root / 'prizecheck.env'), **extra})
        output = result.stdout + result.stderr
        for secret in (KEY, PASSWORD):
            self.assertNotIn(secret, output + self.log.read_text())
        return result.returncode, output

    @staticmethod
    def runbook(heading):
        """The deploy script commands under one heading of the runbook, in the order the owner runs them."""
        text = (ROOT / 'docs/operations/riftbound-dev-enablement.md').read_text()
        section = text.split(f'\n## {heading}\n')[1].split('\n## ')[0]
        return [command.split() for command in re.findall(r'bash \$P ([^`\n]+)', section)]

    def systemd(self, *enabled):
        """A fake systemd that has these timers enabled."""
        (self.root / 'run-systemd').mkdir()
        for name, body in (('systemctl', host.FAKE_SYSTEMCTL), ('chown', '#!/bin/sh\n')):
            (self.bin / name).write_text(body)
            (self.bin / name).chmod(0o755)
        host.mark_timers_enabled(self.bin / 'enabled', enabled)
        return {'PRIZECHECK_SYSTEMD_RUN_DIR': str(self.root / 'run-systemd'), 'PRIZECHECK_SYSTEMD_UNIT_DIR': str(self.root / 'units'),
                'FAKE_SYSTEMCTL_LOG': str(self.bin / 'systemctl.log'), 'FAKE_SYSTEMCTL_STATE': str(self.bin / 'enabled')}

    def set_switch(self, value):
        env_file = self.root / 'prizecheck.env'
        env_file.write_text(re.sub(r'(?m)^PRIZECHECK_RIFTBOUND=.*$', f'PRIZECHECK_RIFTBOUND={value}', env_file.read_text()))

    def deploy(self, commit=NEW, **extra):
        digest = self.run_script('bundle-digest')[1].split()[-1]
        return self.run_script('deploy', commit, digest, **extra)

    def calls(self):
        return [json.loads(line) for line in self.log.read_text().splitlines()]

    def words(self):
        return [call['call'] for call in self.calls()]

    def first(self, text):
        found = [n for n, words in enumerate(self.words()) if text in words]
        self.assertTrue(found, f'{text!r} was never run: {self.words()}')
        return found[0]

    def read(self, name):
        path = self.root / 'state' / name
        return path.read_text().strip() if path.exists() else None

    def containers(self):
        return {name: value['tag'] for name, value in json.loads(self.state.read_text())['containers'].items()}

    def change(self, **state):
        self.state.write_text(json.dumps({**json.loads(self.state.read_text()), **state}))

    def public(self, name='', text=None):
        """A path in the public folder, written first when a text is given."""
        path = self.root / 'data/riftbound-public' / name
        if text is not None:
            path.write_text(text)
        return path

    def store_calls(self):
        return [(call['call'].split(STORE)[1].strip(), call['tag']) for call in self.calls() if f'riftbound-tools {STORE}' in call['call']]

    def dumps(self):
        folder = self.root / 'backups/riftbound'
        return sorted(path.name.split('-', 1)[1] for path in folder.glob('*.dump')) if folder.exists() else []


class SwitchTest(RiftboundHost):
    BAD_KEYS = (('RIFTBOUND_INTERNAL_AUTH_SECRET', None, 'needs RIFTBOUND_INTERNAL_AUTH_SECRET'),
                ('RIFTBOUND_INTERNAL_AUTH_SECRET', '', 'needs RIFTBOUND_INTERNAL_AUTH_SECRET'),
                ('RIFTBOUND_INTERNAL_AUTH_SECRET', 'replace-with-openssl-rand-hex-32-value', 'placeholder'),
                ('RIFTBOUND_INTERNAL_AUTH_SECRET', 'k' * 31, 'shorter than 32'),
                ('RIFTBOUND_INTERNAL_AUTH_SECRET', host.SECRET, 'must differ from INTERNAL_AUTH_SECRET'),
                ('RIFTBOUND_INTERNAL_AUTH_SECRET', f'"{host.SECRET}"', 'must differ from INTERNAL_AUTH_SECRET'),
                ('RIFTBOUND_INTERNAL_AUTH_SECRET', 'b7c6' * 12, 'must differ from BETTER_AUTH_SECRET'),
                ('RIFTBOUND_INTERNAL_AUTH_SECRET', 'k' * 40 + '!', 'plain value'),
                ('RIFTBOUND_POSTGRES_PASSWORD', None, 'needs RIFTBOUND_POSTGRES_PASSWORD'),
                ('RIFTBOUND_POSTGRES_PASSWORD', 'replace-with-openssl-rand-hex-32', 'placeholder'),
                ('RIFTBOUND_POSTGRES_PASSWORD', 'p' * 40 + '@', 'letters and digits'),
                ('RIFTBOUND_POSTGRES_PASSWORD', host.POSTGRES, 'must differ from POSTGRES_PASSWORD'))

    @staticmethod
    def with_key(key, value):
        return [*host.without(ON, key), *([] if value is None else [f'{key}={value}'])]

    def test_a_deploy_with_a_bad_key_stops_before_any_container_or_database_call(self):
        for key, value, reason in self.BAD_KEYS:
            with self.subTest(key=key, reason=reason):
                self.home(self.with_key(key, value))
                code, output = self.run_script('deploy', NEW, 'a' * 64)
                self.assertNotEqual(code, 0, output)
                self.assertIn(reason, output)
                self.assertEqual(self.words(), [])
                if value:
                    self.assertNotIn(value.strip('"'), output)

    def test_with_the_switch_off_bad_keys_change_nothing(self):
        self.home([*OFF, 'RIFTBOUND_POSTGRES_PASSWORD=replace-with-openssl-rand-hex-32', f'RIFTBOUND_INTERNAL_AUTH_SECRET={host.SECRET}'])
        code, output = self.deploy()
        self.assertEqual(code, 0, output)

    def test_the_switch_is_on_or_off_and_production_refuses_on(self):
        for value in ('', 'yes', 'ON', '"on "'):
            self.home([*OFF, f'PRIZECHECK_RIFTBOUND={value}'])
            code, output = self.run_script('check-config')
            self.assertNotEqual(code, 0, value)
            self.assertIn('PRIZECHECK_RIFTBOUND must be on or off', output)
        self.home([*host.PROD, *ON[-3:]])
        code, output = self.run_script('check-config')
        self.assertNotEqual(code, 0)
        self.assertIn('PRIZECHECK_RIFTBOUND=on is for the dev host only', output)
        for lines in ([*host.PROD, 'PRIZECHECK_RIFTBOUND=off'], [*OFF, 'PRIZECHECK_RIFTBOUND=off'], ON):
            self.home(lines)
            code, output = self.run_script('check-config')
            self.assertEqual(code, 0, output)

    def test_a_rendered_model_that_crosses_the_games_is_refused(self):
        self.home()
        for leak in ('api/RIFTBOUND_DATABASE_URL', 'tools/RIFTBOUND_INTERNAL_AUTH_SECRET', 'riftbound-api/DATABASE_URL',
                     'riftbound-api/INTERNAL_AUTH_SECRET', 'riftbound-tools/RIFTBOUND_INTERNAL_AUTH_SECRET'):
            code, output = self.run_script('check-config', FAKE_RIFTBOUND_LEAK=leak)
            self.assertNotEqual(code, 0, leak)
            self.assertIn(leak.replace('/', '/environment/'), output)

    def test_the_callers_exported_settings_reach_no_docker_process(self):
        self.home()
        code, output = self.deploy(RIFTBOUND_POSTGRES_PASSWORD='canary', RIFTBOUND_INTERNAL_AUTH_SECRET='canary',
                                   PRIZECHECK_RIFTBOUND='canary', RIFTBOUND_API_ORIGIN='canary')
        self.assertEqual(code, 0, output)
        self.assertEqual({key for call in self.calls() for key in call['leaked']} - {'RIFTBOUND_API_ORIGIN'}, set())

    def test_operator_commands_need_the_switch_on(self):
        self.home(OFF)
        for command in (('riftbound-provision', '--apply'), ('riftbound-tool', '/app/scripts/x.py'), ('riftbound-restore', '/x.dump')):
            code, output = self.run_script(*command)
            self.assertNotEqual(code, 0, command)
            self.assertIn('Set PRIZECHECK_RIFTBOUND=on', output)
            self.assertEqual(self.words(), [])


class DeployTest(RiftboundHost):
    def test_off_and_production_never_name_riftbound_and_load_only_their_own_files(self):
        for lines, files in ((OFF, ['compose.deploy.yml']), (host.PROD, ['compose.deploy.yml', 'compose.prod.yml'])):
            self.home(lines, previous=GOOD, pokemon_pending=['200_new.sql'])
            for command in (None, ('backup',), ('status',), ('rollback',), ('stack-down',)):
                code, output = self.run_script(*command) if command else self.deploy()
                self.assertEqual(code, 0, output)
                self.assertNotIn('riftbound', output.lower())
                self.assertTrue(self.calls())
                for call in self.calls():
                    self.assertNotIn('riftbound', (call['call'] + call['sql']).lower())
                    if call['files']:
                        self.assertEqual(call['files'], files)
            self.assertEqual((self.dumps(), self.public().exists()), ([], False))

    def test_the_first_release_migrates_and_starts_riftbound_after_pokemon(self):
        self.home()
        code, output = self.deploy()
        self.assertEqual(code, 0, output)
        self.assertEqual((self.read('current'), self.read('riftbound-current')), (NEW, NEW))
        self.assertEqual(self.containers()['riftbound-api'], NEW)
        order = [self.first(step) for step in ('--remove-orphans api auth web', 'migrate_riftbound.py', 'up -d --no-deps --wait --wait-timeout 120 riftbound-api')]
        self.assertEqual(order, sorted(order))
        self.assertEqual(self.dumps(), [])  # there was nothing to dump yet
        self.assertIn(f'riftbound: on, last good release {NEW}', self.run_script('status')[1])

    def test_a_riftbound_migration_is_dumped_first_on_any_dataset(self):
        for pointer in (None, host.POINTER):
            with self.subTest(pointer=pointer):
                self.home([*ON, *(CLONE_ON if pointer else [])], pointer=pointer, riftbound=OLD, pending=['riftbound/006_new.sql'])
                code, output = self.deploy()
                self.assertEqual(code, 0, output)
                self.assertEqual(self.dumps(), [f'riftbound-pre-{NEW[:12]}.dump'])
                self.assertLess(self.first('pg_dump -U prizecheck -d prizecheck_riftbound'), self.first('migrate_riftbound.py'))
                self.assertIn(f'database prizecheck_riftbound, ledger head {LEDGER}', output)
                self.assertFalse([w for w in self.words() if 'pg_dump -U prizecheck -d prizecheck ' in w])

    def test_a_riftbound_failure_leaves_pokemon_on_the_new_release(self):
        for case, state in (('does not start', {'broken': [NEW]}), ('migration fails', {'fail': ['migrate_riftbound.py'], 'pending': ['riftbound/006_new.sql']}),
                            ('dump fails', {'fail': ['-d prizecheck_riftbound -Fc'], 'pending': ['riftbound/006_new.sql']})):
            for good in (OLD, None):
                with self.subTest(case=case, good=good):
                    self.home(riftbound=good, **state)
                    if case == 'dump fails' and not good:
                        continue  # a first release has nothing to dump
                    code, output = self.deploy()
                    self.assertNotEqual(code, 0)
                    self.assertIn(f'Pokémon is deployed and serving on {NEW}, but Riftbound is not', output)
                    self.assertEqual((self.read('current'), self.read('previous'), self.read('riftbound-current')), (NEW, OLD, good))
                    running = self.containers()
                    self.assertEqual({running[name] for name in ('api', 'auth', 'web')}, {NEW})
                    self.assertEqual(running.get('riftbound-api'), good)
                    started = self.first('--remove-orphans api auth web')
                    self.assertFalse([w for w in self.words()[started + 1:] if w.startswith(('stop api', 'stop web', 'up -d --wait'))])
                    if case == 'dump fails':
                        self.assertFalse([w for w in self.words() if 'migrate_riftbound.py' in w])

    def test_a_pokemon_failure_never_reaches_riftbound(self):
        self.home(riftbound=OLD, fail=['--remove-orphans api auth web'], pending=['riftbound/006_new.sql'])
        code, output = self.deploy()
        self.assertNotEqual(code, 0)
        self.assertEqual((self.read('current'), self.read('riftbound-current'), self.containers()['riftbound-api']), (OLD, OLD, OLD))
        self.assertFalse([w for w in self.words() if 'riftbound-api' in w or 'migrate_riftbound' in w])

    def test_an_unprovisioned_host_deploys_pokemon_and_names_the_command(self):
        self.home(provisioned=False)
        code, output = self.deploy()
        self.assertNotEqual(code, 0)
        self.assertIn('riftbound-provision --apply', output)
        self.assertEqual((self.read('current'), self.read('riftbound-current')), (NEW, None))
        self.assertNotIn('riftbound-api', self.containers())

    def test_rolling_back_to_a_release_without_riftbound_keeps_the_good_one(self):
        self.home(riftbound=OLD, previous=GOOD, broken=[GOOD])
        code, output = self.run_script('rollback')
        self.assertEqual(code, 0, output)
        self.assertIn(f'WARNING: Riftbound is not on {GOOD}', output)
        self.assertEqual((self.read('current'), self.read('riftbound-current')), (GOOD, OLD))
        self.assertEqual((self.containers()['api'], self.containers()['riftbound-api']), (GOOD, OLD))
        self.assertFalse([w for w in self.words() if 'migrate_riftbound' in w])

    def test_rolling_back_takes_riftbound_along(self):
        self.home(riftbound=OLD, previous=GOOD)
        code, output = self.run_script('rollback')
        self.assertEqual(code, 0, output)
        self.assertEqual((self.read('riftbound-current'), self.containers()['riftbound-api']), (GOOD, GOOD))

    def test_turning_it_off_stops_riftbound_and_drops_nothing(self):
        for command in ('apply', 'deploy'):
            with self.subTest(command=command):
                self.home([*OFF, 'PRIZECHECK_RIFTBOUND=off'], riftbound=OLD, jobs=['load-1'])
                code, output = self.run_script('riftbound-apply') if command == 'apply' else self.deploy()
                self.assertEqual(code, 0, output)
                state = json.loads(self.state.read_text())
                self.assertNotIn('riftbound-api', state['containers'])
                self.assertEqual((state['jobs'], state['containers']['auth']['riftbound']), ([], False))
                self.assertIsNone(self.read('riftbound-current'))
                self.assertFalse([c for c in self.calls() if 'DROP' in c['sql'] or 'dropdb' in c['call']])

    def test_apply_turns_it_on_without_a_new_release(self):
        self.home()
        code, output = self.run_script('riftbound-apply')
        self.assertEqual(code, 0, output)
        self.assertEqual((self.read('current'), self.read('riftbound-current')), (OLD, OLD))

    def test_the_runbook_turns_it_on_off_and_on_again_on_a_host_that_serves_a_clone(self):
        self.home([*ON, *CLONE_ON], pointer=host.POINTER, provisioned=False)
        systemd = self.systemd('prizecheck-clone-prune.timer')
        self.assertEqual(self.run_script('setup', **systemd)[0], 0)
        (self.bin / 'enabled.prizecheck-backup.timer').unlink()  # as before the switch was on: the units are installed, the timer is not
        for heading, switch, serving in (('Turn it on', 'on', OLD), ('Turn it off', 'off', None), ('Turn it on again', 'on', OLD)):
            self.set_switch(switch)
            commands = self.runbook(heading)
            self.assertIn(['riftbound-apply'], commands)
            for command in commands:
                code, output = self.run_script(*command, **systemd)
                self.assertEqual(code, 0, f'{heading}: {command}\n{output}')
            self.assertEqual((self.read('riftbound-current'), self.containers().get('riftbound-api')), (serving, serving), heading)
            for timer in ('backup', 'riftbound-refresh'):
                self.assertEqual((self.bin / f'enabled.prizecheck-{timer}.timer').exists(), switch == 'on', (heading, timer))

    def test_the_image_riftbound_can_go_back_to_is_kept(self):
        self.home(riftbound=GOOD, broken=[NEW], images=[GOOD, OLD, NEW, 'dd44' * 10])
        self.deploy()
        removed = {w.split()[-1].split('prizecheck-')[1] for w in self.words() if w.startswith('image rm')}
        self.assertEqual(removed, {f'web:{GOOD}', f'api:{"dd44" * 10}', f'web:{"dd44" * 10}'})

    def test_stack_down_takes_riftbound_too(self):
        self.home(riftbound=OLD)
        self.assertEqual(self.run_script('stack-down')[0], 0)
        self.assertEqual([(c['call'], c['profiles']) for c in self.calls()], [('down', ['riftbound'])])

    def test_stack_down_right_after_the_switch_was_set_to_off_still_takes_riftbound(self):
        self.home([*OFF, 'PRIZECHECK_RIFTBOUND=off'], riftbound=OLD, jobs=['load-1'])
        code, output = self.run_script('stack-down')
        self.assertEqual(code, 0, output)
        self.assertEqual((self.containers(), json.loads(self.state.read_text())['jobs']), ({}, []))
        # Once Riftbound is off for good, stack-down is the one call it always was.
        self.home([*OFF, 'PRIZECHECK_RIFTBOUND=off'])
        self.assertEqual(self.run_script('stack-down')[0], 0)
        self.assertEqual(self.words(), ['down'])


class DailyCardLoadTest(RiftboundHost):
    """`riftbound-refresh`, which prizecheck-riftbound-refresh.timer runs once a day (#946)."""
    LOAD = 'run --rm --no-deps -T riftbound-tools /app/scripts/riftbound_catalog_job.py'

    def host(self, lines=ON, **state):
        home = self.home(lines, riftbound=OLD, **state)
        (home / 'state/history.log').write_text(f'2026-12-01T00:00:00Z deploy {OLD}\n')
        return home

    def record(self, at, last_ok, result):
        (self.root / 'state/riftbound-refresh').write_text(f'{at} {last_ok} {result}\n')

    @staticmethod
    def ago(hours):
        return (datetime.now(timezone.utc) - timedelta(hours=hours)).strftime('%Y-%m-%dT%H:%M:%SZ')

    def set_load(self, status, output):
        self.change(load=[status, output])

    def loads(self):
        return [call['tag'] for call in self.calls() if 'riftbound_catalog_job.py' in call['call']]

    def test_it_runs_the_card_job_once_without_force_and_touches_nothing_else(self):
        self.host(load=[0, 'Container x Creating\nriftbound-catalog: cards: 1700 accepted, 83 held for review\nriftbound-catalog: group 9 held: incomplete'])
        code, output = self.run_script('riftbound-refresh')
        self.assertEqual(code, 0, output)
        self.assertEqual([(c['call'], c['tag']) for c in self.calls()], [(self.LOAD, OLD)])
        self.assertRegex(self.read('riftbound-refresh'), r'^\S+Z \S+Z ok$')
        # What the job said about held cards and unreadable groups is in the log and in `status`; neither is a failure.
        self.assertIn('83 held for review', output)
        code, output = self.run_script('status')
        self.assertIn('  cards: 1700 accepted, 83 held for review\n  group 9 held: incomplete\n', output)
        self.assertNotIn('WARNING', output)
        self.assertNotIn('Creating', output)

    def test_it_takes_no_arguments(self):
        self.host()
        code, _ = self.run_script('riftbound-refresh', '--force')
        self.assertNotEqual(code, 0)
        self.assertEqual(self.words(), [])

    def test_a_failed_load_fails_the_unit_and_warns_until_a_load_succeeds(self):
        for status, said, shown in ((2, 'riftbound-catalog: nothing was changed: the download failed', 'exit 2, nothing was changed: the download failed'),
                                    (3, 'riftbound-catalog: nothing was changed: another run is loading the catalog', 'exit 3, nothing was changed: another run'),
                                    (6, 'riftbound-catalog: cards: 5 accepted\nriftbound-catalog: the cards and prices are in place, but the public card file was not written',
                                     'exit 6, the cards and prices are in place, but the public card file was not written'),
                                    (143, 'riftbound-catalog: half a line', 'exit 143, it was stopped'), (137, '', 'exit 137'), (1, '', 'exit 1')):
            with self.subTest(status=status):
                self.host()
                success = self.ago(20)
                self.record(success, success, 'ok')
                self.set_load(status, said)
                code, output = self.run_script('riftbound-refresh')
                self.assertNotEqual(code, 0, output)
                self.assertIn(f'ERROR: The daily card load failed (exit {status})', output)
                self.assertIn(f' {success} failed: {shown}', self.read('riftbound-refresh'))
                self.assertEqual('it was stopped' in output, status == 143)
                for command in ('status', 'readiness'):
                    self.assertRegex(self.run_script(command)[1], f"(?i)warning.*Riftbound's daily card load of \\S+ failed: {re.escape(shown)}")
                code, output = self.deploy()
                self.assertEqual(code, 0, output)
                self.assertIn("WARNING: Riftbound's daily card load of", output)
                self.set_load(0, 'riftbound-catalog: no change')
                self.assertEqual(self.run_script('riftbound-refresh')[0], 0)
                self.assertNotIn('WARNING', self.run_script('status')[1])

    def test_a_load_that_was_killed_or_stopped_happening_is_not_silent(self):
        self.host()
        self.assertIn('daily card load: has not run yet', self.run_script('status')[1])
        self.record(self.ago(2), self.ago(26), 'running')
        self.assertIn('did not finish', self.run_script('status')[1])
        self.assertNotIn('WARNING', self.run_script('status', FAKE_FLOCK_HELD='riftbound-refresh.lock')[1])
        self.record(self.ago(37), self.ago(38), 'running')
        self.assertIn('is still running', self.run_script('status', FAKE_FLOCK_HELD='riftbound-refresh.lock')[1])
        self.record(self.ago(37), self.ago(37), 'ok')
        self.assertIn('WARNING: No daily Riftbound card load has succeeded for over 36 h', self.run_script('status')[1])
        self.record(self.ago(1), self.ago(35), 'skipped: a deployment')
        self.assertNotIn('WARNING', self.run_script('status')[1])
        self.record(self.ago(1), '-', 'skipped: a deployment')
        self.assertIn('WARNING: No daily Riftbound card load has succeeded yet', self.run_script('status')[1])

    def test_it_never_loads_with_an_older_release_than_the_newest_deployed(self):
        self.host()
        self.assertEqual(self.deploy(GOOD)[0], 0)
        self.assertEqual(self.deploy(NEW)[0], 0)
        # A rollback, then the same older release deployed by hand.
        for back in (lambda: self.run_script('rollback'), lambda: self.deploy(GOOD)):
            code, output = back()
            self.assertEqual(code, 0, output)
            self.assertEqual(self.read('riftbound-current'), GOOD)
            code, output = self.run_script('riftbound-refresh')
            self.assertEqual((code, self.loads()), (0, []), output)
            self.assertIn(f'skipped: Riftbound runs {GOOD}, older than the newest deployed release {NEW}', self.read('riftbound-refresh'))
        # Forward again.
        self.assertEqual(self.deploy(NEW)[0], 0)
        self.assertEqual(self.run_script('riftbound-refresh')[0], 0)
        self.assertEqual(self.loads(), [NEW])

    def test_it_does_not_load_when_riftbound_fell_back_behind_pokemon(self):
        self.host(broken=[NEW])
        self.assertNotEqual(self.deploy()[0], 0)
        self.assertEqual((self.read('current'), self.read('riftbound-current')), (NEW, OLD))
        code, output = self.run_script('riftbound-refresh')
        self.assertEqual((code, self.loads()), (0, []), output)

    def test_without_a_deploy_history_it_fails_instead_of_guessing(self):
        self.host()
        (self.root / 'state/history.log').unlink()
        code, output = self.run_script('riftbound-refresh')
        self.assertNotEqual(code, 0, output)
        self.assertEqual(self.loads(), [])
        self.assertIn('failed', self.read('riftbound-refresh'))

    def test_a_deploy_or_another_daily_load_in_progress_skips_it(self):
        self.host()
        code, output = self.run_script('riftbound-refresh', FAKE_FLOCK_HELD='deploy.lock')
        self.assertEqual((code, self.words()), (0, []), output)
        self.assertIn('skipped: a deployment', self.read('riftbound-refresh'))
        (self.root / 'state/riftbound-refresh.out').write_text('riftbound-catalog: cards: 5 accepted\n')
        self.assertIn('  from the last load that ran:\n  cards: 5 accepted\n', self.run_script('status')[1])
        before = self.read('riftbound-refresh')
        code, output = self.run_script('riftbound-refresh', FAKE_FLOCK_HELD='-n 8')
        self.assertEqual((code, self.words()), (0, []), output)
        self.assertEqual(self.read('riftbound-refresh'), before)

    def test_a_skipped_run_does_not_hide_an_earlier_failure(self):
        for result, warning in (('failed: exit 2, the download failed', 'failed: exit 2, the download failed'), ('running', 'did not finish')):
            self.host()
            self.record(self.ago(1), self.ago(25), result)
            code, output = self.run_script('riftbound-refresh', FAKE_FLOCK_HELD='deploy.lock')
            self.assertEqual((code, self.words()), (0, []), output)
            self.assertRegex(self.run_script('status')[1], f'WARNING: .*{warning}')

    def test_a_deploy_that_migrates_riftbound_stops_a_running_load_first(self):
        self.host(jobs=['load-1'], pending=['riftbound/099_new.sql'])
        code, output = self.deploy()
        self.assertEqual(code, 0, output)
        stop = next(n for n, words in enumerate(self.words()) if words.startswith('stop') and 'load-1' in words)
        self.assertLess(stop, self.first('migrate_riftbound.py'))

    def test_off_or_paused_it_starts_nothing_and_says_so(self):
        for lines, reason in (([*OFF, 'PRIZECHECK_RIFTBOUND=off'], 'Riftbound is off'), ([*ON, 'RIFTBOUND_REFRESH=off'], 'paused (RIFTBOUND_REFRESH=off)')):
            self.host(lines)
            self.record(self.ago(90), self.ago(90), 'failed: exit 2')
            code, output = self.run_script('riftbound-refresh')
            self.assertEqual((code, self.words()), (0, []), output)
            self.assertIn(reason, output)
            self.assertNotIn('WARNING', self.run_script('status')[1])
        for value in ('', 'no'):
            self.host([*ON, f'RIFTBOUND_REFRESH={value}'])
            self.assertIn('RIFTBOUND_REFRESH must be on or off', self.run_script('check-config')[1])

    def test_pausing_and_resuming_with_setup_moves_only_this_timer(self):
        self.host()
        systemd = self.systemd()
        env_file = self.root / 'prizecheck.env'
        plain = env_file.read_text()
        others = ('catalog-refresh', 'backup')
        for extra, enabled in (('', True), ('RIFTBOUND_REFRESH=off\n', False), ('', True)):
            env_file.write_text(plain + extra)
            code, output = self.run_script('setup', **systemd)
            self.assertEqual(code, 0, output)
            self.assertEqual((self.bin / 'enabled.prizecheck-riftbound-refresh.timer').exists(), enabled)
            self.assertTrue(all((self.bin / f'enabled.prizecheck-{timer}.timer').exists() for timer in others))

    def test_the_pokemon_refresh_never_runs_or_waits_for_it(self):
        self.host()
        self.record(self.ago(1), '-', 'failed: exit 2')
        before = self.read('riftbound-refresh')
        self.run_script('catalog-refresh', FAKE_FLOCK_HELD='riftbound-refresh.lock')
        self.assertTrue(self.words())
        self.assertFalse([words for words in self.words() if 'riftbound' in words])
        self.assertEqual(self.read('riftbound-refresh'), before)

    def test_the_timer_fires_once_a_day_and_catches_up_after_downtime(self):
        timer = (ROOT / 'deploy/host/prizecheck-riftbound-refresh.timer').read_text()
        self.assertEqual(re.findall(r'(?m)^(On\w+|Persistent)=(.*)$', timer), [('OnCalendar', '*-*-* 05:00:00 UTC'), ('Persistent', 'true')])
        service = (ROOT / 'deploy/host/prizecheck-riftbound-refresh.service').read_text()
        self.assertIn('ExecStart=/bin/bash /opt/prizecheck-prod/bin/prizecheck-deploy.sh riftbound-refresh\n', service)
        self.assertNotRegex(service, r'(?m)^(Restart=|\[Install\])')


class DatabaseCommandsTest(RiftboundHost):
    def dump(self, folder, name, text):
        path = self.root / folder / name
        path.parent.mkdir(exist_ok=True)
        path.write_text(text)
        return str(path)

    def test_provision_prints_its_plan_and_runs_nothing(self):
        self.home(provisioned=False)
        code, output = self.run_script('riftbound-provision')
        self.assertEqual(code, 0, output)
        self.assertEqual(self.words(), [])
        for statement in ('CREATE ROLE prizecheck_riftbound', 'CREATE DATABASE prizecheck_riftbound', 'REVOKE CONNECT', 'Nothing was changed'):
            self.assertIn(statement, output)

    def test_provision_applies_with_a_verifier_and_can_run_again(self):
        self.home(provisioned=False)
        for _ in range(2):
            code, output = self.run_script('riftbound-provision', '--apply')
            self.assertEqual(code, 0, output)
            applied = [c['sql'] for c in self.calls() if 'ALTER ROLE' in c['sql']]
            self.assertEqual(len(applied), 1)
            self.assertRegex(applied[0], r"PASSWORD 'SCRAM-SHA-256\$4096:")
            self.assertNotIn('SCRAM', output)

    def test_the_nightly_backup_dumps_riftbound_on_a_clone_and_on_base(self):
        for pointer, pokemon in ((host.POINTER, 0), (None, 1)):
            self.home([*ON, *(CLONE_ON if pointer else [])], pointer=pointer, riftbound=OLD)
            code, output = self.run_script('backup')
            self.assertEqual(code, 0, output)
            self.assertEqual(self.dumps(), ['riftbound-manual.dump'])
            self.assertEqual(len(list((self.root / 'backups').glob('*-manual.dump'))), pokemon)

    def test_one_games_backup_failure_does_not_stop_the_others(self):
        self.home(riftbound=OLD, fail=['-d prizecheck_riftbound -Fc'])
        code, output = self.run_script('backup')
        self.assertNotEqual(code, 0)
        self.assertIn("The Riftbound backup failed; Pokémon's was made", output)
        self.assertEqual((self.dumps(), len(list((self.root / 'backups').glob('*-manual.dump')))), ([], 1))
        self.assertFalse(list((self.root / 'backups/riftbound').iterdir()))  # no partial file
        self.home(riftbound=OLD, fail=['-d prizecheck -Fc'])
        self.assertNotEqual(self.run_script('backup')[0], 0)
        self.assertEqual(self.dumps(), ['riftbound-manual.dump'])

    def test_dumps_are_kept_by_count_and_never_by_age(self):
        self.home([*ON, *CLONE_ON], pointer=host.POINTER, riftbound=OLD)
        for day in range(1, 13):
            path = Path(self.dump('backups/riftbound', f'202001{day:02}T000000Z-riftbound-manual.dump', 'x'))
            os.utime(path, (day, day))
        before = Path(self.dump('backups/riftbound', '20200101T000000Z-riftbound-pre-abc.dump', 'x'))
        self.assertEqual(self.run_script('backup')[0], 0)
        kept = sorted(path.name for path in (self.root / 'backups/riftbound').glob('*-manual.dump'))
        self.assertEqual((len(kept), kept[0]), (10, '20200104T000000Z-riftbound-manual.dump'))
        self.assertTrue(before.exists())

    def test_each_restore_refuses_the_other_games_dump_and_changes_nothing(self):
        self.home(riftbound=OLD)
        changing = ('dropdb -U', 'createdb -U', 'stop', '--exit-on-error', 'DROP', 'CREATE', 'RENAME')
        pokemon = self.dump('backups/riftbound', '20260101T000000Z-riftbound-manual.dump', 'dump of prizecheck')
        for flag in ((), ('--drill',)):
            code, output = self.run_script('riftbound-restore', *flag, pokemon)
            self.assertNotEqual(code, 0)
            self.assertIn('is not a dump of Riftbound', output)
            self.assertFalse([c for c in self.calls() if any(word in c['call'] + c['sql'] for word in changing)])
        code, output = self.run_script('db-restore', self.dump('backups', '20260101T000000Z-manual.dump', 'dump of prizecheck_riftbound'))
        self.assertNotEqual(code, 0)
        self.assertIn('is a dump of Riftbound', output)
        self.assertFalse([c for c in self.calls() if any(word in c['call'] + c['sql'] for word in changing)])

    def test_db_restore_still_takes_a_pokemon_dump_and_closes_the_new_database_to_riftbound(self):
        self.home(riftbound=OLD)
        self.dump('backups/riftbound', '20260101T000000Z-riftbound-manual.dump', 'dump of prizecheck_riftbound')
        code, output = self.run_script('db-restore', self.dump('backups', '20260101T000000Z-manual.dump', 'dump of prizecheck'))
        self.assertEqual(code, 0, output)
        after = self.calls()[self.first('createdb'):]
        self.assertIn('REVOKE CONNECT ON DATABASE "prizecheck" FROM PUBLIC;', after[1]['sql'])
        self.assertIn('riftbound-api', self.containers())

    def test_riftbound_restore_takes_only_a_dump_from_its_own_directory(self):
        self.home(riftbound=OLD)
        self.dump('backups/riftbound', 'ok.dump', 'dump of prizecheck_riftbound')
        outside = self.dump('backups', 'x-manual.dump', 'dump of prizecheck_riftbound')
        for path in (outside, 'ok.dump', str(self.root / 'backups/riftbound/missing.dump'), str(self.root / 'backups/riftbound/../x-manual.dump')):
            code, output = self.run_script('riftbound-restore', path)
            self.assertNotEqual(code, 0, path)
            self.assertIn('directly inside', output)

    def test_a_drill_leaves_riftbound_running(self):
        self.home(riftbound=OLD)
        code, output = self.run_script('riftbound-restore', '--drill', self.dump('backups/riftbound', 'a.dump', 'dump of prizecheck_riftbound'))
        self.assertEqual(code, 0, output)
        self.assertIn('9 tables, 42 rows', output)
        self.assertFalse([c for c in self.calls() if c['call'].startswith(('stop', 'up')) or 'RENAME' in c['sql']])

    def test_a_failed_restore_leaves_the_live_database_alone(self):
        self.home(riftbound=OLD, fail=['--exit-on-error'])
        code, output = self.run_script('riftbound-restore', self.dump('backups/riftbound', 'a.dump', 'dump of prizecheck_riftbound'))
        self.assertNotEqual(code, 0)
        self.assertIn('the live database is unchanged', output)
        self.assertFalse([c for c in self.calls() if c['call'].startswith('stop') or 'RENAME' in c['sql']])
        self.assertEqual(self.calls()[-1]['sql'].strip(), 'DROP DATABASE IF EXISTS prizecheck_riftbound_restore WITH (FORCE);')

    def test_the_tool_runs_on_a_clone_with_riftbounds_release_and_waits_for_no_deploy(self):
        self.home([*ON, *CLONE_ON], pointer=host.POINTER, riftbound=GOOD)
        code, output = self.run_script('riftbound-tool', '/app/scripts/riftbound_catalog_job.py', '--x')
        self.assertEqual(code, 0, output)
        self.assertEqual([(c['call'], c['tag']) for c in self.calls()],
                         [('run --rm --no-deps -T riftbound-tools /app/scripts/riftbound_catalog_job.py --x', GOOD)])
        code, output = self.run_script('riftbound-tool', '/app/scripts/x.py', FAKE_FLOCK_EXIT='1')
        self.assertNotEqual(code, 0)
        self.assertEqual(self.words(), [])


class PublicFolderTest(RiftboundHost):
    """Riftbound's public folder and scripts/riftbound_public_store.py around it (#1084)."""

    def test_only_the_exact_mount_and_setting_are_accepted(self):
        self.home()
        self.assertEqual(self.run_script('check-config')[0], 0)
        public, art = ['public', '/var/lib/prizecheck/public', {}], ['art', '/var/lib/prizecheck/art', {}]
        mounts = [{service: value} for service in ('riftbound-api', 'riftbound-tools') for value in (
            [], [MOUNT, art], [MOUNT, MOUNT], [public], [['public', PUBLIC, {}]], [['riftbound-public', '/srv/other', {}]],
            [['riftbound-public', PUBLIC, {'type': 'volume'}]], [['riftbound-public', PUBLIC, {'read_only': True}]],
            [['riftbound-public', PUBLIC, {'bind': {'propagation': 'rshared'}}]])]
        # Pokémon's containers and the gateway get neither the folder nor its path.
        mounts += [{'api': [public, art, MOUNT]}, {'api': [['riftbound-public', '/var/lib/prizecheck/public', {}], art]}, {'tools': [art, public, MOUNT]},
                   {'auth': [['mail', '/var/lib/prizecheck/mail', {}], MOUNT]}, {'web': [MOUNT]}]
        settings = [*(f'{service}/{setting}' for service in ('riftbound-api', 'riftbound-tools') for setting in (
            'RIFTBOUND_PUBLIC_DIR=', 'RIFTBOUND_PUBLIC_DIR=/var/lib/prizecheck/public', 'PUBLIC_PROJECTION_DIR',
            'PUBLIC_PROJECTION_URL', 'BETTER_AUTH_SECRET')),
            'api/RIFTBOUND_PUBLIC_DIR', 'auth/RIFTBOUND_PUBLIC_DIR']
        # Every other way to hand a container files, and another service's mounts.
        keys = [{'riftbound-api': case} for case in (
            {'volumes_from': ['api']}, {'tmpfs': ['/tmp', '/var/lib/prizecheck']}, {'tmpfs': [PUBLIC]}, {'devices': [{'source': '/dev/sda'}]},
            {'configs': [{'source': 'other'}]}, {'secrets': [{'source': 'other'}]})] + [{'api': {'volumes_from': ['riftbound-api']}}]
        for extra in [{'FAKE_RENDER_MOUNTS': json.dumps(case)} for case in mounts] + [{'FAKE_RIFTBOUND_LEAK': case} for case in settings] \
                + [{'FAKE_RENDER_KEYS': json.dumps(case)} for case in keys]:
            with self.subTest(extra=extra):
                code, output = self.run_script('check-config', **extra)
                self.assertNotEqual(code, 0, output)
                self.assertRegex(output, 'ERROR: Compose (does not give|renders|mounts) ')

    def test_a_deploy_before_the_host_files_are_installed_changes_nothing(self):
        for folder in (False, True):
            self.home(riftbound=OLD, folder=folder)
            before = self.containers()
            code, output = self.run_script('deploy', NEW, 'f' * 64)
            self.assertNotEqual(code, 0)
            self.assertIn('Host deployment files differ', output)
            self.assertEqual((self.words(), self.containers(), self.read('current'), self.public().exists()), ([], before, OLD, folder))

    def test_until_setup_makes_the_folder_nothing_that_needs_it_runs(self):
        self.home(folder=False, riftbound=OLD, previous=GOOD)
        (self.root / 'state/history.log').write_text(f'2026-12-01T00:00:00Z deploy {OLD}\n')
        dump = self.root / 'backups/riftbound/a.dump'
        dump.parent.mkdir()
        dump.write_text('dump of prizecheck_riftbound')
        before = self.containers()
        for command in (('deploy',), ('riftbound-apply',), ('riftbound-tool', STORE, 'rebuild'), ('riftbound-refresh',), ('riftbound-restore', str(dump))):
            code, output = self.deploy() if command == ('deploy',) else self.run_script(*command)
            self.assertNotEqual(code, 0, command)
            self.assertRegex(output, r"riftbound-public is missing; run '\S+ setup'\. Nothing was changed")
            self.assertEqual((self.words(), self.containers(), self.read('current')), ([], before, OLD), command)
        self.assertIn('riftbound-public is missing', self.run_script('check-config')[1])
        for command in ('status', 'readiness'):
            self.assertRegex(self.run_script(command)[1], '(WARNING:|missing ) .*riftbound-public is missing')
        for command in (('backup',), ('riftbound-restore', '--drill', str(dump))):
            code, output = self.run_script(*command)
            self.assertEqual(code, 0, output)
        # A rollback is how a bad release is undone, so it works, and leaves a Riftbound that runs alone.
        code, output = self.run_script('rollback')
        self.assertEqual(code, 0, output)
        self.assertIn('Riftbound stays as it is', output)
        self.assertEqual((self.containers()['api'], self.containers()['riftbound-api']), (GOOD, OLD))
        self.assertFalse([words for words in self.words() if 'riftbound' in words])
        self.assertFalse(self.public().exists())

    def test_the_new_host_files_run_the_previous_release_and_the_way_there_and_back(self):
        self.home(riftbound=OLD, previous=GOOD, older=[OLD, GOOD])
        (self.root / 'state/history.log').write_text(f'2026-12-01T00:00:00Z deploy {OLD}\n')
        for command in (('deploy',), ('riftbound-apply',), ('riftbound-refresh',), ('riftbound-tool', '/app/scripts/x.py'), ('rollback',)):
            code, output = self.deploy(OLD) if command == ('deploy',) else self.run_script(*command)
            self.assertEqual(code, 0, f'{command}\n{output}')
            self.assertEqual((self.store_calls(), list(self.public().iterdir())), ([], []))
            self.assertEqual(self.containers()['riftbound-api'], GOOD if command == ('rollback',) else OLD)
        # The release with the scripts, whose migration comes first, then a rollback behind that migration, and the return.
        self.change(pending=['riftbound/013_new.sql'])
        for step, release, calls in ((self.deploy, NEW, [('start', NEW)]), (lambda: self.run_script('rollback'), GOOD, []), (self.deploy, NEW, [('start', NEW)])):
            code, output = step()
            self.assertEqual(code, 0, output)
            self.assertEqual((self.containers()['riftbound-api'], self.store_calls()), (release, calls))
            self.assertEqual('has no Riftbound publishing' in output, release == GOOD)
            if calls and 'migrate_riftbound.py' in ' '.join(self.words()):
                self.assertLess(self.first('migrate_riftbound.py'), self.first(f'{STORE} start'))
            if calls:
                self.assertLess(self.first(f'{STORE} start'), self.first('--wait-timeout 120 riftbound-api'))
        self.assertEqual(self.public('cards.json').read_text(), NEW)

    def test_the_install_steps_then_a_lost_public_file(self):
        self.home(folder=False, riftbound=OLD, older=[OLD])
        self.assertNotEqual(self.deploy()[0], 0)
        systemd = self.systemd()
        code, output = self.run_script('setup', **systemd)
        self.assertEqual(code, 0, output)
        self.assertEqual((self.public().stat().st_mode & 0o777, list(self.public().iterdir())), (0o700, []))
        code, output = self.deploy()
        self.assertEqual(code, 0, output)
        self.assertIn('current.json is missing', output)
        self.assertFalse(self.public('current.json').exists())
        code, output = self.run_script('riftbound-tool', STORE, 'rebuild')
        self.assertEqual(code, 0, output)
        code, output = self.deploy()
        self.assertEqual((code, 'the public files are ready' in output), (0, True), output)
        # Lost, with publishing off: every start says so and makes nothing.
        self.public('current.json').unlink()
        code, output = self.deploy()
        self.assertEqual((code, 'current.json is missing' in output), (0, True), output)
        self.assertFalse(self.public('current.json').exists())
        # Lost, with publishing on: the next deploy stops Riftbound and no more than that.
        self.change(publishing=True)
        code, output = self.deploy(GOOD)
        self.assertNotEqual(code, 0)
        self.assertIn(f'Pokémon is deployed and serving on {GOOD}, but Riftbound is not', output)
        self.assertNotIn('riftbound-api', self.containers())
        self.assertFalse(self.public('current.json').exists())
        for command in (('riftbound-tool', STORE, 'rebuild'), ('riftbound-apply',)):
            code, output = self.run_script(*command)
            self.assertEqual(code, 0, output)
        self.assertEqual(self.containers()['riftbound-api'], GOOD)

    def test_riftbound_does_not_start_when_the_image_or_the_card_file_fails(self):
        for case, state in (('the probe', {'fail': ['riftbound-tools -c import']}), ('the card file', {'fail': [f'{STORE} start']})):
            self.home(riftbound=OLD, **state)
            code, output = self.deploy()
            self.assertNotEqual(code, 0, case)
            self.assertIn('Riftbound stays stopped', output)
            self.assertFalse([words for words in self.words() if words.startswith('up') and words.endswith(' riftbound-api')], case)

    def test_a_public_folder_that_answers_503_fails_the_checks(self):
        self.home(riftbound=OLD, public=503)
        code, output = self.deploy()
        self.assertNotEqual(code, 0)
        self.assertIn('did not answer 404 for a public link that does not exist', output)
        # The question itself, which the fake Docker doesn't run, against a server that gives each answer.
        script = next(words for words in self.words() if '/api/public/decks/' in words).split('node -e ')[1]
        asked = []

        class Api(http.server.BaseHTTPRequestHandler):
            def do_GET(self):
                asked.append(self.path)
                self.send_response(answer)
                self.send_header('Content-Length', '0')
                self.end_headers()

            def log_message(self, *args):
                pass
        server = http.server.ThreadingHTTPServer(('127.0.0.1', 0), Api)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        for answer in (404, 200, 503):
            done = subprocess.run(['node', '-e', script], timeout=60, env={**os.environ, 'RIFTBOUND_API_ORIGIN': f'http://127.0.0.1:{server.server_port}'})
            self.assertEqual(done.returncode, 0 if answer == 404 else 1, answer)
        self.assertEqual(asked, ['/api/public/decks/' + 'A' * 32] * 3)

    def test_setup_makes_the_folder_only_with_riftbound_on(self):
        for lines in (OFF, [*OFF, 'PRIZECHECK_RIFTBOUND=off'], host.PROD):
            self.home(lines)
            code, output = self.run_script('setup', **self.systemd())
            self.assertIn('Directories ready', output)
            self.assertFalse(self.public().exists())
            self.assertNotIn('riftbound', self.log.read_text().lower())
        for kind in ('symlink', 'file'):
            self.home(folder=False)
            self.public().symlink_to(self.root / 'data/public') if kind == 'symlink' else self.public().write_text('')
            code, output = self.run_script('setup', **self.systemd())
            self.assertNotEqual(code, 0)
            self.assertIn('riftbound-public must be a directory, not a symlink or a file', output)
            self.assertFalse((self.bin / 'systemctl.log').exists())


class RestoreTest(RiftboundHost):
    """What `riftbound-restore` does around the swap, so that a restore can't bring back a link a collector took down (#1084)."""
    DUMP = '20260101T000000Z-riftbound-manual.dump'

    def host(self, **state):
        self.home(riftbound=OLD, **{'publishing': True, **state})
        self.public('current.json', '{}')
        (self.root / 'backups/riftbound').mkdir()
        (self.root / 'backups/riftbound' / self.DUMP).write_text('dump of prizecheck_riftbound')

    def restore(self, *flags):
        return self.run_script('riftbound-restore', *flags, str(self.root / 'backups/riftbound' / self.DUMP))

    def marker(self, text=None):
        path = self.public('restore-pending', text)
        return path.read_text() if path.exists() else None

    def swaps(self):
        return [call for call in self.calls() if 'RENAME' in call['sql']]

    def test_the_steps_run_in_order_and_the_marker_stands_from_the_swap_until_they_are_done(self):
        self.host(untaken=2)
        code, output = self.restore()
        self.assertEqual(code, 0, output)
        steps = ['stop riftbound-api', f'{STORE} finish-take-downs', 'RENAME', f'{STORE} rebuild --after-restore', f'{STORE} start', 'up -d --no-deps']
        calls = [call for call in self.calls() if any(step in call['call'] + call['sql'] for step in steps)]
        self.assertEqual([next(step for step in steps if step in call['call'] + call['sql']) for call in calls], steps)
        named = ['644', self.DUMP + '\n']
        self.assertEqual([call['marker'] for call in calls], [None, None, named, named, None, None])
        self.assertEqual((self.marker(), self.containers()['riftbound-api']), (None, OLD))
        self.assertIn('publishing is off', output)
        self.assertEqual({path.name for path in self.public().iterdir()}, {'current.json', 'cards.json'})

    def test_take_downs_that_cannot_be_finished_stop_the_restore_before_the_swap(self):
        for state in ({'fail': ['finish-take-downs']}, {'fail': ['riftbound-tools -c import']}, {'older': [OLD], 'untaken': 1},
                      {'older': [OLD], 'fail': ['NOT projected']}):
            with self.subTest(state=state):
                self.host(**state)
                code, output = self.restore()
                self.assertNotEqual(code, 0)
                self.assertIn('The dump was not restored; the live database is unchanged', output)
                self.assertEqual('deploy a release that has' in output, 'older' in state)
                self.assertEqual((self.swaps(), self.marker()), ([], None))
                # An image that can't be inspected doesn't start either.
                self.assertEqual(self.containers().get('riftbound-api'), None if 'import' in str(state) else OLD)
                self.assertIn('DROP DATABASE IF EXISTS prizecheck_riftbound_restore', self.calls()[-1]['sql'])

    def test_a_swap_that_did_not_happen_takes_the_marker_back(self):
        self.host(fail=['RENAME'])
        code, output = self.restore()
        self.assertNotEqual(code, 0)
        self.assertIn('Could not swap the databases; the live database is unchanged', output)
        self.assertEqual((self.marker(), self.containers()['riftbound-api']), (None, OLD))
        self.assertNotIn(('rebuild --after-restore', OLD), self.store_calls())
        self.assertTrue(json.loads(self.state.read_text())['publishing'])

    def test_an_earlier_restores_marker_outlives_a_failed_swap_and_its_lost_file_is_remembered(self):
        for earlier, then in (('older.dump\n', self.DUMP + '\n'), ('older.dump\npublic-file-lost\n', self.DUMP + '\npublic-file-lost\n')):
            self.host(fail=['RENAME', '--after-restore'], untaken=1)
            self.marker(earlier)
            code, output = self.restore()
            self.assertNotEqual(code, 0)
            self.assertEqual([call['marker'][1] for call in self.swaps()], [then])
            self.assertEqual(self.marker(), earlier)
            # Its database is an old backup, so what it saved is not delivered.
            self.assertNotIn(('finish-take-downs', OLD), self.store_calls())
            self.assertNotIn('riftbound-api', self.containers())
        # An emptied marker still says that a restore waits.
        self.host(fail=['RENAME', '--after-restore'])
        self.marker('')
        self.assertNotEqual(self.restore()[0], 0)
        self.assertEqual(self.marker(), 'an earlier backup\n')

    def test_a_swap_whose_client_died_after_it_committed_counts_as_done(self):
        self.host(swap='lost')
        code, output = self.restore()
        self.assertEqual(code, 0, output)
        self.assertIn('it went through', output)
        self.assertIn(('rebuild --after-restore', OLD), self.store_calls())
        self.assertEqual((self.marker(), self.containers()['riftbound-api']), (None, OLD))

    def test_an_unknown_swap_keeps_the_marker_and_riftbound_stopped(self):
        self.host(swap='lost', fail=['LOCK TABLE pg_database'])
        code, output = self.restore()
        self.assertNotEqual(code, 0)
        self.assertIn('Could not find out whether the databases were swapped', output)
        self.assertNotIn('the live database is unchanged', output)
        self.assertEqual(self.marker(), self.DUMP + '\n')
        self.assertNotIn('riftbound-api', self.containers())
        self.change(fail=[])
        code, output = self.run_script('riftbound-apply')
        self.assertEqual(code, 0, output)
        self.assertEqual((self.store_calls(), self.marker()), ([('rebuild --after-restore', OLD), ('start', OLD)], None))

    def test_riftbound_stays_stopped_until_the_steps_have_passed(self):
        self.host(fail=['--after-restore'])
        code, output = self.restore()
        self.assertNotEqual(code, 0)
        self.assertIn(f'The dump is restored, but Riftbound is not on {OLD}', output)
        self.assertRegex(self.run_script('status')[1], 'WARNING: a database restore of Riftbound still waits for its last steps')
        for step in (lambda: self.run_script('riftbound-apply'), self.deploy):
            code, output = step()
            self.assertNotEqual(code, 0)
            self.assertIn("Riftbound can't start until they pass", output)
            self.assertNotIn('riftbound-api', self.containers())
            self.assertEqual(self.marker(), self.DUMP + '\n')
        self.assertEqual(self.containers()['api'], NEW)
        self.change(fail=[])
        code, output = self.run_script('riftbound-apply')
        self.assertEqual(code, 0, output)
        self.assertEqual((self.marker(), self.containers()['riftbound-api']), (None, NEW))

    def test_an_older_release_starts_after_a_restore_and_leaves_the_steps_to_a_newer_one(self):
        for lost in (False, True):
            self.host(older=[OLD], untaken=1 if lost else 0)
            if lost:
                self.public('current.json').unlink()  # so nothing is public, whatever the database still has to deliver
            code, output = self.restore()
            self.assertEqual(code, 0, output)
            self.assertIn("a database restore's last steps still wait", output)
            self.assertEqual((self.marker(), self.containers()['riftbound-api'], self.store_calls()), (self.DUMP + '\n', OLD, []))
        self.change(jobs=['load-1'])
        code, output = self.deploy()
        self.assertEqual(code, 0, output)
        self.assertEqual((self.store_calls(), self.marker()), ([('rebuild --after-restore', NEW), ('start', NEW)], None))
        # Nothing of Riftbound runs while the steps do.
        stop = next(n for n, words in enumerate(self.words()) if words.startswith('stop') and 'riftbound-api' in words and 'load-1' in words)
        self.assertLess(stop, self.first('--after-restore'))

    def test_a_drill_touches_neither_the_marker_nor_the_folder(self):
        for marker in (None, 'older.dump\n'):
            self.host(untaken=1)
            self.marker(marker)
            before = {path.name: path.read_text() for path in self.public().iterdir()}
            code, output = self.restore('--drill')
            self.assertEqual(code, 0, output)
            self.assertEqual({path.name: path.read_text() for path in self.public().iterdir()}, before)
            self.assertEqual((self.store_calls(), self.swaps(), self.containers()['riftbound-api']), ([], [], OLD))

    def test_a_symlink_planted_at_the_marker_is_not_followed(self):
        self.host()
        victim = self.root / 'victim'
        victim.write_text('untouched')
        self.public('restore-pending').symlink_to(victim)
        code, output = self.restore()
        self.assertEqual(code, 0, output)
        self.assertEqual([call['marker'] for call in self.swaps()], [['644', self.DUMP + '\n']])
        self.assertEqual((victim.read_text(), self.marker()), ('untouched', None))


class ComposeTest(unittest.TestCase):
    """What a real Compose renders."""

    def render(self, lines, *files, profiles=('tools', 'riftbound')):
        if not shutil.which('docker') or subprocess.run(['docker', 'compose', 'version'], capture_output=True).returncode:
            self.skipTest('needs docker compose')
        with tempfile.TemporaryDirectory() as scratch:
            env_file = Path(scratch) / 'env'
            env_file.write_text('\n'.join([*lines, 'PRIZECHECK_DATA_DIR=/srv/test']) + '\n')
            command = ['docker', 'compose', '--project-directory', scratch, '--env-file', str(env_file)]
            for profile in profiles:
                command += ['--profile', profile]
            for file in files:
                command += ['-f', str(ROOT / file)]
            # Compose prefers its environment to the env file, so it gets none of the caller's settings.
            clean = {k: v for k, v in os.environ.items() if k in ('PATH', 'HOME') or k.startswith('DOCKER_')}
            result = subprocess.run([*command, 'config', '--format', 'json'], capture_output=True, text=True, timeout=120,
                                    env={**clean, 'PRIZECHECK_IMAGE_TAG': NEW})
            self.assertEqual(result.returncode, 0, result.stderr)
            return json.loads(result.stdout)

    def test_each_games_secrets_reach_only_its_containers_and_the_gateway(self):
        with mock.patch.dict(os.environ, {key: 'from-the-caller' for key in ('INTERNAL_AUTH_SECRET', 'BETTER_AUTH_SECRET', 'POSTGRES_PASSWORD')}):
            services = self.render(ON, 'compose.deploy.yml', 'compose.riftbound.yml')['services']
        secrets = {'key': KEY, 'password': PASSWORD, 'pokemon key': host.SECRET, 'pokemon password': host.POSTGRES, 'session': 'b7c6' * 12}
        holders = {name: {service for service, model in services.items() if value in json.dumps(model)} for name, value in secrets.items()}
        self.assertEqual(holders['key'], {'auth', 'riftbound-api'})
        self.assertEqual(holders['password'], {'riftbound-api', 'riftbound-tools'})
        self.assertEqual(holders['pokemon key'], {'api', 'auth', 'tools'})
        self.assertEqual(holders['session'], {'auth'})
        self.assertEqual(holders['pokemon password'], {'api', 'auth', 'db', 'tools', 'scanner-index'})
        self.assertEqual(services['auth']['environment']['RIFTBOUND_API_ORIGIN'], 'http://riftbound-api:8000')
        self.assertEqual(set(services['riftbound-api']['networks']), {'backend'})
        self.assertEqual(set(services['riftbound-tools']['networks']), {'backend', 'egress'})
        for name, service in services.items():
            mounts = [(mount['type'], mount['source'], mount['target']) for mount in service.get('volumes', [])]
            folder = ('bind', '/srv/test/riftbound-public', PUBLIC)
            if name in ('riftbound-api', 'riftbound-tools'):
                self.assertEqual((mounts, service['environment']['RIFTBOUND_PUBLIC_DIR']), ([folder], PUBLIC), name)
            else:
                self.assertNotIn('riftbound-public', json.dumps(service), name)
        for name in ('riftbound-api', 'riftbound-tools'):
            self.assertNotIn('ports', services[name], name)
            self.assertEqual(services[name]['image'], services['api']['image'])

    def test_a_host_without_riftbound_settings_and_production_render_nothing_of_it(self):
        for lines, files in ((OFF, ['compose.deploy.yml']), (host.PROD, ['compose.deploy.yml', 'compose.prod.yml'])):
            self.assertNotIn('riftbound', json.dumps(self.render(lines, *files)).lower())
        self.assertNotIn('riftbound', (ROOT / 'compose.prod.yml').read_text().lower())


class SmokeScriptTest(unittest.TestCase):
    """scripts/riftbound_dev_smoke.py against a local site."""

    def site(self, signed_out=401, signed_in=200, location=200, sets_body=b'[{"id": 1}, {"id": 2}]', location_body=b'{"locations": []}'):
        class Site(http.server.BaseHTTPRequestHandler):
            def do_GET(self):
                cookie = self.headers.get('Cookie')
                status = signed_out if cookie != 'session=secret-cookie' else location if self.path.endswith('location-tree') else signed_in
                self.send_response(status)
                if status == 302:
                    self.send_header('Location', '/elsewhere')
                self.end_headers()
                self.wfile.write(location_body if self.path.endswith('location-tree') else sets_body)

            def log_message(self, *args):
                pass
        server = http.server.ThreadingHTTPServer(('127.0.0.1', 0), Site)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        return f'http://127.0.0.1:{server.server_port}'

    def smoke(self, *args, cookie='session=secret-cookie'):
        result = subprocess.run([sys.executable, str(ROOT / 'scripts/riftbound_dev_smoke.py'), *args], capture_output=True, text=True, timeout=60,
                                env={**os.environ, 'SMOKE_COOKIE': cookie})
        self.assertNotIn('secret-cookie', result.stdout + result.stderr)
        return result.returncode, result.stdout + result.stderr

    def test_on_and_off(self):
        self.assertEqual(self.smoke(self.site())[0], 0)
        self.assertEqual(self.smoke(self.site(), '--off')[0], 1)
        self.assertEqual(self.smoke(self.site(signed_out=404), '--off')[0], 0)
        self.assertEqual(self.smoke(self.site(signed_out=404))[0], 1)

    def test_signed_in_reads(self):
        code, output = self.smoke(self.site(), '--cookie-env', 'SMOKE_COOKIE')
        self.assertEqual(code, 0, output)
        self.assertIn('2 sets', output)
        for broken in ({'signed_in': 502}, {'location': 500}, {'signed_in': 302}):
            self.assertEqual(self.smoke(self.site(**broken), '--cookie-env', 'SMOKE_COOKIE')[0], 1, broken)

    def test_a_200_without_the_expected_json_is_a_failed_check(self):
        for body in (b'<!doctype html><title>PrizeCheck</title>', b'', b'\xff\xfe\x00', b'null'):
            for field, path in (('sets_body', 'catalog/sets'), ('location_body', 'location-tree')):
                with self.subTest(body=body, path=path):
                    code, output = self.smoke(self.site(**{field: body}), '--cookie-env', 'SMOKE_COOKIE')
                    self.assertEqual(code, 1, output)
                    self.assertRegex(output, rf'FAIL signed in: GET \S+{path} returned 200, but the body is not the expected JSON')
                    self.assertNotIn('Traceback', output)
                    self.assertEqual(len(output.splitlines()), 3)  # the other checks still ran

    def test_a_missing_cookie_and_a_plain_http_site_are_refused(self):
        self.assertEqual(self.smoke(self.site(), '--cookie-env', 'SMOKE_COOKIE', cookie='')[0], 2)
        self.assertEqual(self.smoke('http://dev.example.com', '--cookie-env', 'SMOKE_COOKIE')[0], 2)


class RealPostgresTest(RiftboundHost):
    """The database commands on a disposable server that has neither game's database: TEST_ADMIN_DATABASE_URL, with the client tools."""
    OTHER_ROLE = 'riftbound_host_test_other'

    def setUp(self):
        required = bool(os.environ.get('PRIZECHECK_REQUIRE_TEST_DATABASE'))

        def unavailable(reason):
            if required:
                self.fail(f'a test database is required here: {reason}')
            self.skipTest(reason)
        self.url = os.environ.get('TEST_ADMIN_DATABASE_URL') or os.environ.get('RECOVERY_TEST_DATABASE_URL')
        if not self.url:
            unavailable('needs TEST_ADMIN_DATABASE_URL (python3 scripts/local_test_db.py run --local -- ...)')
        for tool in ('psql', 'pg_dump', 'pg_restore', 'createdb', 'dropdb'):
            if not shutil.which(tool):
                unavailable(f'needs {tool} on PATH')
        import psycopg
        self.psycopg = psycopg
        self.admin = psycopg.connect(self.url, autocommit=True, connect_timeout=5)
        self.addCleanup(self.admin.close)
        found = self.admin.execute("SELECT count(*) FROM pg_database WHERE datname ~ '^prizecheck(_riftbound|_c[0-9]|$)'").fetchone()[0]
        self.assertEqual(found, 0, 'this server has a PrizeCheck database; use a disposable one')
        self.addCleanup(self.clean)

    def clean(self):
        for (name,) in self.admin.execute("SELECT datname FROM pg_database WHERE datname ~ '^prizecheck(_riftbound|_c[0-9]|$)'").fetchall():
            self.admin.execute(f'DROP DATABASE "{name}" WITH (FORCE)')
        for role in ('prizecheck_riftbound', self.OTHER_ROLE):
            self.admin.execute(f'DROP ROLE IF EXISTS {role}')

    def connect(self, database, user=None, password=None):
        info = self.psycopg.conninfo.conninfo_to_dict(self.url)
        info.update(dbname=database, **({'user': user, 'password': password} if user else {}))
        return self.psycopg.connect(**info, autocommit=True, connect_timeout=5)

    def ok(self, *command, **extra):
        code, output = self.run_script(*command, FAKE_PG_URL=self.url, **extra)
        self.assertEqual(code, 0, output)
        return output

    def refused(self, *command):
        code, output = self.run_script(*command, FAKE_PG_URL=self.url)
        self.assertNotEqual(code, 0, output)
        return output

    def test_two_databases_provision_migrate_dump_restore_and_stay_apart(self):
        self.home()
        clone = f'prizecheck_{host.CLONE}'
        self.admin.execute('CREATE DATABASE prizecheck')
        self.admin.execute(f'CREATE DATABASE {clone}')
        self.admin.execute(f"CREATE ROLE {self.OTHER_ROLE} LOGIN PASSWORD 'other'")
        environment = {**os.environ, 'DATABASE_URL': self.psycopg.conninfo.make_conninfo(self.url, dbname='prizecheck')}
        subprocess.run([sys.executable, str(ROOT / 'scripts/migrate.py')], env=environment, check=True, capture_output=True, timeout=300)

        # Without --apply nothing exists afterwards; with it, twice, one role and one database do.
        self.ok('riftbound-provision')
        self.assertEqual(self.admin.execute("SELECT count(*) FROM pg_roles WHERE rolname = 'prizecheck_riftbound'").fetchone()[0], 0)
        for _ in range(2):
            self.ok('riftbound-provision', '--apply')

        # Neither game's role enters the other's databases.
        for database in ('prizecheck', clone):
            with self.assertRaisesRegex(self.psycopg.OperationalError, 'permission denied for database'):
                self.connect(database, 'prizecheck_riftbound', PASSWORD)
        with self.assertRaisesRegex(self.psycopg.OperationalError, 'permission denied for database'):
            self.connect('prizecheck_riftbound', self.OTHER_ROLE, 'other')

        # Riftbound's own migrations and API check run as its role; a value written now is what the dump must bring back.
        self.ok('riftbound-apply')
        with self.connect('prizecheck_riftbound') as live:
            live.execute("INSERT INTO inventory_owner (user_id) VALUES ('before-the-dump')")
        self.ok('backup')
        dump = next((self.root / 'backups/riftbound').glob('*-riftbound-manual.dump'))
        with self.connect('prizecheck_riftbound') as live:
            live.execute("DELETE FROM inventory_owner; INSERT INTO inventory_owner (user_id) VALUES ('after-the-dump')")

        # The drill proves the dump and leaves the live data as it is.
        output = self.ok('riftbound-restore', '--drill', str(dump))
        self.assertRegex(output, r'ledger head riftbound/\d+\S*\.sql, \d+ tables, \d+ rows')
        with self.connect('prizecheck_riftbound') as live:
            self.assertEqual(live.execute('SELECT user_id FROM inventory_owner').fetchall(), [('after-the-dump',)])

        # Each game's restore refuses the other game's real dump.
        pokemon = next((self.root / 'backups').glob('*-manual.dump'))
        self.assertIn('is a dump of Riftbound', self.refused('db-restore', shutil.copy(dump, self.root / 'backups/a.dump')))
        self.assertIn('is not a dump of Riftbound', self.refused('riftbound-restore', shutil.copy(pokemon, self.root / 'backups/riftbound/a.dump')))

        # A dump that breaks off early leaves the live data as it is and no half-restored copy behind.
        broken = self.root / 'backups/riftbound/broken.dump'
        broken.write_bytes(dump.read_bytes()[:-2000])
        self.assertIn('pg_restore failed; the live database is unchanged', self.refused('riftbound-restore', str(broken)))
        self.assertEqual(self.admin.execute("SELECT count(*) FROM pg_database WHERE datname = 'prizecheck_riftbound_restore'").fetchone()[0], 0)
        with self.connect('prizecheck_riftbound') as live:
            self.assertEqual(live.execute('SELECT user_id FROM inventory_owner').fetchall(), [('after-the-dump',)])

        # The real restore brings the dumped data back, readable by Riftbound's role, and keeps the database it replaced.
        output = self.ok('riftbound-restore', str(dump))
        with self.connect('prizecheck_riftbound', 'prizecheck_riftbound', PASSWORD) as live:
            self.assertEqual(live.execute('SELECT user_id FROM inventory_owner').fetchall(), [('before-the-dump',)])
        kept = [name for (name,) in self.admin.execute("SELECT datname FROM pg_database WHERE datname ~ '^prizecheck_riftbound_[0-9]'").fetchall()]
        self.assertEqual(len(kept), 1)
        with self.connect(kept[0]) as old:
            self.assertEqual(old.execute('SELECT user_id FROM inventory_owner').fetchall(), [('after-the-dump',)])

        # There was no public file, and the dump has no Published Deck that could come back.
        self.assertIn('current.json was missing, but the backup has no published Deck, so no link is back', output)
        self.assertFalse(self.public('restore-pending').exists())

        # A Pokémon dump that breaks off early is refused before the app stops, and the live data stays.
        with self.connect('prizecheck') as live:
            ledger = live.execute('SELECT name FROM schema_migration ORDER BY 1').fetchall()
        self.assertTrue(ledger)
        running = self.containers()
        broken = self.root / 'backups/broken.dump'
        broken.write_bytes(pokemon.read_bytes()[:-2000])
        self.assertIn('pg_restore could not read all of', self.refused('db-restore', str(broken)))
        self.assertEqual(self.containers(), running)
        with self.connect('prizecheck') as live:
            self.assertEqual(live.execute('SELECT name FROM schema_migration ORDER BY 1').fetchall(), ledger)
            live.execute('DELETE FROM schema_migration')

        # A Pokémon restore makes a new database, which holds the dumped data and stays closed to Riftbound's role.
        self.ok('db-restore', str(pokemon))
        with self.assertRaisesRegex(self.psycopg.OperationalError, 'permission denied for database'):
            self.connect('prizecheck', 'prizecheck_riftbound', PASSWORD)
        with self.connect('prizecheck') as restored:
            self.assertEqual(restored.execute('SELECT name FROM schema_migration ORDER BY 1').fetchall(), ledger)

        # A clone made while Riftbound is off lets every role in. The runbook's steps close it before Riftbound starts again.
        self.set_switch('off')
        self.ok('riftbound-apply')
        self.admin.execute(f'DROP DATABASE {clone}')
        self.admin.execute(f'CREATE DATABASE {clone}')
        self.connect(clone, 'prizecheck_riftbound', PASSWORD).close()
        self.set_switch('on')
        self.assertIn('its role can reach a Pokémon database', self.refused('riftbound-apply'))
        systemd = self.systemd()
        for command in self.runbook('Turn it on again'):
            self.ok(*command, **systemd)
        self.assertEqual(self.read('riftbound-current'), OLD)
        with self.assertRaisesRegex(self.psycopg.OperationalError, 'permission denied for database'):
            self.connect(clone, 'prizecheck_riftbound', PASSWORD)

    def test_a_restore_does_not_bring_back_what_a_collector_took_down(self):
        self.home(folder=False)
        self.admin.execute('CREATE DATABASE prizecheck')
        subprocess.run([sys.executable, str(ROOT / 'scripts/migrate.py')], check=True, capture_output=True, timeout=300,
                       env={**os.environ, 'DATABASE_URL': self.psycopg.conninfo.make_conninfo(self.url, dbname='prizecheck')})
        self.ok('riftbound-provision', '--apply')
        systemd = self.systemd()
        self.ok('setup', **systemd)
        # The install steps: nothing makes current.json before `rebuild` does.
        self.assertIn('current.json is missing', self.ok('riftbound-apply'))
        self.assertFalse(self.public('current.json').exists())
        self.assertIn('refused', self.refused('riftbound-tool', '/app/scripts/riftbound_publishing.py', 'on'))
        self.ok('riftbound-tool', STORE, 'rebuild')
        self.ok('riftbound-tool', '/app/scripts/riftbound_publishing.py', 'on')

        def record(title, visibility='listed'):
            return {'visibility': visibility, 'snapshot': {'game': 'riftbound', 'title': title, 'version': 1}}

        def save(live, token, projection):
            live.execute('''INSERT INTO publication_command (owner_id, request_key, request_digest, token, projection, result)
                VALUES ('collector', gen_random_uuid(), 'x', %s, %s, '{}')''', (token, json.dumps(projection) if projection else None))

        def publish(live, token):
            live.execute("INSERT INTO deck_publication (token, owner_id, title, visibility) VALUES (%s, 'collector', %s, 'listed')", (token, token))
            save(live, token, record(token))

        def published():
            return {token: (value['snapshot']['title'], value['visibility'])
                    for token, value in json.loads(self.public('current.json').read_text())['decks'].items()}
        with self.connect('prizecheck_riftbound') as live:
            live.execute("INSERT INTO inventory_owner (user_id) VALUES ('collector')")
            for token in ('revoked', 'hidden', 'kept'):
                publish(live, token)
        self.ok('riftbound-tool', STORE, 'rebuild')
        self.assertEqual(published(), {token: (token, 'listed') for token in ('revoked', 'hidden', 'kept')})
        self.ok('backup')
        dump = next((self.root / 'backups/riftbound').glob('*-riftbound-manual.dump'))
        # Saved in the live database only: the public file has neither take-down when the restore begins.
        with self.connect('prizecheck_riftbound') as live:
            live.execute("UPDATE deck_publication SET revoked = true WHERE token = 'revoked'")
            save(live, 'revoked', None)
            live.execute("UPDATE deck_publication SET visibility = 'unlisted' WHERE token = 'hidden'")
            save(live, 'hidden', record('hidden', 'unlisted'))
            publish(live, 'after the backup')

        output = self.ok('riftbound-restore', str(dump))
        self.assertIn('1 revoked, 1 updated, 1 removed, 1 kept; publishing is off', output)
        self.assertFalse(self.public('restore-pending').exists())
        after = {'hidden': ('hidden', 'unlisted'), 'kept': ('kept', 'listed')}
        self.assertEqual(published(), after)
        self.ok('riftbound-tool', STORE, 'rebuild')
        self.assertEqual(published(), after)
        self.assertRegex(self.ok('riftbound-tool', '/app/scripts/riftbound_publishing.py'), r'(?m)^off$')

        # PostgreSQL itself says whether a swap that reported an error went through.
        self.change(swap='lost')
        self.assertIn('it went through', self.ok('riftbound-restore', str(dump)))
        self.change(swap=None, fail=['RENAME'])
        self.assertIn('Could not swap the databases; the live database is unchanged', self.refused('riftbound-restore', str(dump)))
        self.assertEqual(published(), after)


if __name__ == '__main__':
    unittest.main()
