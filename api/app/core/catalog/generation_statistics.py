"""PostgreSQL's planner statistics for a catalog generation, refreshed by the import that writes it (#972).

A new generation's id is in no statistics until something analyzes its tables. Once an earlier generation has been
analyzed, the planner expects one row for the new id, so it compares every Printing with every Edition: a Catalog browse
that takes 50 ms ran for over a minute. Autovacuum fixes that only when it next reaches the tables.
"""
import logging

import psycopg
from psycopg.pq import TransactionStatus

log = logging.getLogger(__name__)

TABLES = "catalog_generation_printing,catalog_generation_edition"
LOCK_WAIT = "5s"  # Per table. VACUUM, or another ANALYZE, on one of the tables blocks this one; the import must not wait for long


def refresh_generation_statistics(conn) -> None:
    """Analyze the generation tables. Call it last in the promotion transaction: the statistics then commit with the
    generation, so no request reads one without the other, and the lock timeout ends with the transaction.

    The import is worth more than its statistics, so a failure rolls back only this step and is logged. If the
    import's own transaction is lost (a dropped connection, or a cancel as the step ends), the error is raised: psycopg
    would leave the caller's transaction block without one, and the import would look committed."""
    try:
        with conn.transaction():
            conn.execute("SELECT set_config('lock_timeout',%s,true)", (LOCK_WAIT,))
            conn.execute(f"ANALYZE {TABLES}")
    except psycopg.Error as error:
        if conn.info.transaction_status != TransactionStatus.INTRANS:
            raise
        log.warning("Catalog statistics not refreshed (%s); browsing may be slow until autovacuum refreshes them",
                    type(error).__name__)
