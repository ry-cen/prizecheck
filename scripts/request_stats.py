"""Response times and failures from the request log (docs/operations/request-metrics.md).

Reads container logs on stdin and prints, per route, how many requests, p50, p95, p99 and the slowest in milliseconds.
A `gateway` request the API could not name (it failed or was abandoned) takes the route from the API's line with the same
id. Requests the collector abandoned have no real response time: they are counted, but left out of the times. Lines that
are not request lines are skipped, so a whole `docker compose logs` can be piped in:

  prizecheck-deploy.sh compose logs --no-color --since 24h api auth | python3 scripts/request_stats.py

`gateway` times are what collectors wait for (their own connection apart); `api` times are inside the API alone.
"""
import argparse
import json
import sys
from collections import defaultdict


def read(lines):
    for line in lines:
        start = line.find('{"at":')
        if start < 0:
            continue
        try:
            entry = json.loads(line[start:])
        except ValueError:
            continue  # a line cut short by log rotation
        if {'service', 'route', 'status', 'ms'} <= entry.keys():
            yield entry


def with_routes(entries):
    """The entries, each `(api)` gateway line renamed from the API line that shares its id."""
    entries = list(entries)
    named = {entry['id']: entry['route'] for entry in entries if entry['service'] == 'api' and 'id' in entry}
    for entry in entries:
        found = named.get(entry.get('id'))
        if found and entry['service'] == 'gateway' and entry['route'].endswith('(api)'):
            riftbound = entry['route'].endswith('/api/riftbound (api)')
            entry['route'] = found.replace(' /api/', ' /api/riftbound/', 1) if riftbound else found
    return entries


def percentile(ordered, share):
    """The nearest-rank percentile of a sorted list."""
    return ordered[max(0, -int(-share * len(ordered) // 1) - 1)]


def summary(entries):
    groups = defaultdict(list)
    for entry in entries:
        groups[entry['route']].append(entry)
        groups['(all)'].append(entry)
    rows = []
    for route, found in groups.items():
        times = sorted(entry['ms'] for entry in found if not entry.get('aborted')) or [0]
        rows.append((route, len(found), sum(entry['status'] >= 500 for entry in found),
                     sum(bool(entry.get('aborted')) for entry in found),
                     *(percentile(times, share) for share in (.5, .95, .99)), times[-1]))
    return sorted(rows, key=lambda row: (row[0] != '(all)', -row[5], row[0]))


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('--service', choices=('gateway', 'api'), default='gateway')
    parser.add_argument('--top', type=int, default=20, help='routes to print, slowest p95 first')
    parser.add_argument('--slowest', type=int, metavar='N', help='print the N slowest requests instead')
    parser.add_argument('--errors', action='store_true', help='print the requests answered 5xx instead')
    options = parser.parse_args()
    entries = [entry for entry in with_routes(read(sys.stdin)) if entry['service'] == options.service]
    if not entries:
        print(f'No {options.service} request lines found.')
        return
    if options.errors or options.slowest:
        chosen = [entry for entry in entries if entry['status'] >= 500] if options.errors else \
            sorted(entries, key=lambda entry: -entry['ms'])[:options.slowest]
        for entry in chosen:
            print(json.dumps(entry))
        return
    print(f"{'route':58} {'requests':>8} {'5xx':>5} {'left':>5} {'p50':>8} {'p95':>8} {'p99':>8} {'max':>8}")
    for route, count, failed, left, *times in summary(entries)[:options.top + 1]:
        print(f'{route[:58]:58} {count:>8} {failed:>5} {left:>5} ' + ' '.join(f'{value:>8.0f}' for value in times))


if __name__ == '__main__':
    main()
