"""Load Riftbound's catalog and prices from TCGCSV into the Riftbound database (#923, #1006).

    python scripts/riftbound_catalog_job.py [--force] [--accept-missing-prices GROUP_ID]

Exit codes: 0 loaded or nothing new; 1 the database is not set, unreachable or failed; 2 the download failed or was
incomplete, or no group could be accepted; 3 another run is loading the catalog, or an interrupted one still holds it for
up to 30 minutes; 4 the job itself failed; 5 the cards loaded, but the prices of a whole group or of the whole run did not;
6 the cards and prices are in place, but the public card file was not written.
Exits 1 to 4 leave the active catalog as it was, except that a connection lost during the final commit (exit 1) can leave
the new one; running again is safe either way. After exit 5 the new catalog is in place, the prices named keep their old
amounts, and every run tries them again. After exit 6 public pages show the old file, and every run writes it again. When both
the prices and the file failed, the code is 5 and the last line names both. --force downloads and reads every card again when
TCGCSV has published nothing since the last load: use it after a release that changes how cards are read.
--accept-missing-prices empties the prices the source no longer gives for a group's cards, when the job kept them because most
went missing at once. The job prints the option to use.
Environment: RIFTBOUND_DATABASE_URL (never DATABASE_URL); SCANNER_INDEX_CONTACT goes into the User-Agent;
RIFTBOUND_PUBLIC_DIR holds the public card file, and without it no file is written.
"""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'api'))
from app.games.riftbound.catalog.job import main  # noqa: E402

if __name__ == '__main__':
    sys.exit(main())
