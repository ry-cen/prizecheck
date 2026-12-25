"""Merge the JSON lines of `load_test.py routes`, from one machine or several, into one Markdown table."""
import json
from collections import Counter, defaultdict
from statistics import median

ROLES = ('db', 'api', 'auth', 'web')
# What the comparison does not measure, and why. The report ends with this list.
LEFT_OUT = {
    'signing in, email codes and what a provider sends back (the rest of /auth/*)': 'needs a real provider or an inbox, and is limited on purpose',
    'owner and admin routes, except the catalog-runs request every collector sends': "not a collector's",
    'GET /api/scanner/fingerprints/{sha256}': 'only sends a stored file',
    'GET /api/collection, /api/locations*, /api/holdings/{location_id}, POST /api/holdings, /api/decks/{id}/contents, deck-list/lines, '
    'deck-list/printings, attribute-reports, single reports, DELETE /api/moves/manifests/{id}, traders/{id}/unblock; Riftbound collection/sets and left-out.csv': 'no web screen calls them',
    'the older addresses without /pokemon (/api/catalog/*, /api/want-list, /api/collection-imports and so on)': 'the same code as the ones measured',
}


def percentile(values, share):
    """The nearest-rank percentile, as in scripts/request_stats.py."""
    ordered = sorted(values)
    return ordered[max(0, -int(-share * len(ordered) // 1) - 1)]


def typical(lines):
    """Each request's median time over the rounds, when every round sent the same ones."""
    rounds = [line['ms'] for line in lines]
    return [median(times) for times in zip(*rounds)] if len({len(times) for times in rounds}) == 1 else [ms for times in rounds for ms in times]


def figures(lines):
    """One side's times and CPU per request over several blocks, or None when nothing succeeded. The largest collectors are exactly
    one request in twenty, so one stray slow answer would move a plain p95 (`raw_p95`) from the slowest of the others to the fastest
    of them. `p95` takes each request's median over the rounds first."""
    times, large = ([ms for line in lines for ms in line[key]] for key in ('ms', 'large_ms'))
    if not times:
        return None
    sent = sum(line['n'] for line in lines)
    found = {'p50': percentile(times, .5), 'p95': percentile(typical(lines), .95), 'raw_p95': percentile(times, .95), 'bytes': sum(line['bytes'] for line in lines) / sent}
    if large:
        found.update(large_p50=percentile(large, .5), large_p95=percentile(large, .95))
    found.update({role: sum(line['cpu'][role] for line in lines) / sent for role in ROLES})
    found['cpu'] = sum(found[role] for role in ROLES)
    return found


def change(a, b, key):
    return 100 * (b[key] / a[key] - 1) if a[key] else 0


def merge(lines):
    """One row per route. Each machine is compared with itself first; a row gives the median machine and the range. A row whose
    sides did not do the same work has no `change`, only the reason in `notes`."""
    routes = defaultdict(list)
    for line in lines:
        if 'route' in line:
            routes[line['game'], line['route']].append(line)
    rows = []
    for (game, route), found in routes.items():
        def pairs(key):
            groups = defaultdict(lambda: {'a': [], 'b': []})
            for line in found:
                groups[key(line)][line['side']].append(line)
            return list(groups.values())
        machines, rounds = pairs(lambda line: line['machine']), pairs(lambda line: (line['machine'], line['round']))
        notes = []
        for side in 'ab':
            errors = defaultdict(int)
            for line in found:
                for status, count in line['errors'].items() if line['side'] == side else ():
                    errors[status] += count
            if errors:
                notes.append(f"{side.upper()} failed: {', '.join(f'{status} x{count}' for status, count in sorted(errors.items()))}")
        if any(sum(line['n'] for line in pair['a']) != sum(line['n'] for line in pair['b']) for pair in rounds):
            notes.append('the sides sent different numbers of requests')
        late = sum(not line['settled'] for line in found)
        if late:
            notes.append(f'background work still running around {late} of {len(found)} blocks')
        gave_up = {side: sum(line.get('gave_up', 0) for line in found if line['side'] == side) for side in 'ab'}
        if max(gave_up.values()) > .01 * sum(line['n'] for line in found) / 2:  # an answer cut short looks fast
            notes.append(f"answers that ran out of time and left something out: A {gave_up['a']}, B {gave_up['b']}")
        row = {'game': game, 'route': route, 'machines': len(machines), 'n': {side: sum(line['n'] for line in found if line['side'] == side) for side in 'ab'}, 'notes': notes}
        machines, rounds = ([(figures(pair['a']), figures(pair['b'])) for pair in group] for group in (machines, rounds))
        done = [pair for pair in machines if all(pair)]
        if done:
            row.update({side: {key: median(pair[i][key] for pair in done) for key in done[0][0]} for i, side in enumerate('ab')})
        if not notes:
            row['change'] = {key: median(change(*pair, key) for pair in machines) for key in ('p50', 'p95', 'raw_p95', 'cpu', *(['large_p50', 'large_p95'] if 'large_p50' in row['a'] else []))}
            row['spread'] = {name: (min(values), max(values)) for name, values in (
                ('machines', [change(*pair, 'p50') for pair in machines]), ('rounds', [change(*pair, 'p50') for pair in rounds]))}
            if abs(change(row['a'], row['b'], 'bytes')) > 1:
                notes.append('the answers differ in size')
        if median(line['driver_ms'] / 1000 / max(line['seconds'], .001) for line in found) > .5:
            notes.append("over half of these times is the driver's own work")
        rows.append(row)
    return rows


def unsound(line):
    """Whether an answer shows nothing, even when both sides gave it: a wrong status, or a server error where any other will do."""
    return line['status'] != line['expected'] if line['expected'] else line['status'] >= 500


def lost(lines, everything=None, repeats=1):
    """What should have been measured or compared and was not. `everything` is the names of (all routes, all reads) when the lines
    should hold the whole comparison; otherwise it is what each machine set out to do."""
    planned, blocks, wanted = {'measure': [], 'check': []}, defaultdict(int), defaultdict(int)
    for line in lines:
        if 'plan' in line:
            planned[line['plan']] += line['routes']
            for route in line['routes'] if line['plan'] == 'measure' else ():
                wanted[route, line['machine']] += line['rounds']
        elif 'route' in line:
            blocks[line['route'], line['machine'], line['side']] += 1
    routes, reads = everything or (planned['measure'], planned['check'])
    whole = Counter(route for (route, machine), rounds in wanted.items() if all(blocks[route, machine, side] == rounds for side in 'ab'))
    compared = {line['check'] for line in lines if 'check' in line and (line['expected'] or line['check'] == 'refused') and not unsound(line)}
    return [f'{route}: measured in full on {whole[route]} of {repeats} machine(s)' for route in dict.fromkeys(routes) if whole[route] < repeats] + [
        f'{read}: answers never compared' for read in dict.fromkeys(reads) if read not in compared]


def row_of(*cells):
    return '| ' + ' | '.join(str(cell) for cell in cells) + ' |'


def head_of(names, words):
    """A table's first two lines; the first and last `words` columns hold text and the others numbers."""
    return [row_of(*names), '|' + ''.join('---|' if i < words[0] or i >= len(names) - words[1] else '---:|' for i in range(len(names)))]


def table(lines, missing=()):
    rows = merge(lines)
    good = [row for row in rows if 'change' in row]
    times = [line for line in lines if 'route' in line]
    checks = [line for line in lines if 'check' in line]
    commits = next((line['commit'] for line in lines), {'a': '-', 'b': '-'})
    out = [f"A is {commits['a'][:8]} and B is {commits['b'][:8]}. {len({line['machine'] for line in lines})} machine(s)."]
    out += [f'**{note}**' for note in sorted({note for line in lines for note in line['notes']})]
    if missing:
        out += ['', f'**Missing ({len(missing)}). This is not the whole comparison:**', '', *(f'- {name}' for name in missing)]
    percent = lambda row, key: f"{row['change'][key]:+.0f}%" if key in row.get('change', ()) else '-'
    number = lambda row, side, key, scale=1: f'{row[side][key] / scale:.1f}' if key in row.get(side, ()) else '-'
    if times:
        out += ['', f'{len(good)} of {len(rows)} routes can be compared. Times are ms at the client; db, api, auth and web are CPU ms per request; a minus means B is faster or cheaper. p95 takes the median of the rounds for each request first; raw p95 is over every request. CPU includes the one extra request that ends each block, on both sides, which can shift a change slightly.', '',
                *head_of(['Game', 'Route', *(f'{side} {name}' for side in 'AB' for name in ('n', 'kB', 'p50', 'p95', *ROLES)),
                          'p50 change', 'p95 change', 'raw p95 change', 'CPU change', 'p50 by machine', 'p50 by round', 'Notes'], (2, 1))]
        for row in rows:
            sides = [cell for side in 'ab' for cell in (row['n'][side], number(row, side, 'bytes', 1024), *(number(row, side, key) for key in ('p50', 'p95', *ROLES)))]
            spreads = ['{:+.0f} to {:+.0f}'.format(*row['spread'][key]) if 'spread' in row else '-' for key in ('machines', 'rounds')]
            out.append(row_of(row['game'], row['route'], *sides, *(percent(row, key) for key in ('p50', 'p95', 'raw_p95', 'cpu')), *spreads, '; '.join(row['notes'])))
        out += ['', 'Collectors with 10,000 Editions are one in twenty above, so p95 can miss them. On their own:', '',
                *head_of(['Game', 'Route', 'A p50', 'A p95', 'B p50', 'B p95', 'p50 change', 'p95 change'], (2, 0))]
        out += [row_of(row['game'], row['route'], *(number(row, side, key) for side in 'ab' for key in ('large_p50', 'large_p95')),
                       *(percent(row, key) for key in ('large_p50', 'large_p95'))) for row in rows]
        out.append('')
        for key, name in (('p50', 'p50'), ('p95', 'p95'), ('raw_p95', 'raw p95'), ('cpu', 'CPU per request'), ('large_p50', "p50 of the 10,000-Edition collectors")):
            values = [row['change'][key] for row in good if key in row['change']]
            if values:
                sizes = [abs(value) for value in values]
                out.append(f'- {name}: the median route changed {median(values):+.1f}%; half the routes changed by {median(sizes):.1f}% or less, 90% by {percentile(sizes, .9):.1f}% or less.')
        busy = [line['driver_ms'] / 1000 / line['seconds'] for line in times if line['seconds']]
        out.append(f'- The driver can use one CPU. It used {100 * median(busy):.0f}% of it in the median block and {100 * max(busy):.0f}% at most. A route where that is over 50% says so.')
        out.append(f"- Requests that failed: {sum(sum(line['errors'].values()) for line in times)}. They are not in the times, and their routes have no change.")
    out += [f"- {line['side'].upper()} failed while {line['outside']}: {line['errors']}" for line in lines if 'outside' in line]
    if checks:
        wrong = [line for line in checks if line['differs'] or unsound(line)]
        statuses = Counter(str(line['status']) for line in checks)
        out += ['', f"Answers: {len(checks)} requests sent to both sides ({', '.join(f'{status} x{count}' for status, count in sorted(statuses.items()))}), "
                    f"{sum(bool(line['differs']) for line in checks)} answered differently, {sum(map(unsound, checks))} not answered as they should be. Only reads are compared; writes are checked by status.", '']
        gave_up = {side: sum(line.get('gave_up', {}).get(side, 0) for line in checks) for side in 'ab'}
        if any(gave_up.values()):
            out += [f"Price reads that ran out of time and were asked again: A {gave_up['a']}, B {gave_up['b']}. More on one side may mean that side is slower.", '']
        seen = Counter()
        for line in wrong:
            seen[line['check']] += 1
            if seen[line['check']] > 3:
                continue
            out.append(f"- {line['check']}: `{line['path']}` as {line['collector']}, {line['status']}. {', '.join(line['differs']) or 'The same on both sides'}")
            out += [f'  - {name} `{text}`' for name, text in (('A', line.get('a')), ('B', line.get('b')), ('Answer', line.get('answer'))) if text]
        out += [f'- {name}: {count - 3} more like these.' for name, count in seen.items() if count > 3]
    out += [f'- Not compared: {text}.' for text in sorted({line['skipped'] for line in lines if 'skipped' in line})]
    out += ['', 'Not measured:', '', *(f'- {name}: {why}' for name, why in LEFT_OUT.items())]
    return '\n'.join(out)


def read(paths):
    return [json.loads(line) for path in paths for line in open(path)]


def failed(lines):
    """Whether any request failed, any two answers differed or any block's CPU could not be told apart."""
    return any(line.get('errors') or line.get('settled') is False or line.get('differs') or 'check' in line and unsound(line) for line in lines)
