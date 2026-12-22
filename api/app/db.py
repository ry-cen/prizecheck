"""PostgreSQL connections for the private API."""
import os

from app.core.connection_reuse import ConnectionReuse

reuse = ConnectionReuse(max_idle=20)


def connect(**options):
    return reuse.connect(os.environ["DATABASE_URL"], **options)
