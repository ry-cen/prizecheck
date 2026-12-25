"""Keeps a server's PostgreSQL connections open between pieces of work, because opening one costs the database more CPU
than most requests do (#931).

A game's app turns reuse on for its lifetime (``start`` and ``stop`` in its lifespan hooks). Everywhere else, in scripts,
jobs and the catalog import child, ``connect`` opens a connection that ends with its ``with`` block.

This is a stock of idle connections, not a pool that work waits on. When none is idle, ``connect`` opens another at once,
so work that holds one connection while it takes a second can't deadlock, and a database that is down fails a request at
once. A connection opens only when no idle one matches, so there are no more at once than when each piece of work opened
its own, apart from up to ``max_idle`` idle ones opened with other options.

A connection keeps the plans of the few queries that ask for it (``keep_plan``), and those inside database functions. Plans are
all that outlives a piece of work, and a kept plan holds no values from the work that made it.

There is no background thread. Surplus and stale connections close the next time work opens a connection or hands one
back, so a server with no work at all keeps what it has.
"""
import logging
import select
import sys
import threading
import time
from collections import deque
from uuid import UUID

import psycopg
from psycopg.pq import TransactionStatus
from psycopg.rows import dict_row
from psycopg.types.array import ListDumper

log = logging.getLogger(__name__)

IDLE_SECONDS = 60.0  # after a burst, give the memory of connections nobody needs back to the database
MAX_AGE_SECONDS = 1800.0  # a session's caches only grow, and it never sees a changed role or database default
# A kept connection can outlive its network path. Fail unanswered sends after this, not after the kernel's 15 minutes.
TCP_USER_TIMEOUT_MS = 10_000
KEPT_IDS = 200  # a page of cards, or a Deck; see keep_plan
# Everything PostgreSQL 16's DISCARD ALL does except DEALLOCATE ALL and DISCARD PLANS. The tests fail on another major version,
# whose DISCARD ALL may do more.
RESET = ('CLOSE ALL', 'SET SESSION AUTHORIZATION DEFAULT', 'RESET ALL', 'UNLISTEN *', 'SELECT pg_advisory_unlock_all()',
         'DISCARD TEMP', 'DISCARD SEQUENCES')


def keep_plan(ids) -> bool:
    """For ``execute(..., prepare=keep_plan(ids))``, on a query that reads rows by a list of ids. Finding a plan for a query with
    many joins takes the database several times longer than reading a page of cards with it, so the connection keeps the plan.
    PostgreSQL may then use one plan for everybody, which suits a short list and not a long one: that is planned each time.

    Only for a query that names its columns: PostgreSQL refuses a kept ``SELECT *`` once a migration adds a column. Measure a
    query before it keeps its plan, for small and large collectors; one that filters a whole Collection gets slower."""
    return ids is not None and len(ids) <= KEPT_IDS


def kept(query: str) -> str:
    """``query`` for when it keeps its plan, with its ``ANY(%s)`` written so that every list looks equally long to PostgreSQL.
    It uses a kept plan only while a new one looks no cheaper. For one to three cards a new one can, because it sees how short
    the list is, and then it plans the query on every request. Not for a long list, which is read faster knowing its length."""
    return query.replace('ANY(%s)', 'ANY(ARRAY(SELECT unnest(%s::uuid[])))')


class _IdListDumper(ListDumper):
    """Sends a list of ids as psycopg would, byte for byte, several times faster: psycopg handles each element on its own, and
    matching collectors sends tens of thousands. Any other list is psycopg's to send."""

    def get_key(self, obj, format):
        return super().get_key(obj[:1] if _only_ids(obj) else obj, format)

    def upgrade(self, obj, format):
        return super().upgrade(obj[:1] if _only_ids(obj) else obj, format)

    def dump(self, obj):
        return b'{%s}' % ','.join([item.hex for item in obj]).encode() if _only_ids(obj) else super().dump(obj)


def _only_ids(items) -> bool:
    return set(map(type, items)) == {UUID}


class _KeptConnection(psycopg.Connection):
    """A connection whose ``with`` block hands it back instead of closing it. ``close`` still closes it."""
    _stock: 'ConnectionReuse'
    _key: tuple
    _opened: float
    _returned: float
    _lent: bool

    def __exit__(self, exc_type, exc_val, exc_tb):
        # Not lent: its block already ended and it is back in stock. Once other work has it this can't tell the two apart, so
        # never use a connection after its block.
        if self.closed or not self._lent:
            return
        try:
            if exc_type is None:
                self.commit()
            else:
                try:
                    self.rollback()
                except Exception as error:  # never hide the caller's own exception
                    log.warning('Rollback failed (%s)', type(error).__name__)
        finally:
            self._stock._take_back(self)


class ConnectionReuse:
    def __init__(self, max_idle: int):
        """``max_idle`` bounds the idle connections, not the ones in use. Both games may share one PostgreSQL with 100
        connections, of which a load test saw 64 open at once, so together they leave room for jobs and psql."""
        self.max_idle = max_idle
        self._lock = threading.Lock()
        self._idle: deque[_KeptConnection] = deque()  # oldest return first
        self._on = False

    def start(self) -> None:
        self._on = True

    def stop(self) -> None:
        """Close the idle connections. One still in use closes when its work ends."""
        with self._lock:
            self._on = False
            idle, self._idle = self._idle, deque()
        for conn in idle:
            conn.close()

    def connect(self, conninfo: str, **options) -> psycopg.Connection:
        # Autocommit connections hold session locks for maintenance work, which counts on the session ending with it.
        if not self._on or 'autocommit' in options:
            return psycopg.connect(conninfo, row_factory=dict_row, **options)
        key = (conninfo, frozenset(options.items()))
        while (conn := self._pop(key)) is not None:
            if _usable(conn):
                conn._lent = True
                return conn
            conn.close()
        # Only a query run with prepare=True keeps its plan (executemany asks for that itself), never one merely run often.
        conn = _KeptConnection.connect(conninfo, row_factory=dict_row, prepare_threshold=sys.maxsize,
                                       **{'tcp_user_timeout': TCP_USER_TIMEOUT_MS, **options})
        conn.adapters.register_dumper(list, _IdListDumper)
        conn._stock, conn._key, conn._opened, conn._lent = self, key, time.monotonic(), True
        return conn

    def _pop(self, key) -> _KeptConnection | None:
        """The most recently used match, so a quiet server settles on a few connections and the rest go stale."""
        found = None
        with self._lock:
            stale = self._surplus()
            for conn in reversed(self._idle):
                if conn._key == key:
                    self._idle.remove(conn)
                    found = conn
                    break
        for old in stale:
            old.close()
        return found

    def _surplus(self) -> list[_KeptConnection]:
        """Take out what the stock shouldn't hold any more. The caller holds the lock, and closes them after it."""
        now = time.monotonic()
        surplus = [conn for conn in self._idle if now - conn._returned > IDLE_SECONDS or now - conn._opened > MAX_AGE_SECONDS]
        for conn in surplus:
            self._idle.remove(conn)
        while len(self._idle) > self.max_idle:
            surplus.append(self._idle.popleft())
        return surplus

    def _take_back(self, conn: _KeptConnection) -> None:
        conn._lent = False
        if not self._on or not _reset(conn):
            conn.close()
            return
        conn._returned = time.monotonic()
        with self._lock:
            if self._on:
                self._idle.append(conn)
                surplus = self._surplus()
            else:
                surplus = [conn]  # stopped meanwhile
        for old in surplus:
            old.close()


def _reset(conn) -> bool:
    """Make the session the same as a new one but for its query plans, whatever the last work left: session locks, settings,
    temporary tables, cursors and LISTENs go. False when it can't, and the connection must close."""
    try:
        # What psycopg itself remembers and would apply to the next transaction. Refused while one is still open.
        conn.isolation_level = conn.read_only = conn.deferrable = None
        conn.autocommit = True  # so it costs one round trip, not three
        conn.execute('; '.join(RESET), prepare=False)
        conn.autocommit = False
    except Exception as error:  # whatever went wrong, nobody else may have this session
        log.warning('Reset failed (%s)', type(error).__name__)
        return False
    return True


def _usable(conn) -> bool:
    """Whether the server still holds this idle connection, without a round trip. The end of the session, after a restart
    say, is about the only thing PostgreSQL sends an idle one, so with anything to read the caller opens another. So it
    does when work went on using the connection after its block and left a transaction open."""
    if conn.closed or conn.info.transaction_status != TransactionStatus.IDLE:
        return False
    poll = select.poll()
    poll.register(conn.fileno(), select.POLLIN)
    return not poll.poll(0)
