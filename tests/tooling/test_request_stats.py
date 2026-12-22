"""scripts/request_stats.py: percentiles and failures from mixed container logs."""
import importlib.util
import json
from pathlib import Path
import unittest

ROOT = Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location('request_stats', ROOT/'scripts/request_stats.py')
stats = importlib.util.module_from_spec(spec)
spec.loader.exec_module(stats)


def line(route, ms, status=200, service='gateway', **more):
    return 'auth-1  | ' + json.dumps({'at': 'now', 'service': service, 'route': route, 'status': status, 'ms': ms, **more}, separators=(',', ':'))


class RequestStats(unittest.TestCase):
    def test_other_log_lines_and_cut_lines_are_skipped(self):
        entries = list(stats.read(['INFO: started', '{"at":"now","service":"gate', line('GET /a', 5)]))
        self.assertEqual([entry['route'] for entry in entries], ['GET /a'])

    def test_percentiles_use_the_nearest_rank_and_the_slowest_route_comes_first(self):
        lines = [line('GET /a', ms) for ms in range(1, 101)] + [line('GET /b', 500, 503)]
        rows = stats.summary(stats.read(lines))
        self.assertEqual([row[0] for row in rows], ['(all)', 'GET /b', 'GET /a'])
        self.assertEqual(rows[1], ('GET /b', 1, 1, 0, 500, 500, 500, 500))
        self.assertEqual(rows[2], ('GET /a', 100, 0, 0, 50, 95, 99, 100))

    def test_a_failure_the_api_could_not_name_takes_the_route_from_the_api_line(self):
        entries = stats.with_routes(stats.read([line('GET (api)', 30, 500, id='a'), line('GET /api/x/{id}', 20, 500, 'api', id='a'),
                                                line('GET (api)', 9, 503, id='b')]))
        self.assertEqual([entry['route'] for entry in entries], ['GET /api/x/{id}', 'GET /api/x/{id}', 'GET (api)'])

    def test_a_riftbound_failure_keeps_its_own_route(self):
        entries = stats.with_routes(stats.read([line('GET /api/riftbound (api)', 30, 500, id='a'),
                                                line('GET /api/decks/{deck_id}', 20, 500, 'api', id='a')]))
        self.assertEqual(entries[0]['route'], 'GET /api/riftbound/decks/{deck_id}')

    def test_an_abandoned_request_is_counted_but_does_not_move_the_times(self):
        rows = stats.summary(stats.read([line('GET /a', 10), line('GET /a', 9000, 499, aborted=True)]))
        self.assertEqual(rows[1], ('GET /a', 2, 0, 1, 10, 10, 10, 10))


if __name__ == '__main__':
    unittest.main()
