"""Show Riftbound's prices, or stop showing them (#1006, ADR 0030).

    python scripts/riftbound_prices.py          print on or off, then what the card load has stored
    python scripts/riftbound_prices.py off      every card has no price from its next read; the stored prices stay
    python scripts/riftbound_prices.py on

It writes one row in the database RIFTBOUND_DATABASE_URL names, so nothing restarts. The card load runs either way.
Public pages read a file instead, so a change also writes that one when RIFTBOUND_PUBLIC_DIR is set; exit 1 means that write
failed.
"""
import argparse
import sys
from datetime import timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'api'))
from app.games.riftbound.db import connect  # noqa: E402
from app.games.riftbound.publications.cards import follow_switch  # noqa: E402


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description='Turn the Riftbound prices on or off.')
    parser.add_argument('state', nargs='?', choices=('on', 'off'))
    state = parser.parse_args(argv).state
    with connect() as conn:
        if state:
            conn.execute("""INSERT INTO riftbound_price_state(enabled) VALUES (%s)
                ON CONFLICT (singleton) DO UPDATE SET enabled=EXCLUDED.enabled""", (state == 'on',))
        row = conn.execute('SELECT enabled FROM riftbound_price_state').fetchone()
        stored = conn.execute('''SELECT count(*) AS rows, count(market_price) AS amounts, max(source_updated_at) AS published
            FROM riftbound_price''').fetchone()
    print('on' if row and row['enabled'] else 'off')
    print(f"{stored['rows']} prices stored, {stored['amounts']} with an amount")
    if stored['published']:
        print(f"newest published {stored['published'].astimezone(timezone.utc):%Y-%m-%dT%H:%M:%SZ}")
    return follow_switch() if state else 0


if __name__ == '__main__':
    sys.exit(main())
