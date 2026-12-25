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
from steady import GAVE_UP, steady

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
        turn.i, turn.term = i, urllib.parse.quote((TERMS if game == 'pokemon' else CARDS)[i % 10])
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


def fetch(host, port, *call):
    connection = http.client.HTTPConnection(host, port, timeout=60)
    connection.request(*call)
    answer = connection.getresponse()
    body = answer.read()
    connection.close()
    return answer, body


def api_of(side, game):
    return API[game] + ('-b' if side == 'b' else '')


def quiet(side, game, end):
    """The CPU counters once the database and API have nothing left to do, and whether that was before `end`."""
    before, calm = cpu(side, game), 0
    while calm < 3 and time.monotonic() < end:
        time.sleep(.02)
        now = cpu(side, game)
        calm = calm + 1 if now['db'] + now['api'] - before['db'] - before['api'] < .5 else 0
        before = now
    return before, calm == 3


def settled(side, game):
    """The CPU counters once a block's background work is done too, and whether it was. An API counts its requests in the database
    after answering them, in order, and may collect them first. So one last request goes straight to it, for an address no flow
    asks for: when that one is in the database, so are the others."""
    counted = lambda: SQL[game].execute("SELECT coalesce(sum(requests),0) FROM request_latency_hour WHERE route='(no route)'").fetchone()[0]
    seen, end = counted(), time.monotonic() + 5
    fetch(api_of(side, game), 8000, 'GET', '/api/nothing')
    while counted() == seen:
        if time.monotonic() > end:
            return cpu(side, game), False
        time.sleep(.25)  # few enough looks that a side which counts later isn't charged for being watched longer
    return quiet(side, game, end)


def send(step, side, ready, users):
    """Send one step for every turn, `users` at a time. Returns how long it took, the driver's own CPU seconds and each answer."""
    waiting = iter([(turn, request(step, turn)) for turn in ready])
    answers = []

    def collector(_):
        connection = http.client.HTTPConnection(HOSTS[side], 8080, timeout=60)
        connection.connect()
        for turn, call in waiting:
            started = time.perf_counter()
            connection.request(*call)
            answer = connection.getresponse()
            body = answer.read()
            ms = (time.perf_counter() - started) * 1000
            address = answer.getheader('location') or ''
            answers.append((turn, answer.status if address.startswith(step.goes) else f'{answer.status} to {address[:80]}', body, ms))
        connection.close()

    started, busy = time.monotonic(), time.process_time()
    with ThreadPoolExecutor(users) as pool:
        list(pool.map(collector, range(users)))
    return time.monotonic() - started, time.process_time() - busy, answers


def received(step, side, answers):
    """Keep what later steps need. Returns how many answers had each wrong status; those turns take no further step."""
    errors = Counter()
    for turn, status, body, _ in answers:
        if status != step.status:
            turn.failed = True
            errors[str(status)] += 1
            if errors.total() == 1:
                print(f'  {side} {step.method} {step.name}: {status} for load-{turn.n}: {body[:300]!r}', file=sys.stderr)
        elif step.to:
            setattr(turn, step.to, json.loads(body))
    return errors


def block(step, side, game, ready, users):
    """Send one step for every turn and measure it. Times are in the order of the turns, which is the same in every round."""
    before, calm = quiet(side, game, time.monotonic() + 2)
    seconds, busy, answers = send(step, side, ready, users)
    after, done = settled(side, game)
    answers.sort(key=lambda answer: answer[0].i)
    times = [(turn, round(ms, 2)) for turn, status, _, ms in answers if status == step.status]
    return {'n': len(answers), 'ms': [ms for _, ms in times], 'large_ms': [ms for turn, ms in times if turn.n % 20 == 0], 'settled': calm and done,
            'errors': received(step, side, answers), 'gave_up': sum(GAVE_UP in body for _, _, body, _ in answers), 'bytes': sum(len(body) for _, _, body, _ in answers), 'seconds': round(seconds, 3),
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
        else:
            found = block(step, side, flow.game, ready, users)
            if len(ready) < count:  # so the other side sent more than this one
                found['errors']['not sent'] = count - len(ready)
            yield step, found


def shard_of(flows, shard, shards):
    """An even share of the flows, by how many requests they make."""
    share = [[0, []] for _ in range(shards)]
    for flow in sorted(flows, key=lambda flow: -len(flow.steps)):
        least = min(share, key=lambda part: part[0])
        least[0] += len(flow.steps)
        least[1].append(flow)
    return [flow for flow in flows if flow in share[shard - 1][1]]


def say(**line):
    print(json.dumps(line), flush=True)


def named(flows):
    return [step.name for flow in flows for step in flow.steps if step.name]


def play_once(options, flow, side, count, **about):
    """Play a flow and say what was measured if this is a round; otherwise only what went wrong. Returns its slowest seconds per request."""
    slowest = 0
    for step, found in play(flow, side, count, options.users):
        if step.name:
            slowest = max(slowest, found['seconds'] / max(1, found['n']))
        if step.name and about:
            say(route=step.name, game=flow.game, side=side, **about, **found)
        elif found['errors']:
            say(outside=f'{"warming up" if step.name else "preparing"} {step.name or named([flow])[0]}', side=side, errors=found['errors'])
    return slowest


def measure(options):
    say(plan='measure', routes=named(options.flows), rounds=options.rounds)
    for side in 'ab':
        for game in API:
            if not settled(side, game)[1]:
                sys.exit(f'{api_of(side, game)} never counted a request in the database, so its background work cannot be told apart.')
    # Reads come first, while the tables hold only what the seed wrote. All are asked once before any is measured: a new process
    # gets faster over its first thousands of requests, and the side that always starts would look slower.
    for reads in (True, False):
        flows = [flow for flow in options.flows if flow.reads == reads]
        slowest = [min(play_once(options, flow, side, 20) for side in 'ab') for flow in flows]
        for flow, seconds in zip(flows, slowest):
            # Whole twenties, so every block holds the same mix of collectors. Within a write flow a collector and the stranger
            # 50 further on change the same rows, so it never holds both.
            count = 20 * max(1, min(5 if reads else 2, round(options.seconds / seconds / 20)))
            for side in 'ab':  # what a block asks for, both sides have been asked before
                play_once(options, flow, side, count)
            for number in range(options.rounds):
                for order, side in enumerate('ab' if number % 2 == 0 else 'ba'):
                    if WARM:
                        play_once(options, flow, side, count)
                    play_once(options, flow, side, count, round=number + 1, second=order)
            print(f'{named([flow])[0]} x{count}', file=sys.stderr)


def seed(options):
    for game, flows in SEED.items():
        for steps in flows:
            for start in range(0, 100, 20):  # Friends lend to each other, so not everyone at once
                everyone = turns(game, 100)[start:start + 20]
                for step in steps:
                    errors = received(step, 'b', send(step, 'b', everyone, 2)[-1])
                    if errors:
                        sys.exit(f'The seed failed: {errors}')
        PEOPLE[game] = people(game)
        SQL[game].execute('VACUUM ANALYZE')


# ---------------------------------------------------------------- comparing answers

WARM = False  # the sides differ in code that Format results are saved under, so neither uses what the other saved
TRIES = 3
PARTS = 'status', 'content-type', 'location', 'cache-control', 'content-disposition', 'body'


def own_cursors(path):
    """Whether each side needs its own cursors here: a Catalog cursor names the Format code that made it."""
    return WARM and path.split('?')[0] == '/api/pokemon/catalog/editions'


def ask(side, call):
    """One side's answer, and how many before it gave up on a price read. A busy machine makes either side do that, so ask again,
    but the report counts them: a side that does it more often is slower."""
    if WARM and 'cheaper=true' in call[1]:  # leaves out what only a Catalog page brings up to date, after the other side's code saved its own
        fetch(HOSTS[side], 8080, 'GET', '/api/pokemon/catalog/editions', None, call[3])
    for gave_up in range(TRIES):
        answer, body = fetch(HOSTS[side], 8080, *call)
        if GAVE_UP not in body:
            break
    else:
        gave_up = TRIES
    return (answer.status, *(answer.getheader(name) for name in PARTS[1:-1]), body), gave_up


def same(name, step, turn, path=None, expected=None):
    """Send one request to both sides, say whether they answer alike, and return both answers. `path` may hold one for each
    side. `expected` is the status A's must have, for the requests that show something only when they succeed."""
    method, was, body, headers = request(step, turn, 'identity')
    paths = path if isinstance(path, dict) else dict.fromkeys('ab', path or was)
    answers, gave_up = zip(*(ask(side, (method, paths[side], body, headers)) for side in 'ab'))
    a, b = ((*answer[:-1], steady(answer[-1], own_cursors(paths['a']))) for answer in answers)
    line = {'check': name, 'path': paths['a'], 'collector': turn.id, 'expected': expected, 'status': a[0], 'differs': [part for part, x, y in zip(PARTS, a, b) if x != y], 'gave_up': dict(zip('ab', gave_up))}
    if a[0] >= 400:
        line['answer'] = a[-1][:160].decode('utf8', 'replace')
    if line['differs']:
        at = next((i for i, (x, y) in enumerate(zip(a[-1], b[-1])) if x != y), min(len(a[-1]), len(b[-1])))
        line['a'], line['b'] = ([str(part) for part in side[:-1]] + [side[-1][max(0, at - 80):at + 80].decode('utf8', 'replace')] for side in (a, b))
    say(**line)
    if min(gave_up) == TRIES:
        say(skipped=f"{paths['a']} as {turn.id} in full: both sides ran out of time every time")
    return answers


def check(options):
    say(plan='check', routes=named(flow for flow in options.flows if flow.reads) + ['refused'] * (options.shard == 1))
    for game, path in (('pokemon', '/api/health'), ('riftbound', '/api/riftbound/settings')):
        for side in 'ab':
            ask(side, ('GET', path, None, {'Cookie': cookie(1)}))
    everyone = turns('pokemon', 20), turns('riftbound', 20)
    skipped = set() if all(knows_card_filters(side) for side in 'ab') else set(CARD_FILTERS)
    for flow in options.flows:
        if not flow.reads:
            continue
        chosen = everyone[flow.game == 'riftbound']
        empty = copy.copy(chosen[0])  # asks for the first collector's things with an account that has none
        empty.id, empty.cookie = 'load-501', cookie(501)
        for turn in map(copy.copy, [*chosen, empty]):
            turn.me, real = turn, turn.id != empty.id
            for step in flow.steps:
                try:
                    base = request(step, turn)[1]
                except (KeyError, AttributeError, TypeError, IndexError) as error:  # something this step needs is not there
                    if real:  # an empty collector is refused the earlier step, as it should be
                        say(check=step.name, path='', collector=turn.id, expected=step.status, status=None, differs=[], answer=f'not asked: {error!r}')
                    break
                answers = same(step.name, step, turn, expected=step.status if real else None)
                if step.to and answers[0][0] == step.status:
                    setattr(turn, step.to, json.loads(answers[0][-1]))
                follow = step.follow and turn.n in (1, 20) and real  # who own 2,000 and 10,000 Editions
                if follow:
                    pages(step, turn, base, answers)
                for other in step.check:
                    if other in skipped:
                        continue
                    other = other(turn) if callable(other) else other
                    path = other[1:] if other[0] == '!' else base.split('?')[0] + other
                    answers = same(step.name, step, turn, path)
                    if follow and '/collection/holdings' in path:
                        pages(step, turn, path, answers)
    if skipped:
        say(skipped=f"{len(skipped)} variations of Riftbound's Collection filters (type, domain, energy and power): a side does not have them")
    if options.shard == 1:
        for method, path, body, n, origin in REFUSED:
            step = SimpleNamespace(method=method, who='me' if n else None, origin=origin, call=lambda t, path=path, body=body: (path, body))
            turn = SimpleNamespace(me=SimpleNamespace(cookie=cookie(1)), id=f'load-{n}' if n else 'nobody')
            same('refused', step, turn)


def knows_card_filters(side):
    route = json.loads(fetch(api_of(side, 'riftbound'), 8000, 'GET', '/openapi.json')[1])['paths']['/api/collection/holdings']['get']
    return 'energy_min' in {parameter['name'] for parameter in route['parameters']}


def next_page(answer):
    body = json.loads(answer[-1]) if answer[0] == 200 else {}
    found = body.items() if isinstance(body, dict) else ()  # Loans and Trades are plain lists, without pages
    return next(((key[5:], str(value)) for key, value in found if key.startswith('next_') and value), None)


def pages(step, turn, path, answers, most=60):
    """Ask both sides for every further page with A's cursor, or each with its own where neither takes the other's."""
    for page in range(most + 1):
        more = [next_page(answer) for answer in (answers if own_cursors(path) else answers[:1])]
        if not all(more):  # if only one side has a next page, `same` has said so
            return
        if page == most:
            return say(skipped=f'{path} as {turn.id} after its first {most} pages')
        base = re.sub(rf'[?&]{more[0][0]}=[^&]*', '', path)
        paths = [f'{base}{"&" if "?" in base else "?"}{name}={urllib.parse.quote(cursor)}' for name, cursor in more]
        answers = same(step.name, step, turn, {'a': paths[0], 'b': paths[-1]}, expected=200)


def main():
    global WARM
    parser = argparse.ArgumentParser()
    parser.add_argument('command', choices=('seed', 'measure', 'check'))
    parser.add_argument('--users', type=int, default=2)
    parser.add_argument('--rounds', type=int, default=6)
    parser.add_argument('--seconds', type=float, default=1)
    parser.add_argument('--shard', type=int, default=1)
    parser.add_argument('--shards', type=int, default=1)
    parser.add_argument('--only', default='')
    parser.add_argument('--warm', action='store_true')
    options = parser.parse_args()
    WARM = options.warm
    options.flows = shard_of([flow for flow in FLOWS if any(step.name and re.search(options.only, step.name) for step in flow.steps)], options.shard, options.shards)
    if not options.flows:
        sys.exit('No route matches, or fewer flows match than there are shards.')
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
