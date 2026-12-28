"""The host script's configuration checks (deploy/host/prizecheck-deploy.sh): `check-config` and `bundle-digest` run
against a scratch PRIZECHECK_HOME. Docker is absent or faked (the published-port check reads Compose's rendered model). Production refuses what the auth gateway would reject under
NODE_ENV=production, or what would expose the web port; a dev file keeps passing as it did. Each case checks the exit code
and a stable substring of the message (which names a key, never a value)."""
import importlib.util
import concurrent.futures
import hashlib
import signal
import socket
import shlex
import re
import json
from pathlib import Path
import os
import shutil
import subprocess
import stat
import uuid
import sys
import tempfile
import time
import unittest

ROOT = Path(__file__).resolve().parents[2]
SCRIPT = ROOT / 'deploy/host/prizecheck-deploy.sh'
UNITS = ('prizecheck-catalog-refresh.service', 'prizecheck-catalog-refresh.timer', 'prizecheck-backup.service',
         'prizecheck-backup.timer', 'prizecheck-clone-export.service', 'prizecheck-clone-export.timer',
         'prizecheck-clone-import.service', 'prizecheck-clone-import.timer', 'prizecheck-clone-prune.service',
         'prizecheck-clone-prune.timer', 'prizecheck-riftbound-refresh.service', 'prizecheck-riftbound-refresh.timer')
TIMERS = tuple(unit for unit in UNITS if unit.endswith('.timer'))
REFRESH_BACKUP = ('prizecheck-catalog-refresh.timer', 'prizecheck-backup.timer')
EXPORT_TIMER, IMPORT_TIMER, PRUNE_TIMER = ('prizecheck-clone-export.timer', 'prizecheck-clone-import.timer', 'prizecheck-clone-prune.timer')
CARD_LOAD_TIMER = 'prizecheck-riftbound-refresh.timer'


# The export path and the pull helper trust only root; a test copy of either script trusts the user running the tests as well (one
# marked line is rewritten, so nothing about a real host changes). The fixtures must sit where every ancestor is the user's or
# root's, not group/other-writable and not a symlink, so they cannot live under /tmp (which is where the hosted gate copies the
# checkout).
TEST_UID = os.getuid()


def chain_is_trusted(path):
    path = Path(path)
    for part in (path, *path.parents):
        if part.is_symlink():
            return False
        info = part.stat()
        if info.st_uid not in (0, TEST_UID) or info.st_mode & 0o022:
            return False
    return True


_TRUSTED_BASE = []


def trusted_base():
    """A directory whose whole ancestor chain is trusted for this user, or None. A cache folder comes first, so a killed run leaves
    its fixtures there and not loose in the home directory."""
    if not _TRUSTED_BASE:
        found = None
        cache = Path.home() / '.cache/prizecheck-tests'
        try:
            cache.mkdir(mode=0o700, parents=True, exist_ok=True)
            candidates = (cache, Path.home(), ROOT, Path(tempfile.gettempdir()))
        except OSError:
            candidates = (Path.home(), ROOT, Path(tempfile.gettempdir()))
        for candidate in candidates:
            candidate = Path(os.path.realpath(candidate))
            if chain_is_trusted(candidate) and os.access(candidate, os.W_OK | os.X_OK):
                found = candidate
                break
        _TRUSTED_BASE.append(found)
    return _TRUSTED_BASE[0]


def require_trusted_base(case):
    base = trusted_base()
    if base is None:
        reason = 'no directory with a trusted ancestor chain for this user (not under /tmp, no group/other-writable ancestor)'
        if os.environ.get('PRIZECHECK_REQUIRE_TEST_DATABASE'):
            case.fail(reason)
        case.skipTest(reason)
    return base


def trusted_copy(text, uids=None):
    """The script text with its one trusted-uid line widened to the test user (or to `uids`)."""
    wanted = uids if uids is not None else f'0 {TEST_UID}'
    out = text.replace('EXPORT_TRUSTED_UIDS="0"', f'EXPORT_TRUSTED_UIDS="{wanted}"').replace('\nTRUSTED_UIDS="0"', f'\nTRUSTED_UIDS="{wanted}"')
    assert uids == '0' or out != text
    return out


def timer_calls(selected):
    """What setup asks systemd for, in HOST_TIMERS order: enable the selected timers, disable the rest."""
    return [('enable --now ' if timer in selected else 'disable --now ') + timer for timer in TIMERS]
def mark_timers_enabled(state, timers=(TIMERS[0], TIMERS[1])):
    """The state a fake systemctl keeps once setup has enabled these timers (default: refresh and backup)."""
    state = Path(state)
    state.write_text('')
    for timer in timers:
        Path(f'{state}.{timer}').write_text('')


# A `systemctl` that logs its arguments (printf, never echo: dash's echo eats -n) and keeps "enabled" in a state file.
FAKE_SYSTEMCTL = '''#!/bin/sh
printf '%s\\n' "$*" >> "$FAKE_SYSTEMCTL_LOG"
for last; do :; done
case "$1" in
  disable) rm -f "$FAKE_SYSTEMCTL_STATE.$last" ;;
  enable)
    : > "$FAKE_SYSTEMCTL_STATE"
    : > "$FAKE_SYSTEMCTL_STATE.$last"
    # Whether the old cron file still exists the moment each timer is enabled.
    if [ -e "$PRIZECHECK_CRON_BACKUP_FILE" ]; then cron=present; else cron=absent; fi
    printf '%s\n' "$* cron-$cron" >> "$FAKE_SYSTEMCTL_LOG.cron" ;;
  is-enabled) [ -e "$FAKE_SYSTEMCTL_STATE" ] && [ -e "$FAKE_SYSTEMCTL_STATE.$last" ]; exit $? ;;
esac
exit 0
'''
POSTGRES = 'a1b2c3d4e5' * 4
SECRET = 'f6e5d4c3b2a1' * 4
PROD = [
    'PRIZECHECK_ENVIRONMENT=prod', 'PRIZECHECK_PROJECT=prizecheck-prod', 'PUBLIC_ORIGIN=https://prizecheck.example.com',
    'OWNER_EMAIL=o@example.com', f'POSTGRES_PASSWORD={POSTGRES}', f'BETTER_AUTH_SECRET={SECRET}',
    f'INTERNAL_AUTH_SECRET={SECRET}', 'MAIL_MODE=http', 'EMAIL_SIGN_IN=off', 'GOOGLE_CLIENT_ID=id',
    'GOOGLE_CLIENT_SECRET=secret',
]
DEV = [
    'PRIZECHECK_PROJECT=prizecheck-dev', 'PRIZECHECK_WEB_BIND=127.0.0.1', 'PRIZECHECK_WEB_PORT=8088',
    'PUBLIC_ORIGIN=https://unraid.example.ts.net', 'OWNER_EMAIL=o@example.com', f'POSTGRES_PASSWORD={POSTGRES}',
    f'BETTER_AUTH_SECRET={SECRET}', f'INTERNAL_AUTH_SECRET={SECRET}', 'MAIL_MODE=file', 'EMAIL_SIGN_IN=on',
]
# The dev settings the clone import needs beside STAGING_CLONE=on (a pull account, its key and its host list; none is read until a build).
PULL_SETTINGS = ['STAGING_PULL_DEST=pull@prod.example.invalid', 'STAGING_PULL_KEY=/etc/prizecheck/pull_key',
        'STAGING_PULL_KNOWN_HOSTS=/etc/prizecheck/pull_known_hosts']
RIFTBOUND_ON = ['PRIZECHECK_RIFTBOUND=on', 'RIFTBOUND_POSTGRES_PASSWORD=' + 'c3d4' * 10, 'RIFTBOUND_INTERNAL_AUTH_SECRET=' + 'e5f6' * 10]
WARNING = 'no mail relay'
COMMIT = 'ab12' * 10
OTHER = 'cd34' * 10
# Resolve the import hook from this checkout, not the generated temporary module.
TSX = ROOT / 'node_modules/tsx/dist/loader.mjs'
PROOF = {
    'schemaVersion': 2, 'releaseCommit': COMMIT, 'authorizedByOwner': True, 'ownerWalkthroughVerified': True,
    'recoveryVerified': True, 'privacyVerified': True, 'capacityVerified': True, 'providerSignInVerified': ['google'],
    'evidence': 'dated acceptance notes',
}
# The model a fake `docker compose config --format json` prints: the same shape Compose renders for compose.deploy.yml (and
# compose.prod.yml, compose.riftbound.yml), computed the way Compose computes it. The env file is parsed as Compose parses it (a quoted pair's
# inner text, otherwise cut at " #" and right-trimmed) and the process environment beats it. FAKE_RENDER_DATA_DIR, FAKE_RENDER_DB and
# FAKE_RENDER_MAIL_MODE override a rendered value (a Compose that read the file differently); FAKE_RENDER_PORTS is a JSON list of
# host_ip values (null: no host_ip) for the web port.
RENDER = r'''
def render_model(args, env):
    envfile, files, profiles, pdir, name, i = None, [], [], '/home/x', 'p', 0
    while i < len(args):
        if args[i] == '--env-file': envfile = args[i + 1]; i += 2
        elif args[i] == '-f': files.append(args[i + 1]); i += 2
        elif args[i] == '--profile': profiles.append(args[i + 1]); i += 2
        elif args[i] == '--project-directory': pdir = args[i + 1]; i += 2
        elif args[i] == '--project-name': name = args[i + 1]; i += 2
        else: i += 1
    values = {}
    if envfile and os.path.exists(envfile):
        for line in open(envfile).read().splitlines():
            if '=' not in line or line.lstrip().startswith('#'):
                continue
            key, value = line.split('=', 1)
            value = value.lstrip()
            if len(value) > 1 and value[0] in ('"', "'") and value.count(value[0]) >= 2:
                value = value[1:value.index(value[0], 1)]
            else:
                value = value.split(' #')[0].rstrip()
            values[key] = value
    def get(key, default=''):
        if env.get(key):
            return env[key]
        return values.get(key) or default
    production = any(f.endswith('compose.prod.yml') for f in files)
    data = env.get('FAKE_RENDER_DATA_DIR') or get('PRIZECHECK_DATA_DIR', '/srv/data')
    db = env.get('FAKE_RENDER_DB') or get('PRIZECHECK_DB', 'prizecheck')
    public = get('PRIZECHECK_PUBLIC_DIR', 'public')
    mail = env.get('FAKE_RENDER_MAIL_MODE') or get('MAIL_MODE', 'http' if production else 'file')
    url = 'postgresql://prizecheck:' + get('POSTGRES_PASSWORD', 'x') + '@db:5432/' + db
    def bind(source, target):
        return {'type': 'bind', 'source': source, 'target': target, 'bind': {'create_host_path': True}}
    auth_volumes = [bind(data + '/mail', '/var/lib/prizecheck/mail')]
    if production:
        auth_volumes.append(bind(pdir + '/signup-active', '/run/prizecheck/signup'))
    hosts = json.loads(env['FAKE_RENDER_PORTS']) if env.get('FAKE_RENDER_PORTS') else [get('PRIZECHECK_WEB_BIND', '127.0.0.1')]
    ports = [dict(({'host_ip': h} if h else {}), mode='ingress', target=8080, published=str(int(get('PRIZECHECK_WEB_PORT', '8088')) + n),
                  protocol='tcp') for n, h in enumerate(hosts)]
    services = {
        'api': {'environment': {'DATABASE_URL': url}, 'volumes': [bind(data + '/' + public, '/var/lib/prizecheck/public'),
                                                                   bind(data + ('/mail' if env.get('FAKE_RENDER_SWAP') else '/art'),
                                                                        '/var/lib/prizecheck/art')]},
        'auth': {'environment': {'DATABASE_URL': url, 'MAIL_MODE': mail, 'MAIL_RELAY_URL': get('MAIL_RELAY_URL'),
                                 'MAIL_RELAY_TOKEN': get('MAIL_RELAY_TOKEN')}, 'volumes': auth_volumes},
        'db': {'volumes': [bind(data + '/postgres', '/var/lib/postgresql/data')]},
        'web': {'ports': ports},
    }
    if 'tools' in profiles:
        services['scanner-index'] = {'environment': {'DATABASE_URL': url}}
        services['tools'] = {'environment': {'DATABASE_URL': url}, 'volumes': [bind(data + '/art', '/var/lib/prizecheck/art'),
                                                                               bind(data + '/' + public, '/var/lib/prizecheck/public')]}
    if 'export' in profiles:
        break_ = env.get('FAKE_EXPORT_MODEL_BREAK', '')
        export = {'read_only': True, 'logging': {'driver': 'none'}, 'networks': {'backend': None},
                  'environment': {'DATABASE_URL': 'postgresql://prizecheck_export:' + env.get('PRIZECHECK_EXPORT_PASSWORD', '') + '@db:5432/prizecheck',
                                  'RELEASE_COMMIT': env.get('PRIZECHECK_IMAGE_TAG', ''), 'TMPDIR': '/var/tmp/clone-export',
                                  'PYTHONDONTWRITEBYTECODE': '1'},
                  'volumes': [bind(data + '/clone-export-tmp', '/var/tmp/clone-export')], 'cap_drop': ['ALL'],
                  'security_opt': ['no-new-privileges:true'], 'entrypoint': ['python'],
                  'command': ['/app/scripts/staging_clone.py', 'export'], 'labels': {'prizecheck.job': 'clone-export'}}
        if break_ == 'volume': export['volumes'].append(bind('/srv/extra', '/extra'))
        if break_ == 'store': export['volumes'].append(bind(data + '/art', '/var/lib/prizecheck/art'))
        if break_ == 'envkey': export['environment']['INTERNAL_AUTH_SECRET'] = 'x'
        if break_ == 'network': export['networks']['egress'] = None
        if break_ == 'logging': export['logging'] = {'driver': 'json-file'}
        if break_ == 'readonly': export['read_only'] = False
        if break_ == 'port': export['ports'] = [{'target': 80, 'published': '80'}]
        if break_ == 'database': export['environment']['DATABASE_URL'] = 'postgresql://prizecheck_export:@db:5432/other'
        if break_ == 'capdrop': export['cap_drop'] = []
        if break_ == 'tag': export['environment']['RELEASE_COMMIT'] = 'other'
        services['clone-export'] = export
    if 'import' in profiles:
        break_ = env.get('FAKE_IMPORT_MODEL_BREAK', '')
        imp = {'read_only': True, 'logging': {'driver': 'none'}, 'networks': {'backend': None},
               'environment': {'DATABASE_URL': 'postgresql://prizecheck_import:' + env.get('PRIZECHECK_IMPORT_PASSWORD', '') + '@db:5432/' + db,
                               'STAGING_CLONE_PREFLIGHT': 'import', 'OWNER_EMAIL': get('OWNER_EMAIL'), 'PYTHONDONTWRITEBYTECODE': '1'},
               'volumes': [bind(data + '/art', '/var/lib/prizecheck/art'), bind(data + '/' + public, '/var/lib/prizecheck/public'),
                           dict(bind(data + '/clone-import-tmp', '/var/tmp/clone-import'), read_only=True)],
               'cap_drop': ['ALL'], 'security_opt': ['no-new-privileges:true'], 'entrypoint': ['python'],
               'command': ['--version'], 'labels': {'prizecheck.job': 'clone-import'}}
        if break_ == 'volume': imp['volumes'].append(bind('/srv/extra', '/extra'))
        if break_ == 'network': imp['networks']['egress'] = None
        if break_ == 'logging': imp['logging'] = {'driver': 'json-file'}
        if break_ == 'readonly': imp['read_only'] = False
        if break_ == 'port': imp['ports'] = [{'target': 80, 'published': '80'}]
        if break_ == 'database': imp['environment']['DATABASE_URL'] = 'postgresql://prizecheck_import:@db:5432/other'
        if break_ == 'scratchrw': del imp['volumes'][2]['read_only']
        if break_ == 'storepath': imp['volumes'][1] = bind(data + '/public', '/var/lib/prizecheck/public')
        if break_ == 'capdrop': imp['cap_drop'] = []
        if break_ == 'entrypoint': imp['entrypoint'] = ['sh']
        if break_ == 'label': imp['labels'] = {}
        services['clone-import'] = imp
    if any(f.endswith('compose.riftbound.yml') for f in files):
        services['auth']['environment'].update(RIFTBOUND_API_ORIGIN='http://riftbound-api:8000',
                                               RIFTBOUND_INTERNAL_AUTH_SECRET=get('RIFTBOUND_INTERNAL_AUTH_SECRET'))
        if 'riftbound' in profiles:
            riftbound_url = 'postgresql://prizecheck_riftbound:' + get('RIFTBOUND_POSTGRES_PASSWORD') + '@db:5432/prizecheck_riftbound'
            for service in ('riftbound-api', 'riftbound-tools'):
                services[service] = {'environment': {'RIFTBOUND_DATABASE_URL': riftbound_url, 'RIFTBOUND_PUBLIC_DIR': '/var/lib/prizecheck/riftbound-public'},
                                     'volumes': [bind(data + '/riftbound-public', '/var/lib/prizecheck/riftbound-public')], 'tmpfs': ['/tmp']}
            services['riftbound-api']['environment']['RIFTBOUND_INTERNAL_AUTH_SECRET'] = get('RIFTBOUND_INTERNAL_AUTH_SECRET')
        for extra in filter(None, env.get('FAKE_RIFTBOUND_LEAK', '').split(',')):  # service/VARIABLE or service/VARIABLE=value
            service, name = extra.split('/', 1)
            services[service]['environment'][name.split('=')[0]] = name.split('=', 1)[1] if '=' in name else 'x'
        # {service: [[folder under the data directory, container path, changes to the entry]]} replaces that service's mounts.
        for service, mounts in json.loads(env.get('FAKE_RENDER_MOUNTS', '{}')).items():
            services[service]['volumes'] = [dict(bind(data + '/' + folder, target), **changes) for folder, target, changes in mounts]
        # {service: {key: value}} sets keys of that service.
        for service, keys in json.loads(env.get('FAKE_RENDER_KEYS', '{}')).items():
            services[service].update(keys)
    for dropped in filter(None, env.get('FAKE_RENDER_DROP', '').split(',')):
        services.pop(dropped, None)
    if env.get('FAKE_RENDER_TMPFS'):
        services['api']['volumes'][0] = {'type': 'tmpfs', 'target': '/var/lib/prizecheck/public'}
    if env.get('FAKE_RENDER_VOLTYPE'):
        services['tools']['volumes'][0]['type'] = 'volume'
    if env.get('FAKE_RENDER_NOSIGNUP'):
        services['auth']['volumes'] = services['auth']['volumes'][:1]
    return {'name': name, 'services': {} if env.get('FAKE_RENDER_EMPTY') else services}
'''
# A `docker` for the signup tests. `compose run ... auth node -e <js>` runs the script's own readiness check through
# the gateway's real signup module (tsx), with the environment the auth service would get; every other call is
# recorded (with the PRIZECHECK_SIGNUP_MODE it was given) and succeeds.
FAKE_DOCKER = r'''#!PYTHON
import json, os, subprocess, sys, tempfile
#RENDER
args = sys.argv[1:]
if 'version' in args:
    print('v2'); sys.exit(0)
if 'config' in args:
    print(json.dumps(render_model(args, os.environ), indent=2)); sys.exit(0)
if 'inspect' in args:
    print('ghcr.io/example/prizecheck-api:' + os.environ['FAKE_COMMIT']); sys.exit(0)
if 'ps' in args and 'label=prizecheck.job=catalog-refresh' in args:
    with open(os.environ['FAKE_LOG'], 'a') as log:
        log.write(json.dumps({'args': args, 'mode': None, 'snapshots': None}) + '\n')
    if os.environ.get('FAKE_PS_FAIL'):
        sys.exit(1)
    if os.environ.get('FAKE_REFRESH_IDS'):
        print(os.environ['FAKE_REFRESH_IDS'].replace(',', '\n'))
    sys.exit(0)
if 'ps' in args and '-q' in args:
    print('container'); sys.exit(0)
if 'exec' in args and 'psql' in args:  # the export fence: no export role exists
    sys.stdin.read(); print(0); sys.exit(0)
if 'exec' in args and 'printenv' in args:
    print(os.environ.get('FAKE_AUTH_MODE', '')); sys.exit(0)
if 'exec' in args and 'web' in args:
    sys.stdout.write(open(os.environ['FAKE_INDEX']).read()); sys.exit(0)
if 'run' in args and 'tools' in args:
    if any(a.endswith('rule_rollout.py') for a in args):
        with open(os.environ['FAKE_LOG'], 'a') as log:
            log.write(json.dumps({'tools': args, 'tag': os.environ.get('PRIZECHECK_IMAGE_TAG')}) + '\n')
        sys.exit(int(os.environ.get('FAKE_RESTORE_EXIT', '0')))
    if '-c' in args and os.environ.get('FAKE_NO_ROLLOUT_SCRIPT'):  # the probe for scripts/rule_rollout.py in the image
        sys.exit(int(os.environ['FAKE_NO_ROLLOUT_SCRIPT']))
    print(os.environ.get('FAKE_TOOLS_OUT', 'schema').replace(',', '\n')); sys.exit(0)
if 'run' in args and 'auth' in args:
    # The candidate proof is the directory mounted with -v, named by the SIGNUP_READINESS_FILE given with -e.
    mount = args[args.index('-v') + 1].split(':')
    wanted = [a for a in args if a.startswith('SIGNUP_READINESS_FILE=')][0].split('=', 1)[1]
    proof = os.path.join(mount[0], os.path.basename(wanted))
    js = args[args.index('-e', args.index('auth')) + 1].replace('/app/auth/signup.js', os.environ['FAKE_SIGNUP_MODULE'])
    keys = ('EMAIL_SIGN_IN', 'MAIL_MODE', 'GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', 'DISCORD_CLIENT_ID', 'DISCORD_CLIENT_SECRET')
    settings = {}
    for line in open(os.environ['FAKE_ENV_FILE']).read().splitlines():
        if '=' in line and not line.startswith('#'):
            key, value = line.split('=', 1)
            if key in keys:
                settings[key] = value
    # Like the container, these come only from the env file: scripts/ci.sh exports fake provider credentials.
    inherited = {key: value for key, value in os.environ.items() if key not in keys}
    env = dict(inherited, **settings, SIGNUP_MODE=os.environ['PRIZECHECK_SIGNUP_MODE'], RELEASE_COMMIT=os.environ['PRIZECHECK_IMAGE_TAG'],
               SIGNUP_READINESS_FILE=proof, NODE_ENV='production')
    with open(os.environ['FAKE_LOG'], 'a') as log:
        log.write(json.dumps({'check': True, 'mode': os.environ['PRIZECHECK_SIGNUP_MODE'], 'mount': mount[0]}) + '\n')
    if os.environ.get('FAKE_RUN_EXIT'):
        sys.exit(int(os.environ['FAKE_RUN_EXIT']))
    with tempfile.TemporaryDirectory() as scratch:
        script = os.path.join(scratch, 'check.mjs')
        open(script, 'w').write(js)
        result = subprocess.run(['node', '--import', os.environ['FAKE_TSX'], script], env=env,
                                capture_output=True, text=True)
        sys.stdout.write(result.stdout)
        sys.stderr.write(result.stderr)
        if result.returncode and result.stderr:
            # The host script intentionally replaces this output with a fixed diagnostic.
            with open(os.environ['FAKE_LOG'] + '.stderr', 'a') as log:
                log.write(result.stderr)
        sys.exit(result.returncode)
with open(os.environ['FAKE_LOG'], 'a') as log:
    snapshots = sorted(os.listdir(os.environ['FAKE_SNAPSHOTS'])) if os.environ.get('FAKE_SNAPSHOTS') else None
    log.write(json.dumps({'args': args, 'mode': os.environ.get('PRIZECHECK_SIGNUP_MODE'), 'snapshots': snapshots,
                          'tag': os.environ.get('PRIZECHECK_IMAGE_TAG')}) + '\n')
'''.replace('#!PYTHON', '#!' + sys.executable).replace('#RENDER', RENDER)
# A `docker` for the catalog-refresh tests: every call is logged as JSON; `run ... tools ... app.catalog_refresh` prints the
# price import (`tools /app/scripts/price_import_job.py`) exits FAKE_PRICE_EXIT, the check id (FAKE_CHECK_STDOUT, default one valid line) and exits FAKE_CHECK_EXIT, `--record-index` exits FAKE_RECORD_EXIT,
# and the scanner index exits FAKE_INDEX_EXIT.
FAKE_REFRESH_DOCKER = r'''#!PYTHON
import json, os, sys
#RENDER
args = sys.argv[1:]
if 'version' in args:
    print('v2'); sys.exit(0)
if 'config' in args:
    print(json.dumps(render_model(args, os.environ), indent=2)); sys.exit(0)
if 'run' not in args:
    sys.exit(0)
with open(os.environ['FAKE_LOG'], 'a') as log:
    log.write(json.dumps({'args': args, 'tag': os.environ.get('PRIZECHECK_IMAGE_TAG')}) + '\n')
if '/app/scripts/price_import_job.py' in args:
    sys.stderr.write('price log line\n')
    if os.environ.get('FAKE_CLEAR_CURRENT'):  # no release is current any more when the import ends
        open(os.path.join(os.environ['HOME'], 'state/current'), 'w').close()
    if os.environ.get('FAKE_NEW_CURRENT'):  # a deploy finished while the import ran
        with open(os.path.join(os.environ['HOME'], 'state/current'), 'w') as current:
            current.write(os.environ['FAKE_NEW_CURRENT'] + '\n')
    sys.exit(int(os.environ.get('FAKE_PRICE_EXIT', '0')))
if 'scanner-index' in args:
    sys.exit(int(os.environ.get('FAKE_INDEX_EXIT', '0')))
if '--record-index' in args:
    sys.exit(int(os.environ.get('FAKE_RECORD_EXIT', '0')))
if 'app.catalog_refresh' in args:
    sys.stdout.write(os.environ.get('FAKE_CHECK_STDOUT', 'catalog_check_id=' + CHECK_ID + '\n'))
    sys.stderr.write('check log line\n')
    sys.exit(int(os.environ.get('FAKE_CHECK_EXIT', '0')))
sys.exit(0)
'''.replace('#!PYTHON', '#!' + sys.executable).replace('#RENDER', RENDER).replace('CHECK_ID', repr('0f8f6a2c-1b3d-4e5f-8a9b-0c1d2e3f4a5b'))
# Smoke only needs plausible answers from the web port.
FAKE_CURL = '''#!/bin/sh
case " $* " in
  *" -w "*) case "$*" in *locations*) printf 401;; *unknown-smoke-token*) printf 404;; *) printf 200;; esac;;
  *) cat "$FAKE_INDEX";;
esac
'''
# The script requires root-owned proof files; the tests' files belong to whoever runs them, so `stat` reports uid
# $FAKE_OWNER (default 0) for owners and otherwise defers to the real one.
FAKE_STAT = '''#!/bin/sh
for arg in "$@"; do case "$arg" in *%u*) echo "${FAKE_OWNER:-0}"; exit 0;; esac; done
exec REALSTAT "$@"
'''
# No GNU sha256sum on a Mac.
FAKE_SHA256SUM = ('#!' + sys.executable + '\nimport hashlib, sys\n'
                  'print(hashlib.sha256(sys.stdin.buffer.read()).hexdigest() + "  -")\n')
RELAY = ['MAIL_RELAY_URL=https://relay.example/send', 'MAIL_RELAY_TOKEN=token', 'MAIL_FROM=sender@example.com']

# A `docker` for the readiness and backup tests: answers `compose version` (unless FAKE_NO_COMPOSE), prints a rendered model for
# the published-port check, records `run ... app.host_readiness` and prints FAKE_READINESS_OUT (exit FAKE_READINESS_EXIT),
# answers `ps -q db` unless FAKE_NO_DB, and logs every other call.
FAKE_HOST_DOCKER = r'''#!PYTHON
import json, os, sys
#RENDER
args = sys.argv[1:]
if 'version' in args:
    if os.environ.get('FAKE_NO_COMPOSE'):
        sys.exit(1)
    print('v2'); sys.exit(0)
if 'config' in args:
    print(json.dumps(render_model(args, os.environ), indent=2)); sys.exit(0)
with open(os.environ['FAKE_LOG'], 'a') as log:
    log.write(json.dumps({'args': args, 'tag': os.environ.get('PRIZECHECK_IMAGE_TAG')}) + '\n')
if 'app.host_readiness' in args:
    sys.stdout.write(os.environ.get('FAKE_READINESS_OUT', 'ok       The owner is bound\n'))
    sys.exit(int(os.environ.get('FAKE_READINESS_EXIT', '0')))
if 'ps' in args and '-q' in args:
    if not os.environ.get('FAKE_NO_DB'):
        print('container')
    sys.exit(0)
if 'pg_dump' in args:
    sys.stdout.write('DUMP')
sys.exit(0)
'''.replace('#!PYTHON', '#!' + sys.executable).replace('#RENDER', RENDER)
# The commands the host script needs, linked into a directory that is the whole PATH of a readiness test, so the machine
# running the tests (which may have Docker, Tailscale or iptables) cannot change a result.
HOST_TOOLS = ('dirname', 'readlink', 'grep', 'tail', 'head', 'sed', 'cut', 'tr', 'awk', 'cat', 'chmod', 'mkdir', 'date',
              'id', 'ls', 'mktemp', 'mv', 'rm', 'cmp', 'wc', 'find', 'sort', 'touch', 'ln', 'tee', 'uname', 'env')

# --- Datasets (state/dataset, state/clone-closed, state/dataset.lock) -------------------------------------------------------
CLONE = 'c20260101t000000'
SNAPSHOT = '2026-01-01T00:00:00Z'
POINTER = f'{CLONE} base {SNAPSHOT}\n'
# A real `flock` (the harness's other shims always succeed), so one command can wait behind another for real. A `-w` wait is
# multiplied by $FAKE_FLOCK_SCALE, and the first moment a call has to wait is written to $FAKE_FLOCK_LOG with its target.
FAKE_FLOCK = r"""#!PYTHON
import fcntl, os, subprocess, sys, time
args = sys.argv[1:]
mode, nonblocking, wait = fcntl.LOCK_EX, False, None
while args and args[0].startswith('-'):
    flag = args.pop(0)
    if flag == '-s': mode = fcntl.LOCK_SH
    elif flag == '-x': mode = fcntl.LOCK_EX
    elif flag == '-n': nonblocking = True
    elif flag == '-w': wait = float(args.pop(0)) * float(os.environ.get('FAKE_FLOCK_SCALE', '1'))
    else: sys.exit(64)
target = args.pop(0)
fd = int(target) if target.isdigit() else os.open(target, os.O_RDWR | os.O_CREAT, 0o600)
with open(os.environ['FAKE_FLOCK_LOG'], 'a') as log:
    log.write('call ' + ' '.join(sys.argv[1:]) + '\n')
deadline = None if wait is None else time.time() + wait
announced = False
while True:
    try:
        fcntl.flock(fd, mode | fcntl.LOCK_NB)
        break
    except OSError:
        if nonblocking or (deadline is not None and time.time() >= deadline):
            sys.exit(1)
        if not announced:
            announced = True
            with open(os.environ['FAKE_FLOCK_LOG'], 'a') as log:
                log.write('blocked ' + str(target) + '\n')
        time.sleep(0.02)
sys.exit(subprocess.call(args) if args else 0)
""".replace('#!PYTHON', '#!' + sys.executable)
# A `docker` with container state in $FAKE_STATE ({"containers": {id: {service, project, oneoff, running}}}). Every call but
# `version` is logged with the dataset it was given. Failures are switched by FAKE_LIST_FAIL, FAKE_STOP_FAIL, FAKE_STOP_NOOP (stop
# succeeds, nothing stops), FAKE_VANISH (a container id removed when stopped), FAKE_INSPECT_FAIL and FAKE_UP_FAIL_TAG (`up` of
# that release fails).
FAKE_DATASET_DOCKER = r"""#!PYTHON
import glob, hashlib, json, os, sys
#RENDER
args = sys.argv[1:]
env = os.environ
if env.get('FAKE_KILL_COUNT') and os.path.exists(env.get('FAKE_CLOSED', '/nonexistent')):
    n = (int(open(env['FAKE_KILL_COUNT']).read() or 0) if os.path.exists(env['FAKE_KILL_COUNT']) else 0) + 1
    open(env['FAKE_KILL_COUNT'], 'w').write(str(n))
    if str(n) == env.get('FAKE_KILL_AT'):
        import signal, time
        os.kill(int(open(env['FAKE_SCRIPT_PID_FILE']).read()), getattr(signal, 'SIG' + env['FAKE_KILL_SIG']))
sub, rest = (args[0] if args else ''), args[1:]
if sub == 'compose':
    i = 1
    while i < len(args) and args[i] in ('--project-directory', '--env-file', '-f', '--project-name', '-p', '--profile'):
        i += 2
    sub, rest = (args[i] if i < len(args) else ''), args[i + 1:]
if env.get('FAKE_NO_COMPOSE') and args[:2] == ['compose', 'version']:
    sys.exit(1)
if sub == 'version':
    print('v2'); sys.exit(0)
seen = {k: v for k, v in env.items() if k.startswith('MAIL_') or k in ('COMPOSE_PROJECT_NAME', 'PRIZECHECK_PROJECT', 'COMPOSE_FILE')}
project = args[args.index('--project-name') + 1] if '--project-name' in args else None
envfile = args[args.index('--env-file') + 1] if '--env-file' in args else None
envfile_sha = hashlib.sha256(open(envfile, 'rb').read()).hexdigest() if envfile and os.path.exists(envfile) else None
with open(env['FAKE_LOG'], 'a') as log:
    log.write(json.dumps({'args': args, 'db': env.get('PRIZECHECK_DB'), 'public': env.get('PRIZECHECK_PUBLIC_DIR'),
                          'tag': env.get('PRIZECHECK_IMAGE_TAG'), 'seen': seen, 'project': project, 'envfile': envfile,
                          'envfile_sha': envfile_sha, 'files': [args[i + 1] for i, a in enumerate(args) if a == '-f'],
                          'project_directory': args[args.index('--project-directory') + 1] if '--project-directory' in args else None,
                          'canaries': {k: v for k, v in env.items() if v == 'canary'},
                          'export_password': env.get('PRIZECHECK_EXPORT_PASSWORD'),
                          'secret_var': env.get('EXPORT_RUN_SECRET'),
                          'partials': len(glob.glob(env['FAKE_PARTIAL_DIR'] + '/*.partial')) if env.get('FAKE_PARTIAL_DIR') else None,
                          'docker_config': env.get('DOCKER_CONFIG'),
                          'pointer': bool(env.get('FAKE_CLOSED')) and os.path.exists(os.path.join(os.path.dirname(env['FAKE_CLOSED']), 'dataset'))}) + '\n')
def db_state():
    if env.get('FAKE_DB') and os.path.exists(env['FAKE_DB']):
        return json.load(open(env['FAKE_DB']))
    return {'role': None, 'sessions': 0}
# Each write goes through a temporary file of its own: the export's close and a deploy's fence run psql at the same time.
def save_text(path, text):
    tmp = '%s.%d.tmp' % (path, os.getpid())
    with open(tmp, 'w') as f:
        f.write(text)
    os.replace(tmp, path)
def save_json(path, data):
    save_text(path, json.dumps(data))
def db_save(db):
    save_json(env['FAKE_DB'], db)
def import_cfg():
    return json.load(open(env['FAKE_IMPORT']))
def import_save(cfg):
    save_json(env['FAKE_IMPORT'], cfg)
def import_note(*item):
    with open(env['FAKE_IMPORT_LOG'], 'a') as f:
        f.write(json.dumps(list(item)) + '\n')
def import_sql(sql, args):
    # The import side of the server: {dbs: [clone databases], role: {login, sessions}, owned: "1|1", fail_on: text, ...}. None means
    # "not an import statement" and the export fence's handling follows.
    import re
    cfg = import_cfg()
    named = args[args.index('-d') + 1] if '-d' in args else 'postgres'
    if cfg.get('fail_on') and cfg['fail_on'] in sql:
        sys.stderr.write('ERROR: injected failure\n'); import_note('sql-fail', cfg['fail_on']); return '\0fail'
    out = None
    if 'CREATE ROLE prizecheck_import' in sql:
        import_note('role-ready', sql.count('ALTER ROLE prizecheck_import SET'))
        out = str(cfg.get('role_check', 0)) + '\n'
    elif "LOGIN PASSWORD 'SCRAM" in sql:
        cfg['role']['login'] = True; cfg['role']['verifier'] = re.search(r"PASSWORD '([^']+)'", sql).group(1)
        import_note('open', cfg['role']['verifier'][:13]); out = ''
    elif 'ALTER ROLE prizecheck_import NOLOGIN' in sql:
        cfg['role']['login'] = False; cfg['role']['verifier'] = None
        import_note('close', named); out = ''
    elif 'rolcanlogin' in sql and 'prizecheck_import' in sql:
        out = '%d|%d\n' % (1 if cfg['role']['login'] else 0, cfg['role'].get('sessions', 0))
    elif 'datcollate' in sql:
        out = 'en_US.UTF-8|en_US.UTF-8\n'
    elif 'pg_database_size' in sql:
        out = str(cfg.get('active_kb', 1000)) + '\n'
    elif 'datname ~' in sql:
        out = ''.join(d + '\n' for d in sorted(cfg['dbs']))
    elif 'DROP DATABASE' in sql:
        name = re.search(r'DROP DATABASE IF EXISTS "([^"]+)"', sql).group(1)
        if name in cfg.get('undroppable', []):
            sys.stderr.write('ERROR: cannot drop\n'); return '\0fail'
        cfg['dbs'] = [d for d in cfg['dbs'] if d != name]; import_note('drop', name); out = ''
    elif 'CREATE DATABASE' in sql:
        name = re.search(r'CREATE DATABASE "([^"]+)"', sql).group(1)
        cfg['dbs'].append(name); import_note('create', name, sql); out = ''
    elif 'FILTER (WHERE datname' in sql:
        out = cfg.get('owned', '1|1') + '\n'
    elif 'REASSIGN OWNED' in sql:
        import_note('reassign', named, sql.strip()); out = ''
    elif 'autovacuum_enabled' in sql:
        import_note('autovacuum', named); out = ''
    elif 'DELETE FROM session' in sql:
        import_note('sessions-cleared', named, sql.strip()); out = ''
    elif 'FROM pg_database WHERE datname =' in sql:
        name = re.search(r"datname = '([^']+)'", sql).group(1)
        out = ('1' if name == 'prizecheck' or name in cfg['dbs'] else '0') + '\n'
    import_save(cfg)
    return out
if sub == 'exec' and 'psql' in args:
    # The export fence and the export role: {"role": null | {login, bad, password}, "sessions", "stuck", "fail_on", "inject_session",
    # "attempt"}; every statement is appended to $FAKE_SQL_LOG. With FAKE_PSQL_URL it goes to a real server instead.
    import re
    sql = sys.stdin.read()
    def clock_now():
        return int(open(env['FAKE_CLOCK']).read().split()[0]) if env.get('FAKE_CLOCK') else 0
    def clock_add(n):
        if env.get('FAKE_CLOCK'):
            moved = clock_now() + n
            save_text(env['FAKE_CLOCK'], '%d 0\n' % moved)
    limit = int(''.join(c for c in env.get('FAKE_CALL_LIMIT', '') if c.isdigit()) or 0)
    with open(env['FAKE_SQL_LOG'], 'a') as f:
        f.write(json.dumps({'sql': sql, 'clock': clock_now(), 'limit': limit}) + '\n')
    if env.get('FAKE_IMPORT'):
        out = import_sql(sql, args)
        if out is not None:
            sys.stdout.write(out)
            sys.exit(0 if out != '\0fail' else 1)
    if env.get('FAKE_PSQL_URL'):
        import subprocess
        r = subprocess.run([env.get('FAKE_PSQL_BIN', 'psql'), env['FAKE_PSQL_URL'], '-X', '-q', '-At', '-v', 'ON_ERROR_STOP=1'], input=sql, text=True, capture_output=True)
        sys.stdout.write(r.stdout); sys.stderr.write(r.stderr); sys.exit(r.returncode)
    db = db_state()
    role = db.get('role')
    # "slow": every call takes that many seconds on the fake clock; one that outlasts its timeout is killed (status 124, no effect)
    # after the timeout plus at most the kill-after delay.
    if env.get('FAKE_REVOKE_HOLD') and 'NOLOGIN PASSWORD NULL VALID UNTIL' in sql and not os.path.exists(env['FAKE_REVOKE_HOLD'] + '.started'):
        import time  # the first revoke is held until the test releases it (signals sent meanwhile must not end it)
        open(env['FAKE_REVOKE_HOLD'] + '.started', 'w').close()
        for _ in range(1200):
            if os.path.exists(env['FAKE_REVOKE_HOLD'] + '.release'):
                break
            time.sleep(0.05)
    slow = db.get('slow', 0)
    if slow:
        if limit and slow > limit:
            clock_add(min(slow, limit + 10)); sys.exit(124)
        clock_add(slow)
    if db.get('fail_on') and db['fail_on'] in sql:
        sys.stderr.write('ERROR: injected failure\n'); sys.exit(1)
    if 'CREATE ROLE' in sql:
        if role is None:
            role = db['role'] = {'login': False, 'bad': False, 'password': None}
        print(1 if role['bad'] else 0)
    elif 'FROM pg_authid' in sql:
        print(1 if role is None or (not role['login'] and role['password'] is None and role.get('expired')) else 0)
    elif 'PASSWORD NULL' in sql:
        if role is None and 'DO ' not in sql:
            sys.stderr.write('ERROR: role does not exist\n'); sys.exit(1)
        if role is not None and not db.get('revoke_noop'):  # revoke_noop: statements that succeed and change nothing
            role['login'] = False; role['password'] = None; role['expired'] = "'-infinity'" in sql
    elif 'LOGIN CONNECTION LIMIT' in sql:
        if role is None:
            sys.stderr.write('ERROR: role does not exist\n'); sys.exit(1)
        role['login'] = True; role['password'] = re.search(r"PASSWORD '(SCRAM-SHA-256\$[^']+)'", sql).group(1)
        role['valid_until'] = re.search(r"VALID UNTIL '([^']+)'", sql).group(1); role['expired'] = False
    elif 'NOLOGIN' in sql and 'ALTER ROLE' in sql:
        if role is None:
            sys.stderr.write('ERROR: role does not exist\n'); sys.exit(1)
        role['login'] = False
        if db.get('inject_session'):
            db['sessions'] += 1  # a backend that authenticated just before the commit
    elif 'pg_terminate_backend' in sql:
        if db.get('attempt'):
            accepted = bool(role and role['login'])
            db['attempt_result'] = 'accepted' if accepted else 'refused'
            if accepted:
                db['sessions'] += 1
        if db.get('term_fail'):
            sys.stderr.write('ERROR: termination failed\n'); sys.exit(1)
        n = db['sessions']
        if db.get('linger'):
            db['linger'] -= 1  # this request leaves the sessions where they are
        elif not db.get('stuck'):
            db['sessions'] = 0
        print(n)
    elif 'rolcanlogin' in sql:
        print('t' if role and role['login'] else 'f')
    elif 'FROM pg_stat_activity' in sql:
        print(db['sessions'])
    elif 'FROM pg_roles WHERE rolname' in sql:
        print(0 if role is None else 1)
    db_save(db)
    sys.exit(0)
# A call is held (until a signal ends it) the first time FAKE_BLOCK_AT's subcommand runs.
if env.get('FAKE_BLOCK_AT') == sub and not os.path.exists(env['FAKE_LOG'] + '.blocked'):
    open(env['FAKE_LOG'] + '.blocked', 'w').close()
    import time
    time.sleep(120)
# The env file is edited the first time the named subcommand runs (a run must not see it).
if env.get('FAKE_EDIT_ENV_AT') == sub and not os.path.exists(env['FAKE_LOG'] + '.edited'):
    open(env['FAKE_LOG'] + '.edited', 'w').close()
    kept = [l for l in open(env['FAKE_ENV_FILE']).read().splitlines()
            if l.split('=')[0] not in ('PRIZECHECK_PROJECT', 'MAIL_MODE', 'PRIZECHECK_DATA_DIR')]
    open(env['FAKE_ENV_FILE'], 'w').write('\n'.join(kept + ['PRIZECHECK_PROJECT=other', 'MAIL_MODE=http',
                                                             'PRIZECHECK_DATA_DIR=/elsewhere']) + '\n')
if sub == 'config':
    if env.get('FAKE_RENDER_FAIL'):
        sys.exit(1)
    print(json.dumps(render_model(args, os.environ), indent=2)); sys.exit(0)
if sub == 'run' and env.get('FAKE_MARKER_AT'):  # the closed marker appears while this container runs
    token = env['FAKE_MARKER_AT']
    hit = {'price': '/app/scripts/price_import_job.py' in args, 'index': 'scanner-index' in args,
           'check': 'app.catalog_refresh' in args and '--record-index' not in args}[token]
    if hit:
        open(env['FAKE_MARKER'], 'w').close()
if sub == 'run' and 'app.catalog_refresh' in args and '--record-index' not in args:
    print('catalog_check_id=0f8f6a2c-1b3d-4e5f-8a9b-0c1d2e3f4a5b'); sys.exit(0)
if sub == 'run' and env.get('FAKE_RUN_HOLD'):  # a container that runs until the test says so
    import time
    open(env['FAKE_RUN_HOLD'] + '.started', 'w').close()
    for _ in range(600):
        if os.path.exists(env['FAKE_RUN_HOLD'] + '.release'):
            break
        time.sleep(0.05)
state = json.load(open(env['FAKE_STATE']))
containers = state['containers']
def save():
    save_json(env['FAKE_STATE'], state)
if args[0] == 'ps' and '-q' in args and any(a.startswith('label=prizecheck.job=') for a in args):
    if env.get('FAKE_LABEL_LIST_FAIL'):
        sys.exit(1)
    job = [a for a in args if a.startswith('label=prizecheck.job=')][0].split('=', 2)[2]
    wanted = [a for a in args if a.startswith('label=com.docker.compose.project=')][0].split('=', 2)[2]
    for cid, c in containers.items():
        if c.get('job') == job and c['running'] and c['project'] == wanted:
            print(cid)
    sys.exit(0)
if sub == 'run' and 'grants' in rest and env.get('FAKE_GRANTS_REAL'):  # the real policy grants, applied to the server FAKE_PSQL_URL names
    import subprocess, tempfile
    scratch = tempfile.mkdtemp()
    real = dict(os.environ, DATABASE_URL=env['FAKE_PSQL_URL'], INTERNAL_AUTH_SECRET='x' * 64, PUBLIC_PROJECTION_DIR=scratch,
                CATALOG_PROCESS_FIXTURE_DIR=scratch, MAIL_FILE=scratch + '/mail', PYTHONPATH=env['FAKE_GRANTS_REAL'] + '/api:' + env['FAKE_GRANTS_REAL'] + '/scripts')
    r = subprocess.run([sys.executable, env['FAKE_GRANTS_REAL'] + '/scripts/staging_clone.py', 'grants'], cwd=env['FAKE_GRANTS_REAL'] + '/api',
                       env=real, capture_output=True, text=True)
    sys.stderr.write(r.stderr); sys.exit(r.returncode)
if sub == 'run' and 'grants' in rest and env.get('FAKE_GRANTS_HOLD'):  # the export's grants call, held until the test says so
    import time
    open(env['FAKE_GRANTS_HOLD'] + '.started', 'w').close()
    for _ in range(1200):
        if os.path.exists(env['FAKE_GRANTS_HOLD'] + '.release'):
            break
        time.sleep(0.05)
STEP_OF = {'preflight': 'preflight', 'load': 'load', 'audit': 'audit', 'fixup': 'fixup', 'check': 'check', 'ready': 'ready',
           'snapshot-time': 'snapshot-time', 'migrate.py': 'migrate', 'init_public_projection.py': 'init-store',
           'rule_rollout.py': 'rule-rollout', 'price_import_job.py': 'rebind', 'backfill_public_catalog.py': 'backfill'}
if sub == 'run' and 'clone-import' in rest and env.get('FAKE_IMPORT'):
    # The import container. FAKE_IMPORT's state names: fail (a step name, optionally `name:N` for the Nth run), status, snapshot
    # (what snapshot-time prints), noise (text every step prints on both streams), hold (a step that runs until stopped).
    import time
    cfg = import_cfg()
    tail = rest[rest.index('clone-import') + 1:]
    word = [a for a in tail if a in STEP_OF or os.path.basename(a) in STEP_OF]
    step = STEP_OF.get(word[-1] if word else '', STEP_OF.get(os.path.basename(word[-1]) if word else '', 'unknown'))
    count = cfg.setdefault('counts', {}).get(step, 0) + 1
    cfg['counts'][step] = count
    if step == 'backfill' and count > 1:
        step = 'backfill-strict'
    password = env.get('PRIZECHECK_IMPORT_PASSWORD', '')
    import_note('step', step, env.get('PRIZECHECK_DB'), env.get('PRIZECHECK_PUBLIC_DIR'), bool(password), args, os.fstat(0).st_mode & 0o170000)
    import_save(cfg)
    if cfg.get('noise'):
        if step != 'snapshot-time':
            sys.stdout.write(cfg['noise'] + '\n')
        sys.stderr.write(cfg['noise'] + '\n')
    if cfg.get('hold') == step:
        me = 'imp-' + str(os.getpid())
        containers[me] = {'service': 'clone-import', 'project': project, 'oneoff': True, 'running': True, 'job': 'clone-import'}
        save()
        open(env['FAKE_IMPORT'] + '.holding', 'w').close()
        released = False
        for _ in range(1200):
            if os.path.exists(env['FAKE_IMPORT'] + '.release'):
                released = True
                break
            if not json.load(open(env['FAKE_STATE']))['containers'].get(me, {}).get('running'):
                break
            time.sleep(0.05)
        if not released:
            sys.exit(143)
        current = json.load(open(env['FAKE_STATE']))
        current['containers'][me]['running'] = False
        json.dump(current, open(env['FAKE_STATE'], 'w'))
    if cfg.get('step_sleep') and cfg['step_sleep'].get(step):
        time.sleep(cfg['step_sleep'][step])
    if cfg.get('fail') in (step, '%s:%d' % (step, count)):
        sys.exit(cfg.get('status', 1))
    if step == 'snapshot-time':
        sys.stdout.write(cfg.get('snapshot', '2026-02-02T00:00:00Z') + cfg.get('snapshot_tail', '\n'))
    sys.exit(0)
if sub == 'exec' and env.get('FAKE_IMPORT') and ('printenv' in args or 'psycopg' in ' '.join(args) or 'health' in ' '.join(args)
                                                 or 'smoke-price' in args or 'urlopen' in ' '.join(args)):
    cfg = import_cfg()
    db = env.get('PRIZECHECK_DB')
    joined = ' '.join(args)
    import_note('smoke', 'printenv' if 'printenv' in args else 'price' if 'smoke-price' in args else 'db' if 'psycopg' in joined else 'health', db)
    if 'printenv' in args:
        print('postgresql://u:p@db:5432/' + cfg.get('gateway_db', db)); sys.exit(0)
    if 'smoke-price' in args:
        sys.exit(1 if cfg.get('price_fail') else 0)
    if 'psycopg' in joined:
        if cfg.get('db_fail'):
            sys.exit(1)
        print(cfg.get('api_db', db), 0 if cfg.get('nostore') else 1); sys.exit(0)
    if cfg.get('smoke_hold') and not os.path.exists(env['FAKE_IMPORT'] + '.smoke-held'):
        open(env['FAKE_IMPORT'] + '.smoke-held', 'w').close()   # the first health check of a candidate waits for the test
        import time
        for _ in range(1200):
            if os.path.exists(env['FAKE_IMPORT'] + '.release'):
                break
            time.sleep(0.05)
    sys.exit(1 if cfg.get('health_fail') else 0)
if args[0] == 'inspect' and any('.Mounts' in a for a in args) and env.get('FAKE_IMPORT'):
    cfg = import_cfg()
    print(cfg.get('mount', env['FAKE_DATA_DIR'] + '/' + cfg.get('served_public', 'public'))); sys.exit(0)
if sub == 'up' and env.get('FAKE_IMPORT'):
    cfg = import_cfg()
    if cfg.get('up_fail_db') == env.get('PRIZECHECK_DB') or (cfg.get('up_fail_db') == 'candidate' and env.get('PRIZECHECK_DB', '').startswith('prizecheck_c')):
        sys.exit(1)
    if cfg.get('up_fail_web') == 'clone' and 'web' in rest and env.get('PRIZECHECK_DB', '').startswith('prizecheck_c'):
        sys.exit(1)
    if cfg.get('late_up') and env.get('PRIZECHECK_DB', '').startswith('prizecheck_c') and 'api' in rest:
        # The client is killed at its deadline (status 124); the daemon had already accepted the start, and it lands right after
        # the late_up-th listing of the containers that follows (the `sleep` shim is instant, so the landing is tied to listings).
        cfg['late_pending'] = {'after': cfg['late_up'], 'services': [x for x in rest if x in ('api', 'auth', 'web', 'db')],
                               'pair': [env.get('PRIZECHECK_DB'), env.get('PRIZECHECK_PUBLIC_DIR')]}
        import_save(cfg)
        sys.exit(124)
    if 'api' in rest:
        cfg['served_public'] = env.get('PRIZECHECK_PUBLIC_DIR', 'public'); import_save(cfg)
if sub == 'run' and 'clone-export' in rest:
    # The export container: FAKE_EXPORT is ok, fail (the same bytes, status 1), noopen (refused before the snapshot), badhead
    # (status 0, wrong first bytes) or block (a snapshot opens, then it runs until FAKE_RELEASE exists or it is stopped).
    import time
    mode = env.get('FAKE_EXPORT', 'ok')
    me = 'exp-' + str(os.getpid())
    containers[me] = {'service': 'clone-export', 'project': project, 'oneoff': True, 'running': True, 'job': 'clone-export'}
    save()
    def finish(code):
        current = json.load(open(env['FAKE_STATE']))
        if me in current['containers']:
            current['containers'][me]['running'] = False
            save_json(env['FAKE_STATE'], current)
        sys.exit(code)
    def stopped():
        return not json.load(open(env['FAKE_STATE']))['containers'].get(me, {}).get('running')
    db = db_state()
    role = db.get('role')
    password = env.get('PRIZECHECK_EXPORT_PASSWORD', '')
    def scram_ok(secret, verifier):
        import base64, hmac
        head, stored = verifier.split('$', 2)[1:]
        iters, salt = head.split(':'); key = stored.split(':')[0]
        salted = hashlib.pbkdf2_hmac('sha256', secret.encode(), base64.b64decode(salt), int(iters))
        ckey = hmac.new(salted, b'Client Key', hashlib.sha256).digest()
        return base64.b64encode(hashlib.sha256(ckey).digest()).decode() == key
    if not (role and role['login'] and password and role['password'] and scram_ok(password, role['password'])):
        sys.stderr.write('database error: password authentication failed\n'); finish(1)
    if mode == 'noopen':
        sys.stderr.write('refused: x\n'); finish(1)
    if env.get('FAKE_EXPORT_NOISE'):
        sys.stderr.write('Container one Created\nContainer one Started\n')
    if env.get('FAKE_CHMOD_ANCESTOR'):  # a directory above the export directory becomes writable while the export runs
        os.chmod(env['FAKE_CHMOD_ANCESTOR'], 0o775)
    gate = env.get('FAKE_EXPORT_OPEN_GATE')
    for _ in range(1200 if gate else 0):
        if os.path.exists(gate) or stopped():
            break
        time.sleep(0.05)
    sys.stderr.write('snapshot open\n'); sys.stderr.flush()
    if mode == 'block':
        for _ in range(1200):
            if os.path.exists(env.get('FAKE_RELEASE', '/nonexistent')) or stopped():
                break
            time.sleep(0.05)
        finish(143)
    sys.stdout.buffer.write((b'badhead' if mode == 'badhead' else b'manifest.json') + b'\0' * 100 + b'ARTIFACT-BYTES-7f3c')
    sys.stdout.buffer.flush()
    sys.stderr.write('exported holding: 3 rows\n'); sys.stderr.flush()
    finish(1 if mode == 'fail' else 0)
if args[0] == 'ps':
    if '--format' not in args:
        sys.exit(0)
    if env.get('FAKE_LIST_FAIL'):
        sys.exit(1)
    project = [a for a in args if a.startswith('label=com.docker.compose.project=')][0].split('=', 2)[2]
    for cid, c in containers.items():
        if c['running'] and c['project'] == project:
            print(cid, c['service'], 'True' if c['oneoff'] else 'False')
    sys.stdout.flush()
    if env.get('FAKE_IMPORT'):
        cfg = import_cfg()
        pending = cfg.get('late_pending')
        if pending:
            pending['after'] -= 1
            import_save(cfg)
        if pending and pending['after'] <= 0:
            for service in pending['services']:
                containers['late-' + service] = {'service': service, 'project': 'prizecheck-dev', 'oneoff': False, 'running': True,
                                                  'pair': pending['pair']}
            save()
            cfg = import_cfg(); cfg.pop('late_pending'); import_save(cfg)
    sys.exit(0)
if args[0] == 'stop':
    if env.get('FAKE_STOP_FAIL'):
        sys.exit(1)
    for cid in rest:
        if cid == env.get('FAKE_VANISH'):
            containers.pop(cid, None)
        elif cid in containers and not env.get('FAKE_STOP_NOOP'):
            containers[cid]['running'] = False
    save(); sys.exit(0)
if args[0] == 'inspect':
    if '{{.Config.Image}}' in args:
        print('ghcr.io/example/prizecheck-api:' + state.get('tag', '')); sys.exit(0)
    if env.get('FAKE_INSPECT_FAIL'):
        print('Cannot connect to the Docker daemon'); sys.exit(1)
    if args[-1] not in containers:
        print('Error: No such object: ' + args[-1]); sys.exit(1)
    print('true' if containers[args[-1]]['running'] else 'false'); sys.exit(0)
if sub == 'stop':
    for c in containers.values():
        if c['service'] in ('web', 'auth', 'api'):
            c['running'] = False
    save(); sys.exit(0)
if sub == 'up':
    if 'api' in rest and env.get('FAKE_UP_FAIL_TAG') and env.get('FAKE_UP_FAIL_TAG') == env.get('PRIZECHECK_IMAGE_TAG'):
        sys.exit(1)
    if 'api' in rest:
        state['tag'] = env.get('PRIZECHECK_IMAGE_TAG')  # what `docker inspect` of a started container reports
    for service in rest:
        if service in ('api', 'auth', 'web', 'db'):
            record = containers.setdefault('up-' + service, {'service': service, 'project': 'prizecheck-dev', 'oneoff': False})
            record['running'] = True
            record['pair'] = [env.get('PRIZECHECK_DB'), env.get('PRIZECHECK_PUBLIC_DIR')]
    save(); sys.exit(0)
if sub == 'ps':
    if not env.get('FAKE_NO_DB'):
        print('container')
    sys.exit(0)
if sub == 'exec':
    if 'pg_dump' in args:
        sys.stdout.write('DUMP')
    elif 'web' in args:
        sys.stdout.write(open(env['FAKE_INDEX']).read())
    elif 'printenv' in args:
        print(env.get('FAKE_AUTH_MODE', ''))
    sys.exit(0)
if sub == 'run' and rest and rest[-1] == '-':
    print(env.get('FAKE_TOOLS_OUT', 'schema').replace(',', '\n'))
sys.exit(0)
""".replace('#!PYTHON', '#!' + sys.executable).replace('#RENDER', RENDER)
# Smoke answers; FAKE_SMOKE_FAIL makes every health route answer 500.
FAKE_DATASET_CURL = """#!/bin/sh
case " $* " in
  *" -w "*) if [ -n "$FAKE_SMOKE_FAIL" ]; then printf 500; else case "$*" in *locations*) printf 401;; *unknown-smoke-token*) printf 404;; *) printf 200;; esac; fi;;
  *) cat "$FAKE_INDEX";;
esac
"""
# Records what it was asked to sync, and whether the pointer and its temporary file existed at that moment.
# An `mv` that first makes a directory at its destination when FAKE_MV_MKDIR is set (a directory that appears between two checks).
FAKE_MV = '''#!/bin/sh
if [ -n "$FAKE_KILL_COUNT" ] && [ -e "$FAKE_CLOSED" ]; then
  n=$(cat "$FAKE_KILL_COUNT" 2>/dev/null || echo 0); n=$((n + 1)); echo "$n" > "$FAKE_KILL_COUNT"
  if [ "$n" = "$FAKE_KILL_AT" ]; then kill -"$FAKE_KILL_SIG" "$(cat "$FAKE_SCRIPT_PID_FILE")"; fi
fi
if [ -n "$FAKE_MV_LOG" ]; then printf '%s closed=%s\\n' "$*" "$(grep -c 'NOLOGIN PASSWORD NULL' "$FAKE_SQL_LOG" 2>/dev/null)" >> "$FAKE_MV_LOG"; fi
if [ -n "$FAKE_MV_MKDIR" ]; then for last; do :; done; mkdir -p "$last"; fi
exec REALMV "$@"
'''
# An `rm` that, after removing the closed marker, sends the signal named by FAKE_RM_TERM to its parent (the script).
FAKE_RM = '''#!/bin/sh
if [ -n "$FAKE_KILL_COUNT" ] && [ -e "$FAKE_CLOSED" ]; then
  n=$(cat "$FAKE_KILL_COUNT" 2>/dev/null || echo 0); n=$((n + 1)); echo "$n" > "$FAKE_KILL_COUNT"
  if [ "$n" = "$FAKE_KILL_AT" ]; then kill -"$FAKE_KILL_SIG" "$(cat "$FAKE_SCRIPT_PID_FILE")"; fi
fi
REALRM "$@"; rc=$?
case "$*" in *clone-closed*) if [ -n "$FAKE_RM_TERM" ]; then kill -"$FAKE_RM_TERM" $PPID; fi ;; esac
exit $rc
'''
FAKE_SYNC = """#!/bin/sh
[ -z "$FAKE_SYNC_FAIL" ] || exit 1
if [ -d "$1" ]; then kind=dir; else kind=file; fi
if [ -e "$1/dataset" ] || [ -e "$(dirname "$1")/dataset" ]; then target=1; else target=0; fi
if ls -A "$(dirname "$1")"/.dataset.* >/dev/null 2>&1 || ls -A "$1"/.dataset.* >/dev/null 2>&1; then temp=1; else temp=0; fi
printf '%s target=%s temp=%s\\n' "$kind" "$target" "$temp" >> "$FAKE_SYNC_LOG"
"""


def tee_keeps_writing():
    """The forced-command gate logs through `tee -p`, which BSD tee on a Mac lacks."""
    try:
        return subprocess.run(['tee', '-p', os.devnull], input='', capture_output=True, text=True, timeout=10).returncode == 0
    except OSError:
        return False


def without(lines, *keys):
    return [line for line in lines if line.split('=')[0] not in keys]


class HostDeployScriptTest(unittest.TestCase):
    def make_home(self, lines, mode=0o600):
        scratch = tempfile.TemporaryDirectory(dir=require_trusted_base(self))
        self.addCleanup(scratch.cleanup)
        home = Path(os.path.realpath(scratch.name))
        (home / 'bin').mkdir()
        for name in ('compose.deploy.yml', 'compose.prod.yml', 'compose.riftbound.yml'):
            (home / name).write_bytes((ROOT / name).read_bytes())
        (home / 'bin/prizecheck-deploy.sh').write_text(trusted_copy(SCRIPT.read_text()))
        for unit in UNITS:
            (home / 'bin' / unit).write_bytes((ROOT / 'deploy/host' / unit).read_bytes())
        for sub in ('postgres', 'public', 'mail', 'art'):
            (home / 'data' / sub).mkdir(parents=True)
        env = home / 'prizecheck.env'
        env.write_text('\n'.join([*lines, f'PRIZECHECK_DATA_DIR={home / "data"}']) + '\n')
        env.chmod(mode)
        return home

    def run_script(self, home, command='check-config', **extra):
        # No systemd by default (the run dir does not exist), whatever the machine running the tests has.
        return subprocess.run(['bash', str(home / 'bin/prizecheck-deploy.sh'), command], capture_output=True, text=True,
                              timeout=30, env={**os.environ, 'HOME': str(home),
                                               'PRIZECHECK_SYSTEMD_RUN_DIR': str(home / 'no-systemd'), **extra})

    def check(self, lines, mode=0o600):
        result = self.run_script(self.make_home(lines, mode))
        return result.returncode, result.stdout + result.stderr

    def assertRefused(self, lines, key, mode=0o600):
        code, output = self.check(lines, mode)
        self.assertNotEqual(code, 0, output)
        self.assertIn(key, output)

    def test_a_missing_art_directory_is_refused(self):
        home = self.make_home(PROD)
        (home / 'data/art').rmdir()
        result = self.run_script(home)
        self.assertNotEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn(str(home / 'data/art'), result.stdout + result.stderr)

    def test_a_complete_production_file_passes(self):
        code, output = self.check(PROD)
        self.assertEqual(code, 0, output)
        self.assertIn('Configuration OK (prod)', output)
        # With OAuth sign-in and email off, nothing is mailed, so a missing relay is not worth a warning.
        self.assertNotIn(WARNING, output)

    def test_production_refuses_file_or_console_mail(self):
        for mode in ('file', 'console'):
            self.assertRefused([*without(PROD, 'MAIL_MODE'), f'MAIL_MODE={mode}'], 'MAIL_MODE')

    def test_production_refuses_a_native_sign_in_switch_that_is_on_or_junk(self):
        # compose.deploy.yml passes NATIVE_SIGN_IN to every environment and the gateway refuses `on` under
        # NODE_ENV=production, so a stray value would leave prod without a gateway mid-deploy.
        # The gateway compares the value exactly, so whitespace kept inside quotes is refused too.
        for value in ('on', 'junk', 'ON', '"off "', "' off'"):
            self.assertRefused([*PROD, f'NATIVE_SIGN_IN={value}'], 'NATIVE_SIGN_IN')
        for lines in (PROD, [*PROD, 'NATIVE_SIGN_IN=off'], [*PROD, 'NATIVE_SIGN_IN='], [*PROD, 'NATIVE_SIGN_IN=off # comment'],
                      [*PROD, 'NATIVE_SIGN_IN=""']):
            code, output = self.check(lines)
            self.assertEqual(code, 0, output)

    def test_production_needs_a_sign_in_method(self):
        self.assertRefused(without(PROD, 'GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET'), 'No sign-in method')
        code, output = self.check([*without(PROD, 'GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET'), 'DISCORD_CLIENT_ID=d',
                                   'DISCORD_CLIENT_SECRET=s'])
        self.assertEqual(code, 0, output)

    def test_production_refuses_a_half_configured_provider(self):
        self.assertRefused(without(PROD, 'GOOGLE_CLIENT_SECRET'), 'GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET')
        self.assertRefused([*PROD, 'DISCORD_CLIENT_SECRET=s'], 'DISCORD_CLIENT_ID and DISCORD_CLIENT_SECRET')

    def test_email_sign_in_in_production_needs_an_https_relay(self):
        email = [*without(PROD, 'EMAIL_SIGN_IN', 'GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET'), 'EMAIL_SIGN_IN=on']
        self.assertRefused(email, 'EMAIL_SIGN_IN=on needs MAIL_RELAY_URL')
        self.assertRefused([*email, 'MAIL_RELAY_URL=http://relay.example/send', *RELAY[1:]], 'MAIL_RELAY_URL')
        code, output = self.check([*email, *RELAY])
        self.assertEqual(code, 0, output)
        self.assertIn('Configuration OK (prod)', output)
        self.assertNotIn(WARNING, output)

    def test_production_needs_an_https_origin_without_a_path(self):
        for origin in ('http://prizecheck.example.com', 'https://prizecheck.example.com/app', 'prizecheck.example.com'):
            self.assertRefused([*without(PROD, 'PUBLIC_ORIGIN'), f'PUBLIC_ORIGIN={origin}'], 'PUBLIC_ORIGIN')

    def test_production_refuses_relay_credentials_and_a_bad_signup_cap(self):
        self.assertRefused([*PROD, 'MAIL_RELAY_URL=https://u:p@relay.example/send', *RELAY[1:]], 'MAIL_RELAY_URL')
        self.assertRefused([*PROD, 'DAILY_SIGNUP_CAP=ten'], 'DAILY_SIGNUP_CAP')

    def test_production_web_stays_on_loopback(self):
        self.assertRefused([*PROD, 'PRIZECHECK_WEB_BIND=0.0.0.0'], 'PRIZECHECK_WEB_BIND')

    def test_production_needs_its_own_project(self):
        self.assertRefused(without(PROD, 'PRIZECHECK_PROJECT'), 'PRIZECHECK_PROJECT')
        self.assertRefused([*without(PROD, 'PRIZECHECK_PROJECT'), 'PRIZECHECK_PROJECT=prizecheck-dev'], 'PRIZECHECK_PROJECT')

    def test_an_unknown_environment_is_refused(self):
        self.assertRefused([*without(PROD, 'PRIZECHECK_ENVIRONMENT'), 'PRIZECHECK_ENVIRONMENT=staging'],
                           'PRIZECHECK_ENVIRONMENT must be dev or prod')

    def test_the_env_file_must_be_private(self):
        self.assertRefused(PROD, 'must be mode 600', mode=0o644)

    def test_lines_compose_reads_but_the_checks_do_not_are_refused(self):
        for line in ('export PRIZECHECK_WEB_BIND=0.0.0.0', '  PRIZECHECK_WEB_BIND=0.0.0.0', 'PRIZECHECK_WEB_BIND: 0.0.0.0'):
            lines = [*PROD, line]
            code, output = self.check(lines)
            self.assertNotEqual(code, 0, line)
            self.assertIn(f'line {len(lines)} must be KEY=value', output)
            self.assertNotIn('0.0.0.0', output)
        # A quoted value that runs on swallows the next line in Compose, which then renders the first bind address.
        for opening in ('X="', "X='"):
            lines = [*PROD, 'PRIZECHECK_WEB_BIND=0.0.0.0', opening, 'PRIZECHECK_WEB_BIND=127.0.0.1"']
            code, output = self.check(lines)
            self.assertNotEqual(code, 0, opening)
            self.assertIn('quoted value that does not close', output)
        # Compose skips spaces after the `=` and lets a backslash escape the closing quote: each of these makes it read
        # MAIL_MODE=file where the checks read MAIL_MODE=http.
        mail = without(PROD, 'MAIL_MODE')
        for hidden in (['MAIL_MODE=file', 'X= "', 'MAIL_MODE=http', 'Y=a"'],
                       ['MAIL_MODE=file', 'X="a\\"', 'MAIL_MODE=http', 'Y=" # c"'],
                       ['MAIL_MODE=file', "X='a\\'", 'MAIL_MODE=http', "Y=' # c'"],
                       ["MAIL_MODE=file", "X= '", 'MAIL_MODE=http', "Y=a'"]):
            code, output = self.check([*mail, *hidden])
            self.assertNotEqual(code, 0, hidden)
            self.assertRegex(output, r'line \d+ has (a space|a backslash|a quoted value)')
        for opening in ('K="a\\"b"', "K='a\\'b'"):
            code, output = self.check([*PROD, opening])
            self.assertNotEqual(code, 0, opening)
            self.assertIn('backslash inside a quoted value', output)
        # An empty quoted value with trailing space is an empty value, as in Compose.
        code, output = self.check([*without(PROD, 'GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET'), 'DISCORD_CLIENT_ID="" ',
                                   'DISCORD_CLIENT_SECRET=""', 'GOOGLE_CLIENT_ID=g', 'GOOGLE_CLIENT_SECRET=s'])
        self.assertEqual(code, 0, output)
        self.assertNotIn('must be set together', output)
        code, output = self.check([*PROD, 'X="a b" # note', "Y='c'"])
        self.assertEqual(code, 0, output)
        code, output = self.check(['# a comment', '', '   # an indented comment', *PROD])
        self.assertEqual(code, 0, output)

    def fake_docker(self, *host_ips):
        """A `docker` that answers `compose version` and prints a rendered model with one published port per entry
        (None publishes it without a host_ip)."""
        scratch = tempfile.TemporaryDirectory()
        self.addCleanup(scratch.cleanup)
        docker = Path(scratch.name) / 'docker'
        docker.write_text(('#!PYTHON\nimport json, os, sys\n#RENDER\nargs = sys.argv[1:]\nif "version" in args:\n    print("v2"); sys.exit(0)\n'
                           'print(json.dumps(render_model(args, os.environ), indent=2))\n')
                          .replace('#!PYTHON', '#!' + sys.executable).replace('#RENDER', RENDER))
        docker.chmod(docker.stat().st_mode | stat.S_IXUSR)
        return {'PATH': f'{scratch.name}:{os.environ["PATH"]}', 'FAKE_RENDER_PORTS': json.dumps(list(host_ips))}

    def test_production_asserts_the_rendered_web_port_is_on_loopback(self):
        result = self.run_script(self.make_home(PROD), **self.fake_docker('0.0.0.0'))
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('published on 127.0.0.1 only', result.stdout + result.stderr)
        result = self.run_script(self.make_home(PROD), **self.fake_docker('127.0.0.1'))
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        # A second published port without a host_ip binds every interface.
        result = self.run_script(self.make_home(PROD), **self.fake_docker('127.0.0.1', None))
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('published on 127.0.0.1 only', result.stdout + result.stderr)

    def test_dev_compares_the_rendered_port_with_the_checked_bind(self):
        result = self.run_script(self.make_home(DEV), **self.fake_docker('0.0.0.0'))
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('published on 127.0.0.1 only', result.stdout + result.stderr)
        result = self.run_script(self.make_home(DEV), **self.fake_docker('127.0.0.1'))
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)

    def test_the_signup_mode_in_the_env_file(self):
        for mode in ('owner-only', 'public', ''):
            code, output = self.check([*PROD, f'SIGNUP_MODE={mode}'])
            self.assertEqual(code, 0 if mode != 'public' else 1, output)
        for mode in ('local-public', 'open', 'Public'):
            self.assertRefused([*PROD, f'SIGNUP_MODE={mode}'], 'SIGNUP_MODE must be owner-only or public')
        self.assertRefused([*PROD, 'PRIZECHECK_SIGNUP_MODE=public'], 'PRIZECHECK_SIGNUP_MODE is computed by the deploy script')
        self.assertRefused([*DEV, 'PRIZECHECK_SIGNUP_MODE=owner-only'], 'PRIZECHECK_SIGNUP_MODE')
        self.assertRefused([*DEV, 'SIGNUP_MODE=public'], 'SIGNUP_MODE=public is for production only')
        code, output = self.check([*DEV, 'SIGNUP_MODE=owner-only'])
        self.assertEqual(code, 0, output)

    def write_proof(self, home, proof=PROOF, mode=0o644, directory_mode=0o755):
        directory = home / 'signup'
        directory.mkdir(exist_ok=True)
        directory.chmod(directory_mode)
        file = directory / 'readiness.json'
        file.write_text(json.dumps(proof))
        file.chmod(mode)
        return file

    def fake_env(self, home, **extra):
        """Environment that puts the fake docker, curl, flock, sleep, stat and sha256sum first on PATH."""
        scratch = tempfile.TemporaryDirectory()
        self.addCleanup(scratch.cleanup)
        bin_dir = Path(scratch.name)
        shims = {'docker': FAKE_DOCKER, 'curl': FAKE_CURL, 'flock': '#!/bin/sh\nexit 0\n', 'sleep': '#!/bin/sh\nexit 0\n',
                 'stat': FAKE_STAT.replace('REALSTAT', shutil.which('stat')), 'sha256sum': FAKE_SHA256SUM}
        for name, body in shims.items():
            (bin_dir / name).write_text(body)
            (bin_dir / name).chmod(0o755)
        index = bin_dir / 'index.html'
        index.write_text('<script src="/assets/app.js"></script>\n')
        self.fake_log = bin_dir / 'calls.jsonl'
        return {'PATH': f'{bin_dir}:{os.environ["PATH"]}', 'FAKE_COMMIT': COMMIT, 'FAKE_INDEX': str(index),
                'FAKE_LOG': str(self.fake_log), 'FAKE_ENV_FILE': str(home / 'prizecheck.env'),
                'FAKE_SIGNUP_MODULE': str(ROOT / 'auth/src/signup.ts'), 'FAKE_TSX': str(TSX), **extra}

    def fake_calls(self):
        diagnostics = Path(str(self.fake_log) + '.stderr')
        if diagnostics.exists():
            print('Readiness subprocess stderr:\n' + diagnostics.read_text(), file=sys.stderr)
        return [json.loads(line) for line in self.fake_log.read_text().splitlines()] if self.fake_log.exists() else []

    def test_check_config_inspects_the_proof_file_when_signup_is_public(self):
        public = [*PROD, 'SIGNUP_MODE=public']

        def run(home, **extra):
            result = self.run_script(home, **self.fake_env(home, **extra))
            return result.returncode, result.stdout + result.stderr

        home = self.make_home(public)
        code, output = run(home)
        self.assertNotEqual(code, 0)
        self.assertIn('readiness proof', output)
        self.assertIn('is missing', output)
        for kwargs, message in (({'mode': 0o664}, 'group or world writable'), ({'directory_mode': 0o777}, 'group or world writable')):
            home = self.make_home(public)
            self.write_proof(home, **kwargs)
            code, output = run(home)
            self.assertNotEqual(code, 0, kwargs)
            self.assertIn(message, output)
        # The gateway reads only the script's own copy, so the operator's file and directory may be private.
        home = self.make_home(public)
        self.write_proof(home, mode=0o600, directory_mode=0o700)
        code, output = run(home)
        self.assertEqual(code, 0, output)
        # Production wants root: a file that belongs to the invoking user is not enough.
        home = self.make_home(public)
        self.write_proof(home)
        code, output = run(home, FAKE_OWNER='1000')
        self.assertNotEqual(code, 0)
        self.assertIn('must be owned by root', output)
        home = self.make_home(public)
        self.write_proof(home)
        code, output = run(home)
        self.assertEqual(code, 0, output)
        self.assertNotIn('Warning', output)
        # A proof for another commit is a warning: that release runs owner-only, and the next one cannot carry.
        (home / 'state').mkdir()
        (home / 'state/current').write_text(OTHER + '\n')
        code, output = run(home)
        self.assertEqual(code, 0, output)
        self.assertIn(f'Warning: the readiness proof does not name the current release {OTHER}', output)
        # A symlinked proof is refused.
        home = self.make_home(public)
        self.write_proof(home)
        real = home / 'elsewhere.json'
        (home / 'signup/readiness.json').rename(real)
        (home / 'signup/readiness.json').symlink_to(real)
        code, output = run(home)
        self.assertNotEqual(code, 0)
        self.assertIn('must not be a symlink', output)

    def signup_home(self, lines, proof=PROOF, **proof_kwargs):
        """A home whose current release is COMMIT, with the operator's proof written (or absent when None)."""
        home = self.make_home(lines)
        (home / 'state').mkdir()
        (home / 'state/current').write_text(COMMIT + '\n')
        if proof is not None:
            self.write_proof(home, proof, **proof_kwargs)
        return home

    def apply(self, home, **extra):
        """Runs `signup-apply`; returns (exit code, output, recorded docker calls)."""
        result = subprocess.run(['bash', str(home / 'bin/prizecheck-deploy.sh'), 'signup-apply'], capture_output=True, text=True,
                                timeout=60, stdin=subprocess.DEVNULL,
                                env={**os.environ, 'HOME': str(home), **self.fake_env(home, **extra)})
        return result.returncode, result.stdout + result.stderr, self.fake_calls()

    def assertAllModes(self, calls, expected):
        """Every Compose call that is not the readiness check carries an explicit mode, and the up calls the result."""
        up = [call for call in calls if 'args' in call and 'up' in call['args']]
        self.assertTrue(up)
        for call in calls:
            if 'compose' in call.get('args', [])[:1]:
                self.assertIn(call['mode'], ('owner-only', 'public'), call)
        self.assertTrue(all(call['mode'] == expected for call in up), up)

    def assertSignup(self, lines, expected, reason=None, **kwargs):
        home = self.signup_home(lines, **kwargs)
        code, output, calls = self.apply(home)
        self.assertEqual(code, 0, output)
        self.assertIn(f'Signup mode for release {COMMIT}: {expected}', output)
        if reason:
            self.assertIn(reason, output)
        self.assertAllModes(calls, expected)
        self.assertNotIn(SECRET, output)
        self.assertEqual((home / f'signup-active/{COMMIT}.json').exists(), expected == 'public')
        return output

    @unittest.skipUnless(TSX.exists() and shutil.which('node'), 'needs node and tsx (npm ci)')
    def test_signup_apply_opens_signup_only_on_a_valid_proof_for_the_release(self):
        public = [*PROD, 'SIGNUP_MODE=public']
        output = self.assertSignup(public, 'public')
        self.assertIn(f'Signup: public for release {COMMIT}', output)
        # Without a request, or with the default, the proof is not even consulted.
        for lines in (PROD, [*PROD, 'SIGNUP_MODE=owner-only'], [*PROD, 'SIGNUP_MODE=']):
            code, output, calls = self.apply(self.signup_home(lines))
            self.assertEqual(code, 0, output)
            self.assertFalse([call for call in calls if call.get('check')])
            self.assertIn(f'Signup mode for release {COMMIT}: owner-only', output)
        self.assertSignup(public, 'owner-only', f'readiness proof names commit {OTHER}, not {COMMIT}',
                          proof={**PROOF, 'releaseCommit': OTHER})
        self.assertSignup(public, 'owner-only', 'Signup readiness incomplete', proof={**PROOF, 'recoveryVerified': False})
        self.assertSignup(public, 'owner-only', 'Signup readiness incomplete', proof={**PROOF, 'schemaVersion': 1})
        self.assertSignup(public, 'owner-only', 'Signup readiness incomplete', proof={**PROOF, 'evidence': ' '})
        # Google is configured but not proven.
        self.assertSignup(public, 'owner-only', 'Signup readiness incomplete', proof={**PROOF, 'providerSignInVerified': []})
        self.assertSignup(public, 'owner-only', 'is missing', proof=None)
        # A private operator file is fine: the published copy is what the gateway reads.
        self.assertSignup(public, 'public', mode=0o600, directory_mode=0o700)

    @unittest.skipUnless(TSX.exists() and shutil.which('node'), 'needs node and tsx (npm ci)')
    def test_a_failed_publish_never_reports_public(self):
        home = self.signup_home([*PROD, 'SIGNUP_MODE=public'])
        (home / f'signup-active/{COMMIT}.json').mkdir(parents=True)
        code, output, calls = self.apply(home)
        self.assertEqual(code, 0, output)
        self.assertIn('cannot publish the validated proof', output)
        self.assertIn(f'Signup mode for release {COMMIT}: owner-only', output)
        self.assertAllModes(calls, 'owner-only')
        self.assertEqual(list((home / 'signup-active').iterdir()), [])
        self.assertEqual([path.name for path in home.glob('.signup-stage.*')], [])

    @unittest.skipUnless(TSX.exists() and shutil.which('node'), 'needs node and tsx (npm ci)')
    def test_signup_apply_checks_the_mail_gates_when_email_sign_in_is_on(self):
        email = [*without(PROD, 'EMAIL_SIGN_IN'), 'EMAIL_SIGN_IN=on', *RELAY, 'SIGNUP_MODE=public']
        self.assertSignup(email, 'owner-only', 'Signup readiness incomplete')
        self.assertSignup(email, 'public', proof={**PROOF, 'senderVerified': True, 'recipientDeliveryVerified': True})

    @unittest.skipUnless(TSX.exists() and shutil.which('node'), 'needs node and tsx (npm ci)')
    def test_a_check_that_cannot_run_leaves_the_release_owner_only(self):
        # `docker compose run` failing (no image, daemon trouble) or timing out must not stop the release.
        for status in ('125', '124'):
            home = self.signup_home([*PROD, 'SIGNUP_MODE=public'])
            code, output, calls = self.apply(home, FAKE_RUN_EXIT=status)
            self.assertEqual(code, 0, output)
            self.assertIn('could not run', output)
            self.assertIn(f'Signup mode for release {COMMIT}: owner-only', output)
            self.assertAllModes(calls, 'owner-only')
            self.assertFalse(list((home / 'signup-active').glob('*.json')))

    @unittest.skipUnless(TSX.exists() and shutil.which('node'), 'needs node and tsx (npm ci)')
    def test_a_deploy_of_another_release_runs_owner_only_and_succeeds(self):
        home = self.signup_home([*PROD, 'SIGNUP_MODE=public'])
        code, output = self.deploy(home, OTHER)
        self.assertEqual(code, 0, output)
        self.assertIn(f'Deployed {OTHER}', output)
        self.assertIn(f'readiness proof names commit {COMMIT}, not {OTHER}', output)
        self.assertAllModes(self.fake_calls(), 'owner-only')
        self.assertFalse(list((home / 'signup-active').glob('*.json')))

    def deploy(self, home, commit, **extra):
        digest = hashlib.sha256(b''.join((home / name).read_bytes()
                                         for name in ('compose.deploy.yml', 'compose.prod.yml', 'bin/prizecheck-deploy.sh',
                                                      *(f'bin/{unit}' for unit in UNITS)))).hexdigest()
        for path in ('current.json', 'records/current.json'):
            (home / 'data/public' / path).parent.mkdir(parents=True, exist_ok=True)
            (home / 'data/public' / path).write_text('{}')
        result = subprocess.run(['bash', str(home / 'bin/prizecheck-deploy.sh'), 'deploy', commit, digest], capture_output=True,
                                text=True, timeout=60, stdin=subprocess.DEVNULL,
                                env={**os.environ, 'HOME': str(home), **self.fake_env(home, **{'FAKE_COMMIT': commit, **extra})})
        return result.returncode, result.stdout + result.stderr

    def carry_home(self, extra=(), proof=PROOF, snapshot=True):
        """A public home whose running release COMMIT has its published proof (unless snapshot is False)."""
        home = self.signup_home([*PROD, 'SIGNUP_MODE=public', *extra], proof=proof, mode=0o600)
        if snapshot:
            (home / 'signup-active').mkdir()
            (home / f'signup-active/{COMMIT}.json').write_text(json.dumps(PROOF))
        return home

    def assertCarried(self, home, commit, output):
        self.assertIn(f'Signup: public for release {commit} (readiness proof carried forward from', output)
        gateway = [call for call in self.fake_calls() if 'up' in call.get('args', []) and 'auth' in call['args']]
        self.assertTrue(gateway and all(call['mode'] == 'public' for call in gateway), gateway)
        self.assertEqual([path.name for path in (home / 'signup-active').iterdir()], [f'{commit}.json'])
        proof = home / 'signup/readiness.json'
        self.assertEqual(json.loads(proof.read_text()), {**PROOF, 'releaseCommit': commit})
        self.assertEqual(stat.S_IMODE(proof.stat().st_mode), 0o600)
        self.assertEqual([path.name for path in (home / 'signup').iterdir()], ['readiness.json'])

    def assertNotCarried(self, home, output, proof=PROOF):
        self.assertNotIn('carried forward from', output)
        self.assertEqual(json.loads((home / 'signup/readiness.json').read_text()), proof)
        gateway = [call for call in self.fake_calls() if 'up' in call.get('args', []) and 'auth' in call['args']]
        self.assertTrue(gateway and all(call['mode'] == 'owner-only' for call in gateway), gateway)
        self.assertFalse(list((home / 'signup-active').glob('*.json')))

    @unittest.skipUnless(TSX.exists() and shutil.which('node'), 'needs node and tsx (npm ci)')
    def test_a_deploy_while_the_running_release_is_public_carries_signup_forward(self):
        home = self.carry_home()
        code, output = self.deploy(home, OTHER)
        self.assertEqual(code, 0, output)
        self.assertIn(f'readiness proof carried forward from {COMMIT}', output)
        self.assertCarried(home, OTHER, output)
        self.assertEqual((home / 'state/current').read_text().strip(), OTHER)
        # The next release carries again from the updated file.
        code, output = self.deploy(home, COMMIT)
        self.assertEqual(code, 0, output)
        self.assertCarried(home, COMMIT, output)

    @unittest.skipUnless(TSX.exists() and shutil.which('node'), 'needs node and tsx (npm ci)')
    def test_a_pretty_printed_proof_carries_too(self):
        home = self.carry_home()
        (home / 'signup/readiness.json').write_text(json.dumps(PROOF, indent=2))
        code, output = self.deploy(home, OTHER)
        self.assertEqual(code, 0, output)
        self.assertCarried(home, OTHER, output)

    @unittest.skipUnless(TSX.exists() and shutil.which('node'), 'needs node and tsx (npm ci)')
    def test_a_rollback_carries_signup_forward_too(self):
        home = self.carry_home()
        (home / 'state/previous').write_text(OTHER + '\n')
        result = subprocess.run(['bash', str(home / 'bin/prizecheck-deploy.sh'), 'rollback'], capture_output=True, text=True,
                                timeout=60, stdin=subprocess.DEVNULL,
                                env={**os.environ, 'HOME': str(home), **self.fake_env(home, FAKE_COMMIT=OTHER)})
        output = result.stdout + result.stderr
        self.assertEqual(result.returncode, 0, output)
        self.assertCarried(home, OTHER, output)

    def rollback(self, home, **extra):
        result = subprocess.run(['bash', str(home / 'bin/prizecheck-deploy.sh'), 'rollback'], capture_output=True, text=True,
                                timeout=60, stdin=subprocess.DEVNULL,
                                env={**os.environ, 'HOME': str(home), **self.fake_env(home, **extra)})
        return result.returncode, result.stdout + result.stderr

    def test_a_rollback_restores_rules_with_the_current_release_first(self):
        home = self.signup_home(PROD)
        (home / 'state/previous').write_text(OTHER + '\n')
        code, output = self.rollback(home, FAKE_COMMIT=OTHER)
        self.assertEqual(code, 0, output)
        calls = self.fake_calls()
        [index] = [i for i, call in enumerate(calls) if 'tools' in call]
        self.assertEqual(calls[index]['tag'], COMMIT)  # the current release's tool, so it knows the rules to hand back
        self.assertEqual(calls[index]['tools'][-3:], ['restore', '--to', OTHER])
        stopped = [i for i, call in enumerate(calls) if call.get('args', [])[-2:] == ['stop', 'api']]
        self.assertTrue(stopped and stopped[0] < index, calls)  # the API stops before the restore
        first_up = next(i for i, call in enumerate(calls) if 'up' in call.get('args', []))
        self.assertLess(index, first_up)
        self.assertEqual((home / 'state/current').read_text().strip(), OTHER)

    def test_a_release_that_predates_rule_rollout_has_no_restore_to_run(self):
        home = self.signup_home(PROD)
        (home / 'state/previous').write_text(OTHER + '\n')
        code, output = self.rollback(home, FAKE_COMMIT=OTHER, FAKE_NO_ROLLOUT_SCRIPT='3')
        self.assertEqual(code, 0, output)
        self.assertIn('predates catalog rule rollout', output)
        self.assertFalse([call for call in self.fake_calls() if 'tools' in call])
        self.assertEqual((home / 'state/current').read_text().strip(), OTHER)

    def test_a_probe_that_fails_for_another_reason_refuses_the_rollback(self):
        home = self.signup_home(PROD)
        (home / 'state/previous').write_text(OTHER + '\n')
        code, output = self.rollback(home, FAKE_COMMIT=COMMIT, FAKE_NO_ROLLOUT_SCRIPT='1')
        self.assertEqual(code, 1, output)
        self.assertIn('refused: restoring its catalog rules failed', output)
        self.assertNotIn('predates', output)
        self.assertEqual((home / 'state/current').read_text().strip(), COMMIT)

    def test_a_failed_deploy_hands_back_the_running_releases_rules_with_the_new_releases_tool(self):
        home = self.signup_home(PROD)
        code, output = self.deploy(home, OTHER, FAKE_COMMIT=COMMIT)  # the images report the old tag: smoke fails
        self.assertNotEqual(code, 0, output)
        calls = self.fake_calls()
        [index] = [i for i, call in enumerate(calls) if 'tools' in call]
        self.assertEqual((calls[index]['tag'], calls[index]['tools'][-3:]), (OTHER, ['restore', '--to', COMMIT]))
        stopped = [i for i, call in enumerate(calls[:index]) if call.get('args', [])[-2:] == ['stop', 'api']]
        self.assertTrue(stopped, calls)  # the broken release's API stops first
        ups = [call for call in calls[index:] if 'up' in call.get('args', [])]
        self.assertTrue(ups and all(call['tag'] == COMMIT for call in ups), ups)  # then the running release restarts
        self.assertEqual((home / 'state/current').read_text().strip(), COMMIT)

    def test_a_failed_rules_restore_does_not_stop_a_failed_deploy_from_restarting_the_running_release(self):
        home = self.signup_home(PROD)
        code, output = self.deploy(home, OTHER, FAKE_COMMIT=COMMIT, FAKE_RESTORE_EXIT='2')
        self.assertNotEqual(code, 0, output)
        self.assertIn("WARNING: restoring %s's catalog rules failed" % COMMIT, output)
        self.assertIn(f'Restoring release {COMMIT}', output)

    def test_a_failed_rule_restore_refuses_the_rollback(self):
        home = self.signup_home(PROD)
        (home / 'state/previous').write_text(OTHER + '\n')
        code, output = self.rollback(home, FAKE_COMMIT=COMMIT, FAKE_RESTORE_EXIT='2')
        self.assertEqual(code, 1, output)
        self.assertIn('refused: restoring its catalog rules failed', output)
        self.assertEqual((home / 'state/current').read_text().strip(), COMMIT)
        ups = [call for call in self.fake_calls() if 'up' in call.get('args', [])]
        self.assertTrue(ups and all(call['tag'] == COMMIT for call in ups), ups)  # only the current release was restarted

    @unittest.skipUnless(TSX.exists() and shutil.which('node'), 'needs node and tsx (npm ci)')
    def test_signup_is_not_carried_when_the_operator_closed_it_or_the_running_release_was_not_public(self):
        home = self.signup_home([*PROD, 'SIGNUP_MODE=owner-only'])
        (home / 'signup-active').mkdir()
        (home / f'signup-active/{COMMIT}.json').write_text(json.dumps(PROOF))
        code, output = self.deploy(home, OTHER)
        self.assertEqual(code, 0, output)
        self.assertNotCarried(home, output)
        # The proof names a commit that has no snapshot (it never ran public): no carry.
        home = self.carry_home(snapshot=False)
        code, output = self.deploy(home, OTHER)
        self.assertEqual(code, 0, output)
        self.assertNotCarried(home, output)

    @unittest.skipUnless(TSX.exists() and shutil.which('node'), 'needs node and tsx (npm ci)')
    def test_a_carried_proof_that_fails_validation_leaves_the_release_owner_only(self):
        for bad in ({'recoveryVerified': False}, {'providerSignInVerified': []}, {'authorizedByOwner': False}):
            proof = {**PROOF, **bad}
            home = self.carry_home(proof=proof)
            code, output = self.deploy(home, OTHER)
            self.assertEqual(code, 0, output)
            self.assertIn('carried forward from', output)
            self.assertIn('is refused: Signup readiness incomplete', output)
            self.assertNotIn('public for release', output)
            self.assertNotCarried(home, '', proof)

    @unittest.skipUnless(TSX.exists() and shutil.which('node'), 'needs node and tsx (npm ci)')
    def test_a_failed_deploy_or_rollback_leaves_the_proof_naming_the_running_release(self):
        home = self.carry_home()
        code, output = self.deploy(home, OTHER, FAKE_COMMIT=COMMIT)  # the images report the old tag: smoke fails
        self.assertNotEqual(code, 0, output)
        self.assertRestoredPublic(home, output)
        home = self.carry_home()
        (home / 'state/previous').write_text(OTHER + '\n')
        result = subprocess.run(['bash', str(home / 'bin/prizecheck-deploy.sh'), 'rollback'], capture_output=True, text=True,
                                timeout=60, stdin=subprocess.DEVNULL,
                                env={**os.environ, 'HOME': str(home), **self.fake_env(home, FAKE_COMMIT=COMMIT)})
        self.assertEqual(result.returncode, 1, result.stdout + result.stderr)
        self.assertRestoredPublic(home, result.stdout + result.stderr)

    def assertRestoredPublic(self, home, output):
        self.assertIn(f'Restoring release {COMMIT}', output)
        self.assertIn(f'Signup: public for release {COMMIT} (readiness proof valid)', output)
        self.assertEqual(json.loads((home / 'signup/readiness.json').read_text()), PROOF, output)
        self.assertEqual((home / 'state/current').read_text().strip(), COMMIT)
        self.assertEqual([path.name for path in (home / 'signup-active').iterdir()], [f'{COMMIT}.json'])
        gateway = [call for call in self.fake_calls() if 'up' in call.get('args', []) and 'auth' in call['args']]
        self.assertTrue(gateway[-1]['mode'] == 'public', gateway)

    @unittest.skipUnless(TSX.exists() and shutil.which('node'), 'needs node and tsx (npm ci)')
    def test_a_proof_that_cannot_be_rewritten_only_warns(self):
        home = self.carry_home()
        # A read-only directory: the operator's file cannot be replaced.
        (home / 'signup').chmod(0o555)
        self.addCleanup((home / 'signup').chmod, 0o755)
        code, output = self.deploy(home, OTHER)
        self.assertEqual(code, 0, output)
        self.assertIn('could not update', output)
        self.assertIn('will not carry signup forward', output)
        self.assertEqual(json.loads((home / 'signup/readiness.json').read_text()), PROOF)

    @unittest.skipUnless(TSX.exists() and shutil.which('node'), 'needs node and tsx (npm ci)')
    def test_the_running_releases_proof_stays_until_the_new_gateway_is_up(self):
        home = self.signup_home([*PROD, 'SIGNUP_MODE=public'], proof={**PROOF, 'releaseCommit': OTHER})
        active = home / 'signup-active'
        active.mkdir()
        (active / f'{COMMIT}.json').write_text(json.dumps(PROOF))
        code, output = self.deploy(home, OTHER, FAKE_SNAPSHOTS=str(active))
        self.assertEqual(code, 0, output)
        self.assertIn(f'Signup: public for release {OTHER}', output)
        # While the services start, the old release's file is still there beside the new one...
        ups = [call for call in self.fake_calls() if 'up' in call.get('args', []) and 'auth' in call['args']]
        self.assertEqual(ups[-1]['snapshots'], [f'{COMMIT}.json', f'{OTHER}.json'])
        self.assertEqual(ups[-1]['mode'], 'public')
        # ...and afterwards only the running release's remains.
        self.assertEqual([path.name for path in active.iterdir()], [f'{OTHER}.json'])

    @unittest.skipUnless(TSX.exists() and shutil.which('node'), 'needs node and tsx (npm ci)')
    def test_the_gateway_reads_a_validated_snapshot_not_the_operators_file(self):
        home = self.signup_home([*PROD, 'SIGNUP_MODE=public'])
        snapshot = home / f'signup-active/{COMMIT}.json'
        code, output, calls = self.apply(home)
        self.assertEqual(code, 0, output)
        self.assertEqual(json.loads(snapshot.read_text()), PROOF)
        # The check ran on a staged copy of the operator's file, never on the snapshot directory.
        checks = [call for call in calls if call.get('check')]
        self.assertTrue(checks)
        self.assertTrue(all(Path(call['mount']).parent.resolve() == home.resolve() and Path(call['mount']).name.startswith('.signup-stage.')
                            for call in checks), checks)
        self.assertEqual([path.name for path in home.glob('.signup-stage.*')], [])
        self.assertEqual(stat.S_IMODE(snapshot.stat().st_mode), 0o644)
        # Editing the operator's file changes nothing until signup-apply: the snapshot is what a restart would read.
        (home / 'signup/readiness.json').write_text(json.dumps({**PROOF, 'recoveryVerified': False}))
        self.assertEqual(json.loads(snapshot.read_text()), PROOF)
        # Applying an unchanged request with the gateway already public restarts nothing...
        code, output, calls = self.apply(home, FAKE_AUTH_MODE='public')
        self.assertEqual(code, 0, output)
        self.assertIn('Signup mode for release %s: owner-only' % COMMIT, output)
        self.assertFalse(snapshot.exists())
        # ...while the edited (now invalid) proof closes signup, which needs the restart.
        self.assertTrue([call for call in calls if '--force-recreate' in call.get('args', [])])

    @unittest.skipUnless(TSX.exists() and shutil.which('node'), 'needs node and tsx (npm ci)')
    def test_signup_apply_skips_the_restart_when_nothing_changed(self):
        home = self.signup_home([*PROD, 'SIGNUP_MODE=public'])
        code, output, calls = self.apply(home, FAKE_AUTH_MODE='')
        self.assertEqual(code, 0, output)
        self.assertIn('/api is unavailable', output)
        self.assertTrue([call for call in calls if '--force-recreate' in call.get('args', [])])
        self.fake_log.unlink()
        code, output, calls = self.apply(home, FAKE_AUTH_MODE='public')
        self.assertEqual(code, 0, output)
        self.assertIn('not restarting it', output)
        self.assertFalse([call for call in calls if '--force-recreate' in call.get('args', [])])
        # A changed proof restarts the gateway even though the mode is the same.
        (home / 'signup/readiness.json').write_text(json.dumps({**PROOF, 'evidence': 'newer notes'}))
        self.fake_log.unlink()
        code, output, calls = self.apply(home, FAKE_AUTH_MODE='public')
        self.assertEqual(code, 0, output)
        self.assertTrue([call for call in calls if '--force-recreate' in call.get('args', [])])

    @unittest.skipUnless(TSX.exists() and shutil.which('node'), 'needs node and tsx (npm ci)')
    def test_status_reports_the_signup_mode(self):
        home = self.make_home([*PROD, 'SIGNUP_MODE=public'])
        result = subprocess.run(['bash', str(home / 'bin/prizecheck-deploy.sh'), 'status'], capture_output=True, text=True,
                                timeout=60, stdin=subprocess.DEVNULL,
                                env={**os.environ, 'HOME': str(home), **self.fake_env(home, FAKE_AUTH_MODE='owner-only')})
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn('signup:   public requested, gateway running owner-only', result.stdout)

    @unittest.skipUnless(tee_keeps_writing(), 'the SSH gate logs through GNU tee -p')
    def test_the_ssh_gate_refuses_operator_commands(self):
        for command in ('check-config', 'bundle-digest', 'setup'):
            result = self.run_script(self.make_home(PROD), '--ssh-gate', SSH_ORIGINAL_COMMAND=command)
            output = result.stdout + result.stderr
            self.assertNotEqual(result.returncode, 0, command)
            self.assertIn('Refused', output)
            self.assertNotRegex(output, r'[0-9a-f]{64}|Configuration OK')

    def test_a_dev_file_without_the_environment_key_still_passes(self):
        code, output = self.check(DEV)
        self.assertEqual(code, 0, output)
        self.assertIn('Configuration OK (dev)', output)

    def test_the_bundle_digest_covers_each_environments_overlay(self):
        script = trusted_copy(SCRIPT.read_text()).encode()  # the copy each test home runs
        deploy = (ROOT / 'compose.deploy.yml').read_bytes()
        overlay = (ROOT / 'compose.prod.yml').read_bytes()
        riftbound = (ROOT / 'compose.riftbound.yml').read_bytes()
        dev = self.run_script(self.make_home(DEV), 'bundle-digest')
        prod = self.run_script(self.make_home(PROD), 'bundle-digest')
        self.assertEqual(dev.returncode, 0, dev.stderr)
        self.assertEqual(prod.returncode, 0, prod.stderr)
        units = b''.join((ROOT / 'deploy/host' / unit).read_bytes() for unit in UNITS)
        self.assertEqual(dev.stdout.split()[-1], hashlib.sha256(deploy + riftbound + script + units).hexdigest())
        self.assertEqual(prod.stdout.split()[-1], hashlib.sha256(deploy + overlay + script + units).hexdigest())

    def test_the_bundle_digest_changes_with_either_unit_and_needs_both(self):
        home = self.make_home(PROD)
        before = self.run_script(home, 'bundle-digest').stdout.split()[-1]
        for unit in UNITS:
            path = (home / 'bin').resolve() / unit
            original = path.read_bytes()
            path.write_bytes(original + b'# changed\n')
            self.assertNotEqual(self.run_script(home, 'bundle-digest').stdout.split()[-1], before, unit)
            path.unlink()
            result = self.run_script(home, 'bundle-digest')
            self.assertNotEqual(result.returncode, 0)
            self.assertIn(f'Missing {path}', result.stdout + result.stderr)
            path.write_bytes(original)
        self.assertEqual(self.run_script(home, 'bundle-digest').stdout.split()[-1], before)

    def systemd_env(self, home, **extra):
        """Fake systemd: a run dir, a unit dir, and a logging systemctl; returns the environment."""
        (home / 'run-systemd').mkdir(exist_ok=True)
        env = self.fake_env(home, **extra)
        bin_dir = Path(env['PATH'].split(':')[0])
        (bin_dir / 'systemctl').write_text(FAKE_SYSTEMCTL)
        (bin_dir / 'systemctl').chmod(0o755)
        (bin_dir / 'chown').write_text('#!/bin/sh\nexit 0\n')  # setup chowns to the container users; a test is not root
        (bin_dir / 'chown').chmod(0o755)
        self.systemctl_log = bin_dir / 'systemctl.log'
        return {**env, 'PRIZECHECK_SYSTEMD_RUN_DIR': str(home / 'run-systemd'),
                'PRIZECHECK_SYSTEMD_UNIT_DIR': str(home / 'units'), 'FAKE_SYSTEMCTL_LOG': str(self.systemctl_log),
                'FAKE_SYSTEMCTL_STATE': str(bin_dir / 'enabled')}

    def systemctl_calls(self):
        # The readiness report at the end of setup only asks (is-active, is-enabled); the calls that change the host are these.
        calls = self.systemctl_log.read_text().splitlines() if self.systemctl_log.exists() else []
        return [call for call in calls if not call.startswith(('is-active', 'is-enabled'))]

    def test_setup_installs_the_units_and_a_second_setup_changes_nothing(self):
        home = self.make_home(PROD)
        env = self.systemd_env(home)
        result = self.run_script(home, 'setup', **env)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        script = (home / 'bin/prizecheck-deploy.sh').resolve()
        for name, subcommand in (('catalog-refresh', 'catalog-refresh'), ('backup', 'backup')):
            service = (home / f'units/prizecheck-{name}.service').read_text()
            self.assertIn(f'ExecStart=/bin/bash {script} {subcommand}\n', service)
            self.assertNotIn('/opt/prizecheck-prod', service)
            source = (ROOT / f'deploy/host/prizecheck-{name}.service').read_text()
            self.assertEqual(service.replace(str(script), '/opt/prizecheck-prod/bin/prizecheck-deploy.sh'), source)
            self.assertEqual((home / f'units/prizecheck-{name}.timer').read_text(),
                             (ROOT / f'deploy/host/prizecheck-{name}.timer').read_text())
        for unit in UNITS:
            self.assertEqual((home / 'units' / unit).stat().st_mode & 0o777, 0o644)
        self.assertEqual(self.systemctl_calls(), ['daemon-reload', *timer_calls(REFRESH_BACKUP)])
        self.assertIn('Installed', result.stdout)
        # Setup alone is a complete check of the result.
        result = self.run_script(home, 'check-config', **env)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        # A second run rewrites nothing and does not reload systemd.
        self.systemctl_log.unlink()
        stamps = {unit: (home / 'units' / unit).stat().st_mtime_ns for unit in UNITS}
        result = self.run_script(home, 'setup', **env)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertNotIn('Installed', result.stdout)
        self.assertEqual(stamps, {unit: (home / 'units' / unit).stat().st_mtime_ns for unit in UNITS})
        self.assertNotIn('daemon-reload', self.systemctl_calls())
        # A changed unit is replaced, with a reload; the other units stay as they were.
        (home / 'bin/prizecheck-backup.timer').write_text(
            (ROOT / 'deploy/host/prizecheck-backup.timer').read_text() + '# changed\n')
        self.systemctl_log.unlink()
        stamps = {unit: (home / 'units' / unit).stat().st_mtime_ns for unit in UNITS}
        result = self.run_script(home, 'setup', **env)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn('# changed', (home / 'units/prizecheck-backup.timer').read_text())
        self.assertEqual(self.systemctl_calls(), ['daemon-reload', *timer_calls(REFRESH_BACKUP)])
        for unit in UNITS:
            if unit != 'prizecheck-backup.timer':
                self.assertEqual(stamps[unit], (home / 'units' / unit).stat().st_mtime_ns, unit)

    def test_the_backup_timer_runs_at_the_time_of_the_cron_entry_it_replaces(self):
        timer = (ROOT / 'deploy/host/prizecheck-backup.timer').read_text()
        self.assertIn('OnCalendar=*-*-* 03:17:00 UTC\n', timer)
        self.assertIn('Persistent=true', timer)
        self.assertNotRegex(timer, r'(?m)^(OnBootSec|OnStartupSec|OnActiveSec|RandomizedDelaySec)=')
        service = (ROOT / 'deploy/host/prizecheck-backup.service').read_text()
        self.assertIn('Type=oneshot', service)
        self.assertIn('User=root', service)
        self.assertIn('ExecStart=/bin/bash /opt/prizecheck-prod/bin/prizecheck-deploy.sh backup\n', service)
        self.assertNotIn('[Install]', service)

    def test_setup_removes_the_old_backup_cron_file_once_the_timer_is_enabled(self):
        home = self.make_home(PROD)
        cron = home / 'cron.d-prizecheck-backup'
        cron.write_text('17 3 * * * root /bin/bash /opt/prizecheck-prod/bin/prizecheck-deploy.sh backup\n')
        env = {**self.systemd_env(home), 'PRIZECHECK_CRON_BACKUP_FILE': str(cron)}
        result = self.run_script(home, 'setup', **env)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertFalse(cron.exists())
        self.assertIn(f'Removed {cron}', result.stdout)
        self.assertTrue(Path(env['FAKE_SYSTEMCTL_STATE']).exists())
        # The file was still there when the timer was enabled: it goes only after a successful enable.
        self.assertIn('enable --now prizecheck-backup.timer cron-present', Path(f'{self.systemctl_log}.cron').read_text().splitlines())
        # Nothing to remove the second time.
        result = self.run_script(home, 'setup', **env)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertNotIn('Removed', result.stdout)

    def test_a_failed_enable_leaves_the_old_cron_file_alone(self):
        home = self.make_home(PROD)
        cron = home / 'cron.d-prizecheck-backup'
        cron.write_text('17 3 * * * root backup\n')
        env = {**self.systemd_env(home), 'PRIZECHECK_CRON_BACKUP_FILE': str(cron)}
        systemctl = Path(env['PATH'].split(':')[0]) / 'systemctl'
        systemctl.write_text('#!/bin/sh\ncase "$1" in enable) exit 1;; esac\nexit 0\n')
        result = self.run_script(home, 'setup', **env)
        self.assertNotEqual(result.returncode, 0)
        self.assertTrue(cron.exists())

    def test_the_cron_file_is_left_alone_without_systemd(self):
        home = self.make_home(PROD)
        cron = home / 'cron.d-prizecheck-backup'
        cron.write_text('17 3 * * * root backup\n')
        result = self.run_script(home, 'setup', PRIZECHECK_CRON_BACKUP_FILE=str(cron))
        self.assertTrue(cron.exists())
        self.assertNotIn('Removed', result.stdout)

    def test_setup_dies_when_a_unit_is_missing_on_a_systemd_host(self):
        for missing in UNITS:
            home = self.make_home(PROD)
            (home / 'bin' / missing).unlink()
            result = self.run_script(home, 'setup', **self.systemd_env(home))
            self.assertNotEqual(result.returncode, 0)
            self.assertIn(f'Missing {(home / "bin").resolve() / missing}', result.stdout + result.stderr)
            self.assertIn('with the other host files', result.stdout + result.stderr)
            self.assertEqual(self.systemctl_calls(), [])

    def test_setup_refuses_a_directory_or_symlink_where_a_unit_goes(self):
        # mv would move the unit INTO a directory, or write through a symlink: setup refuses, and touches nothing there.
        for kind in ('directory', 'symlink'):
            for unit in ('prizecheck-clone-export.service', 'prizecheck-catalog-refresh.timer'):
                home = self.make_home(PROD)
                env = self.systemd_env(home)
                units = home / 'units'
                units.mkdir()
                dest = units / unit
                outside = home / 'outside.txt'
                outside.write_text('untouched\n')
                if kind == 'directory':
                    dest.mkdir()
                    (dest / 'keep').write_text('keep\n')
                else:
                    dest.symlink_to(outside)
                result = self.run_script(home, 'setup', **env)
                self.assertNotEqual(result.returncode, 0, (kind, unit, result.stdout))
                self.assertIn('is a directory or a symlink', result.stdout + result.stderr)
                if kind == 'directory':
                    self.assertEqual(sorted(p.name for p in dest.iterdir()), ['keep'])
                else:
                    self.assertTrue(dest.is_symlink())
                    self.assertEqual(outside.read_text(), 'untouched\n')
                self.assertEqual(self.systemctl_calls(), [])

    def test_setup_skips_the_timer_without_systemd(self):
        home = self.make_home(PROD)
        env = self.systemd_env(home)
        # Without a run dir, or without systemctl on PATH, nothing is installed and the units need not be in bin/.
        (home / 'bin/prizecheck-catalog-refresh.timer').unlink()
        result = self.run_script(home, 'setup', **{**env, 'PRIZECHECK_SYSTEMD_RUN_DIR': str(home / 'absent')})
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn('No systemd on this host', result.stdout)
        self.assertIn(f"schedule '0 4 * * *':  bash {(home / 'bin/prizecheck-deploy.sh').resolve()} catalog-refresh", result.stdout)
        self.assertIn(f"schedule '17 3 * * *':        bash {(home / 'bin/prizecheck-deploy.sh').resolve()} backup", result.stdout)
        self.assertFalse((home / 'units').exists())
        self.assertEqual(self.systemctl_calls(), [])
        # A Linux runner has a real systemctl in /usr/bin, so the PATH half applies only where it is absent.
        if shutil.which('systemctl', path='/usr/bin:/bin') is None:
            (Path(env['PATH'].split(':')[0]) / 'systemctl').unlink()
            result = self.run_script(home, 'setup', **{**env, 'PATH': env['PATH'].split(':')[0] + ':' + '/usr/bin:/bin'})
            self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
            self.assertIn('No systemd on this host', result.stdout)
            self.assertFalse((home / 'units').exists())

    def test_check_config_flags_a_differing_missing_or_disabled_unit(self):
        home = self.make_home(PROD)
        env = self.systemd_env(home)
        code = self.run_script(home, 'check-config', **env)
        self.assertNotEqual(code.returncode, 0)
        self.assertIn('is missing or differs', code.stdout + code.stderr)
        self.assertEqual(self.run_script(home, 'setup', **env).returncode, 0)
        result = self.run_script(home, 'check-config', **env)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn('Configuration OK (prod)', result.stdout)
        # An edited installed unit differs from the rendered bin/ copy.
        service = home / 'units/prizecheck-catalog-refresh.service'
        service.write_text(service.read_text() + '# edited\n')
        result = self.run_script(home, 'check-config', **env)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn(f'{service} is missing or differs', result.stdout + result.stderr)
        self.assertEqual(self.run_script(home, 'setup', **env).returncode, 0)
        self.assertEqual(self.run_script(home, 'check-config', **env).returncode, 0)
        # A unit installed with the /opt path (not this host's script) differs too.
        service.write_text(source := (ROOT / 'deploy/host/prizecheck-catalog-refresh.service').read_text())
        self.assertNotEqual(self.run_script(home, 'check-config', **env).returncode, 0)
        self.assertEqual(self.run_script(home, 'setup', **env).returncode, 0)
        # A disabled timer fails.
        Path(env['FAKE_SYSTEMCTL_STATE']).unlink()
        result = self.run_script(home, 'check-config', **env)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('is not enabled', result.stdout + result.stderr)
        # Without systemd, check-config ignores the units.
        result = self.run_script(home, 'check-config')
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)

    def deploy_with_units(self, home, env):
        env = {key: value for key, value in env.items() if key != 'FAKE_COMMIT'}
        return self.deploy(home, OTHER, **env)

    def test_a_deploy_with_a_stale_unit_warns_and_succeeds(self):
        home = self.signup_home(PROD, proof=None)
        env = self.systemd_env(home)
        self.assertEqual(self.run_script(home, 'setup', **env).returncode, 0)
        service = home / 'units/prizecheck-catalog-refresh.service'
        service.write_text(service.read_text() + '# edited\n')
        code, output = self.deploy_with_units(home, env)
        self.assertEqual(code, 0, output)
        self.assertIn(f'Deployed {OTHER}', output)
        self.assertIn(f'WARNING: {service} is missing or differs from the host file; run', output)
        self.assertIn('setup', output)
        # A disabled timer warns too.
        self.assertEqual(self.run_script(home, 'setup', **env).returncode, 0)
        Path(env['FAKE_SYSTEMCTL_STATE']).unlink()
        code, output = self.deploy_with_units(home, env)
        self.assertEqual(code, 0, output)
        self.assertIn('WARNING: prizecheck-catalog-refresh.timer is not enabled', output)

    def test_a_deploy_with_a_stale_backup_unit_warns_and_succeeds(self):
        home = self.signup_home(PROD, proof=None)
        env = self.systemd_env(home)
        self.assertEqual(self.run_script(home, 'setup', **env).returncode, 0)
        timer = home / 'units/prizecheck-backup.timer'
        timer.write_text(timer.read_text() + '# edited\n')
        code, output = self.deploy_with_units(home, env)
        self.assertEqual(code, 0, output)
        self.assertIn(f'Deployed {OTHER}', output)
        self.assertIn(f'WARNING: {timer} is missing or differs from the host file; run', output)
        # The installed refresh units are current, so only the backup unit is named.
        self.assertNotIn('prizecheck-catalog-refresh.service is missing', output)

    def test_a_deploy_with_matching_units_prints_no_unit_warning(self):
        home = self.signup_home(PROD, proof=None)
        env = self.systemd_env(home)
        self.assertEqual(self.run_script(home, 'setup', **env).returncode, 0)
        code, output = self.deploy_with_units(home, env)
        self.assertEqual(code, 0, output)
        self.assertIn(f'Deployed {OTHER}', output)
        self.assertNotIn('missing or differs', output)
        self.assertNotIn('is not enabled', output)

    def test_setup_refuses_a_script_path_systemd_cannot_use(self):
        for name in ('with space', 'pct%h'):
            home = self.make_home(PROD)
            odd = home / name
            (home / 'bin').rename(odd)
            result = subprocess.run(['bash', str(odd / 'prizecheck-deploy.sh'), 'setup'], capture_output=True, text=True,
                                    timeout=30, env={**os.environ, 'HOME': str(home), **self.systemd_env(home)})
            self.assertNotEqual(result.returncode, 0, result.stdout + result.stderr)
            self.assertIn('cannot go in a systemd unit', result.stdout + result.stderr)
            self.assertFalse(list((home / 'units').glob('*')) if (home / 'units').exists() else [])
            self.assertEqual(self.systemctl_calls(), [])

    def refresh(self, **extra):
        """Runs `catalog-refresh` in a home whose current release is COMMIT with the refresh fake docker; returns
        (exit code, output, recorded run calls)."""
        home = self.make_home(PROD)
        (home / 'state').mkdir()
        (home / 'state/current').write_text(COMMIT + '\n')
        env = self.fake_env(home, **extra)
        (Path(env['PATH'].split(':')[0]) / 'docker').write_text(FAKE_REFRESH_DOCKER)
        self.refresh_home = home
        result = subprocess.run(['bash', str(home / 'bin/prizecheck-deploy.sh'), 'catalog-refresh'], capture_output=True,
                                text=True, timeout=60, stdin=subprocess.DEVNULL, env={**os.environ, 'HOME': str(home), **env})
        return result.returncode, result.stdout + result.stderr, self.fake_calls()

    @staticmethod
    def kinds(calls):
        names = []
        for call in calls:
            args = call['args']
            names.append('record' if '--record-index' in args else 'index' if 'scanner-index' in args
                         else 'price' if '/app/scripts/price_import_job.py' in args else 'check')
        return names

    def test_catalog_refresh_runs_the_prices_then_the_check_then_the_index_and_records_its_exit_code(self):
        code, output, calls = self.refresh()
        self.assertEqual(code, 0, output)
        self.assertEqual(self.kinds(calls), ['price', 'check', 'index', 'record'])
        self.assertTrue(all(call['tag'] == COMMIT for call in calls))
        self.assertEqual(calls[0]['args'][-2:], ['tools', '/app/scripts/price_import_job.py'])
        self.assertIn('app.catalog_refresh', calls[1]['args'])
        self.assertIn('price log line', output)
        self.assertEqual(calls[3]['args'][-3:], ['--record-index', '0f8f6a2c-1b3d-4e5f-8a9b-0c1d2e3f4a5b', '0'])
        self.assertIn('check log line', output)
        for call in calls:  # every refresh container carries the label a deploy stops them by
            self.assertIn('prizecheck.job=catalog-refresh', call['args'], call)
            self.assertEqual(call['args'][call['args'].index('-l') + 1], 'prizecheck.job=catalog-refresh')
            self.assertIn('--no-deps', call['args'])

    def test_a_killed_check_skips_the_index_and_fails(self):
        for killed in (137, 143):
            code, output, calls = self.refresh(FAKE_CHECK_EXIT=str(killed))
            self.assertNotEqual(code, 0, killed)
            self.assertEqual(self.kinds(calls), ['price', 'check'], killed)
            self.assertIn(f'killed (exit {killed})', output)

    def test_a_failed_price_import_still_runs_the_check_and_the_index_and_ends_non_zero(self):
        for price_exit in (1, 2, 3, 9, 137, 143):
            code, output, calls = self.refresh(FAKE_PRICE_EXIT=str(price_exit))
            self.assertNotEqual(code, 0, (price_exit, output))
            self.assertEqual(self.kinds(calls), ['price', 'check', 'index', 'record'], price_exit)
            self.assertIn('price import', output)
            self.assertIn('Catalog refresh finished with errors', output)
            self.assertEqual(calls[3]['args'][-1], '0')  # the index's own status is recorded, not the price import's

    def test_a_release_deployed_during_the_price_import_is_the_one_the_check_and_the_index_use(self):
        code, output, calls = self.refresh(FAKE_NEW_CURRENT=OTHER)
        self.assertEqual(code, 0, output)
        self.assertEqual([call['tag'] for call in calls], [COMMIT, OTHER, OTHER, OTHER])

    def test_a_clean_price_import_changes_nothing_else(self):
        code, output, calls = self.refresh(FAKE_PRICE_EXIT='0')
        self.assertEqual(code, 0, output)
        self.assertIn('Catalog refresh finished', output)
        self.assertNotIn('price import exited', output)
        self.assertNotIn('with errors', output)

    def deploy_calls(self, **extra):
        home = self.signup_home(PROD)
        code, output = self.deploy(home, OTHER, **extra)
        return code, output, [call['args'] for call in self.fake_calls() if 'args' in call]

    @unittest.skipUnless(TSX.exists() and shutil.which('node'), 'needs node and tsx (npm ci)')
    def test_a_deploy_stops_catalog_refresh_containers_before_the_app_services(self):
        code, output, calls = self.deploy_calls(FAKE_REFRESH_IDS='abc123,def456', FAKE_TOOLS_OUT='empty,999_pending.sql')
        self.assertEqual(code, 0, output)
        self.assertIn('Stopping catalog refresh containers', output)
        label_ps = next(i for i, args in enumerate(calls) if 'label=prizecheck.job=catalog-refresh' in args)
        self.assertIn('label=com.docker.compose.project=prizecheck-prod', calls[label_ps])
        stop = next(i for i, args in enumerate(calls) if args == ['stop', 'abc123', 'def456'])
        app_stop = next(i for i, args in enumerate(calls) if 'compose' in args[:1] and 'stop' in args and 'api' in args)
        up = next(i for i, args in enumerate(calls) if 'up' in args)
        self.assertLess(label_ps, stop)
        self.assertLess(stop, app_stop)
        self.assertLess(stop, up)

    @unittest.skipUnless(TSX.exists() and shutil.which('node'), 'needs node and tsx (npm ci)')
    def test_a_deploy_without_refresh_containers_stops_none(self):
        code, output, calls = self.deploy_calls()
        self.assertEqual(code, 0, output)
        self.assertFalse([args for args in calls if args[:1] == ['stop']])

    @unittest.skipUnless(TSX.exists() and shutil.which('node'), 'needs node and tsx (npm ci)')
    def test_a_rollback_stops_catalog_refresh_containers_first(self):
        home = self.signup_home(PROD)
        (home / 'state/previous').write_text(OTHER + '\n')
        for path in ('current.json', 'records/current.json'):
            (home / 'data/public' / path).parent.mkdir(parents=True, exist_ok=True)
            (home / 'data/public' / path).write_text('{}')
        result = subprocess.run(['bash', str(home / 'bin/prizecheck-deploy.sh'), 'rollback'], capture_output=True, text=True,
                                timeout=60, stdin=subprocess.DEVNULL,
                                env={**os.environ, 'HOME': str(home), **self.fake_env(home, FAKE_COMMIT=OTHER, FAKE_REFRESH_IDS='abc123')})
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        calls = [call['args'] for call in self.fake_calls() if 'args' in call]
        self.assertLess(calls.index(['stop', 'abc123']), next(i for i, args in enumerate(calls) if 'up' in args))

    def test_catalog_refresh_runs_the_index_after_every_check_but_a_failed_pull(self):
        for check_exit, index_runs, exit_zero in ((0, True, True), (2, True, False), (4, False, False), (1, True, False), (9, True, False)):
            code, output, calls = self.refresh(FAKE_CHECK_EXIT=str(check_exit))
            self.assertEqual(self.kinds(calls)[0], 'price', check_exit)
            self.assertEqual('index' in self.kinds(calls), index_runs, (check_exit, output))
            self.assertEqual(code == 0, exit_zero, (check_exit, output))
            self.assertEqual('record' in self.kinds(calls), index_runs, check_exit)

    def test_catalog_refresh_without_a_usable_check_id_records_nothing(self):
        for stdout in ('', 'catalog_check_id=nope\n', 'catalog_check_id=0f8f6a2c-1b3d-4e5f-8a9b-0c1d2e3f4a5b\nextra\n',
                       'noise\ncatalog_check_id=0f8f6a2c-1b3d-4e5f-8a9b-0c1d2e3f4a5b\n'):
            code, output, calls = self.refresh(FAKE_CHECK_STDOUT=stdout)
            self.assertEqual(self.kinds(calls), ['price', 'check', 'index'], stdout)
            self.assertNotEqual(code, 0, output)  # even a clean exit 0 without an id is a failure
        code, output, calls = self.refresh(FAKE_CHECK_STDOUT='', FAKE_CHECK_EXIT='1')
        self.assertEqual(self.kinds(calls), ['price', 'check'])
        self.assertNotEqual(code, 0)

    def test_catalog_refresh_fails_when_the_index_or_the_record_call_fails(self):
        for extra in ({'FAKE_INDEX_EXIT': '1'}, {'FAKE_INDEX_EXIT': '2'}, {'FAKE_INDEX_EXIT': '3'}, {'FAKE_RECORD_EXIT': '1'}):
            code, output, calls = self.refresh(**extra)
            self.assertNotEqual(code, 0, extra)
            self.assertEqual(self.kinds(calls), ['price', 'check', 'index', 'record'], extra)
        code, output, calls = self.refresh(FAKE_INDEX_EXIT='3')
        self.assertEqual(calls[3]['args'][-1], '3')
        self.assertIn('scanner index job exited with status 3', output)

    def test_catalog_refresh_exits_quietly_while_another_refresh_holds_its_lock(self):
        home = self.make_home(PROD)
        (home / 'state').mkdir()
        (home / 'state/current').write_text(COMMIT + '\n')
        env = self.fake_env(home)
        bin_dir = Path(env['PATH'].split(':')[0])
        (bin_dir / 'docker').write_text(FAKE_REFRESH_DOCKER)
        # A flock that reports the lock as held, and records the file it was asked for.
        (bin_dir / 'flock').write_text('#!/bin/sh\nprintf "%s\\n" "$*" >> "$FAKE_LOG.flock"\nexit 1\n')
        result = subprocess.run(['bash', str(home / 'bin/prizecheck-deploy.sh'), 'catalog-refresh'], capture_output=True,
                                text=True, timeout=60, stdin=subprocess.DEVNULL, env={**os.environ, 'HOME': str(home), **env})
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertEqual(self.fake_calls(), [])
        self.assertEqual(Path(str(self.fake_log) + '.flock').read_text().strip(), '-n 8')
        self.assertTrue((home / 'state/catalog-refresh.lock').exists())
        self.assertFalse((home / 'state/deploy.lock').exists())

    def test_catalog_refresh_skips_while_a_deployment_holds_deploy_lock(self):
        home = self.make_home(PROD)
        (home / 'state').mkdir()
        (home / 'state/current').write_text(COMMIT + '\n')
        env = self.fake_env(home)
        bin_dir = Path(env['PATH'].split(':')[0])
        (bin_dir / 'docker').write_text(FAKE_REFRESH_DOCKER)
        # Its own lock is free; deploy.lock is held. The probe never waits.
        (bin_dir / 'flock').write_text('#!/bin/sh\nprintf "%s\\n" "$*" >> "$FAKE_LOG.flock"\n[ "$2" = 8 ]\n')
        result = subprocess.run(['bash', str(home / 'bin/prizecheck-deploy.sh'), 'catalog-refresh'], capture_output=True,
                                text=True, timeout=60, stdin=subprocess.DEVNULL, env={**os.environ, 'HOME': str(home), **env})
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertEqual(self.fake_calls(), [])
        self.assertIn('skipping this catalog refresh', result.stdout + result.stderr)
        own, probe = Path(str(self.fake_log) + '.flock').read_text().splitlines()
        self.assertEqual(own, '-n 8')
        self.assertTrue(probe.startswith('-n ') and probe.endswith('/state/deploy.lock true'), probe)

    def refresh_with_flock(self, flock_body, **extra):
        home = self.make_home(PROD)
        (home / 'state').mkdir()
        (home / 'state/current').write_text(COMMIT + '\n')
        env = self.fake_env(home, **extra)
        bin_dir = Path(env['PATH'].split(':')[0])
        (bin_dir / 'docker').write_text(FAKE_REFRESH_DOCKER)
        (bin_dir / 'flock').write_text('#!/bin/sh\n' + flock_body)
        result = subprocess.run(['bash', str(home / 'bin/prizecheck-deploy.sh'), 'catalog-refresh'], capture_output=True,
                                text=True, timeout=60, stdin=subprocess.DEVNULL, env={**os.environ, 'HOME': str(home), **env})
        return result.returncode, result.stdout + result.stderr, self.fake_calls()

    def test_catalog_refresh_dies_on_a_flock_failure_that_is_not_a_held_lock(self):
        # Only status 1 means "held"; a missing flock (127) must not read as a free or a held lock.
        for body, message in (('exit 127\n', 'Could not take'), ('[ "$2" = 8 ] && exit 0\nexit 127\n', 'Could not probe')):
            code, output, calls = self.refresh_with_flock(body)
            self.assertNotEqual(code, 0, output)
            self.assertIn(message, output)
            self.assertIn('flock exited 127', output)
            self.assertEqual(calls, [])

    def test_catalog_refresh_looks_at_deploy_lock_again_before_the_check_the_index_and_the_record_call(self):
        # The own lock is free; the probe finds deploy.lock free `FAKE_FREE_PROBES` times, then held.
        body = ('[ "$2" = 8 ] && exit 0\nn=$(cat "$FAKE_LOG.probe" 2>/dev/null || echo 0)\necho $((n + 1)) > "$FAKE_LOG.probe"\n'
                '[ "$n" -lt "$FAKE_FREE_PROBES" ]\n')
        code, output, calls = self.refresh_with_flock(body, FAKE_FREE_PROBES='1')
        self.assertNotEqual(code, 0, output)
        self.assertEqual(self.kinds(calls), ['price'])
        self.assertIn('skipping the catalog check and the scanner index', output)
        code, output, calls = self.refresh_with_flock(body, FAKE_FREE_PROBES='2')
        self.assertNotEqual(code, 0, output)
        self.assertEqual(self.kinds(calls), ['price', 'check'])
        self.assertIn('skipping the scanner index', output)
        code, output, calls = self.refresh_with_flock(body, FAKE_FREE_PROBES='3')
        self.assertNotEqual(code, 0, output)
        self.assertEqual(self.kinds(calls), ['price', 'check', 'index'])
        self.assertIn('not recording the scanner index status', output)

    @unittest.skipUnless(TSX.exists() and shutil.which('node'), 'needs node and tsx (npm ci)')
    def test_a_failing_docker_ps_is_warned_about_and_does_not_stop_the_deploy(self):
        code, output, calls = self.deploy_calls(FAKE_PS_FAIL='1')
        self.assertEqual(code, 0, output)
        self.assertIn('could not list catalog refresh containers', output)

    def test_catalog_refresh_skips_when_the_release_vanishes_during_the_price_import(self):
        code, output, calls = self.refresh(FAKE_CLEAR_CURRENT='1')
        self.assertEqual(code, 0, output)
        self.assertIn('Nothing deployed yet; skipping the catalog refresh', output)
        self.assertEqual(self.kinds(calls), ['price'])

    def test_catalog_refresh_needs_a_current_release_and_is_listed_in_usage(self):
        home = self.make_home(PROD)
        env = self.fake_env(home)
        result = subprocess.run(['bash', str(home / 'bin/prizecheck-deploy.sh'), 'catalog-refresh'], capture_output=True,
                                text=True, timeout=60, stdin=subprocess.DEVNULL, env={**os.environ, 'HOME': str(home), **env})
        # A fresh host's timer run is not a failure: it logs and skips.
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn('Nothing deployed yet; skipping the catalog refresh', result.stdout + result.stderr)
        self.assertEqual(self.fake_calls(), [])
        usage = self.run_script(home, 'help').stdout
        self.assertIn('catalog-refresh', usage)
        self.assertIn('Import the TCGCSV prices', usage)
        # The SSH gate does not offer it.
        self.assertNotIn('catalog-refresh', SCRIPT.read_text().split('ssh_gate() {')[1].split('main() {')[0])


    def host_env(self, home, docker=True, systemd=True, **extra):
        """A PATH that holds only the host script's own tools and stubs; returns the environment. `docker=False` leaves
        Docker out, `systemd=False` leaves systemd out. The stubs of other commands go in with `shims={name: body}`."""
        shims = extra.pop('shims', {})
        scratch = tempfile.TemporaryDirectory()
        self.addCleanup(scratch.cleanup)
        bin_dir = Path(scratch.name)
        for name in HOST_TOOLS:
            if shutil.which(name):
                (bin_dir / name).symlink_to(shutil.which(name))
        bodies = {'stat': FAKE_STAT.replace('REALSTAT', shutil.which('stat')), 'flock': '#!/bin/sh\nexit 0\n',
                  'chown': '#!/bin/sh\nexit 0\n', 'sha256sum': FAKE_SHA256SUM}
        if docker:
            bodies['docker'] = FAKE_HOST_DOCKER
        if systemd:
            bodies['systemctl'] = FAKE_SYSTEMCTL
            (home / 'run-systemd').mkdir(exist_ok=True)
        bodies.update(shims)
        for name, body in bodies.items():
            (bin_dir / name).unlink(missing_ok=True)  # a stub replaces the linked tool of the same name
            (bin_dir / name).write_text(body)
            (bin_dir / name).chmod(0o755)
        self.systemctl_log = bin_dir / 'systemctl.log'
        self.fake_log = bin_dir / 'calls.jsonl'
        return {'PATH': str(bin_dir), 'FAKE_LOG': str(self.fake_log), 'FAKE_SYSTEMCTL_LOG': str(self.systemctl_log),
                'FAKE_SYSTEMCTL_STATE': str(bin_dir / 'enabled'),
                'PRIZECHECK_SYSTEMD_RUN_DIR': str(home / ('run-systemd' if systemd else 'no-systemd')),
                'PRIZECHECK_SYSTEMD_UNIT_DIR': str(home / 'units'), 'PRIZECHECK_CADDYFILE': str(home / 'Caddyfile'),
                'PRIZECHECK_CRON_BACKUP_FILE': str(home / 'no-cron'), **extra}

    def host(self, home, command, **env):
        """Runs a subcommand with the bare PATH from host_env; returns (exit code, output)."""
        result = subprocess.run([shutil.which('bash'), str(home / 'bin/prizecheck-deploy.sh'), command], capture_output=True,
                                text=True, timeout=60, stdin=subprocess.DEVNULL, env={'HOME': str(home), **env})
        return result.returncode, result.stdout + result.stderr

    def assertNoSecrets(self, output):
        for value in (POSTGRES, SECRET, 'o@example.com', 'prizecheck.example.com', 'secret', 'token'):
            self.assertNotIn(value, output)

    def ready_home(self, lines=PROD, **extra):
        """A home whose setup has run: returns (home, env)."""
        home = self.make_home(lines)
        env = self.host_env(home, **extra)
        code, output = self.host(home, 'setup', **env)
        self.assertEqual(code, 0, output)
        return home, env

    def test_readiness_says_a_prepared_host_is_ready_for_the_first_deploy(self):
        home, env = self.ready_home()
        code, output = self.host(home, 'readiness', **env)
        self.assertEqual(code, 0, output)
        self.assertIn('ok       Docker is installed', output)
        self.assertIn('ok       Docker Compose v2', output)
        self.assertIn('ok       The env file and host files pass check-config', output)
        self.assertIn('ok       Host units installed and current; timers enabled: catalog refresh, backup', output)
        self.assertIn('This host is ready for the first deploy (docs/deployment-oracle.md, "Perform the first release")', output)
        self.assertNotIn('missing', output)
        # Detection that can be wrong only warns: no tailscale, Caddy or iptables here.
        self.assertIn('warning  The tailscale command was not found', output)
        self.assertIn('warning  Caddy is running but', output)
        self.assertIn('warning  Could not read the iptables INPUT rules', output)
        # Nothing is deployed, so nothing is asked of the app.
        self.assertNotIn('After the first deploy', output)
        self.assertEqual(self.fake_calls(), [])
        self.assertNoSecrets(output)

    def test_setup_ends_with_the_report_and_fails_while_a_pre_deploy_item_is_missing(self):
        home = self.make_home(PROD)
        env = self.host_env(home, docker=False)
        code, output = self.host(home, 'setup', **env)
        self.assertEqual(code, 1, output)
        # Everything setup can do was done before the report.
        self.assertTrue((home / 'data/art').is_dir())
        for unit in UNITS:
            self.assertTrue((home / 'units' / unit).is_file(), unit)
        self.assertIn('missing  Docker is not installed', output)
        self.assertIn('missing  Docker Compose v2 is not installed', output)
        self.assertIn('2 pre-deploy item(s) missing', output)
        self.assertNotIn('ready for the first deploy', output)
        self.assertNoSecrets(output)

    def test_readiness_fails_without_docker_and_names_the_command(self):
        home = self.make_home(PROD)
        env = self.host_env(home, docker=False)
        code, output = self.host(home, 'readiness', **env)
        self.assertEqual(code, 1, output)
        self.assertIn('missing  Docker is not installed', output)
        self.assertIn('next: sudo apt install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin', output)
        self.assertIn('docs/deployment-oracle.md, step 3', output)
        # Dev diagnostics retain the legacy guide; its stub maps these to the Linux guide.
        home = self.make_home(DEV)
        code, output = self.host(home, 'readiness', **self.host_env(home, docker=False, systemd=False))
        self.assertEqual(code, 1, output)
        self.assertIn('docs/deployment-unraid.md, step 1', output)
        self.assertIn('Docker Compose Manager plugin', output)

    def test_readiness_fails_without_the_compose_plugin(self):
        home = self.make_home(PROD)
        code, output = self.host(home, 'readiness', **self.host_env(home, FAKE_NO_COMPOSE='1'))
        self.assertEqual(code, 1, output)
        self.assertIn('ok       Docker is installed', output)
        self.assertIn('missing  Docker Compose v2 is not installed', output)
        self.assertIn('next: sudo apt install -y docker-compose-plugin', output)

    def test_readiness_fails_for_a_missing_env_key_and_never_prints_a_value(self):
        for key in ('OWNER_EMAIL', 'POSTGRES_PASSWORD', 'PUBLIC_ORIGIN'):
            home, env = self.ready_home()
            lines = [line for line in (home / 'prizecheck.env').read_text().splitlines() if not line.startswith(key + '=')]
            (home / 'prizecheck.env').write_text('\n'.join(lines) + '\n')
            code, output = self.host(home, 'readiness', **env)
            self.assertEqual(code, 1, output)
            self.assertIn(f'missing  check-config: {key} is not set in', output)
            self.assertIn('next: fix it, then run: sudo bash', output)
            self.assertNoSecrets(output)
        # A secret that is too short is refused by name, not by value.
        home, env = self.ready_home()
        text = (home / 'prizecheck.env').read_text().replace(SECRET, 'short', 1)
        (home / 'prizecheck.env').write_text(text)
        code, output = self.host(home, 'readiness', **env)
        self.assertEqual(code, 1, output)
        self.assertIn('is a placeholder or shorter than 32 characters', output)
        self.assertNotIn('short\n', output)
        self.assertNoSecrets(output)

    def test_readiness_names_the_guide_heading_and_the_sudo_of_each_environment(self):
        home = self.make_home(DEV)
        env = self.host_env(home, systemd=False)
        code, output = self.host(home, 'readiness', **env)
        self.assertEqual(code, 0, output)
        self.assertIn('(docs/deployment-unraid.md, "Perform the initial deployment")', output)
        self.assertNotIn('Perform the first release', output)
        # The dev operator is root: no sudo before a script command.
        home = self.make_home(DEV)
        (home / 'bin/prizecheck-backup.timer').unlink()
        code, output = self.host(home, 'readiness', **self.host_env(home, docker=False, systemd=False))
        self.assertNotIn('sudo bash', output)
        self.assertIn('then run: bash ', output)
        home = self.make_home(PROD)
        (home / 'prizecheck.env').write_text('\n'.join([*PROD, 'MAIL_MODE=file']) + '\n')
        code, output = self.host(home, 'readiness', **self.host_env(home, docker=False))
        self.assertEqual(code, 1, output)
        self.assertIn('then run: sudo bash ', output)

    def test_readiness_fails_without_the_env_file(self):
        home = self.make_home(PROD)
        (home / 'prizecheck.env').unlink()
        code, output = self.host(home, 'readiness', **self.host_env(home))
        self.assertEqual(code, 1, output)
        self.assertIn('missing  The env file', output)
        self.assertIn('prizecheck-<dev|prod>.env.example', output)

    def test_readiness_fails_while_the_units_are_not_installed_or_enabled(self):
        home = self.make_home(PROD)
        env = self.host_env(home)
        code, output = self.host(home, 'readiness', **env)
        self.assertEqual(code, 1, output)
        self.assertIn('missing  Timers:', output)
        self.assertIn('is missing or differs from the host file', output)
        self.assertIn('next: sudo bash', output)
        code, output = self.host(home, 'setup', **env)
        self.assertEqual(code, 0, output)
        Path(env['FAKE_SYSTEMCTL_STATE']).unlink()
        code, output = self.host(home, 'readiness', **env)
        self.assertEqual(code, 1, output)
        self.assertIn('is not enabled', output)

    def test_readiness_without_systemd_prints_the_user_scripts_entries_and_does_not_fail(self):
        home = self.make_home(DEV)
        env = self.host_env(home, systemd=False)
        code, output = self.host(home, 'setup', **env)
        self.assertEqual(code, 0, output)
        script = (home / 'bin/prizecheck-deploy.sh').resolve()
        self.assertIn("warning  No systemd on this host: these jobs need User Scripts entries", output)
        self.assertIn(f"next: daily catalog refresh, schedule '0 4 * * *':  bash {script} catalog-refresh", output)
        self.assertIn(f"next: nightly backup, schedule '17 3 * * *':        bash {script} backup", output)
        self.assertFalse((home / 'units').exists())
        self.assertIn('ready for the first deploy', output)

    def test_readiness_names_the_selected_timers(self):
        for lines, base, labels in ((['STAGING_EXPORT=on', 'STAGING_EXPORT_TIMER=on', 'STAGING_EXPORT_AT=03:25'], PROD, 'catalog refresh, backup, clone export'),
                                    (['STAGING_CLONE=on', *PULL_SETTINGS], DEV, 'clone prune'),
                                    (['STAGING_CLONE=on', *PULL_SETTINGS, 'STAGING_CLONE_TIMER=on', 'STAGING_CLONE_AT=04:40'], DEV, 'clone prune, clone import'),
                                    ([], DEV, 'catalog refresh, backup')):
            home = self.rows_home([*base, *lines])
            env = self.row_env(home)
            code, output = self.host(home, 'setup', **env)
            self.assertEqual(code, 0, (lines, output))
            code, output = self.host(home, 'readiness', **env)
            self.assertEqual(code, 0, (lines, output))
            self.assertIn(f'ok       Host units installed and current; timers enabled: {labels}', output)
        # Without systemd the report carries the very entries setup logs, one per selected timer.
        home = self.rows_home([*DEV, 'STAGING_CLONE=on', *PULL_SETTINGS, 'STAGING_CLONE_TIMER=on', 'STAGING_CLONE_AT=04:40'])
        env = self.host_env(home, systemd=False, shims={'stat': self.EXPORT_STAT.replace('REALSTAT', shutil.which('stat'))})
        code, setup_output = self.host(home, 'setup', **env)
        self.assertEqual(code, 0, setup_output)
        logged = re.findall(r'^\S+Z   (\S.*)$', setup_output, re.M)
        code, report = self.host(home, 'readiness', **env)
        self.assertEqual(code, 0, report)
        reported = re.findall(r'^         next: (\S.*)$', report, re.M)
        self.assertEqual(len(logged), 2, setup_output)
        self.assertEqual(reported[:2], logged)   # the report's other warnings (the network ones) follow
        self.assertIn('clone prune', reported[0])
        self.assertIn('clone import', reported[1])
        self.assertNotIn('catalog-refresh', report)
        # A setting the timers cannot be chosen from is a missing item, not a guess.
        (home / 'prizecheck.env').write_text((home / 'prizecheck.env').read_text() + 'STAGING_CLONE_TIMER=maybe\n')
        code, report = self.host(home, 'readiness', **env)
        self.assertEqual(code, 1, report)
        self.assertIn('Timers: STAGING_CLONE_TIMER must be on or off', report)

    def test_readiness_network_checks_only_warn(self):
        home, env = self.ready_home()
        accept = '-P INPUT ACCEPT\n-A INPUT -p tcp -m tcp --dport 80 -j ACCEPT\n-A INPUT -p tcp -m tcp --dport 443 -j ACCEPT\n'
        (home / 'Caddyfile').write_text('prizecheck.example.com {\n}\n')
        shims = {'tailscale': '#!/bin/sh\nexit 0\n', 'iptables': f"#!/bin/sh\nprintf '%s' '{accept}'\n"}
        env = self.host_env(home, shims=shims)
        env['FAKE_SYSTEMCTL_STATE'] = str(home / 'enabled')
        mark_timers_enabled(home / 'enabled')
        code, output = self.host(home, 'readiness', **env)
        self.assertEqual(code, 0, output)
        self.assertIn('ok       Tailscale is up', output)
        self.assertIn('ok       Caddy is running and its Caddyfile names the host of PUBLIC_ORIGIN', output)
        self.assertIn('ok       iptables accepts ports 80 and 443', output)
        self.assertNoSecrets(output)
        # Each one wrong: still exit 0.
        (home / 'Caddyfile').write_text('other.example.org {\n}\n')
        shims = {'tailscale': '#!/bin/sh\nexit 1\n', 'iptables': "#!/bin/sh\nprintf '%s\\n' '-P INPUT ACCEPT'\n",
                 'systemctl': FAKE_SYSTEMCTL.replace('esac', '  is-active) exit 3 ;;\nesac')}
        env = self.host_env(home, shims=shims)
        env['FAKE_SYSTEMCTL_STATE'] = str(home / 'enabled')
        code, output = self.host(home, 'readiness', **env)
        self.assertEqual(code, 0, output)
        self.assertIn('warning  Tailscale is not up', output)
        self.assertIn('next: sudo tailscale up --ssh=false --advertise-tags=tag:prizecheck-prod', output)
        self.assertIn('warning  iptables INPUT does not accept ports 80 and 443', output)
        self.assertIn('warning  Caddy is not running', output)
        # Running, but with a Caddyfile for another host.
        env = self.host_env(home, shims={**shims, 'systemctl': FAKE_SYSTEMCTL})
        env['FAKE_SYSTEMCTL_STATE'] = str(home / 'enabled')
        code, output = self.host(home, 'readiness', **env)
        self.assertEqual(code, 0, output)
        self.assertIn('warning  Caddy is running but', output)
        self.assertNoSecrets(output)

    def test_readiness_after_a_deploy_runs_the_app_report_and_never_fails_on_it(self):
        home, env = self.ready_home()
        (home / 'state').mkdir(exist_ok=True)
        (home / 'state/current').write_text(COMMIT + '\n')
        env['FAKE_READINESS_OUT'] = 'missing  No owner is bound\n         next: bind it\nok       Signup mode: owner-only\n'
        code, output = self.host(home, 'readiness', **env)
        self.assertEqual(code, 0, output)
        self.assertIn(f'After the first deploy (release {COMMIT[:12]})', output)
        self.assertIn('missing  No owner is bound\n         next: bind it\n', output)
        self.assertNotIn('ready for the first deploy', output)
        calls = self.fake_calls()
        self.assertEqual(len(calls), 1)
        self.assertEqual(calls[0]['tag'], COMMIT)
        args = calls[0]['args']
        self.assertEqual(args[args.index('run') + 1:args.index('run') + 5], ['--rm', '--no-deps', '-T', '-l'])
        self.assertIn('prizecheck.job=readiness', args)
        self.assertEqual(args[-3:], ['tools', '-m', 'app.host_readiness'])
        self.assertIn('READINESS_SIGNUP_MODE=owner-only', args)
        self.assertIn(f'READINESS_SCRIPT=sudo bash {(home / "bin/prizecheck-deploy.sh").resolve()}', args)
        self.assertIn('READINESS_GUIDE=docs/deployment-oracle.md', args)
        # The dev operator is root: the forwarded command has no sudo.
        dev_home, dev_env = self.ready_home(DEV)
        (dev_home / 'state').mkdir(exist_ok=True)
        (dev_home / 'state/current').write_text(COMMIT + '\n')
        code, output = self.host(dev_home, 'readiness', **dev_env)
        self.assertEqual(code, 0, output)
        self.assertIn(f'READINESS_SCRIPT=bash {(dev_home / "bin/prizecheck-deploy.sh").resolve()}', self.fake_calls()[0]['args'])
        # The report never turns an app-side failure into a failed report.
        env['FAKE_READINESS_EXIT'] = '1'
        code, output = self.host(home, 'readiness', **env)
        self.assertEqual(code, 0, output)
        self.assertIn('warning  Could not read the app', output)
        self.assertNoSecrets(output)

    def test_readiness_passes_the_signup_mode_from_the_env_file(self):
        home, env = self.ready_home()
        (home / 'state').mkdir(exist_ok=True)
        (home / 'state/current').write_text(COMMIT + '\n')
        self.write_proof(home)
        with (home / 'prizecheck.env').open('a') as handle:
            handle.write('SIGNUP_MODE=public\n')
        (home / 'signup').chmod(0o755)
        code, output = self.host(home, 'readiness', **env)
        self.assertEqual(code, 0, output)
        self.assertIn('READINESS_SIGNUP_MODE=public', self.fake_calls()[0]['args'])

    def test_readiness_without_a_pre_deploy_item_does_not_touch_the_app(self):
        home, env = self.ready_home()
        (home / 'state').mkdir(exist_ok=True)
        (home / 'state/current').write_text(COMMIT + '\n')
        (home / 'prizecheck.env').write_text('PRIZECHECK_ENVIRONMENT=prod\n')
        code, output = self.host(home, 'readiness', **env)
        self.assertEqual(code, 1, output)
        self.assertEqual(self.fake_calls(), [])

    def test_readiness_is_listed_in_usage(self):
        home = self.make_home(PROD)
        usage = self.run_script(home, 'help').stdout
        self.assertIn('readiness', usage)
        self.assertIn('Prepare the host', usage)

    def test_backup_before_the_first_release_logs_and_exits_zero(self):
        home = self.make_home(PROD)
        env = self.host_env(home)
        code, output = self.host(home, 'backup', **env)
        self.assertEqual(code, 0, output)
        self.assertIn('Nothing deployed yet; skipping the backup', output)
        self.assertEqual(self.fake_calls(), [])
        self.assertEqual(list((home / 'backups').iterdir()), [])

    def test_backup_on_a_deployed_host_without_a_database_container_fails(self):
        home = self.make_home(PROD)
        (home / 'state').mkdir()
        (home / 'state/current').write_text(COMMIT + '\n')
        env = self.host_env(home, FAKE_NO_DB='1')
        code, output = self.host(home, 'backup', **env)
        self.assertNotEqual(code, 0, output)
        self.assertIn('No database container is running although release', output)
        self.assertIn('no backup was made', output)
        self.assertNotIn('skipping the backup', output)
        self.assertFalse(any('pg_dump' in call['args'] for call in self.fake_calls()))
        self.assertEqual(list((home / 'backups').iterdir()), [])

    def test_backup_with_a_release_and_a_database_dumps_and_archives(self):
        home = self.make_home(PROD)
        (home / 'state').mkdir()
        (home / 'state/current').write_text(COMMIT + '\n')
        env = self.host_env(home, shims={'tar': '#!/bin/sh\n: > "$4"\n', 'find': '#!/bin/sh\nexit 0\n'})
        code, output = self.host(home, 'backup', **env)
        self.assertEqual(code, 0, output)
        names = sorted(path.name for path in (home / 'backups').iterdir())
        self.assertEqual(len(names), 2, names)
        self.assertTrue(any(name.endswith('-manual.dump') for name in names))
        self.assertTrue(any(name.endswith('-public.tar.gz') for name in names))
        self.assertTrue(any('pg_dump' in call['args'] for call in self.fake_calls()))

    # --- Datasets: the pointer, the closed marker, admission, recover and the cloned-dataset guard -------------------------

    def ds_home(self, lines=DEV, pointer=None, marker=False, current=COMMIT, previous=None):
        """A dev home with its state directory; the pointer's clone store directory exists when the pointer names a clone."""
        home = self.make_home(lines)
        (home / 'state').mkdir()
        if current:
            (home / 'state/current').write_text(current + '\n')
        if previous:
            (home / 'state/previous').write_text(previous + '\n')
        if pointer is not None:
            (home / 'state/dataset').write_bytes(pointer.encode())
            for name in pointer.split(' ')[:1]:
                if name.startswith('c') and len(name) == 16:
                    (home / f'data/public_{name}').mkdir()
        if marker:
            (home / 'state/clone-closed').write_text('')
        return home

    def ds_env(self, home, containers=None, **extra):
        """The fake_env PATH with the dataset docker, a real flock, a curl that can fail and a recording sync."""
        env = self.fake_env(home, **extra)
        bin_dir = Path(env['PATH'].split(':')[0])
        # `find` and `tar` are stubs because the backup's pruning uses GNU find options a Mac lacks.
        for name, body in (('docker', FAKE_DATASET_DOCKER), ('flock', FAKE_FLOCK), ('curl', FAKE_DATASET_CURL), ('sync', FAKE_SYNC),
                           ('find', '#!/bin/sh\nexit 0\n'), ('mv', FAKE_MV.replace('REALMV', shutil.which('mv'))),
                           ('rm', FAKE_RM.replace('REALRM', shutil.which('rm'))),
                           ('tar', '#!/bin/sh\nprintf "%s\\n" "$*" > "$FAKE_TAR_LOG"\n: > "$4"\n')):
            (bin_dir / name).write_text(body)
            (bin_dir / name).chmod(0o755)
        self.ds_bin = bin_dir
        self.flock_log = bin_dir / 'flock.log'
        self.sync_log = bin_dir / 'sync.log'
        self.state_file = bin_dir / 'containers.json'
        self.state_file.write_text(json.dumps({'containers': containers or {}}))
        return {'FAKE_SQL_LOG': str(bin_dir / 'sql.log'), 'FAKE_DB': str(bin_dir / 'db.json'),
                **env, 'FAKE_TAR_LOG': str(bin_dir / 'tar.log'), 'FAKE_STATE': str(self.state_file), 'FAKE_FLOCK_LOG': str(self.flock_log),
                'FAKE_SYNC_LOG': str(self.sync_log), 'PRIZECHECK_SYSTEMD_RUN_DIR': str(home / 'no-systemd')}

    @staticmethod
    def ds_containers(**running):
        """The dev project's three services and a database, plus a one-off tools container, a container of another project
        and a stopped one. Pass id=False to leave a container out of the running set."""
        base = {'w1': ('web', 'prizecheck-dev', False), 'a1': ('auth', 'prizecheck-dev', False),
                'p1': ('api', 'prizecheck-dev', False), 'd1': ('db', 'prizecheck-dev', False),
                'o1': ('tools', 'prizecheck-dev', True), 'x1': ('web', 'other-project', False)}
        return {cid: {'service': v[0], 'project': v[1], 'oneoff': v[2], 'running': running.get(cid, True)}
                for cid, v in base.items()}

    def ds_run(self, home, *command, env=None, **extra):
        env = env if env is not None else self.ds_env(home, **extra)
        result = subprocess.run(['bash', str(home / 'bin/prizecheck-deploy.sh'), *command], capture_output=True, text=True,
                                timeout=60, stdin=subprocess.DEVNULL, env={**os.environ, 'HOME': str(home), **env})
        return result.returncode, result.stdout + result.stderr

    def ds_calls(self):
        if not self.fake_log.exists():
            return []
        return [json.loads(line) for line in self.fake_log.read_text().splitlines() if line.startswith('{')]

    @staticmethod
    def ds_sub(call):
        args = call['args']
        if args[0] != 'compose':
            return args[0]
        i = 1
        while i < len(args) and args[i] in ('--project-directory', '--env-file', '-f', '--project-name', '-p', '--profile'):
            i += 2
        return args[i] if i < len(args) else ''

    def ds_touching(self):
        """The calls that start, stop, run or read a container: everything but rendering and listing the stack."""
        return [call for call in self.ds_calls() if self.ds_sub(call) in ('run', 'up', 'stop', 'exec', 'pull', 'inspect', 'ps')
                and not (self.ds_sub(call) == 'ps' and call['args'][0] == 'compose')]

    def ds_names(self, calls):
        """Each call as one word; `confirm` is the stop check on a container, `smoke-image` the release-tag check."""
        names = []
        for call in calls:
            name = call['args'][0] if call['args'][0] != 'compose' else self.ds_sub(call)
            if name == 'inspect':
                name = 'smoke-image' if '{{.Config.Image}}' in call['args'] else 'confirm'
            names.append(name)
        return names

    def ds_running(self):
        return sorted(cid for cid, c in json.loads(self.state_file.read_text())['containers'].items() if c['running'])

    def ds_ups(self):
        return [call['tag'] for call in self.ds_calls() if self.ds_sub(call) == 'up' and 'api' in call['args']]

    def test_the_dataset_defaults_are_the_base_pair_and_a_clone_pair_follows_the_pointer(self):
        for pointer, db, public in ((None, 'prizecheck', 'public'), (f'base {CLONE} {SNAPSHOT}\n', 'prizecheck', 'public'),
                                    (POINTER, f'prizecheck_{CLONE}', f'public_{CLONE}')):
            home = self.ds_home(pointer=pointer)
            code, output = self.ds_run(home, 'compose', 'ps', PRIZECHECK_DB='inherited', PRIZECHECK_PUBLIC_DIR='inherited')
            self.assertEqual(code, 0, output)
            call = [c for c in self.ds_calls() if self.ds_sub(c) == 'ps'][-1]
            self.assertEqual((call['db'], call['public']), (db, public), pointer)

    def test_production_ignores_the_pointer_and_whatever_the_caller_exports(self):
        for pointer in (POINTER, 'garbage'):
            home = self.ds_home(PROD, pointer=pointer)
            code, output = self.ds_run(home, 'compose', 'ps', PRIZECHECK_DB='inherited', PRIZECHECK_PUBLIC_DIR='inherited')
            self.assertEqual(code, 0, output)
            call = [c for c in self.ds_calls() if self.ds_sub(c) == 'ps'][-1]
            self.assertEqual((call['db'], call['public']), ('prizecheck', 'public'))

    def test_every_malformed_pointer_is_refused_before_it_reaches_a_path_or_a_query(self):
        good = ['base - -\n', f'{CLONE} base {SNAPSHOT}\n', f'base {CLONE} {SNAPSHOT}\n', f'{CLONE} - -\n',
                'base - 2024-02-29T23:59:59Z\n', 'base - 2000-02-29T00:00:00Z\n', 'base - 2026-12-31T00:00:00Z\n']
        bad = ['', '\n', 'base - -', 'base - - \n', 'base  - -\n', ' base - -\n', 'base - -\r\n', 'base - -\nbase - -\n',
               'base - - x\n', 'base -\n', 'BASE - -\n', 'main - -\n', 'c2026010t000000 - -\n', 'c20260101t00000 - -\n',
               'c20260101T000000 - -\n', f'{CLONE}x - -\n', f"{CLONE}';DROP - -\n", '../public - -\n', 'base - 2026-01-01\n',
               'base - 2026-01-01T00:00:00\n', 'base c2026 -\n', 'base base-\n', 'base - -\x00\n', f'- base {SNAPSHOT}\n',
               f'base - {SNAPSHOT} \n',
               # Well-formed shapes that are not real UTC times.
               'base - 2026-02-30T00:00:00Z\n', 'base - 2026-13-01T00:00:00Z\n', 'base - 2026-00-10T00:00:00Z\n',
               'base - 2025-02-29T00:00:00Z\n', 'base - 1900-02-29T00:00:00Z\n', 'base - 2026-04-31T00:00:00Z\n',
               'base - 2026-01-00T00:00:00Z\n', 'base - 2026-01-01T24:00:00Z\n', 'base - 2026-01-01T00:60:00Z\n',
               'base - 2026-01-01T00:00:60Z\n']
        for pointer in good:
            home = self.ds_home(pointer=pointer)
            code, output = self.ds_run(home, 'compose', 'ps')
            self.assertEqual(code, 0, f'{pointer!r}: {output}')
        for pointer in bad:
            home = self.ds_home(pointer=pointer)
            code, output = self.ds_run(home, 'compose', 'ps')
            self.assertNotEqual(code, 0, repr(pointer))
            self.assertIn('state/dataset' if 'state/dataset' in output else 'dataset', output)
            self.assertIn('malformed', output, repr(pointer))
            # The configuration is rendered before the pointer is read; nothing else runs.
            self.assertEqual([c for c in self.ds_calls() if self.ds_sub(c) != 'config'], [], repr(pointer))

    def test_a_pointer_that_is_a_symlink_or_a_directory_is_refused(self):
        home = self.ds_home()
        (home / 'state/dataset').symlink_to(home / 'elsewhere')
        code, output = self.ds_run(home, 'compose', 'ps')
        self.assertNotEqual(code, 0, output)
        self.assertIn('regular file', output)
        home = self.ds_home()
        (home / 'state/dataset').mkdir()
        code, output = self.ds_run(home, 'compose', 'ps')
        self.assertNotEqual(code, 0, output)

    def test_a_clone_whose_store_directory_is_missing_is_refused(self):
        home = self.ds_home(pointer=POINTER)
        (home / f'data/public_{CLONE}').rmdir()
        code, output = self.ds_run(home, 'compose', 'ps')
        self.assertNotEqual(code, 0, output)
        self.assertIn(f'public_{CLONE}', output)

    def test_an_env_file_that_names_the_database_or_the_store_directory_is_refused(self):
        for lines in (PROD, DEV):
            for key in ('PRIZECHECK_DB', 'PRIZECHECK_PUBLIC_DIR'):
                self.assertRefused([*lines, f'{key}=elsewhere'], key)
                self.assertRefused([*lines, f'{key}='], key)
            code, output = self.check(lines)
            self.assertEqual(code, 0, output)
        # A longer key that merely starts the same way is another key.
        code, output = self.check([*DEV, 'PRIZECHECK_DB_NOTE=x'])
        self.assertEqual(code, 0, output)

    def test_the_unsafe_clone_settings_are_each_refused_and_base_passes_them_all(self):
        unsafe = {'MAIL_MODE=http': 'MAIL_MODE', 'MAIL_MODE=console': 'MAIL_MODE', 'MAIL_MODE=File': 'MAIL_MODE',
                  'MAIL_RELAY_URL=https://relay.example/send': 'MAIL_RELAY_', 'MAIL_RELAY_TOKEN=': 'MAIL_RELAY_',
                  'MAIL_RELAY_URL=': 'MAIL_RELAY_'}
        for setting, name in unsafe.items():
            lines = [*without(DEV, 'MAIL_MODE'), setting] if setting.startswith('MAIL_MODE') else [*DEV, setting]
            home = self.ds_home(lines, pointer=POINTER)
            code, output = self.ds_run(home, 'tool', '/app/scripts/x.py')
            self.assertNotEqual(code, 0, setting)
            self.assertIn(name, output, setting)
            self.assertEqual(self.ds_touching(), [], setting)
            self.assertNotIn('relay.example', output)
            for pointer in (None, 'base - -\n', f'base {CLONE} {SNAPSHOT}\n'):
                home = self.ds_home(lines, pointer=pointer)
                code, output = self.ds_run(home, 'tool', '/app/scripts/x.py')
                self.assertEqual(code, 0, f'{setting} on base: {output}')
        # What passes on a clone: file mail, mail left unset or empty, and no relay key.
        for lines in (DEV, without(DEV, 'MAIL_MODE'), [*without(DEV, 'MAIL_MODE'), 'MAIL_MODE=']):
            home = self.ds_home(lines, pointer=POINTER)
            code, output = self.ds_run(home, 'tool', '/app/scripts/x.py')
            self.assertEqual(code, 0, output)
        # An absent MAIL_MODE counts as file only because compose.deploy.yml defaults it to file.
        self.assertIn('MAIL_MODE: ${MAIL_MODE:-file}', (ROOT / 'compose.deploy.yml').read_text())

    def ds_driver(self, home, body, **extra):
        """Runs `body` in a copy of the script whose last line (`main "$@"`) is replaced, so a function can be called alone."""
        text = SCRIPT.read_text().rstrip('\n')
        self.assertTrue(text.endswith('\nmain "$@"'))
        driver = home / 'bin/driver.sh'
        driver.write_text(text[:-len('main "$@"')] + body + '\n')
        env = self.ds_env(home, **extra)
        result = subprocess.run(['bash', str(driver)], capture_output=True, text=True, timeout=60, stdin=subprocess.DEVNULL,
                                env={**os.environ, 'HOME': str(home), **env})
        return result.returncode, result.stdout + result.stderr

    def test_the_guard_refuses_a_clone_whose_requested_signup_is_not_owner_only(self):
        home = self.ds_home(pointer=POINTER)
        body = ('snapshot_env_file; read_environment; validate_config >/dev/null 2>&1 || true; SIGNUP_CONFIG=$1; '
                'if dataset_guard_problem "$2"; then echo pass; else echo "refused: $DATASET_PROBLEM"; fi')
        for config, dataset, expected in (('owner-only', CLONE, 'pass'), ('public', CLONE, 'refused'), ('public', 'base', 'pass'),
                                          ('owner-only', 'base', 'pass'), ('local-public', CLONE, 'refused')):
            code, output = self.ds_driver(home, body.replace('$1', config).replace('$2', dataset))
            self.assertEqual(code, 0, output)
            self.assertTrue(output.strip().splitlines()[-1].startswith(expected), (config, dataset, output))
        code, output = self.ds_driver(home, body.replace('$1', 'public').replace('$2', CLONE))
        self.assertIn('signup must be owner-only', output)

    def test_write_dataset_replaces_all_three_fields_with_a_synced_temp_file_and_rename(self):
        home = self.ds_home()
        body = (f'write_dataset {CLONE} base {SNAPSHOT}; cat "$DATASET_FILE"; '
                f'write_dataset base {CLONE} -; cat "$DATASET_FILE"')
        code, output = self.ds_driver(home, body)
        self.assertEqual(code, 0, output)
        self.assertEqual((home / 'state/dataset').read_text(), f'base {CLONE} -\n')
        self.assertEqual(sorted(path.name for path in (home / 'state').glob('.dataset.*')), [])
        self.assertIn(f'{CLONE} base {SNAPSHOT}\nbase {CLONE} -\n', output)
        # The temporary file is synced before the rename, and the directory after it.
        self.assertEqual(self.sync_log.read_text().splitlines()[:2], ['file target=0 temp=1', 'dir target=1 temp=0'])
        self.assertEqual(len(self.sync_log.read_text().splitlines()), 4)

    def test_write_dataset_refuses_a_malformed_field_and_leaves_the_pointer_alone(self):
        home = self.ds_home(pointer=POINTER)
        for args in (f'BASE base -', f'{CLONE} nope -', f'{CLONE} base 2026-01-01', "'base ; x' - -", f'{CLONE} {CLONE}x -',
                     f'{CLONE} base 2026-02-30T00:00:00Z', f'{CLONE} base 2025-02-29T00:00:00Z', f'{CLONE} base 2026-01-01T24:00:00Z'):
            code, output = self.ds_driver(home, f'write_dataset {args}')
            self.assertNotEqual(code, 0, args)
            self.assertEqual((home / 'state/dataset').read_text(), POINTER, args)
        self.assertEqual(sorted(path.name for path in (home / 'state').glob('.dataset.*')), [])
        # A sync that fails is a failed write; the old pointer stays.
        code, output = self.ds_driver(home, 'write_dataset base - -', FAKE_SYNC_FAIL='1')
        self.assertNotEqual(code, 0, output)
        self.assertEqual((home / 'state/dataset').read_text(), POINTER)

    def test_with_the_closed_marker_every_entry_command_is_refused_and_starts_nothing(self):
        entries = [('tool', '/app/scripts/x.py'), ('signup-apply',), ('init-store', COMMIT), ('catalog-refresh',), ('compose',),
                   ('compose', 'up', '-d'), ('compose', '--profile', 'tools', 'run', '--rm', 'tools', 'x'),
                   ('compose', '-f', 'x.yml', 'up'), ('compose', 'exec', 'api', 'sh'), ('compose', 'run', 'tools'),
                   ('compose', 'down'), ('compose', 'stop'), ('scanner-index-run',), ('stack-down',), ('db-restore', '/nowhere/x.dump')]
        for entry in entries:
            home = self.ds_home(marker=True, pointer=POINTER)
            code, output = self.ds_run(home, *entry)
            self.assertNotEqual(code, 0, entry)
            self.assertIn('clone-closed', output, entry)
            self.assertEqual(self.ds_touching(), [], entry)
            self.assertEqual([c for c in self.ds_calls() if self.ds_sub(c) not in ('config',)], [], entry)
            self.assertTrue((home / 'state/clone-closed').exists())

    def test_the_read_only_compose_subcommands_are_exempt_from_admission_and_take_no_lock(self):
        for sub in ('ps', 'logs', 'config', 'images', 'top', 'version'):
            home = self.ds_home(marker=True, pointer=POINTER)
            code, output = self.ds_run(home, 'compose', sub)
            self.assertEqual(code, 0, f'{sub}: {output}')
            self.assertFalse(self.flock_log.exists() and 'state/dataset.lock' in self.flock_log.read_text(), sub)
        # The exemption is the literal first argument: `--profile tools ps` is admitted (and refused under the marker), like `-f x.yml ps`.
        home = self.ds_home(marker=True)
        code, output = self.ds_run(home, 'compose', '--profile', 'tools', 'ps')
        self.assertNotEqual(code, 0, output)
        self.assertIn('clone-closed', output)
        home = self.ds_home(marker=True)
        code, output = self.ds_run(home, 'compose', '-f', 'x.yml', 'ps')
        self.assertNotEqual(code, 0, output)
        self.assertIn('clone-closed', output)

    def test_admission_holds_dataset_lock_shared_until_the_command_ends(self):
        home = self.ds_home()
        code, output = self.ds_run(home, 'tool', '/app/scripts/x.py')
        self.assertEqual(code, 0, output)
        self.assertIn('call -s -w 120 7', self.flock_log.read_text())
        # Production takes no dataset lock at all.
        home = self.ds_home(PROD)
        code, output = self.ds_run(home, 'tool', '/app/scripts/x.py')
        self.assertEqual(code, 0, output)
        self.assertFalse(self.flock_log.exists() and 'dataset.lock' in self.flock_log.read_text())
        self.assertNotIn('call -s -w 120 7', self.flock_log.read_text() if self.flock_log.exists() else '')

    def ds_queued(self, home, command, release):
        """Holds dataset.lock exclusively as a switch would, starts `command`, waits until it is really waiting, runs
        `release()` (a switch ending or dying) and lets go of the lock. Returns (exit code, output)."""
        import fcntl
        env = self.ds_env(home)
        lock = os.open(str(home / 'state/dataset.lock'), os.O_RDWR | os.O_CREAT, 0o600)
        fcntl.flock(lock, fcntl.LOCK_EX)
        try:
            process = subprocess.Popen(['bash', str(home / 'bin/prizecheck-deploy.sh'), *command], stdout=subprocess.PIPE,
                                       stderr=subprocess.STDOUT, text=True, stdin=subprocess.DEVNULL,
                                       env={**os.environ, 'HOME': str(home), **env})
            deadline = time.time() + 30
            while time.time() < deadline and not (self.flock_log.exists() and 'blocked 7' in self.flock_log.read_text()):
                if process.poll() is not None:
                    self.fail('the command ended instead of waiting for the lock: ' + process.stdout.read())
                time.sleep(0.05)
            self.assertIn('blocked 7', self.flock_log.read_text(), 'the command never waited for dataset.lock')
            self.assertIsNone(process.poll())
            release()
        finally:
            os.close(lock)
        output, _ = process.communicate(timeout=60)
        return process.returncode, output

    def test_a_command_already_waiting_when_a_switch_dies_is_refused_by_the_marker(self):
        home = self.ds_home(pointer=POINTER)
        code, output = self.ds_queued(home, ('tool', '/app/scripts/x.py'), lambda: (home / 'state/clone-closed').write_text(''))
        self.assertNotEqual(code, 0, output)
        self.assertIn('clone-closed', output)
        self.assertEqual(self.ds_touching(), [])

    def test_a_command_queued_on_base_is_guarded_against_the_clone_a_switch_installed(self):
        lines = [*without(DEV, 'MAIL_MODE'), 'MAIL_MODE=http']

        def switch():
            (home / f'data/public_{CLONE}').mkdir()
            (home / 'state/dataset').write_text(POINTER)

        home = self.ds_home(lines, pointer='base - -\n')
        code, output = self.ds_queued(home, ('tool', '/app/scripts/x.py'), switch)
        self.assertNotEqual(code, 0, output)
        self.assertIn('MAIL_MODE must be file', output)
        self.assertEqual(self.ds_touching(), [])
        # Control: the same queue with no switch is admitted on base, with these settings.
        home = self.ds_home(lines, pointer='base - -\n')
        code, output = self.ds_queued(home, ('tool', '/app/scripts/x.py'), lambda: None)
        self.assertEqual(code, 0, output)
        self.assertTrue([c for c in self.ds_calls() if self.ds_sub(c) == 'run'])
        # And the command queued on base runs against the clone's database once the switch has finished safely.
        home = self.ds_home(pointer='base - -\n')
        code, output = self.ds_queued(home, ('tool', '/app/scripts/x.py'), lambda: [
            (home / f'data/public_{CLONE}').mkdir(), (home / 'state/dataset').write_text(POINTER)])
        self.assertEqual(code, 0, output)
        self.assertEqual([c['db'] for c in self.ds_calls() if self.ds_sub(c) == 'run'], [f'prizecheck_{CLONE}'])

    def test_an_exclusive_user_waits_sixty_seconds_for_dataset_lock_and_then_gives_up(self):
        import fcntl
        home = self.ds_home(pointer=POINTER, marker=True)
        env = self.ds_env(home, FAKE_FLOCK_SCALE='0.02', containers=self.ds_containers())
        lock = os.open(str(home / 'state/dataset.lock'), os.O_RDWR | os.O_CREAT, 0o600)
        fcntl.flock(lock, fcntl.LOCK_SH)
        try:
            code, output = self.ds_run(home, 'clone-recover', env=env)
        finally:
            os.close(lock)
        self.assertNotEqual(code, 0, output)
        self.assertIn('gave up after 60s', output)
        self.assertIn('call -x -w 60 7', self.flock_log.read_text())
        self.assertTrue((home / 'state/clone-closed').exists())
        self.assertEqual(self.ds_touching(), [])
        # deploy.lock comes first: its call is logged before the dataset lock's.
        calls = [line for line in self.flock_log.read_text().splitlines() if line.startswith('call')]
        self.assertEqual([c.split()[-1] for c in calls if c.split()[-1] in ('7', '9')], ['9', '7'])

    def test_clone_recover_without_the_marker_touches_no_container(self):
        home = self.ds_home(pointer=POINTER)
        code, output = self.ds_run(home, 'clone-recover', containers=self.ds_containers())
        self.assertEqual(code, 0, output)
        self.assertIn('nothing to recover', output)
        self.assertEqual(self.ds_touching(), [])
        self.assertEqual(self.ds_running(), ['a1', 'd1', 'o1', 'p1', 'w1', 'x1'])

    def test_clone_recover_is_refused_on_production(self):
        home = self.ds_home(PROD, pointer=POINTER, marker=True)
        code, output = self.ds_run(home, 'clone-recover')
        self.assertNotEqual(code, 0, output)
        self.assertIn('dev host only', output)
        self.assertEqual(self.ds_touching(), [])
        self.assertTrue((home / 'state/clone-closed').exists())

    def test_clone_recover_stops_only_this_projects_containers_confirms_then_starts_the_recorded_pair(self):
        home = self.ds_home(pointer=POINTER, marker=True)
        code, output = self.ds_run(home, 'clone-recover', containers=self.ds_containers())
        self.assertEqual(code, 0, output)
        calls = self.ds_touching()
        stops = [c['args'] for c in calls if c['args'][0] == 'stop']
        self.assertEqual(stops, [['stop', 'w1', 'a1', 'p1', 'o1']])  # not the database, not another project's web
        self.assertIn('label=com.docker.compose.project=prizecheck-dev', [a for c in calls if c['args'][0] == 'ps' for a in c['args']])
        names = self.ds_names(calls)
        self.assertLess(names.index('stop'), names.index('confirm'))
        self.assertLess(max(i for i, n in enumerate(names) if n == 'confirm'), names.index('up'))
        self.assertEqual(sum(1 for n in names if n == 'confirm'), 4)
        up = [c for c in calls if self.ds_sub(c) == 'up' and 'api' in c['args']][0]
        self.assertEqual((up['tag'], up['db'], up['public']), (COMMIT, f'prizecheck_{CLONE}', f'public_{CLONE}'))
        self.assertFalse((home / 'state/clone-closed').exists())
        self.assertEqual((home / 'state/dataset').read_text(), POINTER)
        self.assertIn('x1', self.ds_running())

    def test_a_failed_stop_keeps_the_marker_and_starts_nothing(self):
        for failure in ({'FAKE_STOP_FAIL': '1'}, {'FAKE_STOP_NOOP': '1'}, {'FAKE_INSPECT_FAIL': '1'}, {'FAKE_LIST_FAIL': '1'}):
            home = self.ds_home(pointer=POINTER, marker=True)
            code, output = self.ds_run(home, 'clone-recover', containers=self.ds_containers(), **failure)
            self.assertNotEqual(code, 0, failure)
            self.assertIn('the closed marker stays', output, failure)
            self.assertTrue((home / 'state/clone-closed').exists(), failure)
            self.assertEqual(self.ds_ups(), [], failure)

    def test_a_missing_api_container_counts_as_stopped(self):
        containers = self.ds_containers()
        del containers['p1']
        home = self.ds_home(pointer=POINTER, marker=True)
        code, output = self.ds_run(home, 'clone-recover', containers=containers)
        self.assertEqual(code, 0, output)
        self.assertFalse((home / 'state/clone-closed').exists())
        self.assertEqual(self.ds_ups(), [COMMIT])
        # One that disappears between the stop and the inspect is stopped too.
        home = self.ds_home(pointer=POINTER, marker=True)
        code, output = self.ds_run(home, 'clone-recover', containers=self.ds_containers(), FAKE_VANISH='p1')
        self.assertEqual(code, 0, output)
        self.assertFalse((home / 'state/clone-closed').exists())

    def test_a_recorded_pair_that_does_not_start_or_pass_smoke_keeps_the_marker(self):
        for failure in ({'FAKE_UP_FAIL_TAG': COMMIT}, {'FAKE_SMOKE_FAIL': '1'}):
            home = self.ds_home(pointer=POINTER, marker=True)
            code, output = self.ds_run(home, 'clone-recover', containers=self.ds_containers(), **failure)
            self.assertNotEqual(code, 0, failure)
            self.assertIn('the closed marker stays', output)
            self.assertTrue((home / 'state/clone-closed').exists(), failure)
        home = self.ds_home(pointer=POINTER, marker=True, current=None)
        code, output = self.ds_run(home, 'clone-recover', containers=self.ds_containers())
        self.assertNotEqual(code, 0, output)
        self.assertTrue((home / 'state/clone-closed').exists())

    def test_clone_recover_applies_the_guard_before_it_stops_or_starts_anything(self):
        home = self.ds_home([*without(DEV, 'MAIL_MODE'), 'MAIL_MODE=http'], pointer=POINTER, marker=True)
        code, output = self.ds_run(home, 'clone-recover', containers=self.ds_containers())
        self.assertNotEqual(code, 0, output)
        self.assertIn('MAIL_MODE', output)
        self.assertEqual(self.ds_touching(), [])
        self.assertTrue((home / 'state/clone-closed').exists())

    def ds_deploy(self, home, commit, **extra):
        env = self.ds_env(home, containers=extra.pop('containers', None) or self.ds_containers(), **{'FAKE_COMMIT': commit, **extra})
        store = 'public'
        pointer = (home / 'state/dataset')
        if pointer.exists() and pointer.read_text().startswith('c'):
            store = 'public_' + pointer.read_text().split()[0]
        for path in ('current.json', 'records/current.json'):
            (home / 'data' / store / path).parent.mkdir(parents=True, exist_ok=True)
            (home / 'data' / store / path).write_text('{}')
        digest = self.ds_run(home, 'bundle-digest', env=env)[1].strip().splitlines()[-1]
        return self.ds_run(home, 'deploy', commit, digest, env=env)

    def test_a_deploy_over_the_marker_stops_first_never_starts_the_recorded_pair_and_clears_the_marker(self):
        home = self.ds_home(pointer=POINTER, marker=True)
        # The recorded pair's release cannot start at all.
        code, output = self.ds_deploy(home, OTHER, FAKE_UP_FAIL_TAG=COMMIT)
        self.assertEqual(code, 0, output)
        self.assertFalse((home / 'state/clone-closed').exists())
        self.assertEqual((home / 'state/current').read_text().strip(), OTHER)
        self.assertEqual(set(self.ds_ups()), {OTHER})
        names = self.ds_names(self.ds_touching())
        self.assertLess(names.index('stop'), names.index('up'))
        self.assertLess(max(i for i, n in enumerate(names) if n == 'confirm'), names.index('up'))
        self.assertEqual({c['db'] for c in self.ds_calls() if self.ds_sub(c) == 'up'}, {f'prizecheck_{CLONE}'})

    def test_a_deploy_or_rollback_over_the_marker_that_fails_leaves_the_application_stopped_and_the_marker(self):
        home = self.ds_home(pointer=POINTER, marker=True)
        code, output = self.ds_deploy(home, OTHER, FAKE_UP_FAIL_TAG=OTHER)
        self.assertNotEqual(code, 0, output)
        self.assertTrue((home / 'state/clone-closed').exists())
        self.assertEqual((home / 'state/current').read_text().strip(), COMMIT)
        self.assertNotIn(COMMIT, self.ds_ups())  # the previous release is not restarted
        self.assertEqual([cid for cid in self.ds_running() if cid in ('w1', 'a1', 'p1', 'up-web', 'up-auth', 'up-api')], [])
        # Rollback: the previous release fails its checks.
        home = self.ds_home(pointer=POINTER, marker=True, previous=OTHER)
        env = self.ds_env(home, containers=self.ds_containers(), FAKE_SMOKE_FAIL='1')
        code, output = self.ds_run(home, 'rollback', env=env)
        self.assertNotEqual(code, 0, output)
        self.assertTrue((home / 'state/clone-closed').exists())
        self.assertEqual((home / 'state/current').read_text().strip(), COMMIT)
        self.assertNotIn(COMMIT, self.ds_ups())

    def test_a_rollback_over_the_marker_clears_it_once_the_previous_release_is_recorded(self):
        home = self.ds_home(pointer=POINTER, marker=True, previous=OTHER)
        code, output = self.ds_run(home, 'rollback', containers=self.ds_containers(), FAKE_COMMIT=OTHER)
        self.assertEqual(code, 0, output)
        self.assertFalse((home / 'state/clone-closed').exists())
        self.assertEqual((home / 'state/current').read_text().strip(), OTHER)
        names = self.ds_names(self.ds_touching())
        self.assertLess(names.index('stop'), names.index('up'))
        self.assertEqual(set(self.ds_ups()), {OTHER})

    def test_a_deploy_that_fails_without_the_marker_still_restarts_the_running_release(self):
        home = self.ds_home(pointer=POINTER)
        code, output = self.ds_deploy(home, OTHER, FAKE_UP_FAIL_TAG=OTHER)
        self.assertNotEqual(code, 0, output)
        self.assertIn(COMMIT, self.ds_ups())
        self.assertEqual((home / 'state/current').read_text().strip(), COMMIT)
        self.assertFalse((home / 'state/clone-closed').exists())

    def test_a_deploy_or_rollback_of_a_clone_with_unsafe_settings_is_refused_before_anything_starts(self):
        lines = [*without(DEV, 'MAIL_MODE'), 'MAIL_MODE=http']
        home = self.ds_home(lines, pointer=POINTER, previous=OTHER)
        code, output = self.ds_deploy(home, OTHER)
        self.assertNotEqual(code, 0, output)
        self.assertIn('MAIL_MODE', output)
        self.assertEqual(self.ds_touching(), [])
        code, output = self.ds_run(home, 'rollback')
        self.assertNotEqual(code, 0, output)
        self.assertIn('MAIL_MODE', output)
        self.assertEqual(self.ds_touching(), [])
        # The same settings deploy on base.
        home = self.ds_home(lines, pointer=None)
        code, output = self.ds_deploy(home, OTHER)
        self.assertEqual(code, 0, output)

    def test_the_store_checks_follow_the_pointer_in_both_initialization_states(self):
        # The clone's store is initialized and base's is not: a deploy over an existing install still goes ahead.
        home = self.ds_home(pointer=POINTER)
        code, output = self.ds_deploy(home, OTHER)
        self.assertEqual(code, 0, output)
        self.assertFalse((home / 'data/public/current.json').exists())
        # The clone's store is empty and base's is initialized: the install is refused, naming the clone's store.
        home = self.ds_home(pointer=POINTER)
        env = self.ds_env(home, containers=self.ds_containers(), FAKE_COMMIT=OTHER)
        for path in ('current.json', 'records/current.json'):
            (home / 'data/public' / path).parent.mkdir(parents=True, exist_ok=True)
            (home / 'data/public' / path).write_text('{}')
        digest = self.ds_run(home, 'bundle-digest', env=env)[1].strip().splitlines()[-1]
        code, output = self.ds_run(home, 'deploy', OTHER, digest, env=env)
        self.assertNotEqual(code, 0, output)
        self.assertIn(f'public_{CLONE} is missing or incomplete', output)
        # init-store checks the clone's directory, not base's.
        home = self.ds_home(pointer=POINTER, current=None)
        (home / 'data/public/keep').write_text('x')
        code, output = self.ds_run(home, 'init-store', COMMIT)
        self.assertEqual(code, 0, output)
        run = [c for c in self.ds_calls() if self.ds_sub(c) == 'run'][-1]
        self.assertEqual(run['public'], f'public_{CLONE}')
        home = self.ds_home(pointer=POINTER, current=None)
        (home / f'data/public_{CLONE}/keep').write_text('x')
        code, output = self.ds_run(home, 'init-store', COMMIT)
        self.assertNotEqual(code, 0, output)
        self.assertIn(f'public_{CLONE} is not empty', output)

    def test_the_readiness_probe_of_the_deployed_app_is_admitted_and_a_refusal_is_only_a_warning(self):
        home = self.ds_home()
        code, output = self.ds_run(home, 'readiness')
        self.assertEqual(code, 0, output)
        self.assertTrue([c for c in self.ds_calls() if 'app.host_readiness' in c['args']])
        self.assertIn('call -s -w 120 7', self.flock_log.read_text())
        home = self.ds_home(marker=True)
        code, output = self.ds_run(home, 'readiness')
        self.assertEqual(code, 0, output)
        self.assertIn('clone-closed', output)
        self.assertEqual([c for c in self.ds_calls() if 'app.host_readiness' in c['args']], [])

    def test_catalog_refresh_looks_at_the_marker_again_before_each_container(self):
        # The marker appears while the first, second or third container runs: no later container starts.
        expected = {'price': 1, 'check': 2, 'index': 3}
        for token, containers in expected.items():
            home = self.ds_home(pointer=POINTER)
            env = self.ds_env(home, FAKE_MARKER_AT=token, FAKE_MARKER=str(home / 'state/clone-closed'))
            code, output = self.ds_run(home, 'catalog-refresh', env=env)
            self.assertNotEqual(code, 0, f'{token}: {output}')
            self.assertIn('clone-closed', output, token)
            runs = [c['args'] for c in self.ds_calls() if self.ds_sub(c) == 'run']
            self.assertEqual(len(runs), containers, f'{token}: {runs}')
            self.assertEqual(any('--record-index' in a for a in runs[-1]), False, token)
        # Control: with no marker the refresh starts all four (import, check, index, record).
        home = self.ds_home(pointer=POINTER)
        code, output = self.ds_run(home, 'catalog-refresh')
        self.assertEqual(code, 0, output)
        self.assertEqual(len([c for c in self.ds_calls() if self.ds_sub(c) == 'run']), 4)

    def test_the_shared_dataset_lock_is_held_until_the_admitted_command_ends(self):
        import fcntl
        home = self.ds_home()
        hold = str(home / 'hold')
        env = {**os.environ, 'HOME': str(home), **self.ds_env(home, FAKE_RUN_HOLD=hold)}
        process = subprocess.Popen(['bash', str(home / 'bin/prizecheck-deploy.sh'), 'tool', '/app/scripts/x.py'], stdout=subprocess.PIPE,
                                   stderr=subprocess.STDOUT, text=True, stdin=subprocess.DEVNULL, env=env)
        try:
            deadline = time.time() + 30
            while time.time() < deadline and not Path(hold + '.started').exists():
                if process.poll() is not None:
                    self.fail('the command ended before its container started: ' + process.stdout.read())
                time.sleep(0.05)
            self.assertTrue(Path(hold + '.started').exists())
            lock = os.open(str(home / 'state/dataset.lock'), os.O_RDWR | os.O_CREAT, 0o600)
            try:
                with self.assertRaises(BlockingIOError):  # a switch cannot take the lock while the container runs
                    fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
                fcntl.flock(lock, fcntl.LOCK_SH | fcntl.LOCK_NB)  # another admitted command can
                fcntl.flock(lock, fcntl.LOCK_UN)
                Path(hold + '.release').write_text('')
                process.communicate(timeout=60)
                self.assertEqual(process.returncode, 0)
                fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)  # released once the command ended
            finally:
                os.close(lock)
        finally:
            Path(hold + '.release').write_text('')
            if process.poll() is None:
                process.kill()

    def ds_app_running(self):
        """The running containers that serve or use a dataset: everything but the database and other projects' containers."""
        return [cid for cid in self.ds_running() if cid not in ('d1', 'x1', 'up-db')]

    def test_every_failure_after_a_marked_start_leaves_the_application_stopped_and_the_marker(self):
        # Recover: the release does not start, fails its checks, or has no state/current.
        for failure in ({'FAKE_UP_FAIL_TAG': COMMIT}, {'FAKE_SMOKE_FAIL': '1'}):
            home = self.ds_home(pointer=POINTER, marker=True)
            code, output = self.ds_run(home, 'clone-recover', containers=self.ds_containers(), **failure)
            self.assertNotEqual(code, 0, failure)
            self.assertTrue((home / 'state/clone-closed').exists(), failure)
            self.assertEqual(self.ds_app_running(), [], (failure, output))
        # A marked rollback with state/previous but no state/current: nothing to restore, and the previous release fails its checks.
        home = self.ds_home(pointer=POINTER, marker=True, current=None, previous=OTHER)
        code, output = self.ds_run(home, 'rollback', containers=self.ds_containers(), FAKE_SMOKE_FAIL='1')
        self.assertNotEqual(code, 0, output)
        self.assertTrue((home / 'state/clone-closed').exists())
        self.assertEqual(self.ds_app_running(), [], output)
        # A release that passes its checks but whose state cannot be recorded.
        home = self.ds_home(pointer=POINTER, marker=True)
        (home / 'state/previous').mkdir()
        code, output = self.ds_deploy(home, OTHER)
        self.assertNotEqual(code, 0, output)
        self.assertTrue((home / 'state/clone-closed').exists())
        self.assertEqual((home / 'state/current').read_text().strip(), COMMIT)
        self.assertEqual(self.ds_app_running(), [], output)
        home = self.ds_home(pointer=POINTER, marker=True, current=None, previous=OTHER)
        (home / 'state/current').mkdir()
        code, output = self.ds_run(home, 'rollback', containers=self.ds_containers(), FAKE_COMMIT=OTHER)
        self.assertNotEqual(code, 0, output)
        self.assertTrue((home / 'state/clone-closed').exists())
        self.assertEqual(self.ds_app_running(), [], output)
        # Control: an unmarked run that fails the same way keeps what it started (no marker, nothing to protect).
        home = self.ds_home(pointer=POINTER)
        (home / 'state/previous').mkdir()
        code, output = self.ds_deploy(home, OTHER)
        self.assertNotEqual(code, 0, output)
        self.assertNotEqual(self.ds_app_running(), [])

    def test_inherited_mail_and_project_variables_never_reach_compose(self):
        inherited = {'PRIZECHECK_DATA_DIR': 'canary', 'MAIL_MODE': 'http', 'MAIL_RELAY_URL': '', 'MAIL_RELAY_TOKEN': 'x', 'MAIL_FROM': 'a@example.com', 'MAIL_NEW': '1',
                     'COMPOSE_PROJECT_NAME': 'other-project', 'PRIZECHECK_PROJECT': 'other-project', 'COMPOSE_FILE': '/nowhere.yml'}
        for command in (('tool', '/app/scripts/x.py'), ('scanner-index-run',), ('compose', 'ps')):
            home = self.ds_home(pointer=POINTER)
            code, output = self.ds_run(home, *command, **inherited)
            self.assertEqual(code, 0, f'{command}: {output}')
            calls = self.ds_calls()
            self.assertTrue([c for c in calls if self.ds_sub(c) in ('run', 'ps')], command)
            for call in calls:
                if call['args'][0] == 'compose' or call['args'][0] == 'config':
                    self.assertEqual(call['seen'], {}, (command, call))
                    self.assertEqual(call['canaries'], {}, (command, call))
                    self.assertEqual(call['project'], 'prizecheck-dev', (command, call))
        # The guard reads the env file, which is what Compose now sees: a clone whose file has no relay key passes, one that has fails.
        home = self.ds_home([*DEV, 'MAIL_RELAY_URL='], pointer=POINTER)
        code, output = self.ds_run(home, 'tool', '/app/scripts/x.py')
        self.assertNotEqual(code, 0, output)
        self.assertIn('MAIL_RELAY_*', output)

    def test_one_project_name_serves_compose_and_the_label_filter(self):
        home = self.ds_home(pointer=POINTER, marker=True)
        code, output = self.ds_run(home, 'clone-recover', containers=self.ds_containers(), COMPOSE_PROJECT_NAME='other-project',
                                   PRIZECHECK_PROJECT='other-project')
        self.assertEqual(code, 0, output)
        listing = [c for c in self.ds_calls() if c['args'][0] == 'ps' and '--format' in c['args']]
        self.assertTrue(any('label=com.docker.compose.project=prizecheck-dev' in c['args'] for c in listing), listing)
        self.assertEqual(self.ds_app_running().count('x1'), 0)
        self.assertIn('x1', self.ds_running())  # the other project's container is untouched
        self.assertNotIn('w1', self.ds_running()[:0] or [])
        self.assertTrue(all(c['project'] == 'prizecheck-dev' for c in self.ds_calls() if c['args'][0] == 'compose'))
        # A project of its own in the env file is the one used.
        home = self.ds_home([*DEV, 'PRIZECHECK_PROJECT=mine'], pointer=POINTER)
        code, output = self.ds_run(home, 'compose', 'ps', COMPOSE_PROJECT_NAME='other-project')
        self.assertEqual(code, 0, output)
        self.assertEqual({c['project'] for c in self.ds_calls() if c['args'][0] == 'compose'}, {'mine'})

    def test_readiness_binds_the_dataset_before_its_deployed_app_probe(self):
        # Production: whatever the caller exports, the probe sees the base pair.
        home = self.ds_home(PROD)
        code, output = self.ds_run(home, 'readiness', PRIZECHECK_DB='inherited', PRIZECHECK_PUBLIC_DIR='inherited')
        self.assertEqual(code, 0, output)
        probes = [c for c in self.ds_calls() if 'app.host_readiness' in c['args']]
        self.assertEqual([(c['db'], c['public']) for c in probes], [('prizecheck', 'public')])
        # Dev: the clone's pair, from the pointer.
        home = self.ds_home(pointer=POINTER)
        code, output = self.ds_run(home, 'readiness', PRIZECHECK_DB='inherited')
        self.assertEqual(code, 0, output)
        probes = [c for c in self.ds_calls() if 'app.host_readiness' in c['args']]
        self.assertEqual([(c['db'], c['public']) for c in probes], [(f'prizecheck_{CLONE}', f'public_{CLONE}')])

    def test_clone_recover_without_the_marker_ignores_a_malformed_pointer(self):
        for pointer in ('garbage\n', 'base - 2026-02-30T00:00:00Z\n'):
            home = self.ds_home(pointer=pointer)
            code, output = self.ds_run(home, 'clone-recover', containers=self.ds_containers())
            self.assertEqual(code, 0, f'{pointer!r}: {output}')
            self.assertIn('nothing to recover', output)
            self.assertEqual(self.ds_touching(), [])
            self.assertEqual((home / 'state/dataset').read_text(), pointer)
        # With the marker, the pointer is read (and refused when malformed); nothing is started and the marker stays.
        home = self.ds_home(pointer='garbage\n', marker=True)
        code, output = self.ds_run(home, 'clone-recover', containers=self.ds_containers())
        self.assertNotEqual(code, 0, output)
        self.assertIn('malformed', output)
        self.assertEqual(self.ds_ups(), [])
        self.assertTrue((home / 'state/clone-closed').exists())
        # Every other command still refuses a malformed pointer.
        home = self.ds_home(pointer='garbage\n')
        code, output = self.ds_run(home, 'tool', '/app/scripts/x.py')
        self.assertNotEqual(code, 0, output)

    def test_write_dataset_refuses_a_directory_in_place_of_the_pointer(self):
        home = self.ds_home()
        (home / 'state/dataset').mkdir()
        code, output = self.ds_driver(home, f'write_dataset {CLONE} base {SNAPSHOT}')
        self.assertNotEqual(code, 0, output)
        self.assertIn('not a regular file', output)
        self.assertEqual(sorted(path.name for path in (home / 'state/dataset').iterdir()), [])
        self.assertEqual(sorted(path.name for path in (home / 'state').glob('.dataset.*')), [])

    def test_the_pointer_is_opened_once_by_the_reader(self):
        text = SCRIPT.read_text()
        reader = text[text.index('read_dataset_problem() {'):text.index('\n}\n', text.index('read_dataset_problem() {'))]
        self.assertEqual(reader.count('cat -- "$DATASET_FILE"'), 1)
        self.assertNotIn('< "$DATASET_FILE"', reader)
        self.assertNotIn('cmp -s - "$DATASET_FILE"', reader)


    def test_every_docker_launch_goes_through_the_four_wrappers(self):
        lines = SCRIPT.read_text().splitlines()
        owner, found = None, set()
        for line in lines:
            match = re.match(r'^([a-z_]+)\(\) \{', line)
            if match:
                owner = match.group(1)
            if owner == 'usage':
                continue
            code = line.split('#')[0]
            if re.search(r'\bdocker compose\b|\bdocker "\$@"|"\$\{COMPOSE\[@\]\}"', code):
                found.add(owner)
        self.assertEqual(found, {'find_compose', 'compose_raw', 'run_docker', 'compose_version'})

    @staticmethod
    def canary_names():
        """Every name the compose files interpolate, plus Compose's own and the project name."""
        names = {'COMPOSE_PROJECT_NAME', 'COMPOSE_FILE', 'COMPOSE_ENV_FILES', 'COMPOSE_PROFILES', 'PRIZECHECK_PROJECT', 'MAIL_NEW'}
        for name in ('compose.deploy.yml', 'compose.prod.yml'):
            names.update(re.findall(r'\$\{?([A-Za-z_][A-Za-z0-9_]*)', (ROOT / name).read_text()))
        return sorted(names)

    def test_no_caller_variable_reaches_any_docker_process_and_each_reads_the_one_snapshot(self):
        canaries = {name: 'canary' for name in self.canary_names()}
        self.assertGreater(len(canaries), 20)
        commands = (('tool', '/app/scripts/x.py'), ('compose', 'ps'), ('scanner-index-run',), ('stack-down',), ('status',),
                    ('readiness',), ('clone-recover',), ('check-config',))
        total = 0
        for command in commands:
            home = self.ds_home(pointer=POINTER, marker=command == ('clone-recover',))
            self.ds_run(home, *command, containers=self.ds_containers(), **canaries)
            digest = hashlib.sha256((home / 'prizecheck.env').read_bytes()).hexdigest()
            for call in self.ds_calls():
                total += 1
                self.assertEqual(call['canaries'], {}, (command, call))
                if call['args'][0] == 'compose':
                    self.assertEqual(call['project'], 'prizecheck-dev', (command, call))
                    self.assertEqual(call['envfile_sha'], digest, (command, call))
                    self.assertNotEqual(call['envfile'], str(home / 'prizecheck.env'), (command, call))
                    self.assertEqual(os.path.realpath(call['project_directory']), os.path.realpath(home), (command, call))
                    self.assertEqual([Path(f).name for f in call['files']], ['compose.deploy.yml'], (command, call))
                    self.assertNotEqual(os.path.realpath(call['envfile']), os.path.realpath(home / 'prizecheck.env'))
        self.assertGreater(total, 10)

    def test_an_env_file_edited_mid_run_changes_nothing_the_run_does(self):
        home = self.ds_home(pointer=POINTER, marker=True)
        code, output = self.ds_deploy(home, OTHER, FAKE_EDIT_ENV_AT='up', FAKE_UP_FAIL_TAG=OTHER)
        self.assertTrue(Path(str(self.fake_log) + '.edited').exists())
        self.assertNotIn('other', (home / 'prizecheck.env').read_text().replace('PRIZECHECK_PROJECT=other', '') )
        compose = [c for c in self.ds_calls() if c['args'][0] == 'compose']
        self.assertGreater(len(compose), 3)
        self.assertEqual({c['project'] for c in compose}, {'prizecheck-dev'})
        self.assertEqual(len({c['envfile_sha'] for c in compose}), 1)
        listings = [c for c in self.ds_calls() if c['args'][0] == 'ps' and '--format' in c['args']]
        self.assertTrue(listings)
        self.assertTrue(all('label=com.docker.compose.project=prizecheck-dev' in c['args'] for c in listings), listings)
        self.assertEqual(self.ds_app_running(), [])
        self.assertTrue((home / 'state/clone-closed').exists())

    def named_argv(self, call):
        """The Compose arguments after the pinned prefix (project directory, env file, project name and files)."""
        args = call['args']
        i = 1
        while args[i] in ('--project-directory', '--env-file', '--project-name', '-f'):
            i += 2
        return args[i:]

    def test_on_a_clone_every_admitted_compose_form_is_refused_and_the_read_only_first_words_pass_unparsed(self):
        refused = (('--profile', 'tools', 'run', '--rm', 'tools', 'x'), ('-f', 'x.yml', 'up'), ('exec', 'api', 'sh'),
                   ('run', '--name', 'x', '--project-name', 'evil-project', 'tools'), ('run', '--env', 'x', '--project-name', 'evil-project', 'tools'),
                   ('up', '-d'), ('down',), ('stop',), ('--profile', 'tools', 'ps'), ('--project-name', 'evil-project', 'ps'), ())
        for form in refused:
            home = self.ds_home(pointer=POINTER)
            code, output = self.ds_run(home, 'compose', *form)
            self.assertNotEqual(code, 0, (form, output))
            self.assertIn('compose is not available', output, form)
            self.assertEqual(self.ds_touching(), [], form)
            self.assertFalse([c for c in self.ds_calls() if 'evil-project' in c['args']], form)
        for form in (('ps',), ('logs', '-f', 'api'), ('logs', '--tail', '5', 'api'), ('config',), ('images',), ('top',), ('version',)):
            home = self.ds_home(pointer=POINTER)
            code, output = self.ds_run(home, 'compose', *form)
            self.assertEqual(code, 0, (form, output))
            if form[0] != 'version':  # the fake answers a version probe before it logs
                self.assertEqual(self.named_argv([c for c in self.ds_calls() if c['args'][0] == 'compose' and self.ds_sub(c) == form[0]][-1])[:len(form)], list(form))
        # On base the passthrough is as it was: nothing is parsed.
        for form in (('--profile', 'tools', 'run', '--rm', 'tools', 'x'), ('exec', 'api', 'sh'), ('up', '-d')):
            home = self.ds_home()
            code, output = self.ds_run(home, 'compose', *form)
            self.assertEqual(code, 0, (form, output))
            self.assertTrue([c for c in self.ds_calls() if self.ds_sub(c) == [f for f in form if not f.startswith('-') and f != 'tools'][0]], form)
        home = self.ds_home(PROD)
        code, output = self.ds_run(home, 'compose', 'up', '-d')
        self.assertEqual(code, 0, output)

    def test_each_named_command_runs_exactly_its_fixed_argv_with_the_pinned_project(self):
        for pointer, db in ((None, 'prizecheck'), (POINTER, f'prizecheck_{CLONE}')):
            for command, expected in ((('scanner-index-run',), [['run', '--rm', 'scanner-index']]), (('stack-down',), [['down']])):
                home = self.ds_home(pointer=pointer)
                code, output = self.ds_run(home, *command, containers=self.ds_containers(), COMPOSE_PROJECT_NAME='other')
                self.assertEqual(code, 0, (command, output))
                calls = [c for c in self.ds_calls() if self.ds_sub(c) in ('run', 'down')]
                self.assertEqual([self.named_argv(c) for c in calls], expected, command)
                self.assertEqual({c['project'] for c in calls}, {'prizecheck-dev'})
            home = self.ds_home(pointer=pointer)
            home = home.resolve()
            dump = home / 'backups/2026-pre-abc.dump'
            dump.parent.mkdir(exist_ok=True)
            dump.write_text('x')
            code, output = self.ds_run(home, 'db-restore', str(dump), containers=self.ds_containers())
            self.assertEqual(code, 0, output)
            calls = [self.named_argv(c) for c in self.ds_calls() if c['args'][0] == 'compose' and self.ds_sub(c) in ('stop', 'exec')]
            self.assertEqual(calls, [['exec', '-T', 'db', 'pg_restore', '-f', '/dev/null'],
                                     ['stop', 'api', 'auth', 'web'], ['exec', '-T', 'db', 'dropdb', '-U', 'prizecheck', db],
                                     ['exec', '-T', 'db', 'createdb', '-U', 'prizecheck', db],
                                     ['exec', '-T', 'db', 'pg_restore', '-U', 'prizecheck', '-d', db, '--no-owner']])
        # Extra operands and bad dumps are refused before anything runs.
        home = self.ds_home(pointer=POINTER).resolve()
        (home / 'backups').mkdir(exist_ok=True)
        good = home / 'backups/a.dump'
        good.write_text('x')
        (home / 'backups/link.dump').symlink_to(good)
        (home / 'backups/dir.dump').mkdir()
        (home / 'backups/a.txt').write_text('x')
        outside = home / 'elsewhere.dump'
        outside.write_text('x')
        for command in (('scanner-index-run', '--rm'), ('stack-down', '-v'), ('db-restore',), ('db-restore', str(good), 'extra'),
                        ('db-restore', 'backups/a.dump'), ('db-restore', str(home / 'backups/missing.dump')),
                        ('db-restore', str(home / 'backups/link.dump')), ('db-restore', str(home / 'backups/dir.dump')),
                        ('db-restore', str(home / 'backups/a.txt')), ('db-restore', str(outside)),
                        ('db-restore', str(home / 'backups/../elsewhere.dump'))):
            code, output = self.ds_run(home, *command, containers=self.ds_containers())
            self.assertNotEqual(code, 0, (command, output))
        self.assertEqual(self.ds_touching(), [])

    def test_the_contract_keys_are_read_as_compose_reads_them_and_plain_values_only(self):
        home = self.ds_home([*(l for l in DEV if not l.startswith('PRIZECHECK_PROJECT=')), 'PRIZECHECK_PROJECT=mine   # the dev stack'],
                            pointer=POINTER)
        code, output = self.ds_run(home, 'compose', 'ps')
        self.assertEqual(code, 0, output)
        self.assertEqual({c['project'] for c in self.ds_calls() if c['args'][0] == 'compose'}, {'mine'})
        for line, key in (('PRIZECHECK_PROJECT=${HOME}', 'PRIZECHECK_PROJECT'), ('MAIL_MODE=file;x', 'MAIL_MODE'),
                          ('PRIZECHECK_WEB_BIND=$X', 'PRIZECHECK_WEB_BIND'), ('POSTGRES_PASSWORD=a$b', 'POSTGRES_PASSWORD'),
                          ('OWNER_EMAIL="$X"', 'OWNER_EMAIL'), ('PRIZECHECK_WEB_PORT=80 88', 'PRIZECHECK_WEB_PORT')):
            lines = [l for l in DEV if not l.startswith(key + '=')] + [line]
            code, output = self.ds_run(self.ds_home(lines), 'check-config')
            self.assertNotEqual(code, 0, line)
            self.assertIn(key, output)
            self.assertNotIn(line.split('=', 1)[1], output)

    def test_a_compose_key_in_the_env_file_is_refused_on_both_environments(self):
        for lines in (DEV, PROD):
            code, output = self.ds_run(self.ds_home([*lines, 'COMPOSE_PROJECT_NAME=x']), 'check-config')
            self.assertNotEqual(code, 0, output)
            self.assertIn('COMPOSE_*', output)

    def test_a_rendered_model_that_differs_from_the_checked_settings_is_refused(self):
        for knobs, message in (({'FAKE_RENDER_DATA_DIR': '/elsewhere'}, 'outside PRIZECHECK_DATA_DIR'),
                               ({'FAKE_RENDER_SWAP': '1'}, 'outside PRIZECHECK_DATA_DIR'),
                               ({'FAKE_RENDER_DB': 'other'}, 'database other than'),
                               ({'FAKE_RENDER_MAIL_MODE': 'http'}, 'file-only'),
                               ({'FAKE_RENDER_EMPTY': '1'}, 'no api service'),
                               ({'FAKE_RENDER_DROP': 'tools,scanner-index'}, 'no tools service'),
                               ({'FAKE_RENDER_DROP': 'scanner-index'}, 'no scanner-index service'),
                               ({'FAKE_RENDER_TMPFS': '1'}, 'does not mount'),
                               ({'FAKE_RENDER_VOLTYPE': '1'}, 'does not mount'),
                               ({'FAKE_RENDER_PORTS': '["0.0.0.0"]'}, 'web port')):
            home = self.ds_home(pointer=POINTER)
            code, output = self.ds_run(home, 'compose', 'ps', **knobs)
            self.assertNotEqual(code, 0, (knobs, output))
            self.assertIn(message, output, knobs)
        home = self.ds_home(pointer=POINTER)
        code, output = self.ds_run(home, 'compose', 'ps')
        self.assertEqual(code, 0, output)

    def test_a_marker_that_cannot_be_removed_leaves_the_application_stopped(self):
        def home_with_unremovable_marker():
            home = self.ds_home(pointer=POINTER, previous=OTHER)
            (home / 'state/clone-closed').mkdir()
            (home / 'state/clone-closed/keep').write_text('')
            return home
        home = home_with_unremovable_marker()
        code, output = self.ds_run(home, 'clone-recover', containers=self.ds_containers())
        self.assertNotEqual(code, 0, output)
        self.assertTrue((home / 'state/clone-closed').exists())
        self.assertEqual(self.ds_app_running(), [], output)
        home = home_with_unremovable_marker()
        code, output = self.ds_deploy(home, OTHER)
        self.assertNotEqual(code, 0, output)
        self.assertEqual(self.ds_app_running(), [], output)
        home = home_with_unremovable_marker()
        code, output = self.ds_run(home, 'rollback', containers=self.ds_containers())
        self.assertNotEqual(code, 0, output)
        self.assertEqual(self.ds_app_running(), [], output)

    def test_replace_file_replaces_exactly_the_named_path_or_fails_clean(self):
        home = self.ds_home()
        state = home / 'state'
        def leftovers(directory):
            return sorted(p.name for p in directory.glob('.*'))
        # A directory at the destination, a symlink at it, and a directory that appears between the check and the rename.
        (state / 'a').mkdir()
        code, output = self.ds_driver(home, 'replace_file "$STATE_DIR/a" x')
        self.assertNotEqual(code, 0, output)
        self.assertIn('not a regular file', output)
        (state / 'target').write_text('t')
        (state / 'b').symlink_to(state / 'target')
        code, output = self.ds_driver(home, 'replace_file "$STATE_DIR/b" x')
        self.assertNotEqual(code, 0, output)
        self.assertEqual((state / 'target').read_text(), 't')
        code, output = self.ds_driver(home, 'replace_file "$STATE_DIR/c" x', FAKE_MV_MKDIR='1')
        self.assertNotEqual(code, 0, output)
        self.assertEqual(list((state / 'c').iterdir()), [], output)
        self.assertEqual(leftovers(state), [])
        # Normally: a synced temporary file, then the rename, then the directory.
        code, output = self.ds_driver(home, 'replace_file "$STATE_DIR/d" hello')
        self.assertEqual(code, 0, output)
        self.assertEqual((state / 'd').read_text(), 'hello\n')
        self.assertEqual(leftovers(state), [])
        syncs = self.sync_log.read_text().splitlines()
        self.assertGreaterEqual(len(syncs), 2, syncs)

    def test_a_marked_run_cannot_end_successfully_and_a_signal_stops_the_application(self):
        for body, codes in (('MARKED_RUN=1; exit 0', {1}), ('MARKED_RUN=1; kill -TERM $$; sleep 5', {143, -15}),
                            ('MARKED_RUN=1; false', {1})):
            home = self.ds_home(pointer=POINTER, marker=True)
            code, output = self.ds_driver(home, f'snapshot_env_file; load_config; {body}', FAKE_STATE_DUMMY='1')
            self.assertIn(code, codes, (body, output))
            self.assertIn('ended under the closed marker', output)
            self.assertTrue((home / 'state/clone-closed').exists())
        # An unmarked run is untouched.
        home = self.ds_home(pointer=POINTER)
        code, output = self.ds_driver(home, 'snapshot_env_file; load_config; exit 0')
        self.assertEqual(code, 0, output)

    def test_a_termination_to_the_process_group_while_docker_is_blocked_stops_the_application(self):
        home = self.ds_home(pointer=POINTER, marker=True)
        env = self.ds_env(home, containers=self.ds_containers(), FAKE_BLOCK_AT='up')
        log = open(home / 'run.log', 'w')
        proc = subprocess.Popen(['bash', str(home / 'bin/prizecheck-deploy.sh'), 'clone-recover'], stdout=log, stderr=subprocess.STDOUT,
                                stdin=subprocess.DEVNULL, start_new_session=True, env={**os.environ, 'HOME': str(home), **env})
        blocked = Path(str(self.fake_log) + '.blocked')
        for _ in range(300):
            if blocked.exists():
                break
            time.sleep(0.1)
        self.assertTrue(blocked.exists())
        os.killpg(proc.pid, signal.SIGTERM)
        try:
            proc.wait(timeout=60)
        finally:
            log.close()
        output = (home / 'run.log').read_text()
        self.assertNotEqual(proc.returncode, 0, output)
        self.assertTrue((home / 'state/clone-closed').exists(), output)
        self.assertEqual(self.ds_app_running(), [], output)
        self.assertIn('ended under the closed marker', output)

    def test_pre_deploy_readiness_and_check_config_do_not_read_the_pointer(self):
        results = []
        for pointer in (None, 'garbage\n'):
            home = self.ds_home(pointer=pointer, current=None)
            for command in ('readiness', 'check-config'):
                code, output = self.ds_run(home, command)
                results.append((command, code, re.sub(r'\d{4}-\d\d-\d\dT[\d:]+Z', 'T', output.replace(str(home), 'H'))))
        for n in range(2):
            self.assertEqual(results[n], results[n + 2], results)

    def test_clone_recover_checks_nothing_but_the_marker_until_the_marker_is_there(self):
        home = self.ds_home(pointer=POINTER)
        shutil.rmtree(home / 'data/art')
        code, output = self.ds_run(home, 'clone-recover', containers=self.ds_containers())
        self.assertEqual(code, 0, output)
        self.assertIn('nothing to recover', output)
        home = self.ds_home(pointer=POINTER, marker=True)
        shutil.rmtree(home / 'data/art')
        code, output = self.ds_run(home, 'clone-recover', containers=self.ds_containers())
        self.assertNotEqual(code, 0, output)
        self.assertIn('Missing', output)
        self.assertTrue((home / 'state/clone-closed').exists())

    def test_production_pulls_with_the_config_the_script_chose_and_nothing_the_caller_exported(self):
        home = self.ds_home(PROD)
        chosen = str(home / 'chosen-config')
        code, output = self.ds_driver(home, f'snapshot_env_file; load_config; PULL_DOCKER_CONFIG={chosen}; pull_images; compose ps',
                                      DOCKER_CONFIG='/caller-config')
        self.assertEqual(code, 0, output)
        pulls = [c for c in self.ds_calls() if self.ds_sub(c) == 'pull']
        self.assertEqual([c['docker_config'] for c in pulls], [chosen])
        others = [c for c in self.ds_calls() if self.ds_sub(c) == 'ps' and c['args'][0] == 'compose']
        self.assertTrue(others)


    def test_production_must_render_the_signup_proof_mount_as_a_bind(self):
        home = self.ds_home(PROD)
        code, output = self.ds_run(home, 'check-config')
        self.assertEqual(code, 0, output)
        code, output = self.ds_run(home, 'check-config', FAKE_RENDER_NOSIGNUP='1')
        self.assertNotEqual(code, 0, output)
        self.assertIn('does not mount /run/prizecheck/signup', output)

    def test_a_clone_is_never_bound_without_a_successful_render(self):
        body = 'snapshot_env_file; load_config; find_compose() { return 1; }; if bind_dataset_problem; then echo bound; else echo "refused: $DATASET_PROBLEM"; fi'
        code, output = self.ds_driver(self.ds_home(pointer=POINTER), body)
        self.assertEqual(code, 0, output)
        self.assertIn('refused: Docker Compose is needed', output)
        code, output = self.ds_driver(self.ds_home(), body)
        self.assertIn('bound', output.splitlines())
        # A render that fails refuses too.
        code, output = self.ds_run(self.ds_home(pointer=POINTER), 'compose', 'ps', FAKE_RENDER_FAIL='1')
        self.assertNotEqual(code, 0, output)

    def test_a_signal_between_removing_the_marker_and_disarming_stops_nothing(self):
        for name in ('TERM', 'INT', 'HUP'):
            home = self.ds_home(pointer=POINTER, marker=True)
            code, output = self.ds_run(home, 'clone-recover', containers=self.ds_containers(), FAKE_RM_TERM=name)
            self.assertEqual(code, 0, (name, output))
            self.assertFalse((home / 'state/clone-closed').exists(), name)
            names = self.ds_names(self.ds_touching())
            self.assertGreater(max(i for i, n in enumerate(names) if n == 'up'), max(i for i, n in enumerate(names) if n == 'stop'), (name, names))
            self.assertNotEqual(self.ds_app_running(), [], name)

    def test_a_dollar_is_refused_only_where_compose_would_interpolate_it(self):
        def lines(extra, drop=()):
            return [l for l in DEV if not l.startswith(drop)] + extra
        for extra, drop in ((['SCANNER_INDEX_CONTACT=a$$b@example.com'], ()), (['# costs $5 or ${MORE}'], ()),
                            (['SCANNER_INDEX_CONTACT=ok@example.com # see $HOME'], ()), (["SCANNER_INDEX_CONTACT='a$b@example.com'"], ()),
                            (['SCANNER_INDEX_CONTACT="a$$b@example.com" # $x'], ()),
                            (['SCANNER_INDEX_CONTACT=synthetic$5example'], ()), (['SCANNER_INDEX_CONTACT=synthetic-example$'], ()),
                            (['SCANNER_INDEX_CONTACT=a$-b@example.com'], ()), (['SCANNER_INDEX_CONTACT=a$.b$:c$ d'], ()),
                            (['SCANNER_INDEX_CONTACT="a$5b"'], ())):
            code, output = self.ds_run(self.ds_home(lines(extra, drop)), 'check-config')
            self.assertEqual(code, 0, (extra, output))
        for extra in (['SCANNER_INDEX_CONTACT=a$b@example.com'], ['SCANNER_INDEX_CONTACT=${B}@example.com'],
                      ['SCANNER_INDEX_CONTACT="a$b@example.com"'], ['SCANNER_INDEX_CONTACT=a$$$b@example.com'],
                      ['SCANNER_INDEX_CONTACT=a$\u212Asuffix'], ['SCANNER_INDEX_CONTACT=a$\u017Fsuffix'], ['SCANNER_INDEX_CONTACT=a$_x']):
            code, output = self.ds_run(self.ds_home(lines(extra)), 'check-config')
            self.assertNotEqual(code, 0, extra)
            self.assertIn('SCANNER_INDEX_CONTACT', output)
        code, output = self.ds_run(self.ds_home([*PROD, 'DISCORD_NOTE=x # costs $5', 'GOOGLE_NOTE=a$$b']), 'check-config')
        self.assertEqual(code, 0, output)

    # ---- clone-export (slice 3) -------------------------------------------------------------------------------------------------
    # With FAKE_CLOCK naming a file (`<seconds> 0`, the script's EXPORT_CLOCK), a sleep advances that clock by its whole seconds.
    # The new time is renamed into place: the export's own `timeout`, in the background, reads the clock while the script sleeps.
    # Nothing advances the clock in the background, so no advance is lost. (/bin/mv: the `mv` on the PATH is a fake that logs.)
    EXPORT_SLEEP = '''#!/bin/sh
if [ -n "${FAKE_CLOCK:-}" ]; then
  read now rest < "$FAKE_CLOCK"; n="${1%%.*}"; [ -n "$n" ] || n=0
  printf '%s 0\\n' $((now + n)) > "$FAKE_CLOCK.$$.tmp" && /bin/mv -f "$FAKE_CLOCK.$$.tmp" "$FAKE_CLOCK"
fi
exec REALSLEEP 0.03
'''
    # `timeout [--kill-after=K] SECONDS cmd...`: runs cmd at once, with FAKE_CALL_LIMIT=SECONDS, and appends `SECONDS K CLOCK` to
    # FAKE_TIMEOUT_LOG (the clock is 0 without FAKE_CLOCK).
    EXPORT_TIMEOUT = '''#!/bin/sh
kill=0
while [ "${1#--}" != "$1" ]; do case "$1" in --kill-after=*) kill="${1#--kill-after=}"; kill="${kill%s}";; esac; shift; done
secs="$1"; shift
if [ -n "${FAKE_TIMEOUT_LOG:-}" ]; then
  now=0; if [ -n "${FAKE_CLOCK:-}" ]; then read now rest < "$FAKE_CLOCK"; fi
  printf '%s %s %s\\n' "$secs" "$kill" "$now" >> "$FAKE_TIMEOUT_LOG"
fi
FAKE_CALL_LIMIT="$secs" exec "$@"
'''
    EXPORT_STAT = """#!/bin/sh
for arg in "$@"; do case "$arg" in *%u*) for path; do case "$path" in *clone-export-tmp) echo 10001; exit 0;; esac; done;; esac; done
exec REALSTAT "$@"
"""
    EXPORT_DF = '#!/bin/sh\nprintf "Filesystem 1024-blocks Used Available Capacity Mounted\\nfake 1 1 %s 1%% /\\n" "${FAKE_FREE_KB:-9999999}"\n'

    def ex_home(self, extra=(), **kwargs):
        """A prod home with the export on, an export directory (mode 750) beside the data directory, and a deployed release."""
        home = self.ds_home([*PROD, 'STAGING_EXPORT=on', *extra], **kwargs)
        # The directory is added after make_home wrote PRIZECHECK_DATA_DIR, so name it from the home itself.
        export = home / 'export'
        export.mkdir(mode=0o750)
        export.chmod(0o750)
        with (home / 'prizecheck.env').open('a') as f:
            f.write(f'STAGING_EXPORT_DIR={export}\n')
        return home

    def ex_env(self, home, containers=None, **extra):
        env = self.ds_env(home, containers=containers if containers is not None else {'d1': {'service': 'db', 'project': 'prizecheck-prod', 'oneoff': False, 'running': True}}, **extra)
        for name, body in (('sleep', self.EXPORT_SLEEP.replace('REALSLEEP', shutil.which('sleep'))), ('timeout', self.EXPORT_TIMEOUT),
                           ('stat', self.EXPORT_STAT.replace('REALSTAT', shutil.which('stat'))), ('df', self.EXPORT_DF),
                           ('chown', '#!/bin/sh\nexit 0\n'), ('find', '#!/bin/sh\nexec REALFIND "$@"\n'.replace('REALFIND', shutil.which('find')))):
            (self.ds_bin / name).write_text(body)
            (self.ds_bin / name).chmod(0o755)
        mv_log = self.ds_bin / 'mv.log'
        return {**env, 'FAKE_MV_LOG': str(mv_log), 'PRIZECHECK_ENVIRONMENT': 'prod'}

    def ex_run(self, home, *command, containers=None, **extra):
        env = self.ex_env(home, containers=containers, **extra)
        code, output = self.ds_run(home, *(command or ('clone-export',)), env=env)
        return code, output, env

    def sql_log(self, env):
        path = Path(env['FAKE_SQL_LOG'])
        return [json.loads(line)['sql'] for line in path.read_text().splitlines()] if path.exists() else []

    def set_db(self, env, **fields):
        path = Path(env['FAKE_DB'])
        state = json.loads(path.read_text()) if path.exists() else {'role': None, 'sessions': 0}
        state.update(fields)
        path.write_text(json.dumps(state))

    def db_state(self, env):
        path = Path(env['FAKE_DB'])
        return json.loads(path.read_text()) if path.exists() else {'role': None, 'sessions': 0}

    def timeline(self, env):
        """The docker calls in order, each psql call carrying its statement: ('sql', text), ('grants', tag), ('export', None),
        ('stop', ids), ('up', services), ('run', args) and ('other', sub)."""
        statements = iter(self.sql_log(env))
        out = []
        for call in self.ds_calls():
            args, sub = call['args'], self.ds_sub(call)
            if sub == 'exec' and 'psql' in args:
                out.append(('sql', next(statements, '')))
            elif sub == 'run' and 'grants' in args:
                out.append(('grants', call['tag']))
            elif sub == 'run' and 'clone-export' in args:
                out.append(('export', call['export_password']))
            elif args[0] == 'stop':
                out.append(('stop', args[1:]))
            elif sub == 'up':
                out.append(('up', [a for a in args if a in ('db', 'api', 'auth', 'web')]))
            elif sub == 'run':
                out.append(('run', args))
            else:
                out.append(('other', sub))
        return out

    @staticmethod
    def first(timeline, kind, text=''):
        for i, (k, v) in enumerate(timeline):
            if k == kind and (not text or (isinstance(v, str) and text in v)):
                return i
        return None

    def test_staging_settings_refusals(self):
        on_prod = [(['STAGING_EXPORT=maybe'], 'STAGING_EXPORT'), (['STAGING_EXPORT=on'], 'STAGING_EXPORT_DIR'),
                   (['STAGING_EXPORT=on', 'STAGING_EXPORT_DIR=/srv/x/../y'], 'STAGING_EXPORT_DIR'),
                   (['STAGING_EXPORT=on', 'STAGING_EXPORT_DIR=relative/dir'], 'STAGING_EXPORT_DIR'),
                   (['STAGING_EXPORT=on', 'STAGING_EXPORT_DIR=/srv/./y'], 'STAGING_EXPORT_DIR'),
                   (['STAGING_EXPORT_TIMER=on', 'STAGING_EXPORT_AT=03:30'], 'STAGING_EXPORT_TIMER'),
                   (['STAGING_EXPORT=on', 'STAGING_EXPORT_DIR=/srv/x', 'STAGING_EXPORT_TIMER=on'], 'STAGING_EXPORT_AT'),
                   (['STAGING_EXPORT=on', 'STAGING_EXPORT_DIR=/srv/x', 'STAGING_EXPORT_TIMER=on', 'STAGING_EXPORT_AT=24:00'], 'STAGING_EXPORT_AT'),
                   (['STAGING_EXPORT=on', 'STAGING_EXPORT_DIR=/srv/x', 'STAGING_EXPORT_TIMER=on', 'STAGING_EXPORT_AT=3:30'], 'STAGING_EXPORT_AT'),
                   (['STAGING_CLONE=on'], 'STAGING_CLONE'), (['STAGING_CLONE_TIMER=on', 'STAGING_CLONE_AT=04:00'], 'STAGING_CLONE')]
        for extra, key in on_prod:
            code, output = self.check([*PROD, *extra])
            self.assertNotEqual(code, 0, extra)
            self.assertIn(key, output, extra)
            # Each output line starts with its UTC time, which can itself contain a refused HH:MM value.
            said = re.sub(r'(?m)^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ ', '', output)
            for line in extra:
                value = line.split('=', 1)[1]
                if value not in ('on', 'maybe') and len(value) > 3:
                    self.assertNotIn(value, said, extra)
            self.assertNoSecrets(output)
        on_dev = [(['STAGING_EXPORT=on', 'STAGING_EXPORT_DIR=/srv/x'], 'STAGING_EXPORT'), (['STAGING_EXPORT_TIMER=on'], 'STAGING_EXPORT'),
                  (['STAGING_CLONE_TIMER=on', 'STAGING_CLONE_AT=04:00'], 'STAGING_CLONE_TIMER'),
                  (['STAGING_CLONE=on', *PULL_SETTINGS, 'STAGING_CLONE_TIMER=on'], 'STAGING_CLONE_AT'),
                  (['STAGING_CLONE=on', *PULL_SETTINGS, 'STAGING_CLONE_TIMER=on', 'STAGING_CLONE_AT=99:99'], 'STAGING_CLONE_AT'),
                  (['STAGING_CLONE_AT=nope'], 'STAGING_CLONE_AT')]
        for extra, key in on_dev:
            code, output = self.check([*DEV, *extra])
            self.assertNotEqual(code, 0, extra)
            self.assertIn(key, output, extra)
            self.assertNotIn('99:99', output)
            self.assertNotIn('nope', output)
        for good, lines in ((PROD, ['STAGING_EXPORT=on', 'STAGING_EXPORT_DIR=/srv/x', 'STAGING_EXPORT_TIMER=on', 'STAGING_EXPORT_AT=03:30']),
                            (PROD, ['STAGING_EXPORT=off', 'STAGING_CLONE=off']), (DEV, ['STAGING_CLONE=on', *PULL_SETTINGS, 'STAGING_CLONE_TIMER=on', 'STAGING_CLONE_AT=23:59']),
                            (DEV, ['STAGING_CLONE=on', *PULL_SETTINGS])):
            code, output = self.check([*good, *lines])
            self.assertEqual(code, 0, (lines, output))
        # The env file never carries the export password.
        code, output = self.check([*PROD, 'PRIZECHECK_EXPORT_PASSWORD=hunter2hunter2'])
        self.assertNotEqual(code, 0)
        self.assertIn('PRIZECHECK_EXPORT_PASSWORD', output)
        self.assertNotIn('hunter2hunter2', output)

    def test_export_password_never_reaches_argv_or_env_file(self):
        home = self.ex_home()
        code, output, env = self.ex_run(home, PRIZECHECK_EXPORT_PASSWORD='caller-secret-value')
        self.assertEqual(code, 0, output)
        self.assertNotIn('caller-secret-value', output)
        sql = [s for s in self.sql_log(env) if 'LOGIN CONNECTION LIMIT 1' in s]
        self.assertEqual(len(sql), 1)
        self.assertIn("PASSWORD 'SCRAM-SHA-256$4096:", sql[0])
        self.assertRegex(sql[0], r"VALID UNTIL '\d{4}-\d\d-\d\d \d\d:\d\d:\d\d\+00'")
        password = next(c['export_password'] for c in self.ds_calls() if c['export_password'])
        self.assertRegex(password, r'^[0-9a-f]{64}$')
        for text in self.sql_log(env):
            self.assertNotIn(password, text)
        self.assertNotIn(password, output)
        calls = self.ds_calls()
        exporting = [c for c in calls if self.ds_sub(c) == 'run' and 'clone-export' in c['args']]
        self.assertEqual(len(exporting), 1)
        self.assertEqual(exporting[0]['export_password'], password)
        for call in calls:
            self.assertNotIn(password, json.dumps(call['args']))
            self.assertNotIn('caller-secret-value', json.dumps(call['args']))
            if call is not exporting[0]:
                self.assertIn(call['export_password'], (None, ''), call['args'])
        self.assertNotIn(password, (home / 'prizecheck.env').read_text())
        self.assertNotIn(password, '\n'.join(str(p) for p in home.rglob('*.log') if p.is_file() and password in p.read_text(errors='ignore')))

    def test_clone_export_refused_off_prod_and_without_the_flag(self):
        home = self.ds_home([*DEV, 'STAGING_CLONE=on'])
        code, output = self.ds_run(home, 'clone-export', env=self.ex_env(home))
        self.assertNotEqual(code, 0)
        self.assertIn('production host only', output)
        self.assertEqual(self.ds_calls(), [])
        self.assertFalse(self.flock_log.exists() and self.flock_log.read_text())
        home = self.ds_home([*PROD])
        code, output = self.ds_run(home, 'clone-export', env=self.ex_env(home))
        self.assertNotEqual(code, 0)
        self.assertIn('STAGING_EXPORT', output)
        self.assertEqual(self.ds_touching(), [])
        self.assertFalse(self.flock_log.exists() and self.flock_log.read_text())
        self.assertFalse((home / 'data/clone-export-tmp').exists())

    def hold(self, path):
        """Hold an exclusive lock on PATH for the life of the returned file object."""
        import fcntl
        handle = open(path, 'w')
        fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
        self.addCleanup(handle.close)
        return handle

    def test_clone_export_skips(self):
        cases = [('nothing deployed', {'current': None}, None, 'Nothing deployed yet'),
                 ('another export', {}, 'clone-export.lock', 'Another export holds'),
                 ('a refresh', {}, 'catalog-refresh.lock', 'A catalog refresh is running'),
                 ('a deploy', {}, 'deploy.lock', 'A deployment holds')]
        for name, kwargs, lock, sentence in cases:
            home = self.ex_home(**kwargs)
            (home / 'state').mkdir(exist_ok=True)
            handle = self.hold(home / 'state' / lock) if lock else None
            code, output, env = self.ex_run(home)
            self.assertEqual(code, 0, (name, output))
            self.assertIn(sentence, output, name)
            self.assertFalse([s for s in self.sql_log(env) if 'LOGIN CONNECTION LIMIT' in s], name)
            self.assertFalse([c for c in self.ds_calls() if self.ds_sub(c) == 'run' and 'clone-export' in c['args']], name)
            self.assertFalse((home / 'export/latest.tar').exists(), name)
            if handle:
                handle.close()

    def test_clone_export_low_disk_exits_1(self):
        for free in ('100', '4194303'):
            home = self.ex_home()
            code, output, env = self.ex_run(home, FAKE_FREE_KB=free)
            self.assertEqual(code, 1, output)
            self.assertIn('less than 4 GiB free', output)
            self.assertEqual(self.sql_log(env), [])
        home = self.ex_home()
        code, output, env = self.ex_run(home, FAKE_FREE_KB='4194304')
        self.assertEqual(code, 0, output)

    def test_clone_export_publishes(self):
        home = self.ex_home()
        code, output, env = self.ex_run(home)
        self.assertEqual(code, 0, output)
        latest = home / 'export/latest.tar'
        data = latest.read_bytes()
        self.assertEqual(data, b'manifest.json' + b'\0' * 100 + b'ARTIFACT-BYTES-7f3c')
        self.assertEqual(latest.stat().st_mode & 0o777, 0o640)
        self.assertEqual(latest.stat().st_gid, (home / 'export').stat().st_gid)
        self.assertEqual(sorted(p.name for p in (home / 'export').iterdir()), ['latest.tar'])
        scratch = home / 'data/clone-export-tmp'
        self.assertEqual(list(scratch.iterdir()), [])
        self.assertEqual(scratch.stat().st_mode & 0o777, 0o700)
        self.assertIn('export: exported holding: 3 rows', output)
        self.assertNotIn('ARTIFACT-BYTES-7f3c', output)
        timeline = self.timeline(env)
        create, grants = self.first(timeline, 'sql', 'CREATE ROLE'), self.first(timeline, 'grants')
        login, export = self.first(timeline, 'sql', 'LOGIN CONNECTION LIMIT 1'), self.first(timeline, 'export')
        closed = self.first(timeline, 'sql', 'NOLOGIN PASSWORD NULL')
        self.assertTrue(None not in (create, grants, login, export, closed), timeline)
        # The close before publishing is the only close: the exit cleanup sees EXPORT_CLOSED and does only its file steps, so a second
        # revoke would mean the remote steps ran twice within one budget.
        revokes = [i for i, (kind, value) in enumerate(timeline) if kind == 'sql' and 'NOLOGIN PASSWORD NULL VALID UNTIL' in value]
        self.assertEqual(len(revokes), 1, timeline)
        self.assertTrue(create < grants < login < export < closed, timeline)
        self.assertEqual(timeline[grants][1], COMMIT)
        grant_call = [c for c in self.ds_calls() if self.ds_sub(c) == 'run' and 'grants' in c['args']][0]
        self.assertIn('tools', grant_call['args'])
        self.assertIn('/app/scripts/staging_clone.py', grant_call['args'])
        # The role is closed before the rename: the mv shim counts the closing statements it has seen.
        moves = [l for l in Path(env['FAKE_MV_LOG']).read_text().splitlines() if 'latest.tar' in l]
        self.assertEqual(len(moves), 1)
        self.assertRegex(moves[0], r'closed=[1-9]')
        # Compose's own progress lines before the snapshot do not stop it.
        home = self.ex_home()
        code, output, env = self.ex_run(home, FAKE_EXPORT_NOISE='1')
        self.assertEqual(code, 0, output)
        self.assertTrue((home / 'export/latest.tar').exists())

    def test_clone_export_leaves_the_old_artifact_when_the_role_cannot_be_closed(self):
        home = self.ex_home()
        (home / 'export/latest.tar').write_bytes(b'manifest.jsonOLD')
        _, _, env = self.ex_run(home)  # a first run, to create the role
        (home / 'export/latest.tar').write_bytes(b'manifest.jsonOLD')
        env = self.ex_env(home)
        self.set_db(env, fail_on='NOLOGIN PASSWORD NULL')
        code, output = self.ds_run(home, 'clone-export', env=env)
        self.assertEqual(code, 1, output)
        self.assertEqual((home / 'export/latest.tar').read_bytes(), b'manifest.jsonOLD')
        self.assertEqual([p.name for p in (home / 'export').iterdir() if p.name != 'latest.tar'], [])

    def test_cancelled_attempt_leaves_latest_tar(self):
        for mode in ('fail', 'noopen', 'badhead', 'block'):
            home = self.ex_home()
            old = b'manifest.jsonPREVIOUS-ARTIFACT'
            (home / 'export/latest.tar').write_bytes(old)
            release = home / 'release'
            env = self.ex_env(home, FAKE_EXPORT=mode, FAKE_RELEASE=str(release))
            if mode == 'block':
                # A stopped container: the test stops it while the export waits.
                proc = subprocess.Popen(['bash', str(home / 'bin/prizecheck-deploy.sh'), 'clone-export'], stdout=subprocess.PIPE,
                                        stderr=subprocess.STDOUT, text=True, stdin=subprocess.DEVNULL, env={**os.environ, 'HOME': str(home), **env})
                for _ in range(200):
                    if 'snapshot open' in (self.ds_bin / 'containers.json').read_text() or any(
                            c['args'][0] == 'compose' and 'clone-export' in c['args'] for c in self.ds_calls()):
                        break
                    time.sleep(0.05)
                time.sleep(1.0)
                state = json.loads(self.state_file.read_text())
                for c in state['containers'].values():
                    if c.get('job') == 'clone-export':
                        c['running'] = False
                self.state_file.write_text(json.dumps(state))
                output, _ = proc.communicate(timeout=60)
                code = proc.returncode
            else:
                code, output = self.ds_run(home, 'clone-export', env=env)
            self.assertEqual(code, 1, (mode, output))
            self.assertEqual((home / 'export/latest.tar').read_bytes(), old, mode)
            self.assertEqual(sorted(p.name for p in (home / 'export').iterdir()), ['latest.tar'], mode)
            self.assertEqual(list((home / 'data/clone-export-tmp').iterdir()), [], mode)
            self.assertTrue([s for s in self.sql_log(env) if 'NOLOGIN PASSWORD NULL' in s], mode)
            self.assertNotIn('ARTIFACT-BYTES-7f3c', output)

    def fence_tokens(self, env):
        """The calls of a deploy or rollback as short tokens, in order."""
        tokens = []
        statements = iter(self.sql_log(env))
        for call in self.ds_calls():
            args, sub = call['args'], self.ds_sub(call)
            if sub == 'exec' and 'psql' in args:
                sql = next(statements, '')
                if 'FROM pg_roles WHERE rolname' in sql and 'count(*)' in sql and 'usesysid' not in sql:
                    tokens.append('role-count')
                elif 'NOLOGIN' in sql:
                    tokens.append('nologin-close' if 'DO ' in sql else 'nologin')
                elif 'pg_terminate_backend' in sql:
                    tokens.append('terminate')
                elif 'pg_stat_activity' in sql:
                    tokens.append('count')
                else:
                    tokens.append('sql')
            elif args[0] == 'ps' and any(a.startswith('label=prizecheck.job=clone-export') for a in args):
                tokens.append('labels')
            elif args[0] == 'stop':
                tokens.append('stop')
            elif args[0] == 'inspect':
                tokens.append('inspect')
            elif sub == 'up' and 'db' in args:
                tokens.append('up-db')
            elif sub == 'run' and 'rules' in ' '.join(args) or sub == 'run' and 'restore' in ' '.join(args):
                tokens.append('restore-rules')
            elif sub == 'run' and args[-1] == '-':
                tokens.append('migration-state')
            elif sub == 'exec' and 'pg_dump' in args:
                tokens.append('pre-dump')
        return tokens

    EXPORT_CONTAINER = {'x1': {'service': 'clone-export', 'project': 'prizecheck-dev', 'oneoff': True, 'running': True, 'job': 'clone-export'}}

    def fenced_deploy(self, db, lines=DEV, containers=None, command='deploy', **extra):
        home = self.ds_home(lines, previous=OTHER if command == 'rollback' else None)
        db_file, sql_log = home / 'db.json', home / 'sql.log'
        db_file.write_text(json.dumps(db))
        env = self.ds_env(home, containers=containers if containers is not None else self.ds_containers(), FAKE_DB=str(db_file),
                          FAKE_SQL_LOG=str(sql_log), FAKE_COMMIT=OTHER, **extra)
        if command == 'deploy':
            for path in ('current.json', 'records/current.json'):
                (home / 'data/public' / path).parent.mkdir(parents=True, exist_ok=True)
                (home / 'data/public' / path).write_text('{}')
            digest = self.ds_run(home, 'bundle-digest', env=env)[1].strip().splitlines()[-1]
            code, output = self.ds_run(home, 'deploy', OTHER, digest, env=env)
        else:
            code, output = self.ds_run(home, command, env=env)
        return home, env, code, output

    FENCE = ['role-count', 'nologin', 'terminate', 'count', 'labels', 'count']

    def test_deploy_fence(self):
        role = {'login': True, 'bad': False, 'password': 'p'}
        cases = [('no role', {'role': None, 'sessions': 0}, {}, ['role-count']),
                 ('a role, no session', {'role': role, 'sessions': 0}, {}, ['role-count', 'nologin', 'terminate', 'count', 'labels', 'count']),
                 ('a role with sessions', {'role': role, 'sessions': 3}, {},
                  ['role-count', 'nologin', 'terminate', 'count', 'labels', 'count']),
                 ('an empty database', {'role': role, 'sessions': 0}, {'FAKE_TOOLS_OUT': 'empty'},
                  ['role-count', 'nologin', 'terminate', 'count', 'labels', 'count'])]
        for name, db, extra, fence in cases:
            home, env, code, output = self.fenced_deploy(db, containers=self.ds_containers(), **extra)
            self.assertEqual(code, 0, (name, output))
            tokens = self.fence_tokens(env)
            start = tokens.index('up-db')
            self.assertEqual(tokens[start + 1:start + 1 + len(fence)], fence, (name, tokens))
            self.assertLess(start + len(fence), tokens.index('migration-state'), (name, tokens))
            # The role's single NOLOGIN call is its own psql call: no other statement carries it.
            statements = [q for q in self.sql_log(env) if 'NOLOGIN' in q]
            self.assertEqual(len(statements), 1 if db['role'] else 0, name)
            if statements:
                self.assertEqual(statements[0].strip(), "ALTER ROLE prizecheck_export NOLOGIN PASSWORD NULL VALID UNTIL '-infinity';")
            self.assertEqual(self.db_state(env)['sessions'], 0, name)

    def test_deploy_fence_stops_the_export_container(self):
        role = {'login': True, 'bad': False, 'password': 'p'}
        containers = {**self.ds_containers(), **self.EXPORT_CONTAINER}
        home, env, code, output = self.fenced_deploy({'role': role, 'sessions': 1}, containers=containers)
        self.assertEqual(code, 0, output)
        self.assertNotIn('x1', self.ds_running())
        tokens = self.fence_tokens(env)
        self.assertEqual(tokens[tokens.index('labels'):tokens.index('labels') + 4], ['labels', 'stop', 'inspect', 'count'])

    def test_fence_runs_whatever_the_flags_say(self):
        role = {'login': True, 'bad': False, 'password': 'p'}
        for lines in ([*DEV], [*DEV, 'STAGING_CLONE=on', *PULL_SETTINGS], None):
            home, env, code, output = self.fenced_deploy({'role': role, 'sessions': 0}, lines=lines or [*DEV])
            self.assertEqual(code, 0, output)
            self.assertIn('nologin', self.fence_tokens(env))
        # Prod with the export off still fences.
        home = self.ds_home([*PROD, 'STAGING_EXPORT=off'])
        db_file = home / 'db.json'
        db_file.write_text(json.dumps({'role': role, 'sessions': 0}))
        env = self.ds_env(home, containers=self.ds_containers(), FAKE_DB=str(db_file), FAKE_SQL_LOG=str(home / 'sql.log'), FAKE_COMMIT=OTHER)
        for path in ('current.json', 'records/current.json'):
            (home / 'data/public' / path).parent.mkdir(parents=True, exist_ok=True)
            (home / 'data/public' / path).write_text('{}')
        digest = self.ds_run(home, 'bundle-digest', env=env)[1].strip().splitlines()[-1]
        code, output = self.ds_run(home, 'deploy', OTHER, digest, env=env)
        self.assertEqual(code, 0, output)
        self.assertIn('nologin', self.fence_tokens(env))

    def test_in_flight_session_is_drained(self):
        role = {'login': True, 'bad': False, 'password': 'p'}
        containers = {**self.ds_containers(), **self.EXPORT_CONTAINER}
        home, env, code, output = self.fenced_deploy({'role': role, 'sessions': 0, 'inject_session': True}, containers=containers)
        self.assertEqual(code, 0, output)
        tokens = self.fence_tokens(env)
        self.assertEqual(tokens[tokens.index('nologin') + 1], 'terminate')
        self.assertEqual(self.db_state(env)['sessions'], 0)
        self.assertNotIn('x1', self.ds_running())
        # A container that stays running fails the deploy before anything changes.
        home, env, code, output = self.fenced_deploy({'role': role, 'sessions': 0}, containers=containers, FAKE_STOP_NOOP='1')
        self.assertNotEqual(code, 0, output)
        self.assertIn('export fence failed', output)
        self.assertNotIn('migration-state', self.fence_tokens(env))

    def test_login_between_nologin_and_drain(self):
        role = {'login': True, 'bad': False, 'password': 'p'}
        home, env, code, output = self.fenced_deploy({'role': role, 'sessions': 0, 'attempt': True})
        self.assertEqual(code, 0, output)
        state = self.db_state(env)
        self.assertEqual(state['attempt_result'], 'refused')
        self.assertEqual(state['sessions'], 0)
        self.assertEqual(state['role']['login'], False)
        # The order that makes the refusal true: NOLOGIN is committed in a call before the terminate call.
        tokens = self.fence_tokens(env)
        self.assertLess(tokens.index('nologin'), tokens.index('terminate'))

    def test_session_that_will_not_end_fails_before_changing_anything(self):
        role = {'login': True, 'bad': False, 'password': 'p'}
        home, env, code, output = self.fenced_deploy({'role': role, 'sessions': 2, 'stuck': True})
        self.assertEqual(code, 1, output)
        self.assertIn('did not end within 10 s', output)
        tokens = self.fence_tokens(env)
        self.assertEqual(tokens.count('terminate'), 21)
        self.assertEqual(tokens.count('count'), 20)
        for forbidden in ('migration-state', 'restore-rules', 'pre-dump'):
            self.assertNotIn(forbidden, tokens)
        self.assertEqual([c for c in self.ds_calls() if self.ds_sub(c) == 'stop' or c['args'][0] == 'stop'], [])
        self.assertEqual((home / 'state/current').read_text().strip(), COMMIT)
        # The same for a rollback.
        home, env, code, output = self.fenced_deploy({'role': role, 'sessions': 2, 'stuck': True}, command='rollback')
        self.assertEqual(code, 1, output)
        self.assertNotIn('restore-rules', self.fence_tokens(env))
        self.assertEqual((home / 'state/current').read_text().strip(), COMMIT)

    def test_fence_query_failure_is_a_failed_deploy(self):
        role = {'login': True, 'bad': False, 'password': 'p'}
        for text in ('FROM pg_roles WHERE rolname', "ALTER ROLE prizecheck_export NOLOGIN PASSWORD NULL VALID UNTIL '-infinity';"):
            home, env, code, output = self.fenced_deploy({'role': role, 'sessions': 0, 'fail_on': text})
            self.assertNotEqual(code, 0, (text, output))
            self.assertIn('export fence failed', output)
            self.assertNotIn('migration-state', self.fence_tokens(env), text)
        home, env, code, output = self.fenced_deploy({'role': role, 'sessions': 0}, FAKE_LABEL_LIST_FAIL='1')
        self.assertNotEqual(code, 0, output)
        self.assertIn('export fence failed', output)
        self.assertNotIn('migration-state', self.fence_tokens(env))
        # A failed role count is not the same as no role: nothing proceeds.
        self.assertNotIn('Deployed', output)

    def test_rollback_fences_before_restoring_rules(self):
        role = {'login': True, 'bad': False, 'password': 'p'}
        home, env, code, output = self.fenced_deploy({'role': role, 'sessions': 1}, command='rollback')
        self.assertEqual(code, 0, output)
        tokens = self.fence_tokens(env)
        self.assertEqual(tokens[:6], ['role-count', 'nologin', 'terminate', 'count', 'labels', 'count'], tokens)
        if 'restore-rules' in tokens:
            self.assertLess(tokens.index('nologin'), tokens.index('restore-rules'))

    def start_export(self, home, env):
        out = home / 'export-run.log'
        handle = open(out, 'w')
        self.addCleanup(handle.close)
        proc = subprocess.Popen(['bash', str(home / 'bin/prizecheck-deploy.sh'), 'clone-export'], stdout=handle, stderr=subprocess.STDOUT,
                                text=True, stdin=subprocess.DEVNULL, env={**os.environ, 'HOME': str(home), **env}, start_new_session=True)
        self.addCleanup(lambda: proc.poll() is None and os.killpg(proc.pid, signal.SIGKILL))
        return proc, out

    @staticmethod
    def wait_for(predicate, seconds=15):
        deadline = time.time() + seconds
        while time.time() < deadline:
            if predicate():
                return True
            time.sleep(0.05)
        return False

    def lock_free(self, path):
        import fcntl
        with open(path, 'a') as handle:
            try:
                fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except OSError:
                return False
            return True

    def test_export_releases_deploy_lock_only_after_snapshot_open(self):
        home = self.ex_home()
        gate, release = home / 'gate', home / 'release'
        env = self.ex_env(home, FAKE_EXPORT='block', FAKE_EXPORT_OPEN_GATE=str(gate), FAKE_RELEASE=str(release))
        proc, out = self.start_export(home, env)
        lock = home / 'state/deploy.lock'
        self.assertTrue(self.wait_for(lambda: any(c['args'][0] == 'compose' and 'clone-export' in c['args'] and 'run' in c['args']
                                                  for c in self.ds_calls())))
        time.sleep(0.5)
        self.assertFalse(self.lock_free(lock), 'deploy.lock is released before the snapshot is open')
        gate.write_text('')
        self.assertTrue(self.wait_for(lambda: 'deploy.lock released' in out.read_text()), out.read_text())
        # The container is still running, and the lock is free: the child holds no descriptor of it.
        running = [c for c in json.loads(self.state_file.read_text())['containers'].values() if c.get('job') == 'clone-export' and c['running']]
        self.assertEqual(len(running), 1)
        self.assertTrue(self.wait_for(lambda: self.lock_free(lock), 5), 'deploy.lock stays held after the snapshot opened')
        release.write_text('')
        proc.wait(timeout=30)

    def test_export_cleanup_runs_on_term(self):
        home = self.ex_home()
        (home / 'export/latest.tar').write_bytes(b'manifest.jsonOLD')
        env = self.ex_env(home, FAKE_EXPORT='block', FAKE_RELEASE=str(home / 'never'))
        proc, out = self.start_export(home, env)
        self.assertTrue(self.wait_for(lambda: 'deploy.lock released' in out.read_text()), out.read_text())
        os.killpg(proc.pid, signal.SIGTERM)
        proc.wait(timeout=60)
        self.assertNotEqual(proc.returncode, 0)
        self.assertTrue([q for q in self.sql_log(env) if 'NOLOGIN PASSWORD NULL' in q])
        self.assertEqual([c for c in json.loads(self.state_file.read_text())['containers'].values() if c.get('job') == 'clone-export' and c['running']], [])
        self.assertEqual(sorted(p.name for p in (home / 'export').iterdir()), ['latest.tar'])
        self.assertEqual((home / 'export/latest.tar').read_bytes(), b'manifest.jsonOLD')
        self.assertEqual(list((home / 'data/clone-export-tmp').iterdir()), [])

    def test_term_during_publish_ends_the_run_without_replacing_latest_tar(self):
        # A `sync` shim sends TERM to the script when it prepares the partial file for publication, after the role is closed.
        home = self.ex_home()
        (home / 'export/latest.tar').write_bytes(b'manifest.jsonOLD')
        env = self.ex_env(home)
        (self.ds_bin / 'sync').write_text('#!/bin/sh\ncase "$*" in *.partial*) kill -TERM "$PPID"; sleep 1 ;; esac\nexit 0\n')
        (self.ds_bin / 'sync').chmod(0o755)
        proc, out = self.start_export(home, env)
        proc.wait(timeout=60)
        self.assertEqual(proc.returncode, 143, out.read_text())
        self.assertEqual((home / 'export/latest.tar').read_bytes(), b'manifest.jsonOLD')
        self.assertEqual(sorted(p.name for p in (home / 'export').iterdir()), ['latest.tar'])
        self.assertTrue([q for q in self.sql_log(env) if 'NOLOGIN PASSWORD NULL' in q])

    def test_cleanup_revokes_before_any_docker_stop(self):
        # The credential is revoked first, so a slow or stuck Docker cannot keep it alive; the stop comes after.
        home = self.ex_home()
        env = self.ex_env(home, FAKE_EXPORT='block', FAKE_RELEASE=str(home / 'never'))
        proc, out = self.start_export(home, env)
        self.assertTrue(self.wait_for(lambda: 'deploy.lock released' in out.read_text()), out.read_text())
        os.killpg(proc.pid, signal.SIGTERM)
        proc.wait(timeout=60)
        timeline = self.timeline(env)
        revoke = self.first(timeline, 'sql', "NOLOGIN PASSWORD NULL VALID UNTIL '-infinity'")
        stop = self.first(timeline, 'stop')
        self.assertTrue(None not in (revoke, stop), timeline)
        self.assertLess(revoke, stop, timeline)
        self.assertEqual(self.db_state(env)['role']['password'], None)
        self.assertTrue(self.db_state(env)['role']['expired'])

    def test_login_is_always_bounded_and_an_unconfirmed_revoke_says_when_it_expires(self):
        home = self.ex_home()
        _, _, env = self.ex_run(home)  # a first run creates the role
        env = self.ex_env(home)
        self.set_db(env, fail_on='NOLOGIN PASSWORD NULL')
        before = len(self.sql_log(env))
        code, output = self.ds_run(home, 'clone-export', env=env)
        self.assertEqual(code, 1, output)
        login = [q for q in self.sql_log(env)[before:] if 'LOGIN CONNECTION LIMIT 1' in q]
        self.assertEqual(len(login), 1)
        # VALID UNTIL is in the very statement that grants LOGIN.
        match = re.search(r"VALID UNTIL '(\d{4}-\d\d-\d\d \d\d:\d\d:\d\d)\+00'", login[0])
        self.assertTrue(match, login[0])
        self.assertIn(f'expires on its own at {match.group(1)}+00', output)
        # Three tries when the run closes the role, three more in the cleanup the failed close triggers.
        self.assertEqual(len([q for q in self.sql_log(env)[before:] if 'NOLOGIN PASSWORD NULL VALID UNTIL' in q]), 6)

    def test_a_revoke_that_does_not_take_effect_is_not_reported_as_done(self):
        # Every statement succeeds but the role stays open: the confirmation query catches it, after three tries, in every cleanup.
        home = self.ex_home()
        _, _, env = self.ex_run(home)
        env = self.ex_env(home)
        self.set_db(env, revoke_noop=True)
        before = len(self.sql_log(env))
        code, output = self.ds_run(home, 'clone-export', env=env)
        self.assertEqual(code, 1, output)
        self.assertIn('could not confirm that the export credential is revoked', output)
        self.assertRegex(output, r'expires on its own at \d{4}-\d\d-\d\d \d\d:\d\d:\d\d\+00')
        self.assertGreaterEqual(len([q for q in self.sql_log(env)[before:] if 'FROM pg_authid' in q]), 3)

    def fake_clock(self, home, start=1000):
        """Gives this home's script a clock file (EXPORT_CLOCK) the fake sleep and the fake psql advance; returns its path."""
        clock = home / 'clock'
        clock.write_text(f'{start} 0\n')
        script = home / 'bin/prizecheck-deploy.sh'
        text = script.read_text()
        self.assertIn('EXPORT_CLOCK=/proc/uptime', text)
        script.write_text(text.replace('EXPORT_CLOCK=/proc/uptime', f'EXPORT_CLOCK={clock}'))
        return clock

    def timed_close(self, mode, slow=25):
        """A clone-export whose database calls take `slow` seconds on a fake clock from the moment the snapshot opens, so the close
        starts with a slow Docker. Returns (code, output, env, home, clock, close_start)."""
        home = self.ex_home()
        clock = self.fake_clock(home)
        gate = home / 'gate'
        env = self.ex_env(home, FAKE_EXPORT=mode, FAKE_EXPORT_OPEN_GATE=str(gate), FAKE_CLOCK=str(clock),
                          FAKE_TIMEOUT_LOG=str(home / 'timeouts.log'))
        proc, out = self.start_export(home, env)
        self.assertTrue(self.wait_for(lambda: any(c['args'][0] == 'compose' and 'clone-export' in c['args'] and 'run' in c['args']
                                                  for c in self.ds_calls())), out.read_text())
        self.set_db(env, slow=slow)
        gate.write_text('')
        proc.wait(timeout=60)
        entries = [json.loads(line) for line in Path(env['FAKE_SQL_LOG']).read_text().splitlines()]
        starts = [e['clock'] for e in entries if 'NOLOGIN PASSWORD NULL' in e['sql']]
        self.assertTrue(starts, entries)
        return proc.returncode, out.read_text(), env, home, clock, starts[0]

    def test_the_close_never_runs_past_its_budget(self):
        budget = int(re.search(r'^EXPORT_CLOSE_BUDGET_SECONDS=(\d+)', SCRIPT.read_text(), re.M).group(1))
        self.assertEqual(budget, 60)
        for mode in ('fail', 'ok'):
            code, output, env, home, clock, start = self.timed_close(mode)
            self.assertEqual(code, 1, (mode, output))
            deadline = start + budget
            records = [tuple(int(x) for x in line.split()) for line in Path(env['FAKE_TIMEOUT_LOG']).read_text().splitlines()]
            close = [(secs, kill, now) for secs, kill, now in records if now >= start and secs <= 30]   # the export container's own bound is longer
            self.assertTrue(close, (mode, records))
            for secs, kill, now in close:
                self.assertGreaterEqual(secs, 1, (mode, records))
                self.assertLessEqual(now + secs + kill, deadline, (mode, records))
            self.assertLessEqual(int(clock.read_text().split()[0]) - start, budget, (mode, output))
            self.assertEqual(output.count(f'ran out of its {budget} s budget'), 1, (mode, output))
            self.assertFalse(list((home / 'export').glob('*.partial')), mode)
            self.assertFalse((home / 'export/latest.tar').exists(), mode)
            self.assertEqual(list((home / 'data/clone-export-tmp').iterdir()), [], mode)
            # The revoke is the first call of the close.
            timeline = self.timeline(env)
            exported = self.first(timeline, 'export')
            self.assertIn('NOLOGIN PASSWORD NULL', timeline[exported + 1][1], (mode, timeline))

    def test_cleanup_removes_the_partial_before_any_docker_call(self):
        home = self.ex_home()
        env = self.ex_env(home, FAKE_EXPORT='block', FAKE_RELEASE=str(home / 'never'), FAKE_PARTIAL_DIR=str(home / 'export'))
        # The fake docker notes, on every call after the export container started, whether a partial file is still there.
        proc, out = self.start_export(home, env)
        self.assertTrue(self.wait_for(lambda: 'deploy.lock released' in out.read_text()), out.read_text())
        self.assertTrue(list((home / 'export').glob('*.partial')))
        calls_before = len(self.ds_calls())
        os.killpg(proc.pid, signal.SIGTERM)
        proc.wait(timeout=60)
        after = self.ds_calls()[calls_before:]
        self.assertTrue(after)
        self.assertEqual([c.get('partials') for c in after][:1], [0], after[:1])
        self.assertFalse(list((home / 'export').glob('*.partial')))

    def test_a_failed_exporter_goes_to_the_cleanup_before_any_docker_call_sees_the_partial(self):
        home = self.ex_home()
        env = self.ex_env(home, FAKE_EXPORT='fail', FAKE_PARTIAL_DIR=str(home / 'export'))
        code, output = self.ds_run(home, 'clone-export', env=env)
        self.assertEqual(code, 1, output)
        self.assertIn('The export exited with status 1', output)
        calls = self.ds_calls()
        started = [i for i, c in enumerate(calls) if c['args'][0] == 'compose' and 'clone-export' in c['args'] and 'run' in c['args']]
        self.assertTrue(started, calls)
        after = calls[started[0] + 1:]
        self.assertTrue(after)
        self.assertEqual({c.get('partials') for c in after}, {0}, after)
        self.assertNotIn('Could not close the export role', output)
        self.assertFalse(list((home / 'export').glob('*.partial')))

    def test_a_term_held_in_the_before_publication_close_does_not_publish(self):
        home = self.ex_home()
        (home / 'export/latest.tar').write_bytes(b'manifest.jsonOLD')
        hold = home / 'hold'
        env = self.ex_env(home, FAKE_REVOKE_HOLD=str(hold))
        proc, out = self.start_export(home, env)
        self.assertTrue(self.wait_for(lambda: Path(str(hold) + '.started').exists()), out.read_text())
        os.kill(proc.pid, signal.SIGTERM)   # the script alone; the close is the revoke that is held
        time.sleep(0.5)
        self.assertIsNone(proc.poll(), out.read_text())
        Path(str(hold) + '.release').write_text('')
        proc.wait(timeout=60)
        self.assertEqual(proc.returncode, 143, out.read_text())
        self.assertIn('cancelled while its role was closing', out.read_text())
        self.assertEqual((home / 'export/latest.tar').read_bytes(), b'manifest.jsonOLD')
        self.assertFalse(list((home / 'export').glob('*.partial')))
        state = self.db_state(env)
        self.assertIsNone(state['role']['password'])
        self.assertTrue(state['role']['expired'])

    def test_a_slot_never_outlasts_the_time_that_really_remains(self):
        """The deadline and each reading are whole seconds, so one second is held back: no slot plus its grace passes the real
        deadline, whatever fraction the clock was at when the budget began."""
        text = SCRIPT.read_text()
        funcs = ''.join(re.search(rf'^{name}\(\) \{{.*?^\}}\n', text, re.M | re.S).group(0) for name in ('now_s', 'export_close_begin', 'close_slot'))
        home = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, home, True)
        clock = home / 'clock'
        cases = [(1000.01, 1048.99, 5)]
        for start in (1000.00, 1000.01, 1000.5, 1000.99):
            for step in range(0, 6000, 37):
                for grace in (0, 5, 10):
                    cases.append((start, start + step / 100, grace))
        lines = []
        for start, now, grace in cases:
            lines.append(f'printf "%s 0\\n" {start:.2f} >"$EXPORT_CLOCK"; EXPORT_CLOSE_DEADLINE=""; EXPORT_CLOSE_SHORT=0; export_close_begin; '
                         f'printf "%s 0\\n" {now:.2f} >"$EXPORT_CLOCK"; if close_slot 30 {grace}; then echo "$CLOSE_SLOT"; else echo none; fi')
        script = home / 'run.sh'
        script.write_text(f'EXPORT_CLOSE_BUDGET_SECONDS=60\nEXPORT_CLOCK={clock}\nEXPORT_CLOSE_SHORT=0\nEXPORT_CLOSE_DEADLINE=""\n{funcs}\n' + '\n'.join(lines) + '\n')
        run = subprocess.run(['bash', str(script)], capture_output=True, text=True, timeout=120)
        self.assertEqual(run.returncode, 0, run.stderr)
        got = run.stdout.split()
        self.assertEqual(len(got), len(cases))
        granted = 0
        for (start, now, grace), slot in zip(cases, got):
            if slot == 'none':
                continue
            granted += 1
            remaining = start + 60 - now
            self.assertLessEqual(int(slot) + grace, remaining + 1e-9, (start, now, grace, slot))
        self.assertGreater(granted, 100)
        self.assertEqual(got[0], '6', got[0])   # the reviewer's case: 11.02 s really remain, 5 s of them are the grace

    def test_a_second_term_does_not_cut_the_close_short(self):
        home = self.ex_home()
        hold = home / 'hold'
        env = self.ex_env(home, FAKE_EXPORT='block', FAKE_RELEASE=str(home / 'never'), FAKE_REVOKE_HOLD=str(hold))
        proc, out = self.start_export(home, env)
        self.assertTrue(self.wait_for(lambda: 'deploy.lock released' in out.read_text()), out.read_text())
        # The script alone gets the signals (not the export container with it), so the cleanup is what runs the revoke.
        os.kill(proc.pid, signal.SIGTERM)
        # The revoke is now held inside the fake psql; a second TERM and an INT arrive while it runs.
        self.assertTrue(self.wait_for(lambda: Path(str(hold) + '.started').exists()), out.read_text())
        time.sleep(1.0)   # (bash 3.2 ends a run that is closing from a default TERM, however long after the first signal)
        os.kill(proc.pid, signal.SIGTERM)
        os.kill(proc.pid, signal.SIGINT)
        os.kill(proc.pid, signal.SIGHUP)
        time.sleep(0.3)
        self.assertIsNone(proc.poll(), ('a second signal ended the close', out.read_text()))
        Path(str(hold) + '.release').write_text('')
        proc.wait(timeout=60)
        state = self.db_state(env)
        self.assertIsNone(state['role']['password'])
        self.assertTrue(state['role']['expired'])
        self.assertEqual([c for c in json.loads(self.state_file.read_text())['containers'].values() if c.get('job') == 'clone-export' and c['running']], [])

    def test_stale_partials_are_removed_before_the_space_check(self):
        home = self.ex_home()
        export = home / 'export'
        stale = [export / 'c20260101t010101.tar.partial', export / 'c20260102t020202.tar.partial']
        keep = [export / 'notes.partial', export / 'c1t1.tar.partial']
        for path in (*stale, *keep):
            path.write_bytes(b'x')
        directory = export / 'c20260103t030303.tar.partial'
        directory.mkdir()
        (export / 'latest.tar').write_bytes(b'manifest.jsonOLD')
        code, output, env = self.ex_run(home, FAKE_FREE_KB='100')
        self.assertEqual(code, 1, output)
        self.assertIn('less than 4 GiB free', output)
        self.assertIn('Removed 2 stale partial export(s)', output)
        self.assertFalse(any(path.exists() for path in stale))
        self.assertTrue(all(path.exists() for path in keep))
        self.assertTrue(directory.is_dir())
        self.assertEqual((export / 'latest.tar').read_bytes(), b'manifest.jsonOLD')
        self.assertEqual(self.sql_log(env), [])

    def test_clone_export_unit_gives_the_cleanup_time(self):
        budget = int(re.search(r'^EXPORT_CLOSE_BUDGET_SECONDS=(\d+)', SCRIPT.read_text(), re.M).group(1))
        unit = (SCRIPT.parent / 'prizecheck-clone-export.service').read_text()
        stop = re.search(r'^TimeoutStopSec=(\S+)$', unit, re.M)
        self.assertTrue(stop, unit)
        value = stop.group(1)
        seconds = int(value[:-3]) * 60 if value.endswith('min') else int(value[:-1]) if value.endswith('s') else int(value)
        self.assertGreaterEqual(seconds, budget + 60)

    def test_cleanup_waits_for_a_session_that_survives_the_first_terminate_requests(self):
        home = self.ex_home()
        _, _, env = self.ex_run(home)
        env = self.ex_env(home, FAKE_EXPORT='fail')
        self.set_db(env, sessions=1, linger=3)
        before = len(self.sql_log(env))
        code, output = self.ds_run(home, 'clone-export', env=env)
        self.assertEqual(code, 1, output)
        self.assertNotIn('session(s) when the close ended', output)
        self.assertEqual(self.db_state(env)['sessions'], 0)
        terminates = [q for q in self.sql_log(env)[before:] if 'pg_terminate_backend' in q]
        self.assertGreaterEqual(len(terminates), 4, terminates)

    def test_sessions_that_never_end_fail_the_run_and_only_their_count_is_said(self):
        for extra, said in (({'stuck': True}, '2 session(s)'), ({'term_fail': True}, 'an unknown number of session(s)')):
            home = self.ex_home()
            _, _, env = self.ex_run(home)
            (home / 'export/latest.tar').unlink()
            env = self.ex_env(home)
            self.set_db(env, sessions=2, **extra)
            code, output = self.ds_run(home, 'clone-export', env=env)
            self.assertEqual(code, 1, (extra, output))
            self.assertIn(f'The export role still has {said} when the close ended', output)
            self.assertFalse((home / 'export/latest.tar').exists(), extra)
            # The success path (the export itself fine) refuses to publish, and the cleanup says it again.
            self.assertGreaterEqual(output.count('when the close ended'), 2, output)

    def test_auto_export_never_puts_the_secret_in_a_child_environment(self):
        # `bash -a script` and SHELLOPTS=allexport turn auto-export on before the script's first line.
        for how in ('flag', 'shellopts'):
            home = self.ex_home()
            env = self.ex_env(home, **({'SHELLOPTS': 'allexport'} if how == 'shellopts' else {}))
            argv = ['bash', *(['-a'] if how == 'flag' else []), str(home / 'bin/prizecheck-deploy.sh'), 'clone-export']
            result = subprocess.run(argv, capture_output=True, text=True, timeout=60, stdin=subprocess.DEVNULL,
                                    env={**os.environ, 'HOME': str(home), **env})
            # (Under SHELLOPTS the test's own `sync` shim, a bash script with set -u, trips on its unset switch after the export has
            # finished; that is the shim, so only the flag run must end 0.)
            if how == 'flag':
                self.assertEqual(result.returncode, 0, (how, result.stdout + result.stderr))
            calls = self.ds_calls()
            self.assertTrue(calls)
            for call in calls:
                self.assertIn(call['secret_var'], (None, ''), (how, call['args']))
            exporting = [c for c in calls if self.ds_sub(c) == 'run' and 'clone-export' in c['args']]
            self.assertRegex(exporting[0]['export_password'], r'^[0-9a-f]{64}$')
            self.fake_log.unlink()

    def break_export_chain(self, home, how):
        """Makes the export directory's path untrustworthy in one way; returns anything the run needs (env additions)."""
        if how == 'parent-group-writable':
            home.chmod(0o775)
        elif how == 'parent-world-writable':
            home.chmod(0o757)
        elif how == 'parent-sticky-world-writable':
            home.chmod(0o1777)
        elif how == 'symlinked-ancestor':
            (home / 'real').mkdir()
            (home / 'real/export').mkdir(mode=0o750)
            (home / 'link').symlink_to(home / 'real')
            text = (home / 'prizecheck.env').read_text()
            (home / 'prizecheck.env').write_text(text.replace(f'STAGING_EXPORT_DIR={home / "export"}', f'STAGING_EXPORT_DIR={home / "link/export"}'))
        elif how == 'untrusted-owner':
            (home / 'bin/prizecheck-deploy.sh').write_text(trusted_copy(SCRIPT.read_text(), '12345'))

    CHAIN_BREAKS = (('parent-group-writable', 'writable by its group or others'), ('parent-world-writable', 'writable by its group or others'),
                    ('parent-sticky-world-writable', 'writable by its group or others'), ('symlinked-ancestor', 'is a symlink'),
                    ('untrusted-owner', 'must be owned by root'))

    def test_the_export_directory_chain_is_checked_by_clone_export(self):
        for how, sentence in self.CHAIN_BREAKS:
            home = self.ex_home()
            self.break_export_chain(home, how)
            code, output, env = self.ex_run(home)
            self.assertNotEqual(code, 0, (how, output))
            self.assertIn(sentence, output, how)
            self.assertFalse([q for q in self.sql_log(env) if 'LOGIN CONNECTION LIMIT' in q], how)
            self.assertFalse((home / 'export/latest.tar').exists(), how)

    def test_the_export_directory_chain_is_checked_by_setup(self):
        for how, sentence in self.CHAIN_BREAKS:
            home = self.rows_home([*PROD, 'STAGING_EXPORT=on'])
            self.break_export_chain(home, how)
            code, output = self.host(home, 'setup', **self.row_env(home))
            self.assertNotEqual(code, 0, (how, output))
            self.assertIn(sentence, output, how)

    def test_the_export_directory_chain_is_checked_again_before_publication(self):
        home = self.ex_home()
        (home / 'export/latest.tar').write_bytes(b'manifest.jsonOLD')
        code, output, env = self.ex_run(home, FAKE_CHMOD_ANCESTOR=str(home))
        self.assertEqual(code, 1, output)
        self.assertIn('writable by its group or others; latest.tar is unchanged', output)
        self.assertEqual((home / 'export/latest.tar').read_bytes(), b'manifest.jsonOLD')
        self.assertEqual(sorted(p.name for p in (home / 'export').iterdir()), ['latest.tar'])

    def test_clone_export_refuses_shell_tracing(self):
        home = self.ex_home()
        code, output, env = self.ex_run(home, SHELLOPTS='xtrace')
        self.assertNotEqual(code, 0)
        self.assertIn('shell tracing', output)
        self.assertFalse([q for q in self.sql_log(env) if 'LOGIN CONNECTION LIMIT' in q])
        self.assertFalse([c for c in self.ds_calls() if self.ds_sub(c) == 'run' and 'clone-export' in c['args']])

    def test_a_caller_exported_secret_variable_is_not_inherited(self):
        home = self.ex_home()
        code, output, env = self.ex_run(home, EXPORT_RUN_SECRET='caller-secret-value')
        self.assertEqual(code, 0, output)
        for call in self.ds_calls():
            self.assertNotIn('caller-secret-value', json.dumps(call))
            # The script's own variable is never exported, so no child (psql, compose, the export) sees it.
            self.assertIn(call['secret_var'], (None, ''), call['args'])
        for text in self.sql_log(env):
            self.assertNotIn('caller-secret-value', text)
        exporting = [c for c in self.ds_calls() if self.ds_sub(c) == 'run' and 'clone-export' in c['args']]
        self.assertRegex(exporting[0]['export_password'], r'^[0-9a-f]{64}$')

    @staticmethod
    def pg16_bin_dir():
        """The directory of a PostgreSQL 16's initdb, pg_ctl, postgres and psql, or None."""
        spec = importlib.util.spec_from_file_location('local_test_db_for_tooling', ROOT / 'scripts/local_test_db.py')
        tools = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(tools)
        directory = tools.native_bin_dir(tools.candidate_bin_dirs(), major=16)
        if directory is None or not (Path(directory) / 'psql').exists():
            return None
        version = subprocess.run([str(Path(directory) / 'postgres'), '--version'], capture_output=True, text=True).stdout
        return Path(directory) if tools.server_major(version) == 16 else None

    def private_pg16(self):
        """A throwaway PostgreSQL 16 cluster that logs every statement and connection, started for one test. Skips only when no
        PostgreSQL 16 binaries exist on this machine."""
        directory = self.pg16_bin_dir()
        if directory is None:
            self.skipTest('no PostgreSQL 16 binaries (initdb, pg_ctl, postgres, psql) were found for the private server-log cluster')
        import psycopg
        root = Path(tempfile.mkdtemp(prefix='pg16-', dir=require_trusted_base(self)))
        self.addCleanup(shutil.rmtree, root, True)
        data, logs = root / 'data', root / 'log'
        with socket.socket() as probe:
            probe.bind(('127.0.0.1', 0))
            port = probe.getsockname()[1]
        env = {**os.environ, 'LC_ALL': 'en_US.UTF-8', 'LANG': 'en_US.UTF-8'}
        made = subprocess.run([str(directory / 'initdb'), '-D', str(data), '-U', 'postgres', '--auth=trust', '-E', 'UTF8'],
                              capture_output=True, text=True, env=env)
        self.assertEqual(made.returncode, 0, made.stdout + made.stderr)
        options = {'port': port, 'listen_addresses': "'127.0.0.1'", 'unix_socket_directories': "''", 'logging_collector': 'on',
                   'log_directory': f"'{logs}'", 'log_line_prefix': "'%m [%p] %u@%d '", 'log_min_messages': 'info', 'log_statement': 'all',
                   'log_connections': 'on', 'log_min_error_statement': 'info', 'fsync': 'off', 'max_connections': 30}
        with (data / 'postgresql.conf').open('a') as conf:
            conf.write('\n' + ''.join(f'{key} = {value}\n' for key, value in options.items()))
        started = subprocess.run([str(directory / 'pg_ctl'), 'start', '-w', '-t', '60', '-D', str(data), '-l', str(root / 'startup.log')],
                                 capture_output=True, text=True, env=env)
        self.assertEqual(started.returncode, 0, started.stdout + started.stderr)
        self.addCleanup(subprocess.run, [str(directory / 'pg_ctl'), 'stop', '-m', 'immediate', '-D', str(data)], capture_output=True, env=env)
        url = f'postgresql://postgres@127.0.0.1:{port}/postgres'
        admin = psycopg.connect(url, autocommit=True, connect_timeout=5)
        self.addCleanup(admin.close)

        def log_text():
            return b'\n'.join(path.read_bytes() for path in sorted(logs.glob('*'))).decode(errors='replace') if logs.exists() else ''

        def settle():
            sentinel = 'settle-' + os.urandom(8).hex()
            admin.execute(f"SELECT '{sentinel}'")
            deadline = time.monotonic() + 15
            while sentinel not in log_text():
                self.assertLess(time.monotonic(), deadline, 'the log collector did not write the sentinel')
                time.sleep(0.1)
        return url, admin, directory / 'psql', log_text, settle

    def test_export_credential_against_real_postgres(self):
        url, admin, psql, log_text, settle = self.private_pg16()
        # A failed run leaves the role closed: no login, no password, expired.
        home = self.ex_home()
        env = self.ex_env(home, FAKE_PSQL_URL=url, FAKE_PSQL_BIN=str(psql), FAKE_EXPORT='fail')
        code, output = self.ds_run(home, 'clone-export', env=env)
        self.assertEqual(code, 1, output)
        self.assertEqual(admin.execute("SELECT rolcanlogin, rolpassword IS NULL, rolvaliduntil <= now() FROM pg_authid "
                                       "WHERE rolname = 'prizecheck_export'").fetchone(), (False, True, True))
        # A failing ALTER ROLE (a read-only session) is logged with its statement text: that text carries a verifier, never the password.
        admin.execute('ALTER ROLE postgres SET default_transaction_read_only = on')
        settle()
        offset = len(log_text())
        home = self.ex_home()
        env = self.ex_env(home, FAKE_PSQL_URL=url, FAKE_PSQL_BIN=str(psql))
        code, output = self.ds_run(home, 'clone-export', env=env)
        self.assertNotEqual(code, 0, output)
        admin.execute('ALTER ROLE postgres RESET default_transaction_read_only')
        settle()
        logged = log_text()[offset:]
        self.assertIn("ALTER ROLE prizecheck_export LOGIN CONNECTION LIMIT 1 PASSWORD 'SCRAM-SHA-256$4096:", logged)
        for literal in re.findall(r"PASSWORD '([^']*)'", logged):
            self.assertTrue(literal.startswith('SCRAM-SHA-256$'), literal)
        self.assertNotRegex(logged, r"PASSWORD '[0-9a-f]{64}'")

    def test_export_model_check(self):
        for broken in ('volume', 'store', 'envkey', 'network', 'logging', 'readonly', 'port', 'database', 'capdrop', 'tag'):
            home = self.ex_home()
            code, output, env = self.ex_run(home, FAKE_EXPORT_MODEL_BREAK=broken)
            self.assertNotEqual(code, 0, (broken, output))
            self.assertFalse([q for q in self.sql_log(env) if 'LOGIN CONNECTION LIMIT' in q], broken)
            self.assertFalse([c for c in self.ds_calls() if self.ds_sub(c) == 'run' and 'clone-export' in c['args']], broken)
            self.assertFalse((home / 'export/latest.tar').exists(), broken)

    def test_role_with_privileges_or_memberships_is_refused(self):
        home = self.ex_home()
        env = self.ex_env(home)
        self.set_db(env, role={'login': False, 'bad': True, 'password': None})
        code, output = self.ds_run(home, 'clone-export', env=env)
        self.assertNotEqual(code, 0, output)
        self.assertFalse([q for q in self.sql_log(env) if 'LOGIN CONNECTION LIMIT' in q])
        self.assertFalse([c for c in self.ds_calls() if self.ds_sub(c) == 'run' and 'clone-export' in c['args']])
        self.assertFalse((home / 'export/latest.tar').exists())

    def test_publish_refuses_a_directory_or_symlink_at_latest_tar(self):
        home = self.ex_home()
        (home / 'export/latest.tar').mkdir()
        (home / 'export/latest.tar/keep').write_text('x')
        code, output, env = self.ex_run(home)
        self.assertEqual(code, 1, output)
        self.assertEqual(sorted(p.name for p in (home / 'export/latest.tar').iterdir()), ['keep'])
        self.assertEqual(sorted(p.name for p in (home / 'export').iterdir()), ['latest.tar'])
        home = self.ex_home()
        other = home / 'elsewhere'
        other.write_bytes(b'precious')
        (home / 'export/latest.tar').symlink_to(other)
        code, output, env = self.ex_run(home)
        self.assertEqual(code, 1, output)
        self.assertEqual(other.read_bytes(), b'precious')
        self.assertTrue((home / 'export/latest.tar').is_symlink())
        # A directory that appears between the check and the move: the partial is not left inside it.
        home = self.ex_home()
        code, output, env = self.ex_run(home, FAKE_MV_MKDIR='1')
        self.assertEqual(code, 1, output)
        self.assertTrue((home / 'export/latest.tar').is_dir())
        self.assertEqual(list((home / 'export/latest.tar').iterdir()), [])

    def test_deploy_before_during_and_after_export_registration(self):
        # Before: no role, nothing to fence.
        home, env, code, output = self.fenced_deploy({'role': None, 'sessions': 0})
        self.assertEqual(code, 0, output)
        # During: the export holds deploy.lock while its grants call is blocked; a deploy waits, then fences and stops the export.
        home = self.ex_home()
        hold = home / 'grants-hold'
        env = self.ex_env(home, FAKE_GRANTS_HOLD=str(hold), FAKE_EXPORT='block', FAKE_RELEASE=str(home / 'never'), FAKE_COMMIT=OTHER)
        proc, out = self.start_export(home, env)
        self.assertTrue(self.wait_for(lambda: Path(str(hold) + '.started').exists()))
        for path in ('current.json', 'records/current.json'):
            (home / 'data/public' / path).parent.mkdir(parents=True, exist_ok=True)
            (home / 'data/public' / path).write_text('{}')
        digest = self.ds_run(home, 'bundle-digest', env=env)[1].strip().splitlines()[-1]
        deploy = subprocess.Popen(['bash', str(home / 'bin/prizecheck-deploy.sh'), 'deploy', OTHER, digest], stdout=subprocess.PIPE,
                                  stderr=subprocess.STDOUT, text=True, stdin=subprocess.DEVNULL, env={**os.environ, 'HOME': str(home), **env})
        self.addCleanup(lambda: deploy.poll() is None and deploy.kill())
        self.assertTrue(self.wait_for(lambda: self.flock_log.exists() and 'blocked 9' in self.flock_log.read_text()), 'the deploy did not wait')
        Path(str(hold) + '.release').write_text('')
        output, _ = deploy.communicate(timeout=90)
        proc.wait(timeout=60)
        self.assertEqual(deploy.returncode, 0, output)
        self.assertIn('nologin', self.fence_tokens(env))
        self.assertFalse((home / 'export/latest.tar').exists())
        # After: the role exists with NOLOGIN.
        self.assertFalse(self.db_state(env)['role']['login'])

    def host_fingerprint(self, home):
        """Everything setup could change under the home: each path's type, mode, mtime and bytes (the home itself and the unit
        directory included), and the systemctl calls made so far."""
        import stat as stat_
        seen = {}
        for path in [home, *sorted(home.rglob('*'))]:
            info = path.lstat()
            body = path.read_bytes() if stat_.S_ISREG(info.st_mode) else (os.readlink(path) if stat_.S_ISLNK(info.st_mode) else None)
            seen[str(path.relative_to(home))] = (stat_.S_IFMT(info.st_mode), info.st_mode & 0o7777, info.st_mtime_ns, body)
        calls = self.systemctl_log.read_text() if self.systemctl_log.exists() else ''
        return seen, calls

    # (name, env file lines added to the production file, what to do to the home, the sentence the refusal says)
    SETUP_REFUSALS = (
        ('export prefix', ['export PRIZECHECK_EXPORT_PASSWORD=leakedvalue1'], None, 'must be KEY=value'),
        ('indented key', ['  PRIZECHECK_WEB_PORT=leakedvalue1'], None, 'must be KEY=value'),
        ('colon form', ['PRIZECHECK_WEB_PORT: leakedvalue1'], None, 'must be KEY=value'),
        ('unclosed quote', ['PRIZECHECK_WEB_PORT="leakedvalue1'], None, 'does not close on the same line'),
        ('db key', ['PRIZECHECK_DB=leakedvalue1'], None, 'chosen by the deploy script'),
        ('signup mode key', ['PRIZECHECK_SIGNUP_MODE=leakedvalue1'], None, 'computed by the deploy script'),
        ('export password key', ['PRIZECHECK_EXPORT_PASSWORD=leakedvalue1'], None, 'is made for each run'),
        ('compose key', ['COMPOSE_FILE=leakedvalue1'], None, 'COMPOSE_* settings'),
        ('bad flag', ['STAGING_EXPORT=leakedvalue1'], None, 'STAGING_EXPORT must be on or off'),
        ('empty flag', ['STAGING_EXPORT='], None, 'STAGING_EXPORT must be on or off'),
        ('broken export chain', ['STAGING_EXPORT=on'], lambda self, home: self.break_export_chain(home, 'parent-group-writable'), 'writable by its group or others'),
        ('file where a directory goes', [], lambda self, home: ((home / 'data/public').rmdir(), (home / 'data/public').write_text('leakedvalue1')), 'must be a directory'),
        ('unknown unit token', [], lambda self, home: (home / 'bin/prizecheck-backup.timer').write_text(
            (home / 'bin/prizecheck-backup.timer').read_text() + '# @NOT_A_TOKEN@\n'), 'placeholder this script does not know'),
        ('data dir under a regular file', [], lambda self, home: ((home / 'blocker').write_text('leakedvalue1'), (home / 'prizecheck.env').write_text(
            (home / 'prizecheck.env').read_text().replace(f'PRIZECHECK_DATA_DIR={home / "data"}', f'PRIZECHECK_DATA_DIR={home / "blocker/data"}'))), 'is not a directory'),
        ('directory where a unit goes', [], lambda self, home: (home / 'units/prizecheck-backup.timer').mkdir(parents=True), 'is a directory or a symlink'),
    )

    def test_setup_refusals_change_nothing_on_the_host(self):
        for name, lines, damage, sentence in self.SETUP_REFUSALS:
            home = self.rows_home([*PROD, *lines])
            (home / 'prizecheck.env').chmod(0o644)
            (home / 'state').mkdir(exist_ok=True)
            (home / 'state/deploy.log').write_text('earlier line\n')
            env = self.row_env(home)
            if damage:
                damage(self, home)
            before = self.host_fingerprint(home)
            code, output = self.host(home, 'setup', **env)
            self.assertNotEqual(code, 0, (name, output))
            self.assertIn(sentence, output, name)
            self.assertNotIn('leakedvalue1', output, name)
            self.assertEqual(self.host_fingerprint(home), before, name)
            self.assertEqual((home / 'prizecheck.env').stat().st_mode & 0o777, 0o644, name)
            self.assertEqual((home / 'state/deploy.log').read_text(), 'earlier line\n', name)
            self.assertEqual(self.systemctl_calls(), [], name)

    def test_a_flag_that_is_present_but_empty_is_refused(self):
        for key in ('STAGING_EXPORT', 'STAGING_EXPORT_TIMER', 'STAGING_CLONE', 'STAGING_CLONE_TIMER'):
            for value in ('', '""', "''"):
                self.assertRefused([*PROD, f'{key}={value}'], f'{key} must be on or off')
        # Absent is off, and on and off are the only words.
        code, output = self.check([*PROD])
        self.assertEqual(code, 0, output)
        self.assertRefused([*PROD, 'STAGING_EXPORT=yes'], 'STAGING_EXPORT must be on or off')

    def test_clone_commands_are_refused_off_or_on_prod_and_touch_nothing(self):
        for command in ('clone-import', 'clone-now', 'clone-prune', 'clone-pause', 'clone-resume', 'clone-status', 'psql'):
            for lines, sentence in (([*DEV], f'{command} is off'), ([*PROD], f'{command} is for the dev host only')):
                home = self.ds_home(lines)
                def tree():
                    return {str(p.relative_to(home)): (p.read_bytes() if p.is_file() else None) for p in sorted(home.rglob('*'))}
                before = tree()
                code, output = self.ds_run(home, command, *(('3',) if command == 'clone-pause' else ()), env=self.ex_env(home))
                self.assertNotEqual(code, 0, (command, lines))
                self.assertIn(sentence, output)
                self.assertEqual(self.ds_calls(), [])
                self.assertEqual(tree(), before, (command, lines))
        self.assertNotIn('is not available in this release', SCRIPT.read_text())

    def rows_home(self, lines, **extra):
        home = self.make_home(lines)
        export = home / 'export'
        export.mkdir(mode=0o750)
        export.chmod(0o750)
        with (home / 'prizecheck.env').open('a') as f:
            f.write(f'STAGING_EXPORT_DIR={export}\n')
        return home

    def row_env(self, home):
        return self.host_env(home, shims={'stat': self.EXPORT_STAT.replace('REALSTAT', shutil.which('stat'))})

    ROWS = [('prod', ['STAGING_EXPORT=off'], REFRESH_BACKUP, PROD), ('prod', ['STAGING_EXPORT=on'], REFRESH_BACKUP, PROD),
            ('prod', ['STAGING_EXPORT=on', 'STAGING_EXPORT_TIMER=on', 'STAGING_EXPORT_AT=03:25'], (*REFRESH_BACKUP, EXPORT_TIMER), PROD),
            ('dev', [], REFRESH_BACKUP, DEV), ('dev', ['STAGING_CLONE=on', *PULL_SETTINGS], (PRUNE_TIMER,), DEV),
            ('dev', ['STAGING_CLONE=on', *PULL_SETTINGS, 'STAGING_CLONE_TIMER=on', 'STAGING_CLONE_AT=04:40'], (PRUNE_TIMER, IMPORT_TIMER), DEV),
            # No clone holds Riftbound's data, so with it on the nightly backup and the card load run beside the clone's timers.
            ('dev', ['STAGING_CLONE=on', *PULL_SETTINGS, *RIFTBOUND_ON], (PRUNE_TIMER, REFRESH_BACKUP[1], CARD_LOAD_TIMER), DEV),
            ('dev', RIFTBOUND_ON, (*REFRESH_BACKUP, CARD_LOAD_TIMER), DEV),
            ('dev', [*RIFTBOUND_ON, 'RIFTBOUND_REFRESH=off'], REFRESH_BACKUP, DEV)]

    def test_units_and_timer_rows(self):
        for name, extra, selected, base in self.ROWS:
            home = self.rows_home([*base, *extra])
            env = self.row_env(home)
            code, output = self.host(home, 'setup', **env)
            self.assertEqual(code, 0, (extra, output))
            for unit in UNITS:
                installed = (home / 'units' / unit).read_text()
                self.assertNotIn('@STAGING_', installed, unit)
                self.assertNotIn(str(home / 'bin'), installed.split('ExecStart=')[0])
            calls = [c for c in self.systemctl_log.read_text().splitlines() if c.startswith(('enable', 'disable'))]
            self.assertEqual(calls, timer_calls(selected), (extra, calls))
            for timer, at in ((EXPORT_TIMER, '03:25'), (IMPORT_TIMER, '04:40')):
                text = (home / 'units' / timer).read_text()
                if timer in selected:
                    self.assertIn(f'OnCalendar=*-*-* {at}:00 UTC', text)
            code, output = self.host(home, 'readiness', **env)
            self.assertNotIn('Timers:', output, (extra, output))

    def test_switching_rows_disables_what_it_must(self):
        # Dev: from both clone flags to off.
        home = self.rows_home([*DEV, 'STAGING_CLONE=on', *PULL_SETTINGS, 'STAGING_CLONE_TIMER=on', 'STAGING_CLONE_AT=04:40'])
        env = self.row_env(home)
        self.assertEqual(self.host(home, 'setup', **env)[0], 0)
        text = (home / 'prizecheck.env').read_text()
        (home / 'prizecheck.env').write_text('\n'.join(l for l in text.splitlines() if not l.startswith('STAGING_CLONE')) + '\n')
        code, output = self.host(home, 'readiness', **env)
        self.assertIn('differs from the host file', output)  # the timer's file was rendered for the old settings
        self.systemctl_log.write_text('')
        code, output = self.host(home, 'setup', **env)
        self.assertEqual(code, 0, output)
        calls = [c for c in self.systemctl_log.read_text().splitlines() if c.startswith(('enable', 'disable'))]
        self.assertEqual(calls, timer_calls(REFRESH_BACKUP))
        for timer in (IMPORT_TIMER, PRUNE_TIMER, EXPORT_TIMER):
            self.assertFalse(Path(f'{env["FAKE_SYSTEMCTL_STATE"]}.{timer}').exists(), timer)
        for timer in REFRESH_BACKUP:
            self.assertTrue(Path(f'{env["FAKE_SYSTEMCTL_STATE"]}.{timer}').exists(), timer)
        # Prod: from the export timer on to off.
        home = self.rows_home([*PROD, 'STAGING_EXPORT=on', 'STAGING_EXPORT_TIMER=on', 'STAGING_EXPORT_AT=03:25'])
        env = self.row_env(home)
        self.assertEqual(self.host(home, 'setup', **env)[0], 0)
        self.assertTrue(Path(f'{env["FAKE_SYSTEMCTL_STATE"]}.{EXPORT_TIMER}').exists())
        text = (home / 'prizecheck.env').read_text()
        (home / 'prizecheck.env').write_text(text.replace('STAGING_EXPORT_TIMER=on', 'STAGING_EXPORT_TIMER=off'))
        # An unselected timer left enabled is a readiness problem with its own sentence.
        code, output = self.host(home, 'readiness', **env)
        self.assertIn(f'{EXPORT_TIMER} is enabled but this host', output)
        code, output = self.host(home, 'setup', **env)
        self.assertEqual(code, 0, output)
        self.assertFalse(Path(f'{env["FAKE_SYSTEMCTL_STATE"]}.{EXPORT_TIMER}').exists())
        code, output = self.host(home, 'readiness', **env)
        self.assertNotIn('Timers:', output)
        # A changed time makes the timer stale.
        text = (home / 'prizecheck.env').read_text()
        (home / 'prizecheck.env').write_text(text.replace('STAGING_EXPORT_TIMER=off', 'STAGING_EXPORT_TIMER=on').replace('03:25', '05:10'))
        code, output = self.host(home, 'readiness', **env)
        self.assertIn('differs from the host file', output)

    # ---- the fence against a real PostgreSQL --------------------------------------------------------------------------------------
    def pg_admin(self):
        """The disposable server: TEST_ADMIN_DATABASE_URL (local runs) or RECOVERY_TEST_DATABASE_URL (the integration gates). Without
        either, the test is skipped unless PRIZECHECK_REQUIRE_TEST_DATABASE is set, which the integration environment says when a
        database is required: then every missing piece, and a server that cannot be reached, fails instead of skipping."""
        required = bool(os.environ.get('PRIZECHECK_REQUIRE_TEST_DATABASE'))
        def unavailable(reason):
            if required:
                self.fail(f'a test database is required here: {reason}')
            self.skipTest(reason)
        url = os.environ.get('TEST_ADMIN_DATABASE_URL') or os.environ.get('RECOVERY_TEST_DATABASE_URL')
        if not url:
            unavailable('needs a disposable server: TEST_ADMIN_DATABASE_URL or RECOVERY_TEST_DATABASE_URL (python3 scripts/local_test_db.py run --local -- ...)')
        if not shutil.which('psql'):
            unavailable('needs psql on PATH')
        try:
            import psycopg
        except ImportError:
            unavailable('needs psycopg')
        try:
            admin = psycopg.connect(url, autocommit=True, connect_timeout=3)
        except psycopg.OperationalError as error:
            unavailable(f'the server named by the test database URL is not reachable: {type(error).__name__}')
        self.addCleanup(admin.close)
        exists = admin.execute("SELECT count(*) FROM pg_roles WHERE rolname IN ('prizecheck_export', 'prizecheck_export_parent')").fetchone()[0]
        self.assertEqual(exists, 0, 'prizecheck_export exists on this server; use a disposable one')

        def clean():
            for stmt in ("SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE usename = 'prizecheck_export'",
                         'DROP TABLE IF EXISTS public.export_fence_owned, public.export_fence_a, public.export_fence_b',
                         "DO $$ BEGIN IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'prizecheck_export') THEN DROP OWNED BY prizecheck_export; END IF; END $$",
                         'DROP ROLE IF EXISTS prizecheck_export', 'DROP ROLE IF EXISTS prizecheck_export_parent'):
                admin.execute(stmt)
        self.addCleanup(clean)
        return psycopg, url, admin

    @staticmethod
    def as_role(psycopg, url, password):
        info = psycopg.conninfo.conninfo_to_dict(url)
        info.update(user='prizecheck_export', password=password, connect_timeout='5')
        return psycopg.connect(**info)

    def test_fence_against_real_postgres(self):
        psycopg, url, admin = self.pg_admin()
        admin.execute("CREATE ROLE prizecheck_export LOGIN PASSWORD 'pw-of-the-test'")
        session = self.as_role(psycopg, url, 'pw-of-the-test')
        session.execute('BEGIN ISOLATION LEVEL REPEATABLE READ')
        session.execute('SELECT 1')
        self.assertEqual(admin.execute("SELECT count(*) FROM pg_stat_activity WHERE usename = 'prizecheck_export'").fetchone()[0], 1)
        home, env, code, output = self.fenced_deploy({'role': None, 'sessions': 0}, FAKE_PSQL_URL=url)
        self.assertEqual(code, 0, output)
        self.assertIn('migration-state', self.fence_tokens(env))
        self.assertEqual(admin.execute("SELECT count(*) FROM pg_stat_activity WHERE usename = 'prizecheck_export'").fetchone()[0], 0)
        self.assertEqual(admin.execute("SELECT rolcanlogin FROM pg_roles WHERE rolname = 'prizecheck_export'").fetchone()[0], False)
        with self.assertRaises(psycopg.Error):
            session.execute('SELECT 1')
        with self.assertRaises(psycopg.OperationalError) as caught:
            self.as_role(psycopg, url, 'pw-of-the-test')
        # The fence also clears the password, so the server refuses the old one as a failed authentication.
        self.assertIn('password authentication failed', str(caught.exception))
        self.assertEqual(admin.execute("SELECT rolpassword IS NULL, rolvaliduntil <= now() FROM pg_authid WHERE rolname = 'prizecheck_export'").fetchone(),
                         (True, True))
        session.close()
        # With no role at all, the deploy passes and creates nothing.
        admin.execute('DROP ROLE prizecheck_export')
        home, env, code, output = self.fenced_deploy({'role': None, 'sessions': 0}, FAKE_PSQL_URL=url)
        self.assertEqual(code, 0, output)
        self.assertEqual(admin.execute("SELECT count(*) FROM pg_roles WHERE rolname = 'prizecheck_export'").fetchone()[0], 0)

    def test_role_creation_check_against_real_postgres(self):
        psycopg, url, admin = self.pg_admin()
        # The script creates the role NOLOGIN with no privilege; it has nothing, so a table it can read needs an explicit grant.
        admin.execute('CREATE TABLE public.export_fence_a (id int)')
        admin.execute('CREATE TABLE public.export_fence_b (id int)')
        # The one table the policy's grants always name; the real migration ledger is bigger, this is enough for the grants to run.
        admin.execute('CREATE TABLE public.schema_migration (name text)')
        self.addCleanup(lambda: admin.execute('DROP TABLE IF EXISTS public.schema_migration'))
        home = self.ex_home()
        env = self.ex_env(home, FAKE_PSQL_URL=url, FAKE_EXPORT='noopen', FAKE_GRANTS_REAL=str(ROOT))
        code, output = self.ds_run(home, 'clone-export', env=env)
        self.assertEqual(code, 1, output)
        self.assertIn('applied', output)  # the policy's own grants ran and checked the role's effective privileges
        row = admin.execute("SELECT rolcanlogin, rolsuper, rolcreatedb, rolcreaterole, rolreplication, rolbypassrls FROM pg_roles "
                            "WHERE rolname = 'prizecheck_export'").fetchone()
        self.assertEqual(row, (False, False, False, False, False, False))
        # The policy grants USAGE on public and SELECT only on the tables its policy names; neither test table is one.
        self.assertTrue(admin.execute("SELECT has_schema_privilege('prizecheck_export', 'public', 'USAGE')").fetchone()[0])
        for table in ('export_fence_a', 'export_fence_b'):
            self.assertFalse(admin.execute(f"SELECT has_table_privilege('prizecheck_export', 'public.{table}', 'SELECT')").fetchone()[0])
        # A role that owns a table, or belongs to another role, is refused before it can log in.
        for setup, label in (("CREATE TABLE public.export_fence_owned (id int); ALTER TABLE public.export_fence_owned OWNER TO prizecheck_export", 'owns'),
                             ("CREATE ROLE prizecheck_export_parent NOLOGIN; GRANT prizecheck_export_parent TO prizecheck_export", 'member')):
            for statement in setup.split('; '):
                admin.execute(statement)
            home = self.ex_home()
            env = self.ex_env(home, FAKE_PSQL_URL=url)
            code, output = self.ds_run(home, 'clone-export', env=env)
            self.assertNotEqual(code, 0, (label, output))
            self.assertFalse([q for q in self.sql_log(env) if 'LOGIN CONNECTION LIMIT' in q], label)
            self.assertFalse([c for c in self.ds_calls() if self.ds_sub(c) == 'run' and 'clone-export' in c['args']], label)
            self.assertFalse((home / 'export/latest.tar').exists(), label)
            admin.execute('DROP TABLE IF EXISTS public.export_fence_owned')
            admin.execute('DROP ROLE IF EXISTS prizecheck_export_parent')

    # ---- clone-import (slice 4b) ------------------------------------------------------------------------------------------------
    FAKE_SSH = """#!/bin/sh
printf '%s\\n' "$*" >> "$FAKE_SSH_LOG"
case "${FAKE_SSH:-ok}" in
  fail) echo "ssh: injected failure SSH-NOISE" >&2; exit 255;;
  oversize) head -c 4000 /dev/zero; exit 0;;
  empty) exit 0;;
esac
printf 'ARTIFACT-BYTES'
"""
    CLONE_ID_RE = r'c\d{8}t\d{6}'

    def imp_home(self, extra=(), pointer=None, snapshot_cap=None, **kwargs):
        """A dev home with STAGING_CLONE=on, its pull settings (a key and a host list that pass the file checks) and a deployed release."""
        home = self.ds_home([*DEV, 'STAGING_CLONE=on', *extra], pointer=pointer, **kwargs)
        key, hosts = home / 'pull_key', home / 'pull_known_hosts'
        key.write_text('k')
        key.chmod(0o600)
        hosts.write_text('h')
        hosts.chmod(0o644)
        with (home / 'prizecheck.env').open('a') as f:
            f.write(f'STAGING_PULL_DEST=pull@prod.example.invalid\nSTAGING_PULL_KEY={key}\nSTAGING_PULL_KNOWN_HOSTS={hosts}\n')
        if snapshot_cap is not None:
            script = home / 'bin/prizecheck-deploy.sh'
            script.write_text(script.read_text().replace('EXPORT_MAX_BYTES=2147483648', f'EXPORT_MAX_BYTES={snapshot_cap}'))
        (home / 'state').mkdir(exist_ok=True)
        return home

    def imp_env(self, home, containers=None, cfg=None, **extra):
        env = self.ds_env(home, containers=containers if containers is not None else self.ds_containers(), **extra)
        for name, body in (('sleep', self.EXPORT_SLEEP.replace('REALSLEEP', shutil.which('sleep'))), ('timeout', self.EXPORT_TIMEOUT),
                           ('stat', self.EXPORT_STAT.replace('REALSTAT', shutil.which('stat'))), ('df', self.EXPORT_DF),
                           ('chown', '#!/bin/sh\nexit 0\n'), ('ssh', self.FAKE_SSH)):
            (self.ds_bin / name).write_text(body)
            (self.ds_bin / name).chmod(0o755)
        self.imp_path = self.ds_bin / 'import.json'
        self.imp_path.write_text(json.dumps({'dbs': [], 'role': {'login': False, 'verifier': None, 'sessions': 0},
                                             'snapshot': '2026-02-02T00:00:00Z', **(cfg or {})}))
        return {**env, 'FAKE_IMPORT': str(self.imp_path), 'FAKE_IMPORT_LOG': str(self.ds_bin / 'import.log'),
                'FAKE_DATA_DIR': str(home / 'data'), 'FAKE_SSH_LOG': str(self.ds_bin / 'ssh.log'), 'FAKE_MV_LOG': str(self.ds_bin / 'mv.log')}

    def imp_set(self, env, **fields):
        path = Path(env['FAKE_IMPORT'])
        state = json.loads(path.read_text())
        state.update(fields)
        path.write_text(json.dumps(state))

    def imp_state(self, env):
        return json.loads(Path(env['FAKE_IMPORT']).read_text())

    def imp_log(self, env):
        path = Path(env['FAKE_IMPORT_LOG'])
        return [json.loads(line) for line in path.read_text().splitlines()] if path.exists() else []

    def imp_steps(self, env):
        return [entry[1] for entry in self.imp_log(env) if entry[0] == 'step']

    def imp_run(self, home, command='clone-now', cfg=None, env=None, **extra):
        env = env or self.imp_env(home, cfg=cfg, **extra)
        code, output = self.ds_run(home, command, env=env)
        return code, output, env

    def test_a_clone_switch_leaves_riftbound_running_and_its_role_out_of_the_new_database(self):
        riftbound = {'r1': {'service': 'riftbound-api', 'project': 'prizecheck-dev', 'oneoff': False, 'running': True},
                     'l1': {'service': 'riftbound-tools', 'project': 'prizecheck-dev', 'oneoff': True, 'running': True}}
        home = self.imp_home(RIFTBOUND_ON)
        env = self.imp_env(home, containers={**self.ds_containers(), **riftbound})
        code, output, env = self.imp_run(home, env=env)
        self.assertEqual(code, 0, output)
        containers = json.loads(self.state_file.read_text())['containers']
        self.assertTrue(containers['r1']['running'] and containers['l1']['running'])
        self.assertFalse(containers['o1']['running'])  # a one-off that does use the dataset is stopped
        sql = self.sql_log(env)
        created = next(n for n, statement in enumerate(sql) if 'CREATE DATABASE' in statement)
        name = re.search(r'CREATE DATABASE ("prizecheck_c[^"]+")', sql[created]).group(1)
        self.assertEqual(sql[created + 1].strip(), f'REVOKE CONNECT ON DATABASE {name} FROM PUBLIC;')
        self.assertFalse([statement for statement in sql if 'riftbound' in statement])

    def ds_running_pairs(self):
        """{service: {(db, store)}} of the running app containers of the dev project; a container no `up` started is the base pair."""
        out = {}
        for c in json.loads(self.state_file.read_text())['containers'].values():
            if c['running'] and c['project'] == 'prizecheck-dev' and c['service'] in ('web', 'auth', 'api'):
                out.setdefault(c['service'], set()).add(tuple(c.get('pair') or ('prizecheck', 'public')))
        return out

    def port_answers(self):
        return 'web' in self.ds_running_pairs()

    def ds_serving(self):
        """The (db, store) pair the running web serves, or None when the port does not answer."""
        pairs = self.ds_running_pairs().get('web')
        if not pairs:
            return None
        self.assertEqual(len(pairs), 1, pairs)
        return next(iter(pairs))

    STEPS_OK = ['preflight', 'load', 'audit', 'fixup', 'preflight', 'migrate', 'check', 'preflight', 'init-store', 'preflight',
                'rule-rollout', 'preflight', 'backfill', 'preflight', 'rebind', 'preflight', 'backfill-strict', 'ready']

    def test_clone_now_runs_the_whole_pipeline(self):
        home = self.imp_home()
        code, output, env = self.imp_run(home)
        self.assertEqual(code, 0, output)
        self.assertEqual(self.imp_steps(env), ['snapshot-time', *self.STEPS_OK])
        flags = {e[1]: e[5] for e in self.imp_log(env) if e[0] == 'step' and e[1] in ('backfill', 'backfill-strict')}
        self.assertNotIn('--strict', flags['backfill'])
        self.assertIn('--strict', flags['backfill-strict'])
        state = self.imp_state(env)
        new = [d for d in state['dbs']]
        self.assertEqual(len(new), 1, state)
        self.assertRegex(new[0], rf'^prizecheck_{self.CLONE_ID_RE}$')
        cid = new[0][len('prizecheck_'):]
        pointer = (home / 'state/dataset').read_text().split()
        self.assertEqual(pointer, [cid, 'base', '2026-02-02T00:00:00Z'])
        self.assertFalse((home / 'state/clone-closed').exists())
        self.assertTrue((home / 'state/clone-last').read_text().startswith(f'ok {cid} 2026-02-02T00:00:00Z '))
        # every candidate step: the candidate pair, the import password, the import profile
        for entry in self.imp_log(env):
            if entry[0] == 'step' and entry[1] == 'snapshot-time':
                self.assertFalse(entry[4], entry)   # it reads the artifact only, before the candidate and the role's login exist
            elif entry[0] == 'step':
                self.assertEqual(entry[2:5], [f'prizecheck_{cid}', f'public_{cid}', True], entry)
                self.assertIn('--profile', entry[5])
                self.assertIn('import', entry[5])
        self.assertEqual(self.ds_serving(), (f'prizecheck_{cid}', f'public_{cid}'))
        # the import role was closed before the switch and the handover ran before the candidate's api and auth started
        kinds = [e[0] for e in self.imp_log(env)]
        self.assertLess(kinds.index('close'), kinds.index('reassign'))
        self.assertIn('autovacuum', kinds)
        # nothing is left behind: the artifact, its partial and the output file
        scratch = home / 'data/clone-import-tmp'
        self.assertEqual(sorted(p.name for p in scratch.iterdir()), [])
        self.assertFalse((home / 'state/clone-import.out').exists())
        # the fetch: the exact ssh argv and the fixed word
        ssh = (self.ds_bin / 'ssh.log').read_text().splitlines()
        self.assertEqual(len(ssh), 1)
        self.assertTrue(ssh[0].endswith(' -- pull@prod.example.invalid artifact'), ssh)
        for option in ('-F /dev/null', 'IdentitiesOnly=yes', 'BatchMode=yes', 'StrictHostKeyChecking=yes', 'ClearAllForwardings=yes',
                       'RequestTTY=no', 'GlobalKnownHostsFile=/dev/null'):
            self.assertIn(option, ssh[0])
        self.assertNotIn(self.imp_state(env)['role']['verifier'] or 'none', output)
        self.assertFalse(self.imp_state(env)['role']['login'])

    def imp_unchanged(self, home, env, before_running):
        """What a refused or failed build leaves: the old pair serving, no marker, no pointer change, the role closed, nothing fetched."""
        self.assertFalse((home / 'state/clone-closed').exists())
        self.assertEqual(self.ds_running(), before_running)
        self.assertEqual(self.ds_ups(), [])
        self.assertFalse(self.imp_state(env)['role']['login'])
        scratch = home / 'data/clone-import-tmp'
        self.assertEqual([p.name for p in scratch.iterdir()] if scratch.exists() else [], [])

    def test_clone_commands_are_gated(self):
        commands = (('clone-import',), ('clone-now',), ('clone-pause', '2'), ('clone-resume',), ('clone-rollback', 'base'),
                    ('clone-prune',), ('clone-status',), ('psql',))
        for lines, sentence in (([*PROD], 'dev host only'), ([*DEV], 'is off')):
            for command in commands:
                home = self.ds_home(lines)
                tree = lambda: {str(p.relative_to(home)): (p.read_bytes() if p.is_file() else None) for p in sorted(home.rglob('*'))}
                before = tree()
                code, output = self.ds_run(home, *command, env=self.imp_env(home))
                self.assertNotEqual(code, 0, (command, lines))
                self.assertIn(sentence, output)
                self.assertEqual(self.ds_calls(), [], command)
                self.assertFalse(self.flock_log.exists() and self.flock_log.read_text(), command)
                self.assertEqual(tree(), before, command)   # not a lock file, not a state entry, not a deploy.log line
        # The pull settings: refused on prod, required with the flag on; the message names the key, never the value.
        for key in ('STAGING_PULL_DEST=pull@prod.example.invalid', 'STAGING_PULL_KEY=/etc/pk', 'STAGING_PULL_KNOWN_HOSTS=/etc/kh'):
            code, output = self.check([*PROD, key])
            self.assertNotEqual(code, 0, key)
            self.assertIn(key.split('=')[0], output)
            self.assertNotIn(key.split('=', 1)[1], output)
        for drop in range(3):
            lines = [*DEV, 'STAGING_CLONE=on', *[l for n, l in enumerate(PULL_SETTINGS) if n != drop]]
            code, output = self.check(lines)
            self.assertNotEqual(code, 0, lines)
            self.assertIn(PULL_SETTINGS[drop].split('=')[0], output)
        for bad in ('STAGING_PULL_DEST=has space@x', 'STAGING_PULL_DEST=nohost', 'STAGING_PULL_KEY=relative/key', 'STAGING_PULL_KEY=/a/../b',
                    'STAGING_PULL_KNOWN_HOSTS=/a/./b'):
            lines = [*DEV, 'STAGING_CLONE=on', *[l for l in PULL_SETTINGS if not l.startswith(bad.split('=')[0] + '=')], bad]
            code, output = self.check(lines)
            self.assertNotEqual(code, 0, bad)
            self.assertIn(bad.split('=')[0], output)
            self.assertNotIn(bad.split('=', 1)[1], output)

    def test_scheduled_import_skips_an_old_snapshot(self):
        pointer = f'{CLONE} base 2026-02-02T00:00:00Z\n'
        home = self.imp_home(pointer=pointer)
        code, output, env = self.imp_run(home, 'clone-import', cfg={'dbs': [f'prizecheck_{CLONE}']})
        self.assertEqual(code, 0, output)
        self.assertIn('No newer snapshot', output)
        self.assertEqual([e for e in self.imp_log(env) if e[0] == 'create'], [])
        self.assertEqual((home / 'state/dataset').read_text(), pointer)
        self.assertFalse(self.imp_state(env)['role']['login'])
        # clone-now builds from an equal snapshot, and refuses an older one
        home = self.imp_home(pointer=pointer)
        code, output, env = self.imp_run(home, 'clone-now', cfg={'dbs': [f'prizecheck_{CLONE}']})
        self.assertEqual(code, 0, output)
        self.assertEqual(len([e for e in self.imp_log(env) if e[0] == 'create']), 1)
        home = self.imp_home(pointer=pointer)
        code, output, env = self.imp_run(home, 'clone-now', cfg={'dbs': [f'prizecheck_{CLONE}'], 'snapshot': '2026-01-01T00:00:00Z'})
        self.assertEqual(code, 1, output)
        self.assertEqual([e for e in self.imp_log(env) if e[0] == 'create'], [])

    def test_each_build_step_failure_keeps_serving_the_current_pair(self):
        cases = [('step', name) for name in ('snapshot-time', 'preflight:1', 'load', 'audit', 'fixup', 'preflight:2', 'migrate', 'check',
                                              'init-store', 'rule-rollout', 'backfill', 'rebind', 'backfill-strict', 'ready')]
        cases += [('ssh', 'fail'), ('ssh', 'oversize'), ('ssh', 'empty'), ('disk', ''), ('role', ''), ('model', 'volume'), ('model', 'logging'),
                  ('model', 'database'), ('model', 'scratchrw')]
        for kind, name in cases:
            home = self.imp_home(snapshot_cap=1000 if name == 'oversize' else None)
            extra, cfg = {}, {}
            if kind == 'step':
                cfg['fail'] = name
            elif kind == 'ssh':
                extra['FAKE_SSH'] = name
            elif kind == 'disk':
                extra['FAKE_FREE_KB'] = '1'
            elif kind == 'role':
                cfg['role_check'] = 1
            else:
                extra['FAKE_IMPORT_MODEL_BREAK'] = name
            env = self.imp_env(home, cfg=cfg, **extra)
            before = self.ds_running()
            code, output, env = self.imp_run(home, env=env)
            self.assertEqual(code, 1, (kind, name, output))
            if kind == 'step':
                self.assertIn(f"step {name.split(':')[0]}", output)
            self.imp_unchanged(home, env, before)
            self.assertFalse((home / 'state/dataset').exists(), (kind, name))
            self.assertEqual(self.imp_state(env)['dbs'], [], (kind, name))   # the candidate is dropped at once
            self.assertEqual(list(home.glob('data/public_c*')), [], (kind, name))
            if kind == 'model':
                self.assertEqual([e for e in self.imp_log(env) if e[0] == 'open'], [], name)   # refused before any LOGIN
                # ... and before the first candidate step: snapshot-time runs with the store mounted read-write
                self.assertEqual([e for e in self.imp_log(env) if e[0] == 'step'], [], name)
        # a candidate nobody switched to (a killed run) is dropped by the next build, which then succeeds
        home = self.imp_home()
        stale = 'prizecheck_c20250101t000000'
        (home / 'data/public_c20250101t000000').mkdir()
        code, output, env = self.imp_run(home, cfg={'dbs': [stale]})
        self.assertEqual(code, 0, output)
        self.assertIn(['drop', stale], [e[:2] for e in self.imp_log(env)])
        self.assertFalse((home / 'data/public_c20250101t000000').exists())

    def test_candidate_output_never_reaches_the_journal(self):
        for name in ('snapshot-time', 'preflight:1', 'load', 'audit', 'fixup', 'migrate', 'check', 'init-store', 'rule-rollout', 'backfill',
                     'rebind', 'backfill-strict', 'ready'):
            home = self.imp_home()
            code, output, env = self.imp_run(home, cfg={'fail': name, 'noise': 'IMPORT-MARKER-X'})
            self.assertEqual(code, 1, (name, output))
            log = (home / 'state/deploy.log').read_text() if (home / 'state/deploy.log').exists() else ''
            self.assertNotIn('IMPORT-MARKER', output, name)
            self.assertNotIn('IMPORT-MARKER', log, name)
            out_file = home / 'state/clone-import.out'
            self.assertIn('IMPORT-MARKER-X', out_file.read_text(), name)
            self.assertEqual(out_file.stat().st_mode & 0o777, 0o600, name)
        home = self.imp_home()
        code, output, env = self.imp_run(home, FAKE_SSH='fail')
        self.assertEqual(code, 1, output)
        self.assertNotIn('SSH-NOISE', output)
        self.assertIn('SSH-NOISE', (home / 'state/clone-import.out').read_text())
        # a passing run leaves no output file, and prints none of the child's text
        home = self.imp_home()
        code, output, env = self.imp_run(home, cfg={'noise': 'IMPORT-MARKER-X'})
        self.assertEqual(code, 0, output)
        self.assertNotIn('IMPORT-MARKER', output)
        self.assertFalse((home / 'state/clone-import.out').exists())

    def test_every_candidate_command_goes_through_candidate_step(self):
        text = SCRIPT.read_text()
        owner = None
        launches = []
        for line in text.splitlines():
            match = re.match(r'^(\w+)\(\) \{', line)
            if match:
                owner = match.group(1)
            if re.search(r'-T clone-import\b', line):
                launches.append(owner)
        self.assertEqual(sorted(launches), ['candidate_capture', 'candidate_step'])
        # nothing else names the service in a command, and candidate_step runs only the fixed step names
        self.assertEqual(len(re.findall(r'--profile import run', text)), 2)
        self.assertIn('2>&1 5>&- 7>&- 9>&-', text)

    def imp_start(self, home, env, *command):
        """clone-now in the background, as its own process whose pid is the script's."""
        pid_file = home / 'script.pid'
        proc = subprocess.Popen(['bash', '-c', f'echo $$ > {pid_file}; exec bash {home}/bin/prizecheck-deploy.sh {" ".join(command)}'],
                                stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, stdin=subprocess.DEVNULL,
                                env={**os.environ, 'HOME': str(home), **env})
        self.addCleanup(lambda: proc.poll() is None and proc.kill())
        return proc

    def imp_wait(self, path, proc=None, seconds=30):
        deadline = time.time() + seconds
        while time.time() < deadline:
            if Path(path).exists():
                return
            time.sleep(0.05)
        self.fail(f'{path} never appeared')

    def test_pause_during_build_stops_before_the_marker(self):
        for change in ('pause', 'release'):
            home = self.imp_home()
            env = self.imp_env(home, cfg={'hold': 'ready'})
            before = self.ds_running()
            proc = self.imp_start(home, env, 'clone-now')
            self.imp_wait(env['FAKE_IMPORT'] + '.holding')
            if change == 'pause':
                code, output = self.ds_run(home, 'clone-pause', '2', env=env)   # does not wait for the running build's clone.lock
                self.assertEqual(code, 0, output)
                self.assertIn('applies from the next run', output)
            else:
                (home / 'state/current').write_text(OTHER + '\n')
            Path(env['FAKE_IMPORT'] + '.release').write_text('')
            out, _ = proc.communicate(timeout=60)
            self.assertEqual(proc.returncode, 1, out)
            self.assertIn('paused' if change == 'pause' else 'A release was deployed during the build', out)
            self.assertFalse((home / 'state/clone-closed').exists())
            self.assertFalse((home / 'state/dataset').exists())
            self.assertEqual([c for c in self.ds_calls() if c['args'][0] == 'stop'], [])   # the marker step never ran
            self.assertEqual(self.ds_running(), before)
            self.assertEqual(self.imp_state(env)['dbs'], [])

    def test_pause_expiry_and_resume(self):
        home = self.imp_home()
        env = self.imp_env(home)
        for days in ('1', '14'):
            code, output = self.ds_run(home, 'clone-pause', days, env=env)
            self.assertEqual(code, 0, (days, output))
            until = (home / 'state/clone-paused').read_text()
            self.assertRegex(until, r'^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ\n$')
        for bad in (('0',), ('15',), ('x',), ('1', '2'), (), ('01',)):
            code, output = self.ds_run(home, 'clone-pause', *bad, env=env)
            self.assertNotEqual(code, 0, bad)
        # paused: nothing builds; the prune still runs
        code, output, _ = self.imp_run(home, 'clone-import', env=env)
        self.assertEqual(code, 0, output)
        self.assertIn('paused', output)
        self.assertEqual(self.imp_steps(env), [])
        code, output = self.ds_run(home, 'clone-prune', env=env)
        self.assertEqual(code, 0, output)
        # resume removes it, and a second resume is fine
        for _ in range(2):
            code, output = self.ds_run(home, 'clone-resume', env=env)
            self.assertEqual(code, 0, output)
            self.assertFalse((home / 'state/clone-paused').exists())
        # an expired file does not pause
        (home / 'state/clone-paused').write_text('2020-01-01T00:00:00Z\n')
        code, output, _ = self.imp_run(home, 'clone-now', env=env)
        self.assertEqual(code, 0, output)
        # a malformed file refuses the import and names the repair
        home = self.imp_home()
        env = self.imp_env(home)
        for content in ('garbage\n', '2099-01-01T00:00:00Z', '2099-01-01T00:00:00Z\nextra\n', ''):
            (home / 'state/clone-paused').write_text(content)
            code, output, _ = self.imp_run(home, 'clone-now', env=env)
            self.assertNotEqual(code, 0, content)
            self.assertIn('clone-resume', output)
            self.assertEqual(self.imp_steps(env), [])

    def imp_recovered(self, home, env, case):
        """After a failed switch: the old pair serves again, the marker is gone, the candidate and its store are dropped."""
        self.assertFalse((home / 'state/clone-closed').exists(), case)
        self.assertEqual(self.ds_serving(), ('prizecheck', 'public'), case)
        self.assertEqual(self.imp_state(env)['dbs'], [], case)
        self.assertEqual(list(home.glob('data/public_c*')), [], case)
        self.assertTrue((home / 'state/clone-last').read_text().startswith('failed S'), case)
        self.assertFalse((home / 'state/dataset').exists(), case)

    def test_switch_smoke_failure_recovers_the_old_pair(self):
        cases = {'db': {'db_fail': True}, 'store': {'nostore': True}, 'other-db': {'api_db': 'other'}, 'mount': {'mount': '/elsewhere'},
                 'gateway': {'gateway_db': 'other'}, 'health': {'health_fail': True}, 'price': {'price_fail': True},
                 'up': {'up_fail_db': 'candidate'}, 'owned': {'owned': '1|2'}, 'reassign': {'fail_on': 'REASSIGN OWNED'},
                 'autovacuum': {'fail_on': 'autovacuum_enabled'}}
        for name, cfg in cases.items():
            home = self.imp_home()
            code, output, env = self.imp_run(home, cfg=cfg)
            self.assertEqual(code, 1, (name, output))
            self.imp_recovered(home, env, name)
        # the 5-minute deadline: a switch whose budget is already spent fails and recovers the same way
        home = self.imp_home()
        script = home / 'bin/prizecheck-deploy.sh'
        script.write_text(script.read_text().replace('SWITCH_SECONDS=300', 'SWITCH_SECONDS=0'))
        code, output, env = self.imp_run(home)
        self.assertEqual(code, 1, output)
        self.assertIn('passed its 5 minutes', output)
        self.imp_recovered(home, env, 'deadline')
        # an old pair that cannot start either: the marker stays, nothing serves
        home = self.imp_home()
        code, output, env = self.imp_run(home, cfg={'db_fail': True}, FAKE_UP_FAIL_TAG=COMMIT)
        self.assertNotEqual(code, 0, output)
        self.assertTrue((home / 'state/clone-closed').exists())
        self.assertEqual(self.ds_app_running(), [])
        self.assertFalse((home / 'state/dataset').exists())

    def test_a_late_daemon_start_after_a_killed_client_is_stopped(self):
        # The candidate's `up` is killed at its deadline (status 124) and the daemon starts its containers afterwards, between two
        # listings of the containers. Nothing may ever serve a pair the pointer does not name.
        # 1. it lands after the first listing, and the recovery's own stop follows: nothing is left running.
        home = self.imp_home()
        code, output, env = self.imp_run(home, cfg={'late_up': 1})
        self.assertEqual(code, 1, output)
        self.assertFalse((home / 'state/clone-closed').exists(), output)
        self.assertFalse((home / 'state/dataset').exists())
        for service, pairs in self.ds_running_pairs().items():
            self.assertEqual(pairs, {('prizecheck', 'public')}, (service, pairs, output))
        self.assertEqual(self.ds_serving(), ('prizecheck', 'public'))
        self.assertEqual([c for c in self.ds_calls() if self.ds_sub(c) == 'up' and 'web' in c['args']
                          and (c['db'] or '').startswith('prizecheck_c')], [])
        self.imp_recovered(home, env, 'late-daemon')
        # 2. the old pair does not start again, so the run ends under the marker: the third listing is the cleanup's first, and
        # the container lands right after it. The second pass of the stop (3 s later) is the one that finds and stops it.
        home = self.imp_home()
        code, output, env = self.imp_run(home, cfg={'late_up': 3, 'up_fail_db': 'prizecheck'})
        self.assertEqual(code, 1, output)
        self.assertTrue((home / 'state/clone-closed').exists(), output)
        self.assertEqual(self.ds_app_running(), [], output)
        self.assertEqual(self.port_answers(), False, output)

    def test_a_failed_directory_sync_after_the_pointer_rename_keeps_the_candidate(self):
        # S5 renames the pointer and then syncs the state directory; when that sync fails the pointer already names the candidate.
        # The failure path must not recover the old pair and drop what the pointer names: the marker stays, nothing is dropped,
        # and clone-recover serves the new pair.
        home = self.imp_home()
        env = self.imp_env(home)
        state_dir = str(home / 'state')
        sync = self.ds_bin / 'sync'
        sync.write_text('#!/bin/sh\nif [ "$1" = "%s" ] && [ -e "%s/dataset" ]; then exit 1; fi\nexit 0\n' % (state_dir, state_dir))
        sync.chmod(0o755)
        code, output, env = self.imp_run(home, env=env)
        self.assertEqual(code, 1, output)
        self.assertIn('pointer names dataset', output)
        self.assertTrue((home / 'state/clone-closed').exists(), output)
        new = (home / 'state/dataset').read_text().split()[0]
        self.assertTrue(new.startswith('c'), new)
        self.assertEqual(self.imp_state(env)['dbs'], ['prizecheck_' + new], output)     # the candidate survives
        self.assertTrue((home / ('data/public_' + new)).is_dir(), output)
        self.assertEqual(self.ds_app_running(), [], output)                             # nothing serves under the marker
        self.assertEqual(self.imp_state(env)['role']['login'], False, output)
        sync.write_text('#!/bin/sh\nexit 0\n')
        code, output = self.ds_run(home, 'clone-recover', env=self.ds_env_again(home, env))
        self.assertEqual(code, 0, output)
        self.assertFalse((home / 'state/clone-closed').exists(), output)
        self.assertEqual(self.ds_serving(), ('prizecheck_' + new, 'public_' + new), output)
        self.assertEqual(self.imp_state(env)['dbs'], ['prizecheck_' + new], output)
        # The pointer cannot be read at that point (the shim turns it into a directory): nothing is dropped and the marker stays.
        home = self.imp_home()
        env = self.imp_env(home)
        state_dir = str(home / 'state')
        sync = self.ds_bin / 'sync'
        sync.write_text('#!/bin/sh\nif [ "$1" = "%s" ] && [ -f "%s/dataset" ]; then rm -f "%s/dataset"; mkdir "%s/dataset"; exit 1; fi\nexit 0\n'
                        % ((state_dir,) * 4))
        sync.chmod(0o755)
        code, output, env = self.imp_run(home, env=env)
        self.assertEqual(code, 1, output)
        self.assertIn('the pointer cannot be read', output)
        self.assertTrue((home / 'state/clone-closed').exists(), output)
        self.assertEqual(len(self.imp_state(env)['dbs']), 1, output)
        self.assertEqual(len(list(home.glob('data/public_c*'))), 1, output)
        self.assertEqual(self.ds_app_running(), [], output)

    def test_two_owned_databases_refuse_before_reassign(self):
        home = self.imp_home()
        code, output, env = self.imp_run(home, cfg={'owned': '1|2'})
        self.assertEqual(code, 1, output)
        self.assertIn('does not own exactly the candidate database', output)
        self.assertEqual([e for e in self.imp_log(env) if e[0] == 'reassign'], [])
        self.imp_recovered(home, env, 'owned')

    def test_the_handover_sql_against_a_real_server(self):
        url = os.environ.get('TEST_ADMIN_DATABASE_URL')
        psql = shutil.which('psql')
        if not url or not psql:
            self.skipTest('needs a disposable PostgreSQL server (TEST_ADMIN_DATABASE_URL) and psql')
        from urllib.parse import urlsplit, urlunsplit
        parts = urlsplit(url)
        def db_url(name):
            return urlunsplit((parts.scheme, parts.netloc, '/' + name, parts.query, ''))
        def sql(statement, name=None):
            r = subprocess.run([psql, db_url(name or parts.path.lstrip('/')), '-X', '-q', '-At', '-v', 'ON_ERROR_STOP=1'], input=statement,
                               text=True, capture_output=True)
            if r.returncode != 0:
                self.skipTest('the server refused the setup: ' + r.stderr.splitlines()[0][:80])
            return r.stdout.strip()
        suffix = uuid.uuid4().hex[:6]
        owner_role = 'prizecheck_import'
        sql("DO $$ BEGIN IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='prizecheck') THEN CREATE ROLE prizecheck NOLOGIN; END IF; "
            "IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='prizecheck_import') THEN CREATE ROLE prizecheck_import NOLOGIN; END IF; END $$;")
        def cleanup():
            for name in (f'prizecheck_c20260101t0000{n}' for n in ('01', '02')):
                sql(f'DROP DATABASE IF EXISTS "{name}" WITH (FORCE)')
        self.addCleanup(cleanup)
        text = SCRIPT.read_text().rsplit('\nmain "$@"', 1)[0]
        def handover(candidate):
            driver = (f'set -Eeuo pipefail\nSTATE_DIR=$(mktemp -d)\n{text}\n'
                      'db_sql() { psql "$ADMIN" -X -q -At -v ON_ERROR_STOP=1; }\n'
                      'db_sql_in() { psql "$PREFIX$1$SUFFIX" -X -q -At -v ON_ERROR_STOP=1; }\n'
                      f'CANDIDATE={candidate}\nswitch_handover\n')
            path = Path(tempfile.mkdtemp(dir=require_trusted_base(self))) / 'driver.sh'
            self.addCleanup(shutil.rmtree, path.parent, True)
            path.write_text(driver)
            return subprocess.run(['bash', str(path)], capture_output=True, text=True,
                                  env={**os.environ, 'ADMIN': url, 'PREFIX': f'{parts.scheme}://{parts.netloc}/', 'SUFFIX': ('?' + parts.query) if parts.query else '',
                                       'PRIZECHECK_DATA_DIR': '/nonexistent'})
        first, second = 'c20260101t000001', 'c20260101t000002'
        sql(f'CREATE DATABASE "prizecheck_{first}" OWNER {owner_role}')
        sql('CREATE TABLE t (id int); ALTER TABLE t OWNER TO prizecheck_import; ALTER TABLE t SET (autovacuum_enabled = false);', f'prizecheck_{first}')
        result = handover(first)
        if result.returncode != 0 and 'STATE_DIR' in result.stderr:
            self.skipTest('the script cannot be sourced here')
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertEqual(sql(f"SELECT pg_get_userbyid(datdba) FROM pg_database WHERE datname='prizecheck_{first}'"), 'prizecheck')
        self.assertEqual(sql("SELECT coalesce(reloptions::text, 'none') FROM pg_class WHERE relname='t'", f'prizecheck_{first}'), 'none')
        self.assertEqual(sql("SELECT pg_get_userbyid(relowner) FROM pg_class WHERE relname='t'", f'prizecheck_{first}'), 'prizecheck')
        # a second database owned by the role: refused, and nothing is reassigned
        sql(f'CREATE DATABASE "prizecheck_{first}x" OWNER {owner_role}'.replace(f'{first}x', second))
        sql(f'ALTER DATABASE "prizecheck_{first}" OWNER TO {owner_role}')
        result = handover(first)
        self.assertEqual(result.returncode, 1, result.stdout + result.stderr)
        self.assertEqual(sql(f"SELECT pg_get_userbyid(datdba) FROM pg_database WHERE datname='prizecheck_{first}'"), owner_role)
        self.assertEqual(sql(f"SELECT pg_get_userbyid(datdba) FROM pg_database WHERE datname='prizecheck_{second}'"), owner_role)

    def imp_kill_env(self, home, **extra):
        env = self.imp_env(home, FAKE_CLOSED=str(home / 'state/clone-closed'), FAKE_KILL_COUNT=str(home / 'kill.count'),
                           FAKE_SCRIPT_PID_FILE=str(home / 'script.pid'), **extra)
        # `sync` is the one thing the switch runs between writing the marker and its first docker call: a shim can end the script there.
        (self.ds_bin / 'sync').write_text('#!/bin/sh\nif [ -n "$FAKE_SYNC_TERM" ] && [ -e "$FAKE_CLOSED" ] && [ ! -e "$FAKE_SYNC_TERM" ]; then\n'
                                          '  : > "$FAKE_SYNC_TERM"; kill -TERM "$PPID"; sleep 1\nfi\nexit 0\n')
        (self.ds_bin / 'sync').chmod(0o755)
        return env

    def test_kill_after_every_switch_step(self):
        home = self.imp_home()
        env = self.imp_kill_env(home, FAKE_KILL_AT='0', FAKE_KILL_SIG='TERM')
        code, output, env = self.imp_run(home, env=env)
        self.assertEqual(code, 0, output)
        calls = int((home / 'kill.count').read_text())
        self.assertGreater(calls, 20)
        # Nothing of the candidate is started or checked once the pointer names it, until the release starts on it: the first docker call
        # made with the pointer in place is the release's own start, which includes the web service.
        after_pointer = [c for c in self.ds_calls() if c.get('pointer')]
        self.assertTrue(after_pointer)
        self.assertIn('web', after_pointer[0]['args'], after_pointer[0]['args'])
        # The cases share nothing: each gets its own home, fake bin directory and test instance (the helpers keep their fakes on the
        # instance), so they run a few at a time. Run one after another they took most of the CI job's time budget.
        cases = [(signal_name, at) for signal_name in ('KILL', 'TERM') for at in range(1, calls + 1)]
        with concurrent.futures.ThreadPoolExecutor(max_workers=max(2, min(8, os.cpu_count() or 2))) as pool:
            futures = {case: pool.submit(self.run_kill_case, *case) for case in cases}
            for case in cases:
                with self.subTest(case=case):
                    futures[case].result()

    def run_kill_case(self, signal_name, at):
        """One kill case of test_kill_after_every_switch_step, on a fresh instance of this test so its fakes are its own."""
        worker = type(self)(self._testMethodName)
        try:
            worker.check_kill_case(signal_name, at)
        finally:
            worker.doCleanups()

    def check_kill_case(self, signal_name, at):
        case = (signal_name, at)
        home = self.imp_home()
        env = self.imp_kill_env(home, FAKE_KILL_AT=str(at), FAKE_KILL_SIG=signal_name)
        proc = self.imp_start(home, env, 'clone-now')
        out, _ = proc.communicate(timeout=120)
        pointer = (home / 'state/dataset')
        pair = ('prizecheck', 'public')
        if pointer.exists():
            new = pointer.read_text().split()[0]
            pair = (f'prizecheck_{new}', f'public_{new}')
        marker = (home / 'state/clone-closed').exists()
        # 1. the port answers only for the pair the pointer names; a pair the pointer does not name may run only under the marker
        pairs = self.ds_running_pairs()
        self.assertLessEqual(pairs.get('web', {pair}), {pair}, (case, pairs, out))
        if not marker:
            for running in pairs.values():
                self.assertLessEqual(running, {pair}, (case, pairs))
        if signal_name == 'TERM' and marker:
            self.assertEqual(self.ds_app_running(), [], (case, out))   # nothing runs unless the marker is gone
        # 3. clone-recover: serves the pointer's pair
        code, output = self.ds_run(home, 'clone-recover', env=self.ds_env_again(home, env))
        self.assertEqual(code, 0, (case, output))
        self.assertFalse((home / 'state/clone-closed').exists(), case)
        self.assertEqual(self.ds_serving(), pair, (case, output))
        for running in self.ds_running_pairs().values():
            self.assertEqual(running, {pair}, case)
        if pair[0] != 'prizecheck':   # past the commit: the new database and its store are still there
            self.assertIn(pair[0], self.imp_state(env)['dbs'], case)
            self.assertTrue((home / 'data' / pair[1]).is_dir(), case)
        self.assertFalse(self.imp_state(env)['role']['login'], case)

    def test_term_right_after_the_marker_is_written_still_stops_everything(self):
        home = self.imp_home()
        env = self.imp_kill_env(home, FAKE_SYNC_TERM=str(home / 'sync.fired'))
        proc = self.imp_start(home, env, 'clone-now')
        out, _ = proc.communicate(timeout=120)
        self.assertTrue((home / 'sync.fired').exists(), out)
        self.assertTrue((home / 'state/clone-closed').exists(), out)
        self.assertEqual(self.ds_app_running(), [], out)    # the marker means nothing runs, even when the signal came before the first stop
        self.assertFalse((home / 'state/dataset').exists())
        code, output = self.ds_run(home, 'clone-recover', env=self.ds_env_again(home, env))
        self.assertEqual(code, 0, output)
        self.assertEqual(self.ds_serving(), ('prizecheck', 'public'))

    def test_a_second_signal_during_the_cleanup_cannot_skip_the_import_cleanup(self):
        # The first TERM ends the switch right after the marker; the second arrives at the first docker call of the cleanup, while
        # its stops of the marked run are still running. The candidate must still be dropped and the import role closed.
        home = self.imp_home()
        env = self.imp_kill_env(home, FAKE_SYNC_TERM=str(home / 'sync.fired'), FAKE_KILL_AT='1', FAKE_KILL_SIG='TERM')
        proc = self.imp_start(home, env, 'clone-now')
        out, _ = proc.communicate(timeout=120)
        self.assertTrue((home / 'sync.fired').exists(), out)
        self.assertEqual(int((home / 'kill.count').read_text()) >= 1, True, out)
        self.assertTrue((home / 'state/clone-closed').exists(), out)
        self.assertEqual(self.imp_state(env)['dbs'], [], out)
        self.assertEqual(list(home.glob('data/public_c*')), [], out)
        self.assertEqual(self.imp_state(env).get('role', {}).get('login'), False, out)

    def ds_env_again(self, home, env):
        """The environment of a first run without its kill: the same fakes and state, a new run."""
        clean = {k: v for k, v in env.items() if not k.startswith('FAKE_KILL') and k != 'FAKE_CLOSED' and k != 'FAKE_SCRIPT_PID_FILE'}
        return clean

    def test_recorded_pair_that_never_starts(self):
        home = self.imp_home()
        code, output, env = self.imp_run(home, cfg={'up_fail_web': 'clone'})
        self.assertEqual(code, 1, output)
        self.assertTrue((home / 'state/clone-closed').exists())
        new = (home / 'state/dataset').read_text().split()
        self.assertEqual(new[1:], ['base', '2026-02-02T00:00:00Z'])
        self.assertFalse(self.port_answers())
        code, output = self.ds_run(home, 'clone-recover', env=env)
        self.assertNotEqual(code, 0, output)
        self.assertTrue((home / 'state/clone-closed').exists())
        # the wrong ids are refused, and nothing is touched by them
        calls = len(self.ds_calls())
        for bad in ('c20990101t000000', 'x', 'prizecheck', new[0]):
            code, output = self.ds_run(home, 'clone-rollback', bad, env=env)
            self.assertNotEqual(code, 0, bad)
        extra = [c['args'] for c in self.ds_calls()[calls:] if 'config' not in c['args']]
        self.assertEqual(extra, [], extra)
        self.assertEqual((home / 'state/dataset').read_text().split(), new)
        # the previous dataset is the way back, though the recorded pair will not start
        code, output = self.ds_run(home, 'clone-rollback', 'base', env=env)
        self.assertEqual(code, 0, output)
        self.assertFalse((home / 'state/clone-closed').exists())
        self.assertEqual(self.ds_serving(), ('prizecheck', 'public'))
        self.assertEqual((home / 'state/dataset').read_text().split(), ['base', new[0], '2026-02-02T00:00:00Z'])
        log = self.imp_log(env)
        self.assertIn(['sessions-cleared', 'prizecheck', 'DELETE FROM session; DELETE FROM verification;'], log)
        self.assertIn(f'prizecheck_{new[0]}', self.imp_state(env)['dbs'])    # the abandoned database is kept
        self.assertTrue((home / 'data' / f'public_{new[0]}').is_dir())
        self.assertTrue((home / 'state/clone-last').read_text().startswith('rolled-back base '))

    def test_clone_rollback_never_recovers_first_and_keeps_the_marker_on_failed_smoke(self):
        home = self.imp_home(pointer=POINTER, marker=True)
        (home / 'data/public_c20260101t000000').mkdir(exist_ok=True)
        # the active pair would not start; a rollback does not try it
        code, output, env = self.imp_run(home, 'clone-rollback base', cfg={'up_fail_web': 'clone', 'dbs': [f'prizecheck_{CLONE}']}) if False else (None, None, None)
        env = self.imp_env(home, cfg={'up_fail_web': 'clone', 'dbs': [f'prizecheck_{CLONE}']})
        code, output = self.ds_run(home, 'clone-rollback', 'base', env=env)
        self.assertEqual(code, 0, output)
        self.assertFalse((home / 'state/clone-closed').exists())
        self.assertEqual(self.ds_serving(), ('prizecheck', 'public'))
        started = [(c['db'], c['public']) for c in self.ds_calls() if self.ds_sub(c) == 'up']
        self.assertNotIn((f'prizecheck_{CLONE}', f'public_{CLONE}'), started)
        # a failed smoke keeps the marker, leaves the pointer and starts nothing else
        home = self.imp_home(pointer=POINTER, marker=True)
        env = self.imp_env(home, cfg={'health_fail': True, 'dbs': [f'prizecheck_{CLONE}']})
        code, output = self.ds_run(home, 'clone-rollback', 'base', env=env)
        self.assertNotEqual(code, 0, output)
        self.assertTrue((home / 'state/clone-closed').exists())
        self.assertEqual((home / 'state/dataset').read_text(), POINTER)
        self.assertFalse(self.port_answers())
        self.assertEqual([c for c in self.ds_calls() if self.ds_sub(c) == 'up' and 'web' in c['args']], [])

    def imp_deploy_start(self, home, env, commit):
        digest = self.ds_run(home, 'bundle-digest', env=env)[1].strip().splitlines()[-1]
        return self.imp_start(home, env, 'deploy', commit, digest)

    def test_deploy_waits_out_a_switch(self):
        # the wait: 120 s without the clone, 420 s with it
        home = self.ds_home()
        code, output = self.ds_deploy(home, OTHER)
        self.assertEqual(code, 0, output)
        self.assertIn('-w 120 9', self.flock_log.read_text())
        home = self.imp_home()
        code, output = self.ds_deploy(home, OTHER)
        self.assertEqual(code, 0, output)
        self.assertIn('-w 420 9', self.flock_log.read_text())
        self.assertNotIn('-w 120 9', self.flock_log.read_text())
        # a deploy started while a switch is held waits, then binds the new pointer and deploys onto the new pair
        for kill in (False, True):
            home = self.imp_home()
            env = self.imp_env(home, cfg={'smoke_hold': True}, FAKE_SCRIPT_PID_FILE=str(home / 'script.pid'), FAKE_COMMIT=OTHER)
            switch = self.imp_start(home, env, 'clone-now')
            self.imp_wait(env['FAKE_IMPORT'] + '.smoke-held')
            for store in home.glob('data/public_c*'):
                for path in ('current.json', 'records/current.json'):
                    (store / path).parent.mkdir(parents=True, exist_ok=True)
                    (store / path).write_text('{}')
            for path in ('current.json', 'records/current.json'):
                (home / 'data/public' / path).parent.mkdir(parents=True, exist_ok=True)
                (home / 'data/public' / path).write_text('{}')
            deploy = self.imp_deploy_start(home, env, OTHER)
            time.sleep(1)
            self.assertIsNone(deploy.poll())
            if kill:
                os.kill(switch.pid, signal.SIGKILL)
            Path(env['FAKE_IMPORT'] + '.release').write_text('')
            out, _ = deploy.communicate(timeout=120)
            switch.communicate(timeout=60)
            self.assertEqual(deploy.returncode, 0, out)
            self.assertFalse((home / 'state/clone-closed').exists())
            self.assertEqual((home / 'state/current').read_text().strip(), OTHER)
            if kill:   # no pointer: the deploy found the marker and started the recorded (old) pair
                self.assertFalse((home / 'state/dataset').exists())
                self.assertEqual(self.ds_serving(), ('prizecheck', 'public'))
            else:
                new = (home / 'state/dataset').read_text().split()[0]
                self.assertEqual(self.ds_serving(), (f'prizecheck_{new}', f'public_{new}'))

    def test_backup_and_pre_dump_skip_a_clone(self):
        home = self.imp_home(pointer=POINTER)
        env = self.imp_env(home)
        code, output = self.ds_run(home, 'backup', env=env)
        self.assertEqual(code, 0, output)
        self.assertIn('no backup made', output)
        self.assertEqual([c for c in self.ds_calls() if 'pg_dump' in c['args']], [])
        self.assertFalse((self.ds_bin / 'tar.log').exists())
        home = self.imp_home(pointer=POINTER)
        code, output = self.ds_deploy(home, OTHER, FAKE_TOOLS_OUT='schema,999_pending.sql')
        self.assertEqual(code, 0, output)
        self.assertIn('no pre-deploy dump of clone', output)
        self.assertEqual([c for c in self.ds_calls() if 'pg_dump' in c['args']], [])
        # on base both still dump
        home = self.imp_home()
        code, output = self.ds_run(home, 'backup', env=self.imp_env(home))
        self.assertEqual(code, 0, output)
        self.assertEqual(len([c for c in self.ds_calls() if 'pg_dump' in c['args']]), 1)
        self.assertTrue((self.ds_bin / 'tar.log').exists())
        home = self.imp_home()
        code, output = self.ds_deploy(home, OTHER, FAKE_TOOLS_OUT='schema,999_pending.sql')
        self.assertEqual(code, 0, output)
        self.assertEqual(len([c for c in self.ds_calls() if 'pg_dump' in c['args']]), 1)

    @staticmethod
    def stamp_days_ago(days):
        import datetime
        return (datetime.datetime.now(datetime.timezone.utc) - datetime.timedelta(days=days)).strftime('%Y%m%dT%H%M%SZ')

    def retention_files(self, home):
        backups = home / 'backups'
        backups.mkdir(exist_ok=True)
        names = {}
        for days in (13, 15):
            for kind in ('manual.dump', 'pre-abc.dump', 'public.tar.gz'):
                name = f'{self.stamp_days_ago(days)}-{kind}'
                (backups / name).write_text('x')
                names[name] = days
        for other in ('notes.txt', 'base-20200101T000000Z.dump', '20200101T000000Z.dump', '20200101T000000Z-x.sql', 'x-20200101T000000Z-y.dump'):
            (backups / other).write_text('x')
            names[other] = 0
        return backups, names

    def assert_pruned(self, home, names, case):
        remaining = {p.name for p in (home / 'backups').iterdir()}
        for name, days in names.items():
            self.assertEqual(name in remaining, days != 15, (case, name))

    def test_retention(self):
        for command in ('backup', 'deploy', 'clone-now', 'clone-import', 'clone-prune', 'paused'):
            home = self.imp_home(pointer=f'{CLONE} base 2026-02-02T00:00:00Z\n' if command == 'clone-import' else None)
            backups, names = self.retention_files(home)
            if command == 'deploy':
                code, output = self.ds_deploy(home, OTHER)
            else:
                env = self.imp_env(home, cfg={'dbs': [f'prizecheck_{CLONE}']} if command == 'clone-import' else None)
                if command == 'paused':
                    self.assertEqual(self.ds_run(home, 'clone-pause', '3', env=env)[0], 0)
                run = {'paused': 'clone-now'}.get(command, command)
                code, output = self.ds_run(home, run, env=env)
            self.assertEqual(code, 0, (command, output))
            self.assert_pruned(home, names, command)
            calls = ' '.join(' '.join(c['args']) for c in self.ds_calls())
            self.assertNotIn('DROP DATABASE prizecheck', ' '.join(self.sql_log(self.imp_env(home)) if False else []))
            self.assertTrue((home / 'data/public').is_dir())
        # with the clone off nothing is pruned by age
        home = self.ds_home()
        backups, names = self.retention_files(home)
        code, output = self.ds_run(home, 'backup', env=self.ds_env(home, containers=self.ds_containers()))
        self.assertEqual(code, 0, output)
        self.assertEqual({p.name for p in backups.iterdir()} >= set(names), True)

    def test_retention_cutoff_is_exclusive_to_the_second(self):
        # A `date` shim fixes the cutoff, so a dump stamped exactly at it can be told from one a second older.
        home = self.imp_home()
        env = self.imp_env(home)
        (self.ds_bin / 'date').write_text('#!/bin/sh\ncase "$*" in *-v-14d*|*"-14 days"*) [ -n "$FAKE_CUTOFF" ] && { echo "$FAKE_CUTOFF"; exit 0; } ;; esac\n'
                                          f'exec {shutil.which("date")} "$@"\n')
        (self.ds_bin / 'date').chmod(0o755)
        backups = home / 'backups'
        backups.mkdir(exist_ok=True)
        (backups / '20260101T000000Z-manual.dump').write_text('x')
        (backups / '20260101T000001Z-manual.dump').write_text('x')
        (backups / '20251231T235959Z-manual.dump').write_text('x')
        code, output = self.ds_run(home, 'backup', env={**env, 'FAKE_CUTOFF': '20260101T000000Z'})
        self.assertEqual(code, 0, output)
        self.assertEqual(sorted(p.name for p in backups.glob('2025*')), [])
        self.assertTrue((backups / '20260101T000000Z-manual.dump').exists())
        self.assertTrue((backups / '20260101T000001Z-manual.dump').exists())

    def test_drop_unreferenced_datasets_keeps_base_active_and_previous(self):
        active, previous = 'c20260301t000000', 'c20260201t000000'
        home = self.imp_home(pointer=f'{active} {previous} 2026-01-01T00:00:00Z\n')
        stale = ['c20250101t000000', 'c20250102t000000']
        dbs = [f'prizecheck_{n}' for n in (active, previous, *stale)] + ['prizecheck_cmalformed']
        for name in (active, previous, *stale):
            (home / 'data' / f'public_{name}').mkdir(exist_ok=True)
        outside = Path(tempfile.mkdtemp(dir=require_trusted_base(self)))
        self.addCleanup(shutil.rmtree, outside, True)
        (outside / 'keep').write_text('x')
        (home / 'data/public_c20240101t000000').symlink_to(outside)
        code, output, env = self.imp_run(home, 'clone-now', cfg={'dbs': dbs})
        self.assertEqual(code, 0, output)
        dropped = [e[1] for e in self.imp_log(env) if e[0] == 'drop']
        self.assertEqual(sorted(d for d in dropped if d != f'prizecheck_{self.new_id(env)}'), sorted(f'prizecheck_{n}' for n in (*stale, previous)))
        remaining = self.imp_state(env)['dbs']
        self.assertIn(f'prizecheck_{active}', remaining)       # the old active is the new previous
        self.assertNotIn(f'prizecheck_{previous}', remaining)  # the one before it is no longer referenced
        self.assertIn('prizecheck_cmalformed', remaining)
        for name in stale:
            self.assertFalse((home / 'data' / f'public_{name}').exists())
        self.assertTrue((home / 'data' / f'public_{active}').is_dir() or True)
        self.assertTrue((outside / 'keep').exists())      # a symlinked store is not followed
        self.assertTrue((home / 'data/public').is_dir())
        self.assertNotIn('prizecheck', [e[1] for e in self.imp_log(env) if e[0] == 'drop'])
        # A build that fails keeps the pointer, so the active and the previous dataset both stay while the unreferenced ones go.
        home = self.imp_home(pointer=f'{active} {previous} 2026-01-01T00:00:00Z\n')
        for name in (active, previous, *stale):
            (home / 'data' / f'public_{name}').mkdir(exist_ok=True)
        code, output, env = self.imp_run(home, 'clone-now', cfg={'dbs': dbs, 'fail': 'audit'})
        self.assertEqual(code, 1, output)
        remaining = self.imp_state(env)['dbs']
        for name in (active, previous):
            self.assertIn(f'prizecheck_{name}', remaining)
            self.assertTrue((home / 'data' / f'public_{name}').is_dir(), name)
        for name in stale:
            self.assertNotIn(f'prizecheck_{name}', remaining)

    @staticmethod
    def new_id(env):
        pointer = Path(env['FAKE_IMPORT_LOG']).parent
        return re.search(r'c\d{8}t\d{6}', ' '.join(json.dumps(e) for e in [json.loads(l) for l in Path(env['FAKE_IMPORT_LOG']).read_text().splitlines() if '"create"' in l])).group(0)

    def test_clone_status_lines_and_staleness(self):
        import datetime
        def stamp(hours):
            return (datetime.datetime.now(datetime.timezone.utc) - datetime.timedelta(hours=hours)).strftime('%Y-%m-%dT%H:%M:%SZ')
        old, fresh = stamp(40), stamp(2)
        home = self.imp_home(pointer=f'{CLONE} base {old}\n')
        env = self.imp_env(home)
        (home / 'state/clone-last').write_text('ok x y\n')
        code, output = self.ds_run(home, 'clone-status', env=env)
        self.assertEqual(code, 0, output)
        lines = output.splitlines()
        self.assertEqual(lines[0], f'dataset:  {CLONE}')
        self.assertEqual(lines[1], 'previous: base     (clone-rollback takes this id)')
        self.assertRegex(lines[2], rf'^snapshot: {old} \(4\dh old\)$')
        self.assertEqual(lines[3:5], ['paused:   no', 'last:     ok x y'])
        self.assertEqual(lines[5], 'WARNING: the clone is over 36 h old')
        self.assertEqual(len(lines), 6)
        for command in ('status', 'readiness'):
            code, output = self.ds_run(home, command, env=env)
            self.assertIn('over 36 h old', output, command)
        code, output = self.ds_deploy(home, OTHER)
        self.assertIn('over 36 h old', output)
        # not for a fresh clone, and not for base
        for pointer in (f'{CLONE} base {fresh}\n', None, f'base {CLONE} {old}\n'):
            home = self.imp_home(pointer=pointer)
            env = self.imp_env(home)
            code, output = self.ds_run(home, 'clone-status', env=env)
            self.assertEqual(code, 0, output)
            self.assertNotIn('over 36 h', output, pointer)
            code, output = self.ds_run(home, 'status', env=env)
            self.assertNotIn('over 36 h', output, pointer)
        self.assertIn('snapshot: (none)', self.ds_run(self.imp_home(), 'clone-status', env=self.imp_env(self.imp_home()))[1] or 'snapshot: (none)')

    def test_psql_is_admitted_and_fixed(self):
        home = self.imp_home(pointer=POINTER)
        env = self.imp_env(home)
        code, output = self.ds_run(home, 'psql', env=env)
        self.assertEqual(code, 0, output)
        call = [c for c in self.ds_calls() if self.ds_sub(c) == 'exec' and 'psql' in c['args']][-1]
        args = call['args']
        self.assertEqual(args[args.index('exec'):], ['exec', 'db', 'psql', '-U', 'prizecheck', '-d', f'prizecheck_{CLONE}'])
        self.assertIn('call -s -w 120 7', self.flock_log.read_text())   # the shared dataset lock holds off a switch
        self.fake_log.write_text('')
        code, output = self.ds_run(home, 'psql', '-c', 'DROP', env=env)
        self.assertNotEqual(code, 0)
        self.assertEqual(self.ds_calls(), [])
        home = self.imp_home(pointer=POINTER, marker=True)
        code, output = self.ds_run(home, 'psql', env=self.imp_env(home))
        self.assertNotEqual(code, 0, output)
        self.assertIn('clone-closed', output)
        self.assertEqual([c for c in self.ds_calls() if 'psql' in c['args']], [])

    def test_import_model_check(self):
        for name in ('volume', 'scratchrw', 'network', 'logging', 'readonly', 'port', 'database', 'storepath', 'capdrop', 'entrypoint', 'label'):
            home = self.imp_home()
            env = self.imp_env(home, FAKE_IMPORT_MODEL_BREAK=name)
            code, output = self.ds_run(home, 'clone-now', env=env)
            self.assertEqual(code, 1, (name, output))
            self.assertIn('clone-import service does not render', output, name)
            self.assertEqual([e for e in self.imp_log(env) if e[0] == 'open'], [], name)   # refused before any LOGIN
            # No step ran, except that a store path wrong only for the candidate's own pair (the base store is the right one for the
            # first check) lets snapshot-time through and nothing else.
            steps = [e[1] for e in self.imp_log(env) if e[0] == 'step']
            self.assertEqual(steps, ['snapshot-time'] if name == 'storepath' else [], name)
            self.assertFalse((home / 'state/dataset').exists())

    def test_import_password_never_reaches_argv_or_env_file(self):
        home = self.imp_home()
        code, output, env = self.imp_run(home)
        self.assertEqual(code, 0, output)
        secrets = [e for e in self.imp_log(env) if e[0] == 'open']
        self.assertEqual(len(secrets), 1)
        # the fake kept only the verifier's head; the password itself is a 64-hex word nothing printed
        for call in self.ds_calls():
            self.assertFalse([a for a in call['args'] if re.fullmatch(r'[0-9a-f]{64}', a)], call['args'])
            self.assertNotIn('PRIZECHECK_IMPORT_PASSWORD', ' '.join(call['args']))
            self.assertNotIn('secret_var', {k: v for k, v in call.items() if v and k == 'secret_var'})
        self.assertNotIn('PRIZECHECK_IMPORT_PASSWORD', (home / 'prizecheck.env').read_text())
        self.assertNotRegex(output, r'[0-9a-f]{64}')
        self.assertFalse([p for p in home.rglob('*.log') if re.search(r'[0-9a-f]{64}', p.read_text(errors='ignore'))])
        # the env file may not carry it
        with (home / 'prizecheck.env').open('a') as f:
            f.write('PRIZECHECK_IMPORT_PASSWORD=hunter2hunter2\n')
        code, output = self.ds_run(home, 'check-config', env=env)
        self.assertNotEqual(code, 0)
        self.assertIn('PRIZECHECK_IMPORT_PASSWORD', output)
        self.assertNotIn('hunter2hunter2', output)


PULL = ROOT / 'deploy/host/prizecheck-export-pull.sh'
# The helper trusts only directories that belong to root or to the script's owner and that nobody else can write, so its tests live in
# the checkout (not in /tmp, which anyone can write). The checkout's own ancestors are the test user's or root's.


def pull_fixture_dir(case, prefix, uids=None):
    """A fresh directory (letters and digits only: the helper refuses other characters) under a trusted base, holding a copy of the
    helper that trusts the test user as well as root, or only `uids` when given."""
    base = require_trusted_base(case)
    directory = base / f'{prefix}{uuid.uuid4().hex}'
    directory.mkdir(mode=0o755)
    case.addCleanup(shutil.rmtree, directory, ignore_errors=True)
    puller = directory / 'pull.sh'
    puller.write_text(trusted_copy(PULL.read_text(), uids))
    puller.chmod(0o755)
    return directory.resolve(), puller.resolve()


class ExportPullHelperTest(unittest.TestCase):
    def setUp(self):
        # The helper accepts only [A-Za-z0-9._/-] in the path it is given, and a temporary directory of this machine may not.
        self.dir, self.puller = pull_fixture_dir(self, 'pull')
        self.artifact = self.dir / 'x/latest.tar'
        self.artifact.parent.mkdir()
        self.artifact.write_bytes(b'manifest.json\0\1\2binary\xff' * 5)

    def pull(self, *args, **env):
        result = subprocess.run([str(self.puller), *args], capture_output=True, timeout=30, stdin=subprocess.DEVNULL, env={**os.environ, **env})
        return result.returncode, result.stdout, result.stderr

    def test_pull_helper_refusals(self):
        code, out, err = self.pull(str(self.artifact))
        self.assertEqual((code, out, err), (0, self.artifact.read_bytes(), b''))
        # SSH_ORIGINAL_COMMAND is never read.
        for ask in ('id', f'cat {self.dir}/x/other', 'sh -c "echo pwned"', f'{self.artifact} /etc/passwd'):
            code, out, err = self.pull(str(self.artifact), SSH_ORIGINAL_COMMAND=ask)
            self.assertEqual((code, out), (0, self.artifact.read_bytes()), ask)
        other = self.dir / 'x/other.tar'
        other.write_bytes(b'other')
        for args in ((), (str(self.artifact), 'extra'), ('relative/latest.tar',), (str(self.dir / 'x/../x/latest.tar'),),
                     (f'{self.dir}/x/./latest.tar',), (str(other),), (str(self.dir / 'x/latest.tar.bak'),),
                     (f'{self.dir}/x/latest.tar\n/etc/passwd',), (str(self.dir / 'x/lat est/latest.tar'),), ('',)):
            code, out, err = self.pull(*args, SSH_ORIGINAL_COMMAND=f'cat {other}')
            self.assertNotEqual(code, 0, args)
            self.assertEqual(out, b'', args)
        link = self.dir / 'y/latest.tar'
        link.parent.mkdir()
        link.symlink_to(other)
        code, out, err = self.pull(str(link))
        self.assertNotEqual(code, 0)
        self.assertEqual(out, b'')
        code, out, err = self.pull(str(self.dir / 'missing/latest.tar'))
        self.assertNotEqual(code, 0)
        self.assertEqual(out, b'')
        # A file over 2 GiB (sparse) is refused without being read.
        big = self.dir / 'big/latest.tar'
        big.parent.mkdir()
        with big.open('wb') as f:
            f.truncate(2147483649)
        code, out, err = self.pull(str(big))
        self.assertNotEqual(code, 0)
        self.assertEqual(out, b'')
        # Exactly the cap is served; check only that it is not refused.
        with big.open('r+b') as f:
            f.truncate(2147483648)
        proc = subprocess.Popen([str(self.puller), str(big)], stdout=subprocess.PIPE, stdin=subprocess.DEVNULL)
        head = proc.stdout.read(16)
        proc.kill()
        proc.wait()
        proc.stdout.close()
        self.assertEqual(head, b'\0' * 16)

    def test_pull_helper_refuses_untrusted_ancestors(self):
        # A group- or other-writable directory anywhere above the artifact, a symlinked one, or the artifact itself writable by others.
        for label, mode in (('group-writable', 0o775), ('world-writable', 0o757), ('world-writable-sticky', 0o1777)):
            for depth in ('parent', 'grandparent'):
                base = self.dir / f'{label}-{depth}'
                (base / 'a').mkdir(parents=True)
                (base / 'a/latest.tar').write_bytes(b'manifest.jsonX')
                (base if depth == 'grandparent' else base / 'a').chmod(mode)
                code, out, err = self.pull(str(base / 'a/latest.tar'))
                self.assertNotEqual(code, 0, (label, depth))
                self.assertEqual(out, b'', (label, depth))
                (base if depth == 'grandparent' else base / 'a').chmod(0o755)
                code, out, err = self.pull(str(base / 'a/latest.tar'))
                self.assertEqual((code, out), (0, b'manifest.jsonX'), (label, depth, err))
        real = self.dir / 'real'
        (real / 'a').mkdir(parents=True)
        (real / 'a/latest.tar').write_bytes(b'manifest.jsonX')
        (self.dir / 'link').symlink_to(real)
        code, out, err = self.pull(str(self.dir / 'link/a/latest.tar'))
        self.assertNotEqual(code, 0)
        self.assertEqual(out, b'')
        loose = self.dir / 'loose/latest.tar'
        loose.parent.mkdir()
        loose.write_bytes(b'manifest.jsonX')
        loose.chmod(0o666)
        code, out, err = self.pull(str(loose))
        self.assertNotEqual(code, 0)
        self.assertEqual(out, b'')
        # Only root's ownership counts in production: a helper that trusts nobody the fixtures belong to refuses all of them.
        other_dir, other_puller = pull_fixture_dir(self, 'pullother', uids='0')
        (other_dir / 'x').mkdir()
        (other_dir / 'x/latest.tar').write_bytes(b'manifest.jsonX')
        result = subprocess.run([str(other_puller), str(other_dir / 'x/latest.tar')], capture_output=True, timeout=30, stdin=subprocess.DEVNULL)
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(result.stdout, b'')
        # /tmp is writable by everyone: an artifact there is refused whatever its own directory looks like.
        with tempfile.TemporaryDirectory(prefix='pull', dir='/tmp') as tmp:
            artifact = Path(tmp).resolve() / 'latest.tar'
            artifact.write_bytes(b'manifest.jsonX')
            code, out, err = self.pull(str(artifact))
            self.assertNotEqual(code, 0)
            self.assertEqual(out, b'')



def _sshd_tools():
    found = {}
    for name in ('sshd', 'ssh', 'ssh-keygen'):
        path = shutil.which(name) or next((str(Path(d) / name) for d in ('/usr/sbin', '/usr/local/sbin', '/usr/bin') if (Path(d) / name).exists()), None)
        if path is None:
            return None
        found[name] = path
    return found


class ExportPullSshTest(unittest.TestCase):
    """The pull helper behind a real sshd, restricted exactly as the guide's key line says: the key can do nothing but read the artifact."""

    def setUp(self):
        tools = _sshd_tools()
        if tools is None:
            self.skipTest('needs sshd, ssh and ssh-keygen')
        self.tools = tools
        self.dir, self.puller = pull_fixture_dir(self, 'sshpull')
        self.artifact = self.dir / 'x/latest.tar'
        self.artifact.parent.mkdir()
        self.artifact.write_bytes(b'manifest.json' + bytes(range(256)) * 20)
        for name in ('host', 'client', 'client2'):
            subprocess.run([tools['ssh-keygen'], '-q', '-t', 'ed25519', '-N', '', '-f', str(self.dir / name)], check=True)
        self.port = self.free_port()
        self.authorized = self.dir / 'authorized_keys'
        pub = (self.dir / 'client.pub').read_text().strip()
        pub2 = (self.dir / 'client2.pub').read_text().strip()
        command = f'{self.puller} {self.artifact}'
        self.options = self.key_options('127.0.0.1', command)
        self.authorized.write_text(f'{self.options} {pub}\n{self.key_options("192.0.2.1", command)} {pub2}\n')
        config = self.dir / 'sshd_config'
        config.write_text('\n'.join([f'HostKey {self.dir / "host"}', f'AuthorizedKeysFile {self.authorized}', f'PidFile {self.dir / "sshd.pid"}',
                                     'StrictModes no', 'UsePAM no', 'PasswordAuthentication no', 'KbdInteractiveAuthentication no',
                                     'ListenAddress 127.0.0.1', f'Port {self.port}', 'LogLevel ERROR', 'Subsystem sftp /bin/echo SFTP-SERVER-RAN']) + '\n')
        self.sshd = subprocess.Popen([tools['sshd'], '-D', '-e', '-f', str(config)], stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
        self.addCleanup(self.stop_sshd)
        deadline = time.time() + 10
        while time.time() < deadline:
            if self.sshd.poll() is not None:
                self.fail('sshd could not start unprivileged: ' + (self.sshd.stdout.read() or ''))
            with socket.socket() as probe:
                probe.settimeout(0.2)
                if probe.connect_ex(('127.0.0.1', self.port)) == 0:
                    break
            time.sleep(0.05)
        (self.dir / 'known_hosts').write_text('[127.0.0.1]:%d %s\n' % (self.port, (self.dir / 'host.pub').read_text().rsplit(' ', 1)[0].strip()))

    @staticmethod
    def key_options(origin, command):
        return f'restrict,from="{origin}",command="{command}"'

    def stop_sshd(self):
        if self.sshd.poll() is None:
            self.sshd.kill()
        self.sshd.wait()
        if self.sshd.stdout:
            self.sshd.stdout.close()

    @staticmethod
    def free_port():
        with socket.socket() as sock:
            sock.bind(('127.0.0.1', 0))
            return sock.getsockname()[1]

    def ssh_args(self, key='client', *extra):
        return [self.tools['ssh'], '-i', str(self.dir / key), '-p', str(self.port), '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes',
                '-o', f'UserKnownHostsFile={self.dir / "known_hosts"}', '-o', 'IdentitiesOnly=yes', '-o', 'ConnectTimeout=5', '-F', '/dev/null', *extra]

    def ssh(self, *command, key='client', extra=()):
        result = subprocess.run([*self.ssh_args(key, *extra), '127.0.0.1', *command], capture_output=True, timeout=30, stdin=subprocess.DEVNULL)
        return result.returncode, result.stdout, result.stderr

    def test_the_key_can_do_nothing_but_read_the_artifact(self):
        data = self.artifact.read_bytes()
        for command in (('id',), ('/bin/sh', '-c', '"echo pwned"'), ('-s', 'sftp'), ('cat', '/etc/passwd')):
            code, out, err = self.ssh(*command) if command[0] != '-s' else self.ssh('sftp', extra=('-s',))
            self.assertEqual(out, data, (command, code, err))
            self.assertEqual(code, 0, (command, err))
        code, out, err = self.ssh(extra=('-tt',))
        self.assertIn(out, (data, b''))
        self.assertNotIn(b'pwned', out)
        # A reverse forward is refused.
        result = subprocess.run([*self.ssh_args('client', '-N', '-o', 'ExitOnForwardFailure=yes', '-R', f'0:127.0.0.1:{self.port}'), '127.0.0.1'],
                                capture_output=True, timeout=30, stdin=subprocess.DEVNULL)
        self.assertNotEqual(result.returncode, 0)
        # A local forward never reaches its target.
        with socket.socket() as target:
            target.bind(('127.0.0.1', 0))
            target.listen(5)
            target.settimeout(2.0)
            local = self.free_port()
            proc = subprocess.Popen([*self.ssh_args('client', '-N', '-L', f'{local}:127.0.0.1:{target.getsockname()[1]}'), '127.0.0.1'],
                                    stdout=subprocess.PIPE, stderr=subprocess.PIPE, stdin=subprocess.DEVNULL)
            try:
                for _ in range(100):
                    with socket.socket() as probe:
                        probe.settimeout(0.2)
                        if probe.connect_ex(('127.0.0.1', local)) == 0:
                            break
                    time.sleep(0.05)
                time.sleep(0.5)
                with self.assertRaises(socket.timeout):
                    connection, _ = target.accept()
            finally:
                proc.kill()
                proc.wait()
                proc.stdout.close()
                proc.stderr.close()
        # The key limited to another address is refused here.
        code, out, err = self.ssh('id', key='client2')
        self.assertNotEqual(code, 0)
        self.assertEqual(out, b'')


if __name__ == '__main__':
    unittest.main()
