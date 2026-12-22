"""Load Riftbound's catalog from TCGCSV into the Riftbound database, by hand (#923).

    python scripts/riftbound_catalog_job.py [--force]

Exit codes: 0 loaded or nothing new; 1 the database is not set, unreachable or failed; 2 the download failed or was
incomplete, or no group could be accepted; 3 another run is loading the catalog, or an interrupted one still holds it for
up to 30 minutes; 4 the job itself failed. Exits 1 to 4 leave the active catalog as it was, except that a connection lost
during the final commit (exit 1) can leave the new one; running again is safe either way. --force downloads and reads
every card again when TCGCSV has published nothing since the last load: use it after a release that changes how cards
are read.
Environment: RIFTBOUND_DATABASE_URL (never DATABASE_URL); SCANNER_INDEX_CONTACT goes into the User-Agent.
"""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'api'))
from app.games.riftbound.catalog.job import main  # noqa: E402

if __name__ == '__main__':
    sys.exit(main())
