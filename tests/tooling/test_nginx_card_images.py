"""The real nginx, with deploy/docker/nginx.conf unchanged and run as compose.deploy.yml runs the web container (read-only,
no capabilities, /tmp in memory), keeps card images after their first request (#930, ADR 0020). A second nginx stands in
for the gateway under the name `auth`. It answers a different body every time, so an equal body means nginx answered from
its copy, and it logs what reached it. The `Stand-In` request header picks its answer.

Needs Docker, on the same terms as test_nginx_riftbound_page.py, whose helpers it uses."""
from concurrent.futures import ThreadPoolExecutor
import http.client
from pathlib import Path
import subprocess
import sys
import tempfile
import time
import unittest
from unittest import mock
import uuid

sys.path.insert(0, str(Path(__file__).resolve().parent))
import test_nginx_riftbound_page as page  # noqa: E402
from test_nginx_riftbound_page import docker  # noqa: E402

IMMUTABLE = 'private, max-age=31536000, immutable'
LINK = 'https://tcgplayer-cdn.tcgplayer.com/product/42_200w.jpg'
SIGNED_IN = {'Cookie': 'session=first-visitor'}
IDENTITY = ('X-Forwarded-For', 'X-PrizeCheck-Client-IP', 'X-Internal-User', 'X-Internal-Time', 'X-Internal-Signature',
            'X-Internal-Caller', 'X-Internal-Budget-Ms', 'X-Internal-Budget-Time', 'X-Internal-Budget-Signature')
STAND_IN = '''
map $http_stand_in $cache_control {
    default "private, max-age=31536000, immutable";
    stale "private, no-cache";
    stale-302 "private, no-cache";
    public "public, max-age=31536000";
    404 "no-store";
    503 "no-store";
}
map $http_stand_in $new_cookie { default ""; cookie "session=renewed"; }
map $http_stand_in $lifetime { default ""; expires "Thu, 01 Jan 1970 00:00:01 GMT"; }
map "$http_cookie$http_authorization" $signed_out { default ""; "" 1; }
map $http_stand_in $spaced { default ""; spaced all; }
log_format seen 'SEEN $request_method $request_uri ip=$http_x_real_ip identity=IDENTITY';
limit_req_zone $spaced zone=spaced:1m rate=3r/s;
server {
    listen 3001;
    access_log /dev/stdout seen;
    # `return` answers before limit_req can hold a request back, so the answers come from a second server.
    location / {
        limit_req zone=spaced burst=100;
        proxy_pass http://127.0.0.1:3002;
        proxy_buffering off;
    }
}
server {
    listen 3002;
    access_log off;
    default_type image/webp;
    location / {
        add_header Cache-Control $cache_control always;
        add_header Cross-Origin-Resource-Policy same-origin always;
        add_header Set-Cookie $new_cookie always;
        add_header Expires $lifetime always;
        if ($signed_out) { add_header Cache-Control no-store always; return 401 "signed out"; }
        if ($http_stand_in ~ 302) { return 302 LINK; }
        if ($http_stand_in ~ 404) { return 404 "missing"; }
        if ($http_stand_in = 503) { return 503 "busy"; }
        if ($http_stand_in = slow) { set $limit_rate 8; }
        return 200 "image $request_id";
    }
}
'''.replace('LINK', LINK).replace('IDENTITY', ''.join('$http_' + name.lower().replace('-', '_') for name in IDENTITY))


# One worker, so the stand-in logs requests in the order it answered them; `seen` relies on that.
ONE_WORKER = ("sed 's/^worker_processes .*/worker_processes 1;/' /etc/nginx/nginx.conf > /tmp/nginx.conf && "
              "exec nginx -c /tmp/nginx.conf -g 'daemon off;'")


def address(size='small', version='0a1b2c3d'):
    """A card image nginx has never been asked for."""
    return f'/api/art/{uuid.uuid4()}/{size}?v={version}'


@unittest.skipIf(page.REASON, page.REASON)
class NginxCardImagesTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.network = f'prizecheck-nginx-test-{uuid.uuid4().hex[:12]}'
        docker('network', 'create', cls.network)
        cls.addClassCleanup(docker, 'network', 'rm', cls.network)
        cls.gateway = cls.run_nginx(STAND_IN, '--network-alias', 'auth', command=('sh', '-c', ONE_WORKER))
        cls.web = cls.run_nginx((page.ROOT / 'deploy/docker/nginx.conf').read_text(), '--publish', '127.0.0.1::8080')
        cls.wait_for_web()

    @classmethod
    def run_nginx(cls, config, *options, command=()):
        # The configuration goes in a volume because nothing can be copied into a read-only container.
        container = docker('create', '--network', cls.network, '--read-only', '--tmpfs', '/tmp', '--cap-drop', 'ALL',
                           '--security-opt', 'no-new-privileges:true', '--volume', '/etc/nginx/conf.d', *options, page.IMAGE, *command)
        cls.addClassCleanup(docker, 'rm', '--force', '--volumes', container)
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / 'default.conf'
            path.write_text(config)
            path.chmod(0o644)
            docker('cp', str(path), f'{container}:/etc/nginx/conf.d/default.conf')
        docker('start', container)
        return container

    @classmethod
    def wait_for_web(cls):
        cls.port = int(docker('port', cls.web, '8080/tcp').splitlines()[0].rpartition(':')[2])
        page.NginxRiftboundPageTest.until(lambda: cls.ask('/api/ready', SIGNED_IN)[0] == 200)

    @classmethod
    def ask(cls, path, headers=None, method='GET', stand_in=None):
        """(status, body, headers). http.client sends the path as it is, so a crafted one arrives unchanged."""
        connection = http.client.HTTPConnection('127.0.0.1', cls.port, timeout=30)
        try:
            connection.request(method, path, headers={**(headers or {}), **({'Stand-In': stand_in} if stand_in else {})})
            response = connection.getresponse()
            return response.status, response.read().decode(), response.headers
        except OSError:
            return 0, '', {}
        finally:
            connection.close()

    def seen(self, text):
        """What reached the stand-in for addresses holding `text`. nginx logs a request after answering it, and Docker
        copies the line later still, so this sends a last request and reads the log once that one's line is there."""
        last = f'/api/last/{uuid.uuid4()}'
        self.assertEqual(self.ask(last, SIGNED_IN)[0], 200)
        lines = []

        def complete():
            lines[:] = [line for line in docker('logs', self.gateway).splitlines() if line.startswith('SEEN')]
            return any(last in line for line in lines)
        page.NginxRiftboundPageTest.until(complete)
        return [line for line in lines if text in line]

    def fill(self, path, stand_in=None):
        status, body, headers = self.ask(path, SIGNED_IN, stand_in=stand_in)
        self.assertIn(status, (200, 302))
        return body, headers

    def test_a_line_docker_has_not_copied_yet_is_waited_for(self):
        path = address()
        early = docker('logs', self.gateway)
        self.ask(path, SIGNED_IN)
        self.ask(f'{path}&x', SIGNED_IN)
        reads = iter([early])
        with mock.patch.object(sys.modules[__name__], 'docker', lambda *args: next(reads, None) or page.docker(*args)):
            self.assertEqual(len(self.seen(path)), 2)

    def test_the_stand_in_has_one_worker(self):
        self.assertEqual(docker('top', self.gateway).count('nginx: worker process'), 1)

    def test_a_current_image_is_asked_for_once_and_then_answered_the_same_for_everyone(self):
        for size in ('small', 'large'):
            path = address(size)
            first, first_headers = self.fill(path)
            for visitor in (None, SIGNED_IN, {'Cookie': 'session=another'}, {'Authorization': 'Bearer another'},
                            {'Cache-Control': 'no-cache', 'Pragma': 'no-cache'}):
                status, body, headers = self.ask(path, visitor)
                self.assertEqual((status, body), (200, first), visitor)
                self.assertEqual([(k, v) for k, v in headers.items() if k != 'Date'],
                                 [(k, v) for k, v in first_headers.items() if k != 'Date'], visitor)
            self.assertEqual(len(self.seen(path)), 1)

    def test_a_kept_image_has_the_same_headers_as_an_answer_from_the_gateway(self):
        path = address()
        self.fill(path)
        headers = self.ask(path)[2]
        self.assertEqual(headers.get_all('Cache-Control'), [IMMUTABLE])
        self.assertEqual(headers.get_all('Cross-Origin-Resource-Policy'), ['same-origin'])
        self.assertEqual(headers.get_all('X-Content-Type-Options'), ['nosniff'])
        self.assertEqual(headers.get_all('X-Frame-Options'), ['DENY'])
        self.assertEqual(headers['Content-Type'], 'image/webp')
        self.assertNotIn('Set-Cookie', headers)

    def test_head_is_answered_from_the_copy_and_can_make_one(self):
        path = address()
        self.assertEqual(self.ask(path, SIGNED_IN, 'HEAD')[:2], (200, ''))
        status, body, _ = self.ask(path)
        self.assertEqual(status, 200)
        self.assertTrue(body.startswith('image '))
        self.assertEqual(self.ask(path, method='HEAD')[:2], (200, ''))
        self.assertEqual(len(self.seen(path)), 1)

    def test_only_the_exact_address_reads_or_makes_a_copy(self):
        path = address()
        plain, version = path.split('?')
        card = plain.split('/')[3]
        kept, _ = self.fill(path)
        others = [plain, f'{plain}?v=', f'{plain}?v=0a1b2c3', f'{plain}?v=0a1b2c3d4', f'{plain}?v=0A1B2C3D', f'{plain}?v=0a1b2c3g',
                  f'{path}&v=0a1b2c3d', f'{path}&v=ffffffff', f'{plain}?v=ffffffff&{version}', f'{path}&reference=1',
                  f'{path}&', f'{path}&x', f'{path}%20', f'{path}?', f'{plain}?x=1&{version}', f'{plain}?V=0a1b2c3d',
                  f'{plain}?%76=0a1b2c3d', f'{plain}/?{version}', f'{plain}%3F{version}', f'{plain}x?{version}',
                  path.replace('/small', '/smal%6c'), path.replace('/small', '/medium'), path.replace('/api/', '/%61pi/'),
                  path.replace('/art/', '//art/'), path.replace('/art/', '/art/x/../'), path.replace('/art/', '/art/./'),
                  path.replace(card, card.upper()), path.replace(card, card.replace('-', '')), f'/{path}']
        for other in others:
            bodies = {self.ask(other, SIGNED_IN)[1] for _ in range(2)}
            self.assertEqual(len(bodies), 2, other)
            self.assertNotIn(kept, bodies, other)
            self.assertEqual(self.ask(other)[0], 401, other)
        for method in ('POST', 'PUT', 'DELETE', 'OPTIONS', 'PATCH'):
            self.assertNotEqual(self.ask(path, SIGNED_IN, method)[1], kept, method)
            self.assertEqual(self.ask(path, method=method)[0], 401, method)
        self.assertEqual(self.ask(path)[:2], (200, kept))
        fresh = address()
        for method in ('POST', 'PUT', 'DELETE', 'OPTIONS', 'PATCH'):
            self.ask(fresh, SIGNED_IN, method)
        for other in (f'{fresh}&x', f'{fresh}&v=0a1b2c3d', fresh.replace('/small', '/smal%6c')):
            self.ask(other, SIGNED_IN)
        self.assertEqual(self.ask(fresh)[0], 401)

    def test_another_version_or_size_is_another_image(self):
        path = address()
        kept, _ = self.fill(path)
        for other in (path.replace('0a1b2c3d', '0a1b2c3e'), path.replace('small', 'large')):
            self.assertEqual(self.ask(other)[0], 401)
            self.assertNotEqual(self.fill(other)[0], kept)

    def test_only_a_current_image_or_redirect_is_kept(self):
        for stand_in, status in (('stale', 200), ('stale-302', 302), ('public', 200), ('404', 404), ('404-immutable', 404), ('503', 503), ('cookie', 200)):
            path = address()
            for _ in range(2):
                self.assertEqual(self.ask(path, SIGNED_IN, stand_in=stand_in)[0], status, stand_in)
            self.assertEqual(len(self.seen(path)), 2, stand_in)
            self.assertEqual(self.ask(path)[0], 401, stand_in)
            # Nothing it answered stands in the way of the image itself.
            kept, _ = self.fill(path)
            self.assertEqual(self.ask(path)[:2], (200, kept), stand_in)

    def test_a_signed_out_request_neither_makes_nor_replaces_a_copy(self):
        path = address()
        for _ in range(2):
            self.assertEqual(self.ask(path)[:2], (401, 'signed out'))
        self.assertEqual(len(self.seen(path)), 2)
        kept, _ = self.fill(path)
        for _ in range(2):
            self.assertEqual(self.ask(path)[:2], (200, kept))
        self.assertEqual(len(self.seen(path)), 3)

    def test_other_lifetime_headers_do_not_shorten_the_day(self):
        path = address()
        kept, _ = self.fill(path, 'expires')
        self.assertEqual(self.ask(path)[:2], (200, kept))

    def test_a_current_linked_picture_redirect_is_kept(self):
        path = address()
        self.fill(path, '302')
        status, _, headers = self.ask(path)
        self.assertEqual((status, headers['Location'], headers['Cache-Control']), (302, LINK, IMMUTABLE))
        self.assertEqual(len(self.seen(path)), 1)

    def test_simultaneous_first_requests_send_one_on(self):
        path = address()
        # The stand-in spaces these answers a third of a second apart, so the first is still on its way when the rest ask.
        self.ask('/api/ready', SIGNED_IN, stand_in='spaced')
        with ThreadPoolExecutor(20) as pool:
            answers = list(pool.map(lambda _: self.ask(path, SIGNED_IN, stand_in='spaced')[:2], range(20)))
        self.assertEqual(len(set(answers)), 1)
        self.assertEqual(answers[0][0], 200)
        self.assertEqual(len(self.seen(path)), 1)

    def test_a_slow_first_request_holds_others_for_about_a_second(self):
        path = address()
        with ThreadPoolExecutor(1) as pool:
            slow = pool.submit(self.ask, path, SIGNED_IN, stand_in='slow')
            page.NginxRiftboundPageTest.until(lambda: self.ask('/api/ready', SIGNED_IN)[0] == 200)
            time.sleep(0.2)
            started = time.monotonic()
            status, body, _ = self.ask(path, SIGNED_IN)
            waited = time.monotonic() - started
            self.assertFalse(slow.done(), 'the first request was not slow enough to test anything')
            self.assertEqual(status, 200)
            self.assertLess(waited, 2.5)
            self.assertNotEqual(slow.result()[1], body)

    def test_a_request_sent_on_carries_the_visitors_address_and_no_identity_header(self):
        path = address()
        self.ask(path, {**SIGNED_IN, **{name: 'forged' for name in IDENTITY}, 'X-Real-IP': '203.0.113.9'})
        [line] = self.seen(path)
        self.assertRegex(line, r' ip=\d+\.\d+\.\d+\.\d+ identity=-{%d}$' % len(IDENTITY))
        self.assertNotIn('203.0.113.9', line)

    def test_other_picture_addresses_are_not_kept(self):
        for path in (address().replace('/api/art/', '/api/riftbound/art/'), address().replace('/api/art/', '/api/public/art/'),
                     address().replace('/api/art/', '/api/pokemon/art/')):
            self.assertNotEqual(self.fill(path)[0], self.fill(path)[0], path)
            self.assertEqual(self.ask(path)[0], 401, path)

    def test_no_address_is_logged(self):
        path = address()
        self.fill(path)
        self.ask(path)
        self.ask(f'{path}&x')
        # Stopping nginx is what completes its log: the workers finish their requests and Docker copies the last lines.
        docker('restart', self.web)
        self.wait_for_web()
        logs = subprocess.run(['docker', 'logs', self.web], capture_output=True, text=True)
        self.assertIn('nginx', logs.stdout + logs.stderr)
        self.assertNotIn('/api/', logs.stdout + logs.stderr)

    def test_a_restart_empties_the_copies(self):
        path = address()
        self.fill(path)
        self.assertEqual(self.ask(path)[0], 200)
        docker('restart', '--time', '1', self.web)
        self.wait_for_web()
        self.assertEqual(self.ask(path)[0], 401)


if __name__ == '__main__':
    unittest.main()
