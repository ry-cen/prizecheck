"""The request log line, the response-time histogram and the owner's percentiles."""
import json
from types import SimpleNamespace

import pytest
from fastapi import APIRouter
from fastapi.responses import StreamingResponse
from fastapi.testclient import TestClient
from starlette.background import BackgroundTask

from app.core import app_builder
from app.core.ops import request_times
from app.core.ops.operation_counts import Count, DatabaseWriter, Timing
from app.core.ops.request_times import BOUNDS_MS, bucket, percentile
from app.db import connect
from app.main import HealthResponse, health


@pytest.fixture
def lines(monkeypatch):
    found = []
    monkeypatch.setattr(request_times.log, 'info', lambda line: found.append(json.loads(line)))
    return found


@pytest.fixture
def counts(monkeypatch):
    recorded = []
    monkeypatch.setattr(app_builder, 'operation_counter', SimpleNamespace(record=recorded.append))
    return recorded


def client(path, endpoint):
    router = APIRouter()
    router.add_api_route(path, endpoint, methods=['GET'])
    return TestClient(app_builder.build_app(title='Test', version='1', routers=(router,), lifespan_hooks=((), ()),
                                            health_endpoint=health, health_response_model=HealthResponse),
                      raise_server_exceptions=False)


def test_a_request_is_logged_by_its_route_and_never_by_its_path_or_query(lines, counts):
    http = client('/api/invites/{token}', lambda token: {'ok': True})
    response = http.get('/api/invites/secret-token?q=private', headers={'x-request-id': '0123456789abcdef'})
    assert response.headers['x-prizecheck-route'] == 'GET /api/invites/{token}'
    http.get('/api/unknown/secret-token', headers={'x-request-id': 'secret-token\n'.strip()})
    assert [(line['route'], line['status'], line.get('id')) for line in lines] == [
        ('GET /api/invites/{token}', 200, '0123456789abcdef'), ('(no route)', 404, None)]
    assert 'secret' not in json.dumps(lines) and 'private' not in json.dumps(lines)
    assert [count.timings[0].route for count in counts] == ['GET /api/invites/{token}', '(no route)']


def test_an_unhandled_error_is_logged_with_its_class_and_counted_as_a_failure(lines, counts):
    def broken():
        raise RuntimeError('holds a private value')
    assert client('/api/broken', broken).get('/api/broken').status_code == 500
    assert (lines[0]['status'], lines[0]['error']) == (500, 'RuntimeError')
    assert 'private value' not in json.dumps(lines)
    assert counts[0].failures == 1 and counts[0].timings[0].failed


def test_a_streamed_answer_arrives_whole_and_is_timed_when_it_starts(lines, counts):
    seen = []

    def pieces():
        seen.append(len(lines))  # the line is written before the first piece
        yield b'one,'
        yield b'two'

    def streamed():
        return StreamingResponse(pieces(), headers={'x-prizecheck-route': 'someone else', 'content-disposition': 'attachment'},
                                 background=BackgroundTask(seen.append, 'cleaned up'))
    response = client('/api/file', streamed).get('/api/file')
    assert response.content == b'one,two' and response.headers['content-disposition'] == 'attachment'
    assert response.headers.get_list('x-prizecheck-route') == ['GET /api/file']
    assert seen == [1, 'cleaned up'] and len(lines) == len(counts) == 1


def test_an_error_after_the_answer_started_is_counted_once_with_the_status_sent(lines, counts):
    def pieces():
        yield b'one,'
        raise RuntimeError('holds a private value')
    http = client('/api/file', lambda: StreamingResponse(pieces()))
    with pytest.raises(RuntimeError):
        TestClient(http.app).get('/api/file')
    assert [line['status'] for line in lines] == [200] and len(counts) == 1


def test_the_containers_health_check_is_not_logged(lines):
    assert client('/api/x', lambda: None).get('/api/health').status_code == 200
    assert lines == []


def test_percentiles_fall_inside_the_bucket_that_holds_them():
    fast, slow = bucket(18), bucket(900)
    times = {fast: 95, slow: 5}
    assert 10 < percentile(times, .5) <= 20
    assert percentile(times, .95) == 20
    assert 750 < percentile(times, .99) <= 1000
    assert percentile({}, .5) is None
    assert percentile({bucket(99_999): 1}, .99) == BOUNDS_MS[-1]
    assert [bucket(value) for value in (5, 5.1)] == [0, 1]


def test_counts_become_one_row_per_route_and_bucket_and_old_rows_go():
    # Both routes are made up: earlier tests' requests leave counts for real routes in this database.
    with connect() as conn:
        conn.execute("INSERT INTO request_latency_hour VALUES(now()-interval '20 days','GET /api/old',1,1,0)")
    writer = DatabaseWriter(connect)
    quick, slow = Timing('GET /api/new', 2, False), Timing('GET /api/new', 9, True)
    writer.write(Count(timings=(quick, quick, slow)))
    writer.write(Count(timings=(quick,)))
    with connect() as conn:
        rows = conn.execute("""SELECT route,bucket,sum(requests)::int AS requests,sum(failures)::int AS failures
          FROM request_latency_hour WHERE route IN ('GET /api/old','GET /api/new') GROUP BY 1,2 ORDER BY 2""").fetchall()
    assert [tuple(row.values()) for row in rows] == [('GET /api/new', 2, 3, 0), ('GET /api/new', 9, 1, 1)]
