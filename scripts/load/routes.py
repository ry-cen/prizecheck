"""The driver of `load_test.py routes`. It runs in a container of its own on CPUs 2 and 3, inside the load-test stack.

  seed     make Loans, Trades, publications and imports through the API, once
  measure  time every flow on both sides and write one JSON line per route, side and round
  check    send every read to both sides and compare the answers byte for byte

Results go to stdout and progress to stderr. flows.py says what is sent.
"""
import argparse
import base64
import copy
import hashlib
import hmac
import http.client
import itertools
import json
import os
import re
import sys
import time
import urllib.parse
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from types import SimpleNamespace

import psycopg

from flows import CARD_FILTERS, CARDS, FLOWS, REFUSED, SEED, TERMS

HOSTS = {'a': 'web', 'b': 'web-b'}
API = {'pokemon': 'api', 'riftbound': 'riftbound-api'}
SQL = {'pokemon': psycopg.connect(os.environ['DATABASE_URL'], autocommit=True), 'riftbound': psycopg.connect(os.environ['RIFTBOUND_DATABASE_URL'], autocommit=True)}
# n%20==0 owns 10,000 Editions, n%4==1 owns 2,000 and the rest 300, so any 20 in a row hold the mix 1:5:14. Steps of 7 keep
# neighbours, who are Friends of each other, apart.
ORDER = [20 * block + 1 + (7 * k) % 20 for block in range(5) for k in range(20)]
visitors = itertools.count()


def cookie(n):
    token = f'load-token-{n}'
    signature = base64.b64encode(hmac.digest(os.environ['SESSION_SECRET'].encode(), token.encode(), hashlib.sha256)).decode()
    return 'better-auth.session_token=' + urllib.parse.quote(f'{token}.{signature}', safe='')


def request(step, turn, encoding='gzip'):
    """The arguments of HTTPConnection.request, made before the clock starts."""
    call = step.call(turn)
    path, body = call if isinstance(call, tuple) else (call, None)
    headers = {'Accept-Encoding': encoding}
    if step.who:
        headers['Cookie'] = getattr(turn, step.who).cookie
    else:
        n = next(visitors) % 60000
        headers['X-Real-IP'] = f'198.18.{n // 250}.{1 + n % 250}'
    if step.method != 'GET':
        if getattr(step, 'origin', True):
            headers['Origin'] = 'http://localhost:5199'
        headers['Content-Type'] = 'text/csv' if isinstance(body, bytes) else 'application/json'
        body = body if isinstance(body, bytes) or body is None else json.dumps(body).encode()
    return step.method, path, body, headers


# ---------------------------------------------------------------- collectors

CARDS_HELD = """SELECT h.owner_id,l.name,h.edition_id::text,e.printing_id::text,{art},e.public_ref::text,d.set_name,d.collector_number,d.display_name
  FROM holding h JOIN location l ON l.id=h.location_id JOIN catalog_edition e ON e.id=h.edition_id JOIN catalog_printing p ON p.id=e.printing_id
  JOIN catalog_printing_display d ON d.printing_id=p.id WHERE h.owner_id=ANY(%s) AND l.name IN ('Binder 1','Binder 2') AND h.quantity>1 ORDER BY h.edition_id"""
ART = "(SELECT left(encode(sha256(convert_to(source_url,'UTF8')),'hex'),8) FROM art_object WHERE printing_id=p.id AND size='small'),p.public_ref::text"

DECK_LIST = """SELECT d.owner_id,d.edition_id::text,d.quantity::text,{ref} FROM deck_list_line d JOIN location l ON l.id=d.deck_id AND l.name='Deck 1'
  JOIN catalog_edition e ON e.id=d.edition_id JOIN catalog_printing p ON p.id=e.printing_id WHERE d.owner_id=ANY(%s) ORDER BY d.edition_id"""


def people(game):
    """Everything a flow asks a turn for, read once before anything is timed."""
    db = SQL[game]
    ids = [f'load-{n}' for n in ORDER]
    found = {}
    for n in ORDER:
        found[f'load-{n}'] = SimpleNamespace(n=n, id=f'load-{n}', cookie=cookie(n), place={}, held=[], listed=[], names=[], lines=[])
    for owner, name, place in db.execute('SELECT owner_id,name,id::text FROM location WHERE owner_id=ANY(%s)', [ids]):
        found[owner].place[name] = place
    for owner, place, *card, name in db.execute(CARDS_HELD.format(art=ART if game == 'pokemon' else 'NULL,NULL'), [ids]):
        if place == 'Binder 1':
            found[owner].listed.append(card)
        else:
            found[owner].held.append(card)
            found[owner].names.append(name)
    for owner, *line in db.execute(DECK_LIST.format(ref='p.public_ref' if game == 'pokemon' else 'NULL'), [ids]):
        found[owner].lines.append(line)
    for person in found.values():
        person.deck = person.place['Deck 1']
        person.edition, person.printing = person.held[1][:2]
        person.editions, person.printings = [row[0] for row in person.held], list({row[1]: 1 for row in person.held})
    if game == 'riftbound':
        return found
    one = lambda query: dict((row[0], row[1:]) for row in db.execute(query, [ids]))
    profiles = one('SELECT user_id,trader_id::text,handle,display_name FROM collector_profile WHERE user_id=ANY(%s)')
    invites = one('SELECT user_id,token FROM invite_link WHERE user_id=ANY(%s)')
    published = one('SELECT owner_id,token,version FROM deck_publication WHERE owner_id=ANY(%s) AND NOT revoked')
    loans = one("SELECT DISTINCT ON (borrower_id) borrower_id,id::text FROM loan WHERE borrower_id=ANY(%s) AND lender_handover_at IS NOT NULL AND state<>'closed' ORDER BY borrower_id,created_at")
    trades = one("SELECT DISTINCT ON (proposer_id) proposer_id,id::text FROM trade WHERE proposer_id=ANY(%s) AND state<>'closed' ORDER BY proposer_id,created_at")
    replaced = one("""SELECT DISTINCT ON (h.owner_id) h.owner_id,h.edition_id::text,r.replacement_edition_id::text FROM holding h JOIN location l ON l.id=h.location_id AND l.name='Binder 3'
      JOIN catalog_edition_replacement r ON r.edition_id=h.edition_id WHERE h.owner_id=ANY(%s) ORDER BY h.owner_id,h.edition_id""")
    for person in found.values():
        person.trader, person.handle, person.display_name = profiles[person.id]
        person.invite, = invites.get(person.id, [None])
        person.publication, person.version = published.get(person.id, [None, None])
        person.loan, = loans.get(person.id, [None])
        person.trade, = trades.get(person.id, [None])
        person.replaced = replaced.get(person.id)
    return found


def turns(game, count):
    """The same collectors with the same parameters, in the same order, for every block of this size."""
    everyone = PEOPLE[game]
    made = []
    for i, n in enumerate(ORDER[:count]):
        turn = copy.copy(everyone[f'load-{n}'])
        turn.i, turn.term = i, (TERMS if game == 'pokemon' else CARDS)[i % 10]
        turn.friend, turn.stranger = everyone[f'load-{1 + n % 100}'], everyone[f'load-{1 + (n + 49) % 100}']
        turn.me, turn.failed = turn, False
        made.append(turn)
    return made


# ---------------------------------------------------------------- sending

def cpu(side, game):
    used = {}
    for role, name in (('db', 'db'), ('api', API[game]), ('auth', 'auth'), ('web', 'web')):
        with open(CGROUPS[side][name]) as stat:
            used[role] = int(stat.readline().split()[1]) / 1000
    return used


def settled(side, game):
    """The CPU counters once the database and API are quiet: the API counts a request in the database after answering it."""
    before, calm, end = cpu(side, game), 0, time.monotonic() + 2
    while calm < 3 and time.monotonic() < end:
        time.sleep(.02)
        now = cpu(side, game)
        calm = calm + 1 if now['db'] + now['api'] - before['db'] - before['api'] < .5 else 0
        before = now
    return before


def block(step, side, game, ready, users):
    """Send one step for every turn, `users` at a time. Returns its results in the order of the turns."""
    calls = [(turn, request(step, turn)) for turn in ready]
    waiting = iter(calls)
    results = []

    def collector(_):
        connection = http.client.HTTPConnection(HOSTS[side], 8080, timeout=60)
        connection.connect()
        for turn, call in waiting:
            started = time.perf_counter()
            connection.request(*call)
            answer = connection.getresponse()
            body = answer.read()
            results.append((turn, answer, body, (time.perf_counter() - started) * 1000))
        connection.close()

    before, busy, started = settled(side, game), time.process_time(), time.monotonic()
    with ThreadPoolExecutor(users) as pool:
        list(pool.map(collector, range(users)))
    seconds, busy = time.monotonic() - started, time.process_time() - busy
    after = settled(side, game)
    times, errors = [], Counter()
    for turn, answer, body, ms in results:
        if answer.status == step.status:
            times.append(round(ms, 2))
            if step.to:
                setattr(turn, step.to, json.loads(body))
        else:
            turn.failed = True
            errors[str(answer.status)] += 1
            if sum(errors.values()) == 1:
                print(f'  {side} {step.method} {step.name}: {answer.status} for load-{turn.n}: {body[:300]!r}', file=sys.stderr)
    return {'n': len(results), 'ms': times, 'errors': errors, 'bytes': sum(len(body) for _, _, body, _ in results), 'seconds': round(seconds, 3),
            'driver_ms': round(busy * 1000, 1), 'cpu': {role: round(after[role] - before[role], 1) for role in after}}


def play(flow, side, count, users):
    """One round of a flow on one side: all its collectors take the first step, then all the second, so each step's CPU can be told apart."""
    db = SQL[flow.game]
    if flow.game == 'pokemon':
        db.execute('DELETE FROM handle_lookup_event')  # the hourly limits
    db.execute('DELETE FROM collection_import_start')
    everyone = turns(flow.game, count)
    for step in flow.steps:
        ready = [turn for turn in everyone if not turn.failed]
        if step.method == 'SQL':
            for turn in ready:
                db.execute(*step.call(turn))
        elif ready:
            yield step, block(step, side, flow.game, ready, users)


def shard_of(flows, shard, shards):
    """An even share of the flows, by how many requests they make."""
    share = [[0, []] for _ in range(shards)]
    for flow in sorted(flows, key=lambda flow: -len(flow.steps)):
        least = min(share, key=lambda part: part[0])
        least[0] += len(flow.steps)
        least[1].append(flow)
    return [flow for flow in flows if flow in share[shard - 1][1]]


def measure(options):
    # Reads come first, while the tables hold only what the seed wrote.
    for flow in sorted(options.flows, key=lambda flow: not flow.reads):
        slowest = 0
        for side in 'ab':
            for step, found in play(flow, side, 20, options.users):
                slowest = max(slowest, found['seconds'] / found['n'] if step.name else 0)
        # Within a write flow a collector and the stranger 50 further on change the same rows, so it never holds both.
        count = max(20, min(100 if flow.reads else 40, int(options.seconds / slowest)))
        for number in range(options.rounds):
            for order, side in enumerate('ab' if number % 2 == 0 else 'ba'):
                for step, found in play(flow, side, count, options.users):
                    if step.name:
                        print(json.dumps({'route': step.name, 'game': flow.game, 'side': side, 'round': number + 1, 'second': order, **found}), flush=True)
        print(f'{next(step.name for step in flow.steps if step.name)} x{count}', file=sys.stderr)


def seed(options):
    for game, flows in SEED.items():
        for steps in flows:
            for start in range(0, 100, 20):  # Friends lend to each other, so not everyone at once
                everyone = turns(game, 100)[start:start + 20]
                for step in steps:
                    found = block(step, 'b', game, everyone, 2)
                    if found['errors']:
                        sys.exit(f'The seed failed: {found["errors"]}')
        PEOPLE[game] = people(game)
        SQL[game].execute('VACUUM ANALYZE')


# ---------------------------------------------------------------- comparing answers

def ask(side, call):
    connection = http.client.HTTPConnection(HOSTS[side], 8080, timeout=60)
    connection.request(*call)
    answer = connection.getresponse()
    found = answer.status, answer.getheader('content-type'), answer.read()
    connection.close()
    return found


def same(name, step, turn, path=None):
    """Send one request to both sides. Returns the answer, or None when they differ."""
    method, was, body, headers = request(step, turn, 'identity')
    a, b = (ask(side, (method, path or was, body, headers)) for side in 'ab')
    differs = [part for part, x, y in zip(('status', 'content-type', 'body'), a, b) if x != y]
    line = {'check': name, 'path': path or was, 'collector': turn.id, 'status': a[0], 'differs': differs}
    if differs:
        at = next((i for i, (x, y) in enumerate(zip(a[2], b[2])) if x != y), min(len(a[2]), len(b[2])))
        line['a'], line['b'] = ([str(part) for part in side[:2]] + [side[2][max(0, at - 80):at + 80].decode('utf8', 'replace')] for side in (a, b))
        print(f'  differs: {line}', file=sys.stderr)
    print(json.dumps(line), flush=True)
    return None if differs else a


def check(options):
    for game, path in (('pokemon', '/api/health'), ('riftbound', '/api/riftbound/settings')):
        for side in 'ab':
            ask(side, ('GET', path, None, {'Cookie': cookie(1)}))
    everyone = turns('pokemon', 20), turns('riftbound', 20)
    skipped = set() if all(knows_card_filters(host) for host in ('riftbound-api', 'riftbound-api-b')) else set(CARD_FILTERS)
    for flow in options.flows:
        if not flow.reads:
            continue
        chosen = everyone[flow.game == 'riftbound']
        empty = copy.copy(chosen[0])  # asks for the first collector's things with an account that has none
        empty.id, empty.cookie = 'load-501', cookie(501)
        for turn in map(copy.copy, [*chosen, empty]):
            turn.me = turn
            for step in flow.steps:
                try:
                    base = request(step, turn)[1]
                    answer = same(step.name, step, turn)
                except (KeyError, AttributeError, TypeError, IndexError):  # an earlier step was refused, as it should be for an empty collector
                    break
                if answer and step.to and answer[0] == step.status:
                    setattr(turn, step.to, json.loads(answer[2]))
                follow = step.follow and turn.n in (1, 20) and turn.id != empty.id  # who own 2,000 and 10,000 Editions
                if follow:
                    pages(step, turn, base, answer)
                for other in step.check:
                    if other in skipped:
                        continue
                    other = other(turn) if callable(other) else other
                    path = other[1:] if other[0] == '!' else base.split('?')[0] + other
                    answer = same(step.name, step, turn, path)
                    if follow and '/collection/holdings' in path:
                        pages(step, turn, path, answer)
    if skipped:
        print(json.dumps({'skipped': f"{len(skipped)} variations of Riftbound's Collection filters (type, domain, energy and power): a side does not have them"}), flush=True)
    if options.shard == 1:
        for method, path, body, n, origin in REFUSED:
            step = SimpleNamespace(method=method, who='me' if n else None, origin=origin, call=lambda t, path=path, body=body: (path, body))
            turn = SimpleNamespace(me=SimpleNamespace(cookie=cookie(1)), id=f'load-{n}' if n else 'nobody')
            same('refused', step, turn)


def knows_card_filters(host):
    connection = http.client.HTTPConnection(host, 8000, timeout=60)
    connection.request('GET', '/openapi.json')
    route = json.loads(connection.getresponse().read())['paths']['/api/collection/holdings']['get']
    connection.close()
    return 'energy_min' in {parameter['name'] for parameter in route['parameters']}


def pages(step, turn, path, answer):
    for _ in range(60):
        body = json.loads(answer[2]) if answer and answer[0] == 200 else {}
        more = next(((key[5:], value) for key, value in body.items() if key.startswith('next_') and value), None)
        if not more:
            return
        base = re.sub(rf'[?&]{more[0]}=[^&]*', '', path)
        answer = same(step.name, step, turn, f'{base}{"&" if "?" in base else "?"}{more[0]}={urllib.parse.quote(str(more[1]))}')


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('command', choices=('seed', 'measure', 'check'))
    parser.add_argument('--users', type=int, default=2)
    parser.add_argument('--rounds', type=int, default=5)
    parser.add_argument('--seconds', type=float, default=1)
    parser.add_argument('--shard', type=int, default=1)
    parser.add_argument('--shards', type=int, default=1)
    parser.add_argument('--only', default='')
    options = parser.parse_args()
    options.flows = shard_of([flow for flow in FLOWS if any(step.name and re.search(options.only, step.name) for step in flow.steps)], options.shard, options.shards)
    {'seed': seed, 'measure': measure, 'check': check}[options.command](options)


def cgroup(container):
    """A container's CPU counter, wherever this Docker keeps it."""
    for path in (f'/cgroup/docker/{container}', f'/cgroup/system.slice/docker-{container}.scope'):
        if os.path.exists(path):
            return f'{path}/cpu.stat'
    sys.exit('No cgroup of the load-test containers is readable; the comparison needs cgroup v2.')


if __name__ == '__main__':
    CGROUPS = {side: {name: cgroup(container) for name, container in found.items()} for side, found in json.loads(os.environ['CONTAINERS']).items()}
    PEOPLE = {game: people(game) for game in SQL}
    main()
