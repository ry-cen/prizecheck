"""Riftbound's own PostgreSQL connection. It reads RIFTBOUND_DATABASE_URL and never DATABASE_URL (ADR 0023)."""
import os

from app.core.connection_reuse import ConnectionReuse

reuse = ConnectionReuse(max_idle=8)


def connect(**options):
    """Open a connection when called, so building the app touches no database."""
    return reuse.connect(os.environ["RIFTBOUND_DATABASE_URL"], **options)
