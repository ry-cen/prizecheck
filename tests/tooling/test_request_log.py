"""The test stack's API request log (api/tests/request_log_fixture) and the PostgreSQL log the harness keeps, without
a database or the API app."""
import asyncio
import contextlib
import importlib.util
import io
from pathlib import Path
import subprocess
import sys
import tempfile
import types
import unittest
from unittest import mock

import psycopg

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / 'scripts'))
import local_test_db  # noqa: E402
import verify  # noqa: E402


def load_logged_app(inner, connect):
    """The fixture around `inner`, with `connect` as the psycopg.connect it wraps; psycopg is restored afterwards."""
    fake = types.ModuleType('app.main')
    fake.app = inner
    spec = importlib.util.spec_from_file_location('bounded_work', ROOT / 'api/app/core/inventory/bounded_work.py')
    bounded_work = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(bounded_work)
    spec = importlib.util.spec_from_file_location('logged_app', ROOT / 'api/tests/request_log_fixture/logged_app.py')
    module = importlib.util.module_from_spec(spec)
    modules = {'app': types.ModuleType('app'), 'app.main': fake, 'app.core': types.ModuleType('app.core'),
               'app.core.inventory': types.ModuleType('app.core.inventory'),
               'app.core.inventory.bounded_work': bounded_work}
    with mock.patch.dict(sys.modules, modules), \
            mock.patch.object(psycopg, 'connect', connect):
        spec.loader.exec_module(module)
    return module


TOKEN = 'Ab3-_xYz9Q' * 3 + 'Ab'  # 32 characters, an Invite Link's or Published Deck's shape


class RequestLog(unittest.TestCase):
    def test_times_a_request_and_names_its_connections_without_the_query(self):
        opened = []

        async def inner(scope, receive, send):
            module.connect('dsn')
            await send({'type': 'http.response.start', 'status': 200})

        module = load_logged_app(inner, lambda *args, **options: opened.append(options))

        async def send(message):
            pass

        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            asyncio.run(module.app({'type': 'http', 'method': 'GET', 'path': '/api/location-tree',
                                    'query_string': b'token=secret'}, None, send))
        module.connect('dsn')
        self.assertEqual(opened, [{'application_name': 'r1 GET /api/location-tree'}, {}])
        start, end = out.getvalue().splitlines()
        self.assertIn(' api r1 start GET /api/location-tree', start)
        self.assertRegex(end, r' api r1 end GET /api/location-tree 200 \d+ms$')
        self.assertNotIn('secret', out.getvalue())

    def test_redacts_tokens_in_the_line_and_the_connection_name(self):
        opened = []

        async def inner(scope, receive, send):
            module.connect('dsn')

        module = load_logged_app(inner, lambda *args, **options: opened.append(options['application_name']))
        paths = (f'/api/social/invites/{TOKEN}', f'/api/public/invites/{TOKEN}', f'/api/publications/{TOKEN}/visibility',
                 f'/api/public/decks/{TOKEN}/versions/3/cost', f'/api/a-route-nobody-listed/{TOKEN}',
                 '/api/public/decks/shortword', '/api/social/invites/shortword', '/api/unlisted/123456')
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            for path in paths:
                asyncio.run(module.app({'type': 'http', 'method': 'GET', 'path': path}, None, None))
        everything = out.getvalue() + '\n'.join(opened)
        for secret in (TOKEN, 'shortword', '123456'):
            self.assertNotIn(secret, everything)
        self.assertIn('end GET /api/public/decks/{redacted}/versions/3/cost', out.getvalue())
        self.assertEqual(opened[0], 'r1 GET /api/social/invites/{redacted}')

    def test_keeps_the_route_words_and_ids_of_ordinary_paths(self):
        module = load_logged_app(None, None)
        for path in ('/api/location-tree', '/api/decks/0f8fad5b-d9cb-469f-a165-70867728950e/want-list',
                     '/api/public/sitemap.xml', '/api/social/trade-matches/near', '/api/publications'):
            self.assertEqual(module.redact(path), path)

    def test_a_lane_threads_connection_takes_its_requests_name(self):
        opened = []

        async def inner(scope, receive, send):
            module.Lane('test', 1).run(lambda: module.connect('dsn'), 5)

        module = load_logged_app(inner, lambda *args, **options: opened.append(options))
        with contextlib.redirect_stdout(io.StringIO()):
            asyncio.run(module.app({'type': 'http', 'method': 'GET', 'path': '/api/want-list/cost'}, None, None))
        module.Lane('test', 1).run(lambda: module.connect('dsn'), 5)
        self.assertEqual(opened, [{'application_name': 'r1 GET /api/want-list/cost'}, {}])


class ServerLog(unittest.TestCase):
    def test_native_and_container_servers_get_the_same_log_settings(self):
        conf = local_test_db.server_conf(6000)
        command = ' '.join(local_test_db.container_run_command('docker', ROOT, 1, Path('/p'), allow_pull=False))
        sql = local_test_db.log_settings_sql()
        for name in ('log_lock_waits', 'deadlock_timeout', 'log_min_duration_statement', 'log_line_prefix'):
            self.assertIn(f'{name} = ', conf)
            self.assertIn(f'-c {name}=', command)
            self.assertIn(f'ALTER SYSTEM SET {name} = ', sql)
        self.assertIn('log_parameter_max_length = 0', conf)
        for name in ('logging_collector', 'log_filename', 'log_rotation_age', 'log_rotation_size'):
            self.assertIn(f'ALTER SYSTEM SET {name} = ', sql)  # CI only, so its job log stays small
            self.assertNotIn(name, conf + command)

    def test_trims_long_entries_but_no_line_that_explains_a_wait(self):
        def entry(text):
            return f'2026-12-17 04:48:00.353 UTC [1] xid=2 app=r1 GET /api/decks db=d {text}\n'

        def tabbed(count):
            return ''.join(f'\tline {n}\n' for n in range(count))

        explains = [entry('LOG:  process 1 still waiting for ShareLock on transaction 2 after 200.1 ms'),
                    entry('DETAIL:  Process holding the lock: 3. Wait queue: 1.'),
                    entry('CONTEXT:  while locking tuple (0,1) in relation "inventory_owner"'),
                    entry('STATEMENT:  SELECT 1'), entry('LOG:  duration: 251.000 ms  statement: SELECT 2')]
        source = ''.join([entry('LOG:  statement: INSERT'), tabbed(30), *explains, entry('DETAIL:  deadlock'),
                          tabbed(25), entry('LOG:  statement: seed'), tabbed(21)])
        merged = '\t(seed row, 4' + entry('LOG:  duration: 518.674 ms  statement: seed')
        source += merged
        out = io.BytesIO()
        local_test_db.trim_server_log(io.BytesIO(source.encode()), out)
        kept = out.getvalue().decode()
        self.assertEqual(kept, ''.join([entry('LOG:  statement: INSERT'), tabbed(20), '\t[10 lines dropped]\n', *explains,
                                        entry('DETAIL:  deadlock'), tabbed(25), entry('LOG:  statement: seed'), tabbed(20),
                                        '\t[1 lines dropped]\n', merged]))

    def test_keeps_only_what_a_file_log_gained(self):
        with tempfile.TemporaryDirectory() as temp:
            log, kept = Path(temp) / 'server.log', Path(temp) / 'kept.log'
            log.write_text('before\n')
            mark = verify.server_log_mark(str(log))
            with log.open('a') as out:
                out.write('during\n')
            verify.keep_server_log(str(log), mark, kept)
            self.assertEqual(kept.read_text(), 'during\n')

    def test_asks_a_container_for_its_log_and_a_failure_is_not_the_gates(self):
        def wrote(command, stdout, **options):
            stdout.write(b'x\n' + b'\ty\n' * 21)

        with tempfile.TemporaryDirectory() as temp:
            kept = Path(temp) / 'kept.log'
            verify.keep_server_log('container:docker:db', '2026-01-01T00:00:00+00:00', kept, run=wrote)
            self.assertEqual(kept.read_bytes(), b'x\n' + b'\ty\n' * 20 + b'\t[1 lines dropped]\n')
        run = mock.Mock(side_effect=subprocess.CalledProcessError(1, ['docker']))
        with tempfile.TemporaryDirectory() as temp, contextlib.redirect_stdout(io.StringIO()):
            verify.keep_server_log('container:/usr/bin/docker:db', '2026-01-01T00:00:00+00:00',
                                   Path(temp) / 'kept.log', run=run)
        self.assertEqual(run.call_args.args[0], ['/usr/bin/docker', 'logs', '--since', '2026-01-01T00:00:00+00:00', 'db'])


if __name__ == '__main__':
    unittest.main()
