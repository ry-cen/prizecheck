"""Compare Riftbound's Format rules and reviewed card facts with the Catalog (#959). It writes nothing.

    python scripts/riftbound_format_audit.py

It lists the names in the rules with no card in the Catalog, the sets in only one of the two, the cards held for review
in every version, the reviewed facts whose card isn't in the Catalog, and each card missing a fact the check needs. Run
it after a change to the rules and after a new set loads.

Exit codes: 0 every name and set in the rules is in the Catalog, whatever else is listed; 1 the database is not set,
unreachable or failed; 2 a name or set in the rules is not in the Catalog; 3 the Catalog has no cards.
Environment: RIFTBOUND_DATABASE_URL (never DATABASE_URL).
"""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'api'))
from app.games.riftbound.formats.audit import main  # noqa: E402

if __name__ == '__main__':
    sys.exit(main())
