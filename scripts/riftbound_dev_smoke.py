"""Check Riftbound on a running dev site from outside (docs/operations/riftbound-dev-enablement.md).

    python3 scripts/riftbound_dev_smoke.py ORIGIN [--cookie-env NAME]    signed out is 401; with a cookie, reads are 200
    python3 scripts/riftbound_dev_smoke.py ORIGIN --off                  Riftbound is off: 404

NAME is an environment variable that holds a signed-in browser's Cookie header. The value is never an argument and never
printed. Reads only. Exits 0 when every check passes and 1 otherwise.
"""
import argparse
import json
import os
import sys
import urllib.error
import urllib.request
from urllib.parse import urlsplit

SETS = '/api/riftbound/catalog/sets'
LOCATIONS = '/api/riftbound/location-tree'


class NoRedirect(urllib.request.HTTPRedirectHandler):
    """A redirect would carry the cookie to another address."""

    def redirect_request(self, *args):
        return None


def get(origin, path, cookie=None):
    request = urllib.request.Request(origin + path, headers={'Cookie': cookie} if cookie else {})
    try:
        with urllib.request.build_opener(NoRedirect).open(request, timeout=15) as response:
            return response.status, response.read()
    except urllib.error.HTTPError as error:
        return error.code, b''
    except OSError:
        return 0, b''


def parsed(body):
    try:
        return json.loads(body)
    except ValueError:
        return None


def main(argv=None):
    parser = argparse.ArgumentParser(description='Check Riftbound on a running dev site.')
    parser.add_argument('origin', help='the site, for example https://dev.example.ts.net')
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument('--cookie-env', metavar='NAME', help='environment variable that holds the Cookie header')
    mode.add_argument('--off', action='store_true', help='expect Riftbound to be off')
    args = parser.parse_args(argv)
    site = urlsplit(args.origin)
    if site.scheme not in ('http', 'https') or not site.netloc or site.path not in ('', '/') or site.query or site.fragment:
        parser.error('origin must be http(s)://host[:port] with no path')
    if site.scheme == 'http' and args.cookie_env and site.hostname not in ('localhost', '127.0.0.1', '::1'):
        parser.error('a session cookie is sent over https only')
    origin = f'{site.scheme}://{site.netloc}'
    checks = [('signed out', SETS, None, 404 if args.off else 401)]
    if args.cookie_env:
        cookie = os.environ.get(args.cookie_env)
        if not cookie:
            parser.error(f'{args.cookie_env} is not set')
        checks += [('signed in', SETS, cookie, 200), ('signed in', LOCATIONS, cookie, 200)]
    failed = False
    for who, path, cookie, expected in checks:
        status, body = get(origin, path, cookie)
        passed, note = status == expected, f', expected {expected}'
        if passed and cookie:
            data = parsed(body)
            if not isinstance(data, list if path == SETS else dict):
                passed, note = False, ', but the body is not the expected JSON'
            elif path == SETS:
                note += f', {len(data)} sets'
        print(f"{'ok  ' if passed else 'FAIL'} {who}: GET {path} returned {status or 'no answer'}{note}")
        failed = failed or not passed
    return 1 if failed else 0


if __name__ == '__main__':
    sys.exit(main())
