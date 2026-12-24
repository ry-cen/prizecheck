"""scripts/load/route_report.py: one table from the JSON lines of several machines."""
import importlib.util
from pathlib import Path
import unittest

ROOT = Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location('route_report', ROOT/'scripts/load/route_report.py')
report = importlib.util.module_from_spec(spec)
spec.loader.exec_module(report)


def line(side, ms, db=10, machine='1', number=1, errors=None, route='GET /a'):
    errors = errors or {}
    sent = len(ms) + sum(errors.values())
    return {'route': route, 'game': 'pokemon', 'side': side, 'round': number, 'machine': machine, 'n': sent, 'ms': ms, 'errors': errors, 'bytes': 1024 * sent,
            'seconds': 1, 'driver_ms': 100, 'cpu': {'db': db * sent, 'api': 0, 'auth': 0, 'web': 0}, 'commit': {'a': 'a' * 40, 'b': 'b' * 40}}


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
        self.assertEqual((row['machines'], row['n'], row['a']['p50'], row['b']['p50']), (3, 13, 100, 50))
        self.assertAlmostEqual(row['change']['p50'], -40)
        self.assertAlmostEqual(row['change']['cpu'], -50)
        self.assertEqual([round(value) for value in (*row['spread']['machines'], *row['spread']['rounds'])], [-50, -10, -50, 50])

    def test_requests_with_a_wrong_status_are_counted_and_not_timed(self):
        lines = [line('a', [10, 10]), line('b', [10], errors={'500': 1}), line('a', [5], route='GET /b'), line('b', [], errors={'404': 3}, route='GET /b')]
        first, second = report.merge(lines)
        self.assertEqual((first['b']['p50'], first['errors']), (10, {'b': {'500': 1}}))
        self.assertNotIn('change', second)
        self.assertTrue(report.failed(lines))
        text = report.table(lines)
        self.assertIn('Requests with a wrong status: 4.', text)
        self.assertEqual(len({row.count('|') for row in text.splitlines() if row.startswith('|')}), 1)

    def test_answers_that_differ_are_listed(self):
        same = {'check': 'GET /a', 'path': '/a', 'collector': 'load-1', 'status': 200, 'differs': [], 'machine': '1'}
        text = report.table([same, {**same, 'path': '/a?x', 'differs': ['body'], 'a': [200, 'x', '1'], 'b': [200, 'x', '2']}])
        self.assertIn('2 requests sent to both sides, 1 answered differently', text)
        self.assertIn('`/a?x` as load-1, body', text)
        self.assertFalse(report.failed([same]))


if __name__ == '__main__':
    unittest.main()
