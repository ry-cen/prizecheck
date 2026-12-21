"""Load Riftbound's catalog from TCGCSV into the Riftbound database, by hand (#923).

    python scripts/riftbound_catalog_job.py [--force]

Exit codes: 0 loaded or nothing new; 1 the database is missing, unreachable or failed; 2 the download failed or was
incomplete, or no group could be accepted; 3 another run is loading the catalog. Every nonzero exit leaves the active
catalog as it was. --force downloads again when TCGCSV has published nothing since the last load, for example after a
release that changed how products are read.
Environment: RIFTBOUND_DATABASE_URL (never DATABASE_URL); SCANNER_INDEX_CONTACT goes into the User-Agent.
"""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'api'))
from app.games.riftbound.catalog.job import main  # noqa: E402

if __name__ == '__main__':
    sys.exit(main())
