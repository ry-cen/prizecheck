"""The real nginx, from the web image's own base and with deploy/docker/nginx.conf unchanged, serves /riftbound only while
the gateway says Riftbound is on. A second nginx stands in for the gateway under the name `auth`, with the two answers
auth/src/server.ts gives to GET /auth/riftbound (auth/tests/riftbound-gateway.test.ts covers those).

Needs Docker. CI pulls the base image, and fails without Docker; elsewhere the test skips unless the image is already there, or
PRIZECHECK_NGINX_IMAGE names a local image built on it, such as a prizecheck-web one."""
import http.client
from pathlib import Path
import os
import re
import shutil
import subprocess
import tempfile
import time
import unittest
import uuid

ROOT = Path(__file__).resolve().parents[2]
BASE = re.findall(r'(?m)^FROM (nginx\S+)', (ROOT / 'deploy/docker/web.Dockerfile').read_text())[0]
IMAGE = os.environ.get('PRIZECHECK_NGINX_IMAGE') or BASE
PAGES = {'index.html': 'the app', 'riftbound.html': 'riftbound'}
DOCUMENT_HEADERS = ('Cache-Control', 'X-Content-Type-Options', 'X-Frame-Options', 'Content-Type',
                    'Cross-Origin-Opener-Policy', 'Cross-Origin-Embedder-Policy')
GATEWAY = '''server {{
    listen 3001;
    location = /auth/riftbound {{ return {status}; }}
    location / {{ return 404; }}
}}
'''


def docker(*args):
    done = subprocess.run(['docker', *args], capture_output=True, text=True, timeout=180)
    if done.returncode:
        raise AssertionError(f'docker {args[0]} failed: {done.stderr.strip()[-400:]}')
    return done.stdout.strip()


def unavailable():
    if os.environ.get('CI'):
        return None
    if not shutil.which('docker') or subprocess.run(['docker', 'info'], capture_output=True).returncode:
        return 'needs a running Docker'
    if subprocess.run(['docker', 'image', 'inspect', IMAGE], capture_output=True).returncode:
        return f'needs the image {IMAGE}'
    return None


REASON = unavailable()


@unittest.skipIf(REASON, REASON)
class NginxRiftboundPageTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.network = f'prizecheck-nginx-test-{uuid.uuid4().hex[:12]}'
        docker('network', 'create', cls.network)
        cls.addClassCleanup(docker, 'network', 'rm', cls.network)
        config = (ROOT / 'deploy/docker/nginx.conf').read_text()
        web = cls.run_nginx(config, PAGES, '--publish', '127.0.0.1::8080')
        cls.port = int(docker('port', web, '8080/tcp').splitlines()[0].rpartition(':')[2])
        cls.until(lambda: cls.fetch('/')[0] == 200)

    @classmethod
    def run_nginx(cls, config, pages, *options):
        """Copied in rather than mounted: Docker may run in a VM that does not share this directory."""
        container = docker('create', '--network', cls.network, *options, IMAGE)
        cls.addClassCleanup(docker, 'rm', '--force', container)
        with tempfile.TemporaryDirectory() as directory:
            for name, text in {'default.conf': config, **pages}.items():
                path = Path(directory) / name
                path.write_text(text)
                path.chmod(0o644)
                target = '/etc/nginx/conf.d/' if name == 'default.conf' else '/usr/share/nginx/html/'
                docker('cp', str(path), f'{container}:{target}{name}')
        docker('start', container)
        return container

    @classmethod
    def fetch(cls, path, method='GET', headers=None):
        connection = http.client.HTTPConnection('127.0.0.1', cls.port, timeout=30)
        try:
            connection.request(method, path, headers=headers or {})
            response = connection.getresponse()
            return response.status, response.read().decode(), response.headers
        except OSError:
            return 0, '', {}
        finally:
            connection.close()

    @staticmethod
    def until(condition):
        deadline = time.monotonic() + 30
        while not condition():
            if time.monotonic() > deadline:
                raise AssertionError('nginx did not reach the expected state within 30 s')
            time.sleep(0.2)

    def start_gateway(self, status):
        gateway = self.run_nginx(GATEWAY.format(status=status), {}, '--network-alias', 'auth')
        self.addCleanup(docker, 'stop', '--time', '0', gateway)
        # nginx keeps a name's old answer for up to 10 s. /auth/ passes straight to the gateway, so it shows when it is up.
        self.until(lambda: self.fetch('/auth/riftbound')[0] == status)

    def assert_not_served(self):
        for path in ('/riftbound', '/riftbound/', '/riftbound?x=1', '//riftbound'):
            for method in ('GET', 'HEAD'):
                status, body, _ = self.fetch(path, method)
                self.assertEqual(status, 404, (method, path))
                self.assertNotIn(body, PAGES.values(), (method, path))
        self.assert_internal_names_are_hidden()

    def assert_internal_names_are_hidden(self):
        for path in ('/riftbound.html', '/%72iftbound.html', '//riftbound.html', '/x/../riftbound.html', '/riftbound-status'):
            self.assertEqual(self.fetch(path)[0], 404, path)
        self.assertEqual(self.fetch('/riftbound.html/')[1], PAGES['index.html'])

    def test_on_serves_the_page_with_the_apps_document_headers(self):
        self.start_gateway(204)
        app = self.fetch('/collection')[2]
        for path in ('/riftbound', '/riftbound/', '/riftbound?x=1'):
            status, body, headers = self.fetch(path)
            self.assertEqual((status, body), (200, PAGES['riftbound.html']), path)
            for name in DOCUMENT_HEADERS:
                self.assertEqual(headers.get_all(name), app.get_all(name), (path, name))
        self.assertEqual(headers['Cache-Control'], 'no-cache')
        self.assertEqual(self.fetch('/riftbound', 'HEAD')[0], 200)
        self.assertEqual(self.fetch('/riftbound', headers={'If-None-Match': headers['ETag']})[0], 304)
        self.assertEqual(self.fetch('/riftbound', 'POST')[0], 405)
        self.assert_internal_names_are_hidden()

    def test_off_answers_404(self):
        self.start_gateway(404)
        self.assert_not_served()
        self.assertEqual(self.fetch('/collection')[:2], (200, PAGES['index.html']))

    def test_a_403_passes_through_without_the_page(self):
        self.start_gateway(403)
        status, body, _ = self.fetch('/riftbound')
        self.assertEqual(status, 403)
        self.assertNotIn(body, PAGES.values())

    def test_an_unreachable_gateway_answers_404(self):
        self.until(lambda: self.fetch('/auth/riftbound')[0] == 502)
        self.assert_not_served()
        self.assertEqual(self.fetch('/collection')[:2], (200, PAGES['index.html']))


if __name__ == '__main__':
    unittest.main()
