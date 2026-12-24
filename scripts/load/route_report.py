"""Merge the JSON lines of `load_test.py routes`, from one machine or several, into one Markdown table."""
import json
from collections import defaultdict
from statistics import median

ROLES = ('db', 'api', 'auth', 'web')
# What the comparison does not measure, and why. The report ends with this list.
LEFT_OUT = {
    'sign-in, sign-out, codes and linking (/auth/* except session, methods, sign-ins and riftbound)': 'limited and slowed down on purpose',
    'owner and admin routes, except the catalog-runs request every collector sends': "not a collector's",
    'GET /api/scanner/fingerprints/{sha256}': 'only sends a stored file',
    'GET /api/collection, /api/locations*, /api/holdings/{location_id}, POST /api/holdings, /api/decks/{id}/contents, deck-list/lines, '
    'deck-list/printings, attribute-reports, single reports, DELETE /api/moves/manifests/{id}, traders/{id}/unblock; Riftbound collection/sets and left-out.csv': 'no web screen calls them',
    'the older addresses without /pokemon (/api/catalog/*, /api/want-list, /api/collection-imports and so on)': 'the same code as the ones measured',
    'POST /api/loans/{id}/written-off': 'needs a written-off Loan both collectors still hold; the write-off itself is measured',
}


def percentile(values, share):
    """The nearest-rank percentile, as in scripts/request_stats.py."""
    ordered = sorted(values)
    return ordered[max(0, -int(-share * len(ordered) // 1) - 1)]


def figures(lines):
    """One side's times and CPU per request over several blocks, or None when nothing succeeded."""
    times = [ms for line in lines for ms in line['ms']]
    if not times:
        return None
    sent = sum(line['n'] for line in lines)
    found = {'p50': percentile(times, .5), 'p95': percentile(times, .95), 'bytes': sum(line['bytes'] for line in lines) / sent}
    found.update({role: sum(line['cpu'][role] for line in lines) / sent for role in ROLES})
    found['cpu'] = sum(found[role] for role in ROLES)
    return found


def change(a, b, key):
    return 100 * (b[key] / a[key] - 1) if a and b and a[key] else None


def merge(lines):
    """One row per route. Each machine is compared with itself first; a row gives the median machine and the range."""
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
            return [pair for pair in ((figures(group['a']), figures(group['b'])) for group in groups.values()) if all(pair)]
        machines, rounds = pairs(lambda line: line['machine']), pairs(lambda line: (line['machine'], line['round']))
        errors = {side: defaultdict(int) for side in 'ab'}
        for line in found:
            for status, count in line['errors'].items():
                errors[line['side']][status] += count
        row = {'game': game, 'route': route, 'machines': len(machines), 'n': sum(line['n'] for line in found if line['side'] == 'a'),
               'errors': {side: dict(count) for side, count in errors.items() if count}}
        if machines:
            row.update({side: {key: median(pair[i][key] for pair in machines) for key in machines[0][0]} for i, side in enumerate('ab')})
            row['change'] = {key: median(change(*pair, key) for pair in machines) for key in ('p50', 'p95', 'cpu')}
            row['spread'] = {name: (min(values), max(values)) for name, values in (
                ('machines', [change(*pair, 'p50') for pair in machines]), ('rounds', [change(*pair, 'p50') for pair in rounds]))}
        rows.append(row)
    return rows


def table(lines):
    rows = merge(lines)
    good = [row for row in rows if 'change' in row]
    times = [line for line in lines if 'route' in line]
    checks = [line for line in lines if 'check' in line]
    out = []
    if times:
        sides = {side: sorted({line['commit'][side][:8] for line in times}) for side in 'ab'}
        out += [f"A is {', '.join(sides['a'])} and B is {', '.join(sides['b'])}. {len({line['machine'] for line in times})} machine(s), {len(good)} routes. "
                'Times are ms at the client; db, api, auth and web are CPU ms per request; a minus means B is faster or cheaper.', '',
                '| Game | Route | n | kB | A p50 | A p95 | A db | A api | A auth | A web | B p50 | B p95 | B db | B api | B auth | B web '
                '| p50 change | p95 change | CPU change | p50 by machine | p50 by round | Errors |', '|---|---|' + '---:|' * 19 + '---|']
        for row in rows:
            if 'change' not in row:
                out.append(f"| {row['game']} | {row['route']} | {row['n']} |" + ' |' * 18 + f" {row['errors']} |")
                continue
            sides = [f"{row[side][key]:.1f}" for side in 'ab' for key in ('p50', 'p95', *ROLES)]
            changes = [f"{row['change'][key]:+.0f}%" for key in ('p50', 'p95', 'cpu')]
            spreads = ['{:+.0f} to {:+.0f}'.format(*row['spread'][key]) for key in ('machines', 'rounds')]
            out.append('| ' + ' | '.join([row['game'], row['route'], str(row['n']), f"{row['a']['bytes'] / 1024:.1f}", *sides, *changes, *spreads, str(row['errors'] or '')]) + ' |')
        out.append('')
        for key, name in (('p50', 'p50'), ('p95', 'p95'), ('cpu', 'CPU per request')):
            values = [row['change'][key] for row in good]
            if values:
                sizes = [abs(value) for value in values]
                out.append(f'- {name}: the median route changed {median(values):+.1f}%; half the routes changed by {median(sizes):.1f}% or less, 90% by {percentile(sizes, .9):.1f}% or less.')
        busy = [line['driver_ms'] / 1000 / line['seconds'] for line in times if line['seconds']]
        out.append(f'- The driver used {100 * median(busy):.0f}% of one CPU in the median block and {100 * max(busy):.0f}% at most; it has two.')
        out.append(f"- Requests with a wrong status: {sum(sum(line['errors'].values()) for line in times)}. They are not in the times.")
    if checks:
        wrong = [line for line in checks if line['differs']]
        out += ['', f'Answers: {len(checks)} requests sent to both sides, {len(wrong)} answered differently.']
        out += [f"- {line['check']}: `{line['path']}` as {line['collector']}, {', '.join(line['differs'])}\n  - A `{line['a']}`\n  - B `{line['b']}`" for line in wrong[:40]]
    out += [f'Not compared: {text}.' for text in sorted({line['skipped'] for line in lines if 'skipped' in line})]
    out += ['', 'Not measured:', *(f'- {name}: {why}' for name, why in LEFT_OUT.items())]
    return '\n'.join(out)


def read(paths):
    return [json.loads(line) for path in paths for line in open(path)]


def failed(lines):
    """Whether any request got a wrong status or any two answers differed."""
    return any(line.get('errors') or line.get('differs') for line in lines)
