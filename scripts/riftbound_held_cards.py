"""List, look at, accept or reject the Riftbound cards a load holds for review (#945).

    python scripts/riftbound_held_cards.py list                    the held cards, sorted by why they are held
    python scripts/riftbound_held_cards.py list --decided          every decision, also about cards that are settled
    python scripts/riftbound_held_cards.py show ID                 everything stored about a card, and the code to decide with
    python scripts/riftbound_held_cards.py accept ID CODE --note "why" [--apply]
    python scripts/riftbound_held_cards.py reject ID CODE --note "why" [--apply]

Without --apply, accept and reject print what they would record and record nothing. A decision counts from the next card
load, which needs no --force, and nothing changes on the site before that. It never asks a question, so it runs without a
terminal.

Exit codes: 0 done; 1 the database is not set, unreachable or failed; 2 the request can't be done: no such held or decided
card, an empty note, or wrong arguments; 3 a card load is saving its cards; 4 the code isn't for the card as it is stored
now, so run show again. Exits 2 to 4 record nothing.
Environment: RIFTBOUND_DATABASE_URL (never DATABASE_URL).
"""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'api'))
from app.games.riftbound.catalog.settle import main  # noqa: E402

if __name__ == '__main__':
    sys.exit(main())
