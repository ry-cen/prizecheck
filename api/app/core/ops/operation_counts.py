"""Operational counting off the request path.

The request path calls ``record`` and returns; it never opens a database connection, waits for
one or learns whether a write succeeded. A single background thread drains a bounded queue and
writes each batch with ``CountWriter.write``.

Policy for load and outages (counts are best-effort operational telemetry, never worth a request):
- The queue holds at most ``QUEUE_LIMIT`` counts. When it is full, ``record`` drops the new count
  at once (``dropped`` counts them); nothing blocks and memory cannot grow without bound while the
  database is down or slow.
- The writer gathers counts for ``FOLD_SECONDS`` and writes them as one aggregate in one transaction,
  so a busy server writes about once a second, not once per request. ``flush`` and ``stop`` end the
  wait early; a server that is killed loses at most that second of counts.
- Each step of a write (the connect, then each statement) is bounded by ``WRITE_TIMEOUT_SECONDS``
  (libpq's connect and TCP user timeouts, and ``SET LOCAL statement_timeout``), not the whole write.
  A write that fails or times out is discarded (``lost`` counts them) and never retried: the next
  batch tries afresh. The writer swallows every failure of its own, logging a rate-limited warning
  with only the error class; none reaches a request.
- The thread starts on the first count (tests that skip the app lifespan still work) and the app
  lifespan stops it, giving the queue a short, bounded time to drain.

Tests replace the writer with ``set_writer`` (a delayed or failing adapter) and call ``flush`` to
wait for the queue to empty, instead of sleeping.
"""
import logging
import queue
import threading
import time
from collections import Counter
from dataclasses import dataclass
from typing import Callable, NamedTuple, Protocol

from app.core.ops.request_times import KEEP_DAYS

QUEUE_LIMIT = 256
FOLD_SECONDS = 1.0
POLL_SECONDS = 0.1  # how soon a waiting writer notices flush or stop
WRITE_TIMEOUT_SECONDS = 2
STOP_DRAIN_SECONDS = 2.0
WARN_INTERVAL_SECONDS = 60

# Preserve the logger identity used before this module moved into core.
log = logging.getLogger('app.operation_counts')


class Timing(NamedTuple):
    """One request's response time: its route template and histogram bucket (request_times)."""
    route: str
    bucket: int
    failed: bool


@dataclass(frozen=True)
class Count:
    requests: int = 1
    failures: int = 0
    authorization_denials: int = 0
    elapsed_ms: int = 0
    projection_failures: int = 0
    timings: tuple[Timing, ...] = ()

    def __add__(self, other: 'Count') -> 'Count':
        return Count(self.requests + other.requests, self.failures + other.failures,
                     self.authorization_denials + other.authorization_denials, self.elapsed_ms + other.elapsed_ms,
                     self.projection_failures + other.projection_failures,
                     self.timings + other.timings)


class CountWriter(Protocol):
    def write(self, count: Count) -> None: ...


class DatabaseWriter:
    """Writes into operations_hour, request_latency_hour and operations_state through the given connection factory."""

    def __init__(self, connect: Callable):
        self._connect = connect

    def write(self, count: Count) -> None:
        timeout_ms = WRITE_TIMEOUT_SECONDS * 1000
        # tcp_user_timeout keeps a half-open TCP connection from holding the writer for minutes.
        with self._connect(connect_timeout=WRITE_TIMEOUT_SECONDS, tcp_user_timeout=timeout_ms) as conn, conn.transaction():
            conn.execute(f'SET LOCAL statement_timeout = {timeout_ms}')
            conn.execute("""INSERT INTO operations_hour(hour,requests,failures,authorization_denials,elapsed_ms)
              VALUES(date_trunc('hour',now()),%s,%s,%s,%s)
              ON CONFLICT(hour) DO UPDATE SET requests=operations_hour.requests+excluded.requests,
              failures=operations_hour.failures+excluded.failures,
              authorization_denials=operations_hour.authorization_denials+excluded.authorization_denials,
              elapsed_ms=operations_hour.elapsed_ms+excluded.elapsed_ms""",
              (count.requests, count.failures, count.authorization_denials, count.elapsed_ms))
            if count.projection_failures:
                conn.execute('UPDATE operations_state SET projection_failures=projection_failures+%s WHERE singleton',
                             (count.projection_failures,))
            requests, failures = Counter(), Counter()
            for timing in count.timings:
                requests[timing.route, timing.bucket] += 1
                failures[timing.route, timing.bucket] += timing.failed
            if requests:
                keys = sorted(requests)  # one lock order, whichever process writes
                conn.execute("""INSERT INTO request_latency_hour(hour,route,bucket,requests,failures)
                  SELECT date_trunc('hour',now()),* FROM unnest(%s::text[],%s::smallint[],%s::bigint[],%s::bigint[])
                  ON CONFLICT(hour,route,bucket) DO UPDATE SET requests=request_latency_hour.requests+excluded.requests,
                  failures=request_latency_hour.failures+excluded.failures""",
                  ([route for route, _ in keys], [bucket for _, bucket in keys],
                   [requests[key] for key in keys], [failures[key] for key in keys]))
                conn.execute('DELETE FROM request_latency_hour WHERE hour<now()-make_interval(days=>%s)', (KEEP_DAYS,))
            conn.execute("DELETE FROM operations_hour WHERE hour<now()-interval '48 hours'")


class OperationCounter:
    def __init__(self, writer: CountWriter | None = None, limit: int = QUEUE_LIMIT):
        self._writer = writer
        self._queue: queue.Queue[Count] = queue.Queue(maxsize=limit)
        self._lock = threading.Lock()
        self._thread: threading.Thread | None = None
        self._stopping = threading.Event()
        self._flushing = 0  # callers in flush; the writer stops gathering while there are any
        self.dropped = 0
        self.lost = 0
        self._last_warning = float('-inf')

    def set_writer(self, writer: CountWriter | None) -> CountWriter | None:
        previous, self._writer = self._writer, writer
        return previous

    def record(self, count: Count) -> None:
        """Hand off one count without blocking; drops it when the queue is full."""
        try:
            self._ensure_thread()
            self._queue.put_nowait(count)
        except queue.Full:
            self.dropped += 1
        except Exception:  # noqa: BLE001 - counting must never fail a request
            self.dropped += 1

    def flush(self, timeout: float = 5.0) -> bool:
        """Wait until everything queued so far has been written or discarded."""
        deadline = time.monotonic() + timeout
        with self._queue.all_tasks_done:
            self._flushing += 1
            try:
                while self._queue.unfinished_tasks:
                    remaining = deadline - time.monotonic()
                    if remaining <= 0:
                        return False
                    self._queue.all_tasks_done.wait(remaining)
            finally:
                self._flushing -= 1
        return True

    def stop(self, timeout: float = STOP_DRAIN_SECONDS) -> None:
        """Let the queue drain for a bounded time, then stop the thread; a later count starts a new one."""
        with self._lock:
            thread = self._thread
        if thread is None:
            return
        self.flush(timeout)
        self._stopping.set()
        thread.join(timeout)
        with self._lock:
            if self._thread is thread and not thread.is_alive():
                self._thread = None
                self._stopping = threading.Event()

    def _ensure_thread(self) -> None:
        thread = self._thread
        if thread is not None and thread.is_alive() and not self._stopping.is_set():
            return
        with self._lock:
            thread = self._thread
            if thread is not None and thread.is_alive() and not self._stopping.is_set():
                return
            if thread is not None and thread.is_alive():
                return  # stopping; the count is queued and a later one restarts the thread
            self._stopping = threading.Event()
            self._thread = threading.Thread(target=self._run, args=(self._stopping,), name='operation-counts', daemon=True)
            self._thread.start()

    def _run(self, stopping: threading.Event) -> None:
        while not stopping.is_set():
            try:
                batch = [self._queue.get(timeout=0.2)]
            except queue.Empty:
                continue
            # Taking counts off the queue while waiting keeps a busy second from filling it.
            write_at = time.monotonic() + FOLD_SECONDS
            while True:
                waiting = write_at - time.monotonic()
                try:
                    if waiting > 0 and not self._flushing and not stopping.is_set():
                        batch.append(self._queue.get(timeout=min(waiting, POLL_SECONDS)))
                    else:
                        batch.append(self._queue.get_nowait())
                except queue.Empty:
                    if waiting <= 0 or self._flushing or stopping.is_set():
                        break
            try:
                writer = self._writer
                if writer is not None:
                    total = batch[0]
                    for item in batch[1:]:
                        total = total + item
                    writer.write(total)
            except Exception as exc:  # a failed or timed out write is discarded, never raised
                self.lost += len(batch)
                now = time.monotonic()
                if now - self._last_warning >= WARN_INTERVAL_SECONDS:
                    self._last_warning = now
                    log.warning("Operational counts not written (%s)", type(exc).__name__)
            finally:
                for _ in batch:
                    self._queue.task_done()


counter = OperationCounter()
