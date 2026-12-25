"""Load-test the deployed images on an isolated local stack. See docs/operations/performance.md.

  up      build the images, start the stack, and seed a synthetic catalog and collectors
  run     drive active collectors with k6 and print latency, errors and CPU
  suite   the whole evaluation: rising numbers of collectors, each route's cost and the slowest queries
  routes  compare two commits route by route, for both games, on a stack of its own
  report  merge the files `routes` wrote on several machines into one table
  down    remove the stack and its volumes

It only ever talks to its own Compose project; there is no option to point it at another host.
"""
import argparse
import hashlib
import json
import os
import platform
import re
import subprocess
import sys
import tempfile
import threading
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'scripts/load'))
import route_report  # noqa: E402
from flows import FLOWS  # noqa: E402

# -p outranks COMPOSE_PROJECT_NAME, so `down -v` can only ever remove this project.
COMPOSE = ['docker', 'compose', '-p', 'prizecheck-load', '-f', str(ROOT / 'scripts/load/compose.yml')]
PSQL = [*COMPOSE, 'exec', '-T', 'db', 'psql', '-q', '-v', 'ON_ERROR_STOP=1', '-U', 'prizecheck', '-d', 'prizecheck']
SERVICES = ('db', 'api', 'auth', 'web')
SCRATCH = ROOT / '.scratch/load'
NGINX = SCRATCH / 'nginx.conf'
# `routes` compares two commits: side a is --base, side b is --head or the files here.
COMPARE = [*COMPOSE, '-f', str(ROOT / 'scripts/load/compose.routes.yml')]
# The app saves Format results in the database under a hash of the code that made them. Both sides share the database, so when this
# code differs each side replaces what the other saved, and would start every round without its own.
SAVED_BY = re.compile(r'api/app/games/pokemon/(formats|publications)/|(card_attributes|public_catalog)\.py$')
# The files that make or hash saved results. If one moves, SAVED_BY may no longer cover it.
HASHED = [f'api/app/games/pokemon/{name}.py' for name in (
    'formats/format_evaluator', 'formats/format_standing', 'formats/deck_format_checks', 'formats/published_format_checks',
    'publications/discovery', 'catalog/card_attributes', 'catalog/public_catalog')]
SIDES = {'a': ('api', 'riftbound-api', 'auth', 'web'), 'b': ('api-b', 'riftbound-api-b', 'auth-b', 'web-b')}


def sh(*args, **options):
    return subprocess.run(args, check=True, cwd=ROOT, **options)


def local_docker_only():
    host = subprocess.run(['docker', 'context', 'inspect', '--format', '{{.Endpoints.docker.Host}}'], capture_output=True, text=True, check=True).stdout.strip()
    host = os.environ.get('DOCKER_HOST') or host
    if not host.startswith('unix://'):
        sys.exit('The load test only runs on this computer, and Docker is pointed at another one.')


def write_nginx_conf(tree=ROOT, file=NGINX, compare=False):
    """The deployed nginx.conf with one addition: a line per card image saying whether nginx answered it itself."""
    deployed = (tree / 'deploy/docker/nginx.conf').read_text()
    if deployed.count('    access_log off;\n') != 1:
        sys.exit('deploy/docker/nginx.conf no longer has exactly one "access_log off;", which the load test replaces.')
    if compare:  # trust the driver's X-Real-IP, as production trusts its edge proxy's
        deployed, found = re.subn(r'set_real_ip_from [\d.]+;', 'set_real_ip_from 10.214.80.13;', deployed)
        if found != 1 or 'http://auth:3001' not in deployed:
            sys.exit('deploy/docker/nginx.conf no longer names one trusted proxy and http://auth:3001, which the comparison replaces.')
    if file != NGINX:
        deployed = deployed.replace('http://auth:3001', 'http://auth-b:3001')
    SCRATCH.mkdir(parents=True, exist_ok=True)
    file.write_text('map $uri $load_image { default 0; ~^/api/art/ 1; }\nlog_format load_image "$upstream_cache_status";\n'
                    + deployed.replace('    access_log off;\n', '    access_log /tmp/images.log load_image if=$load_image;\n'))


def commit(ref):
    here, local, remote = (subprocess.run(['git', 'rev-parse', '--verify', '--quiet', '--end-of-options', f'{name}^{{commit}}'], cwd=ROOT, capture_output=True, text=True).stdout.strip()
                           for name in (ref, f'refs/heads/{ref}', f'refs/remotes/origin/{ref}'))
    if local and remote and local != remote:
        sys.exit(f'Your {ref} is not the same commit as origin/{ref}. Name origin/{ref} or a commit.')
    return here or remote or sys.exit(f'No commit or branch is called {ref}.')


def build(tree, tag=''):
    for name in ('api', 'auth'):
        sh('docker', 'build', '-q', '-f', str(tree / f'deploy/docker/{name}.Dockerfile'), '-t', f'prizecheck-load-{name}{tag}', str(tree))


def build_sides(args):
    """Build both commits. Side b is the files here when no head is named."""
    commits = {'a': commit(args.base), 'b': commit(args.head) if args.head else commit('HEAD')}
    migrations, saves, notes = {}, {}, []
    with tempfile.TemporaryDirectory(dir=Path.home()) as folder:
        for side, file in (('a', NGINX), ('b', SCRATCH / 'nginx-b.conf')):
            tree = ROOT
            if side == 'a' or args.head:
                tree = Path(folder) / side
                tree.mkdir()
                archive = subprocess.Popen(['git', 'archive', commits[side]], cwd=ROOT, stdout=subprocess.PIPE)
                sh('tar', '-x', '-C', str(tree), stdin=archive.stdout)
            build(tree, f':{side}')
            write_nginx_conf(tree, file, compare=True)
            migrations[side] = {path.relative_to(tree): path.read_bytes() for path in (tree / 'migrations').rglob('*.sql')}
            code = {str(path.relative_to(tree)): path.read_bytes() for path in (tree / 'api/app').rglob('*') if path.is_file()}
            saves[side] = {name: text for name, text in code.items() if SAVED_BY.search(name) and '__pycache__' not in name}
            missing = [name for name in HASHED if name not in saves[side]]
            if missing:
                sys.exit(f"Commit {commits[side][:8]} has no {', '.join(missing)}. Correct HASHED and SAVED_BY.")
    differ = sorted(str(path) for path in {*migrations['a'], *migrations['b']} if migrations['a'].get(path) != migrations['b'].get(path))
    if differ:
        notes.append(f"The commits have different migrations ({', '.join(differ)}). Both sides use a database migrated by B, so A runs on a schema it was not written for.")
    if not args.head and subprocess.run(['git', 'status', '--porcelain'], cwd=ROOT, capture_output=True, text=True, check=True).stdout:
        notes.append('B has changes that are not in its commit.')
    warm = saves['a'] != saves['b']
    if warm:
        notes.append('The commits differ in code whose results are saved in the database, so each side played every flow once, unmeasured, before each round.')
    print('\n'.join(notes))
    (SCRATCH / 'sides.json').write_text(json.dumps({'commit': commits, 'notes': notes, 'warm': warm}))


def up(args):
    compose, api = (COMPARE, 'api-b') if args.base else (COMPOSE, 'api')  # the head's own migrations
    if args.base:
        build_sides(args)
    elif not args.no_build:
        build(ROOT)
    down(args)
    if not args.base:
        write_nginx_conf()
    sh(*compose, 'up', '-d', '--wait', 'db')
    tools = [*compose, 'run', '--rm', '-T', '--no-deps', '--user', '0']
    sh(*tools, api, 'python', '/app/scripts/migrate.py', stdout=subprocess.DEVNULL)
    sh(*PSQL, '-1', input=(ROOT / 'scripts/load/catalog.sql').read_bytes(), stdout=subprocess.DEVNULL)
    art = b'RIFF' + b'\0' * 4 + b'WEBPVP8 ' + b'\7' * (16384 - 16)
    sh(*tools, api, 'sh', '-c', 'mkdir -p /var/lib/prizecheck/art/load && cat > /var/lib/prizecheck/art/load/card && '
       'chown -R 10001:10001 /var/lib/prizecheck', input=art)
    sh(*compose, 'run', '--rm', '-T', '--no-deps', api, 'python', '/app/scripts/init_public_projection.py', stdout=subprocess.DEVNULL)
    sh(*PSQL, '-v', f'art_sha={hashlib.sha256(art).hexdigest()}', input=(ROOT / 'scripts/load/seed.sql').read_bytes(), stdout=subprocess.DEVNULL)
    if args.base:
        sh(*PSQL, input=(ROOT / 'scripts/load/routes.sql').read_bytes(), stdout=subprocess.DEVNULL)
    sh(*compose, 'run', '--rm', '-T', '--no-deps', api, 'python', '/app/scripts/format_standing_job.py', stdout=subprocess.DEVNULL)
    if args.base:
        query('CREATE DATABASE prizecheck_riftbound')
        sh(*tools, 'riftbound-api-b', 'python', '/app/scripts/migrate_riftbound.py', stdout=subprocess.DEVNULL)
        sh(*PSQL, '-d', 'prizecheck_riftbound', input=(ROOT / 'scripts/load/riftbound.sql').read_bytes(), stdout=subprocess.DEVNULL)
    sh(*compose, 'up', '-d', '--wait', '--no-deps', *(SIDES['a'] + SIDES['b'] if args.base else SERVICES[1:]))
    if args.base:
        sh(*driver('seed'))
        # Only side b wrote that, and PostgreSQL decides how to run a kept query from its first uses on a connection. Both sides
        # start anew, or b's connections would measure slower than a's wherever the seed asked for one to three cards.
        sh(*compose, 'up', '-d', '--wait', '--no-deps', '--force-recreate', *SIDES['a'], *SIDES['b'])
        sh(*compose, 'run', '--rm', '-T', '--no-deps', api, 'python', '-c', 'from app.games.pokemon.catalog.public_catalog import connect, drain_to_completion\n'
           'with connect() as conn: print(drain_to_completion(conn))')  # the public records routes.sql queued
    print('Load stack ready: http://127.0.0.1:3199')


def driver(*command):
    """The command that starts the driver, told which containers' CPU to read."""
    containers = {}
    for side, services in SIDES.items():
        containers[side] = {}
        for name, service in zip(('api', 'riftbound-api', 'auth', 'web', 'db'), (*services, 'db')):
            found = subprocess.run([*COMPARE, 'ps', '-q', '--no-trunc', service], cwd=ROOT, capture_output=True, text=True).stdout.strip()
            if not found:
                sys.exit(f'The {service} container is not running; start the stack with: load_test.py up --base <commit>')
            containers[side][name] = found
    return [*COMPARE, 'run', '--rm', '-T', '--no-deps', '-e', f'CONTAINERS={json.dumps(containers)}', 'driver', *command]


def routes(args):
    shard, shards = args.shard.split('/')
    about = {'machine': args.machine, **json.loads((SCRATCH / 'sides.json').read_text())}
    warm = ['--warm'] if about.pop('warm', False) else []
    command = driver('check' if args.check else 'measure', '--users', str(args.users), '--rounds', str(args.rounds), '--seconds', str(args.seconds),
                     '--only', args.only, '--shard', shard, '--shards', shards, *warm)
    lines = []
    with open(args.report or os.devnull, 'a') as out, subprocess.Popen(command, cwd=ROOT, stdout=subprocess.PIPE, text=True) as process:
        for line in process.stdout:
            lines.append({**json.loads(line), **about})
            out.write(json.dumps(lines[-1]) + '\n')
    finish(lines, route_report.lost(lines), process.returncode)


def finish(lines, missing, stopped=0):
    print(route_report.table(lines, missing), flush=True)
    if stopped or missing or route_report.failed(lines):
        sys.exit('Some requests failed, some answers differ or something is missing; see above.')


def report(args):
    lines = route_report.read(args.files)
    if len({json.dumps(line['commit'], sort_keys=True) for line in lines}) != 1:
        sys.exit('These files do not all compare the same two commits.')
    names = [[step.name for flow in FLOWS if flow.reads or not reads for step in flow.steps if step.name] for reads in (False, True)]
    everything = (names[0], [*names[1], 'refused']) if args.repeats else None
    finish(lines, route_report.lost(lines, everything, args.repeats or 1))


def down(_args):
    sh(*COMPOSE, '--profile', 'k6', 'down', '-v', '--remove-orphans', stderr=subprocess.DEVNULL)


def cpu_ms():
    """CPU time each service has used, from its own cgroup: unlike latency, it means the same on a busy machine."""
    used = {}
    for name in SERVICES:
        stat = subprocess.run([*COMPOSE, 'exec', '-T', name, 'cat', '/sys/fs/cgroup/cpu.stat'], capture_output=True, text=True, cwd=ROOT).stdout
        if not stat:
            sys.exit(f'The {name} container is not running.')
        used[name] = int(stat.split()[1]) / 1000
    return used


def images_answered():
    """How many card image requests nginx has had, and how many it answered without the gateway."""
    log = subprocess.run([*COMPOSE, 'exec', '-T', 'web', 'cat', '/tmp/images.log'], capture_output=True, text=True, check=True, cwd=ROOT).stdout.split()
    return len(log), log.count('HIT')


def empty_images():
    """What a deploy does to nginx's copies: its new container starts without any."""
    sh(*COMPOSE, 'restart', 'web', stderr=subprocess.DEVNULL)
    sh(*COMPOSE, 'up', '-d', '--wait', '--no-deps', 'web', stderr=subprocess.DEVNULL)


def memory_errors():
    log = subprocess.run([*COMPOSE, 'logs', '--no-color', 'db'], capture_output=True, text=True, cwd=ROOT).stdout
    return log.count('ERROR:  could not resize shared memory segment')


def watch_connections(stop, seen):
    while not stop.wait(1):
        count = subprocess.run([*PSQL, '-Atc', "SELECT count(*) FROM pg_stat_activity WHERE backend_type='client backend'"],
                               capture_output=True, text=True, cwd=ROOT).stdout.strip()
        if count:
            seen.append(int(count))


def collectors(folder):
    """Write the ids each collector's requests name, so nothing is looked up inside the timed run."""
    if subprocess.run([*COMPARE, 'ps', '-q', 'api-b'], cwd=ROOT, capture_output=True, text=True, check=True).stdout.strip():
        sys.exit('This stack holds two commits, for `routes`. Start one with a plain `up` first.')
    rows = subprocess.run([*PSQL, '-At'], input="""SELECT json_object_agg(substr(o.user_id,6), json_build_object(
      'leaf',(SELECT id FROM location WHERE owner_id=o.user_id AND name='Binder 1'),
      'decks',(SELECT json_agg(id) FROM location WHERE owner_id=o.user_id AND kind='deck'),
      'editions',(SELECT json_agg(h.edition_id) FROM (SELECT edition_id FROM holding WHERE owner_id=o.user_id LIMIT 60) h),
      'printings',(SELECT json_agg(json_build_array(e.printing_id,left(encode(sha256(convert_to(a.source_url,'UTF8')),'hex'),8))) FROM (SELECT edition_id FROM holding WHERE owner_id=o.user_id LIMIT 120) h
        JOIN catalog_edition e ON e.id=h.edition_id JOIN art_object a ON a.printing_id=e.printing_id AND a.size='small')))
      FROM inventory_owner o WHERE o.user_id LIKE 'load-%'""", capture_output=True, text=True, check=True, cwd=ROOT).stdout
    (Path(folder) / 'collectors.json').write_text(rows)
    Path(folder).chmod(0o755)  # k6 runs as its own user, and a temporary folder is private to this one


def run(args):
    with tempfile.TemporaryDirectory(dir=Path.home() / '.cache' if (Path.home() / '.cache').is_dir() else Path.home()) as folder:
        collectors(folder)
        measure(args, folder)


def suite(args):
    """The whole evaluation: just after a deploy, a ladder of active collectors, each route's cost, and the queries behind them."""
    with tempfile.TemporaryDirectory(dir=Path.home()) as folder:
        collectors(folder)
        query('CREATE EXTENSION IF NOT EXISTS pg_stat_statements')
        options = argparse.Namespace(seconds=args.seconds, route=None, fill=False, label=args.label, top=0, report=args.report, repeat=args.repeat)
        measure(argparse.Namespace(**{**vars(options), 'users': 5, 'seconds': 15, 'label': 'warm-up', 'report': None}), folder)
        empty_images()
        measure(argparse.Namespace(**{**vars(options), 'users': args.after_deploy, 'label': f'{args.label} just after a deploy'.strip(), 'top': 8}), folder)
        if images_answered()[1]:
            measure(argparse.Namespace(**{**vars(options), 'users': 1, 'fill': True, 'label': f'{args.label} filling nginx'.strip()}), folder)
        else:
            print('nginx answered no card image itself in that step, so the ones below start without filling it.')
        for users in args.ladder:
            time.sleep(5)  # let the last step's work drain
            query('SELECT pg_stat_statements_reset()')
            measure(argparse.Namespace(**{**vars(options), 'users': users, 'top': 8}), folder)
        print('Queries behind the last step, by total time: calls | mean ms | JIT ms per call | query')
        print(query("""SELECT calls,round(mean_exec_time::numeric,1),round(((jit_generation_time+jit_inlining_time+jit_optimization_time+jit_emission_time)/calls)::numeric,1),
          left(regexp_replace(query,'\\s+',' ','g'),150) FROM pg_stat_statements ORDER BY total_exec_time DESC LIMIT 14"""))
        for route in args.routes:
            measure(argparse.Namespace(**{**vars(options), 'users': 1, 'seconds': 5, 'route': route}), folder)


def query(sql):
    return subprocess.run([*PSQL, '-Atc', sql], capture_output=True, text=True, check=True, cwd=ROOT).stdout


def measure(args, folder):
    report = {'users': args.users, 'seconds': args.seconds, 'route': args.route, 'label': args.label}
    stop, seen = threading.Event(), []
    watcher = threading.Thread(target=watch_connections, args=(stop, seen), daemon=True)
    watcher.start()
    try:
        errors, images, before, started = memory_errors(), images_answered(), cpu_ms(), time.monotonic()
        result = subprocess.run([*COMPOSE, 'run', '--rm', '-T', '-v', f'{ROOT}/scripts/load:/load:ro', '-v', f'{folder}:/data:ro', '-e', f'USERS={args.users}',
                                 '-e', f'SECONDS={args.seconds}', '-e', f'ROUTE={args.route or ""}', '-e', f'FILL={"1" if args.fill else ""}', '-e', f'REPEAT={args.repeat}', 'k6', 'run', '-q', '/load/journeys.js'],
                                cwd=ROOT, capture_output=True, text=True)
        after, elapsed = cpu_ms(), time.monotonic() - started
        asked, held = (now - then for now, then in zip(images_answered(), images))
    finally:
        stop.set()
        watcher.join()
    try:
        report.update(json.loads(result.stdout[result.stdout.index('{'):]))
    except ValueError:
        sys.exit(result.stderr[-3000:])
    report['cpu_ms_per_request'] = {name: round((after[name] - before[name]) / max(1, report['requests']), 1) for name in SERVICES}
    report['cores_used'] = round(sum(after[name] - before[name] for name in SERVICES) / 1000 / elapsed, 2)
    report['images'] = {'requests': asked, 'answered_by_nginx': held}
    report['shared_memory_errors'] = memory_errors() - errors
    report['max_connections_seen'] = max(seen, default=0)
    report['at'] = time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime())
    if args.report:
        with open(args.report, 'a') as out:
            out.write(json.dumps(report) + '\n')
    def times(name):
        value = report.get(name)
        return f"{value['p50']}/{value['p95']}/{value['p99']} (n={value['count']})" if value else '-'
    print(f"{args.label} {args.route or ('images' if args.fill else 'collectors')} x{args.users}: {report['requests_per_second']} req/s, p50/p95/p99 ms: request {times('request')}, "
          f"action {times('action')}, app open {times('open')}; failed {report['failed']}/{report['requests']}, "
          f"cpu ms/request {report['cpu_ms_per_request']}, cores {report['cores_used']}, connections {report['max_connections_seen']}, "
          f"card images answered by nginx {held}/{asked}")
    if any(report[key] for key in ('failed', 'unfinished_requests', 'unstarted_actions', 'shared_memory_errors')):
        print(f"   failed by route and status {report['failed_by']}; actions hit {report['spoiled_actions']}; unfinished requests {report['unfinished_requests']}; "
              f"actions never started {report['unstarted_actions']}; database out of shared memory {report['shared_memory_errors']}")
    for name, route in sorted(report['routes'].items(), key=lambda item: -item[1]['p95'])[:args.top]:
        print(f"   {name:34} n={route['count']:<6} p50={route['p50']:<7} p95={route['p95']:<7} p99={route['p99']}")


parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
commands = parser.add_subparsers(required=True)
start = commands.add_parser('up')
start.add_argument('--no-build', action='store_true')
start.add_argument('--base', help='for `routes`: also start this commit or branch, beside --head')
start.add_argument('--head', help='the commit or branch to compare with --base (default: the files here)')
start.set_defaults(call=up)
load = commands.add_parser('run')
load.add_argument('--users', type=int, default=10, help='collectors active at once')
load.add_argument('--seconds', type=int, default=45)
load.add_argument('--route', help='repeat one route of journeys.js with no pauses instead')
load.add_argument('--repeat', type=int, default=1, help='start the schedule somewhere else')
load.add_argument('--label', default='', help='a name for this run in the report')
load.add_argument('--top', type=int, default=0, help='also print the slowest routes')
load.add_argument('--report', help='append the JSON result to this file')
load.set_defaults(call=run, fill=False)
every = commands.add_parser('suite', help='the whole evaluation, several minutes')
every.add_argument('--ladder', type=int, nargs='+', default=[5, 10, 15, 20, 30, 40])
every.add_argument('--after-deploy', type=int, default=20, metavar='USERS', help='collectors active while nginx still holds no images')
every.add_argument('--seconds', type=int, default=90)
every.add_argument('--repeat', type=int, default=1, help='start the schedule somewhere else')
every.add_argument('--routes', nargs='*', default=['health', 'session', 'pulse', 'art', 'holdings', 'collection sets', 'catalog browse', 'catalog search',
                                                    'format checks', 'deck cost', 'deck detail', 'prices', 'add cards', 'location tree', 'trades', 'loans'])
every.add_argument('--label', default='')
every.add_argument('--report')
every.set_defaults(call=suite)
compare = commands.add_parser('routes', help='time every route on both commits of `up --base`')
compare.add_argument('--users', type=int, default=2, help='collectors sending at once')
compare.add_argument('--rounds', type=int, default=6, choices=range(2, 21, 2), metavar='EVEN', help='times each side is measured; even, so each goes first as often')
compare.add_argument('--seconds', type=float, default=1, help='aim for this long per route, side and round')
compare.add_argument('--only', default='', metavar='REGEX', help='only flows with a route like this')
compare.add_argument('--shard', default='1/1', metavar='N/OF', help='only this share of the flows')
compare.add_argument('--machine', default=platform.node(), help='a name for this machine in the report')
compare.add_argument('--check', action='store_true', help='compare the answers of both sides instead of timing them')
compare.add_argument('--report', help='append the JSON lines to this file')
compare.set_defaults(call=routes)
merged = commands.add_parser('report', help='one Markdown table from the files of several `routes --report` runs')
merged.add_argument('files', nargs='+')
merged.add_argument('--repeats', type=int, help='expect the whole comparison, each route on this many machines, and name what is missing')
merged.set_defaults(call=report)
commands.add_parser('down').set_defaults(call=down)
if __name__ == '__main__':
    options = parser.parse_args()
    local_docker_only()
    options.call(options)
