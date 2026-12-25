"""scripts/load/route_report.py: one table from the JSON lines of several machines."""
import importlib.util
import subprocess
import sys
from pathlib import Path
import unittest

ROOT = Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location('route_report', ROOT/'scripts/load/route_report.py')
report = importlib.util.module_from_spec(spec)
spec.loader.exec_module(report)
sys.path.insert(0, str(ROOT/'scripts/load'))
from steady import steady  # noqa: E402

COMMITS = {'commit': {'a': 'a' * 40, 'b': 'b' * 40}, 'notes': []}


def line(side, ms, db=10, machine='1', number=1, errors=None, route='GET /a', **more):
    errors = errors or {}
    sent = len(ms) + sum(errors.values())
    return {'route': route, 'game': 'pokemon', 'side': side, 'round': number, 'machine': machine, 'n': sent, 'ms': ms, 'large_ms': ms[:1], 'errors': errors, 'settled': True,
            'bytes': 1024 * sent, 'seconds': 1, 'driver_ms': 100, 'cpu': {'db': db * sent, 'api': 0, 'auth': 0, 'web': 0}, **COMMITS, **more}


def plan(kind, routes, machine='1', rounds=1):
    return {'plan': kind, 'routes': routes, 'rounds': rounds, 'machine': machine, **COMMITS}


def answer(path='/a', status=200, expected=200, **more):
    return {'check': 'GET /a', 'path': path, 'collector': 'load-1', 'expected': expected, 'status': status, 'differs': [], 'machine': '1', **COMMITS, **more}


class Steady(unittest.TestCase):
    """What the answer comparison ignores, and nothing more."""
    def test_random_ids_are_ignored_but_not_which_cards_share_one(self):
        cards = lambda *ids: ('{"need_groups":[' + ','.join(f'"{one * 32}"' for one in ids) + ']}').encode()
        self.assertEqual(steady(cards('a', 'b', 'a')), steady(cards('c', 'd', 'c')))
        self.assertNotEqual(steady(cards('a', 'b', 'a')), steady(cards('c', 'd', 'd')))
        self.assertNotEqual(steady(cards('a')), steady(b'{"need_groups":["0"]}'))
        self.assertNotEqual(steady(b'{"id":"' + b'a' * 32 + b'"}'), steady(b'{"id":"' + b'b' * 32 + b'"}'))

    def test_a_check_time_may_differ_but_not_the_way_it_is_written(self):
        at = lambda time: b'{"computed_at":' + time + b'}'
        first = steady(at(b'"2026-12-24T18:00:01.123456Z"'))
        self.assertEqual(first, steady(at(b'"2026-12-25T09:30:59.654321Z"')))
        for other in (b'"2026-12-25T09:30:59.654321+00:00"', b'"2026-12-25T09:30:59Z"', b'""', b'null'):
            self.assertNotEqual(first, steady(at(other)))


class RouteReport(unittest.TestCase):
    def test_percentiles_use_the_nearest_rank(self):
        self.assertEqual([report.percentile(range(100, 0, -1), share) for share in (.5, .95, 1)], [50, 95, 100])
        self.assertEqual(report.percentile([7], .95), 7)

    def test_a_route_shows_the_median_machine_and_the_range_of_machines_and_rounds(self):
        lines = []
        for machine, (a, b) in {'1': (100, 50), '2': (200, 120), '3': (10, 9)}.items():
            lines += [line('a', [a] * 4, machine=machine), line('b', [b] * 4, db=5, machine=machine)]
        lines += [line('a', [100], machine='1', number=2), line('b', [150], db=5, machine='1', number=2)]
        row, = report.merge(lines)
        self.assertEqual((row['machines'], row['n'], row['a']['p50'], row['b']['p50']), (3, {'a': 13, 'b': 13}, 100, 50))
        self.assertAlmostEqual(row['change']['p50'], -40)
        self.assertAlmostEqual(row['change']['cpu'], -50)
        self.assertEqual([round(value) for value in (*row['spread']['machines'], *row['spread']['rounds'])], [-50, -10, -50, 50])

    def test_the_largest_collectors_are_also_reported_on_their_own(self):
        slow = [9] * 19 + [500]
        row, = report.merge([line('a', slow, large_ms=[500]), line('b', slow, large_ms=[250])])
        self.assertEqual((row['a']['p95'], row['a']['large_p50'], round(row['change']['large_p50'])), (9, 500, -50))

    def test_a_route_with_failed_requests_shows_them_and_no_change(self):
        lines = [line('a', [10, 10]), line('b', [10], errors={'500': 1}), line('a', [5], route='GET /b'), line('b', [], errors={'not sent': 1}, route='GET /b')]
        first, second = report.merge(lines)
        self.assertEqual((first['b']['p50'], first['notes']), (10, ['B failed: 500 x1']))
        self.assertFalse('change' in first or 'change' in second)
        self.assertTrue(report.failed(lines))
        text = report.table(lines)
        self.assertIn('Requests that failed: 2.', text)
        for table in text.split('\n\n'):
            self.assertLessEqual(len({row.count('|') for row in table.splitlines() if row.startswith('|')}), 1)

    def test_sides_that_did_not_do_the_same_work_are_not_compared(self):
        uneven, = report.merge([line('a', [10, 10]), line('b', [5])])
        self.assertEqual((uneven['n'], uneven['notes']), ({'a': 2, 'b': 1}, ['the sides sent different numbers of requests']))
        self.assertNotIn('change', uneven)
        late, = report.merge([line('a', [10]), line('b', [10], settled=False, bytes=2000)])
        self.assertEqual(late['notes'], ['background work still running around 1 of 2 blocks'])
        self.assertNotIn('change', late)
        self.assertTrue(report.failed([line('b', [10], settled=False)]))
        self.assertEqual(report.merge([line('a', [10]), line('b', [10], bytes=2000)])[0]['notes'], ['the answers differ in size'])

    def test_one_slow_answer_does_not_move_p95_to_the_largest_collectors(self):
        usual, stray = [10] * 19 + [60], [10] * 18 + [70, 60]
        lines = [line(side, stray if (side, number) == ('b', 1) else usual, number=number) for side in 'ab' for number in (1, 2, 3)]
        row, = report.merge(lines)
        self.assertEqual((row['change']['p95'], round(row['change']['raw_p95'])), (0, 500))

    def test_a_missing_shard_repeat_round_or_answer_is_named(self):
        whole = [plan('measure', ['GET /a'], rounds=2), plan('check', ['GET /a']), answer(), *(line(side, [1], number=number) for side in 'ab' for number in (1, 2))]
        everything = ['GET /a', 'GET /b'], ['GET /a', 'refused']
        self.assertEqual(report.lost(whole), [])
        self.assertEqual(report.lost(whole[:-1]), ['GET /a: measured in full on 0 of 1 machine(s)'])
        self.assertEqual(report.lost(whole, everything, 2), ['GET /a: measured in full on 1 of 2 machine(s)', 'GET /b: measured in full on 0 of 2 machine(s)', 'refused: answers never compared'])
        self.assertIn('- GET /b: measured', report.table(whole, report.lost(whole, everything)))
        second = [{**each, 'machine': '2'} for each in whole]
        self.assertEqual(report.lost(whole + second, (['GET /a'], ['GET /a']), 2), [])

    def test_two_sides_that_fail_alike_do_not_pass(self):
        broken = [plan('check', ['GET /a']), answer(status=502, answer='Bad Gateway'), answer('/a?x', status=400, expected=None)]
        self.assertTrue(report.failed(broken))
        self.assertEqual(report.lost(broken), ['GET /a: answers never compared'])
        text = report.table(broken)
        self.assertIn('(400 x1, 502 x1), 0 answered differently, 1 not answered as they should be', text)
        self.assertIn('`/a` as load-1, 502. The same on both sides', text)
        self.assertTrue(report.failed([answer(status=502, expected=None)]))
        self.assertFalse(report.failed([answer(status=403, expected=403)]))

    def test_a_read_that_was_never_asked_does_not_pass(self):
        lines = [plan('check', ['GET /a', 'GET /b']), answer(), {**answer('', None, answer='not asked: KeyError'), 'check': 'GET /b'}]
        self.assertTrue(report.failed(lines))
        self.assertEqual(report.lost(lines), ['GET /b: answers never compared'])

    def test_answers_that_differ_are_listed(self):
        text = report.table([answer(), answer('/a?x', differs=['body'], a=[200, 'x', '1'], b=[200, 'x', '2'])])
        self.assertIn('2 requests sent to both sides (200 x2), 1 answered differently', text)
        self.assertIn('`/a?x` as load-1, 200. body', text)
        self.assertFalse(report.failed([answer()]))

    def test_what_makes_the_comparison_unfair_is_shown(self):
        text = report.table([line('a', [1], notes=['The commits have different migrations (x.sql).']), {'outside': 'preparing GET /a', 'side': 'b', 'errors': {'409': 2}, 'machine': '1', **COMMITS}])
        self.assertIn('**The commits have different migrations (x.sql).**', text)
        self.assertIn("- B failed while preparing GET /a: {'409': 2}", text)


class Commands(unittest.TestCase):
    def test_an_odd_number_of_rounds_is_refused(self):
        done = subprocess.run([sys.executable, ROOT/'scripts/load_test.py', 'routes', '--rounds', '5'], capture_output=True, text=True)
        self.assertEqual(done.returncode, 2)
        self.assertIn('--rounds', done.stderr)

    def test_every_measured_step_has_its_own_name(self):
        spec = importlib.util.spec_from_file_location('flows', ROOT/'scripts/load/flows.py')
        flows = sys.modules['flows'] = importlib.util.module_from_spec(spec)  # dataclass looks its module up
        spec.loader.exec_module(flows)
        names = [step.name for flow in flows.FLOWS for step in flow.steps if step.name]
        self.assertEqual(len(names), len(set(names)))


if __name__ == '__main__':
    unittest.main()
