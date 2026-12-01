# Holdings API

The API behind adding copies to a collector's Collection: an Add is idempotent on replay, increments counts, stays private to its owner, rolls back on failure, and stops at the maximum quantity.

## Sub-features

- `holdings-add` adds copies, replays safely and keeps other collectors out.
- `holdings-concurrency` serializes concurrent Adds and rolls back a failed one.
- `holdings-limits` enforces the maximum quantity and refreshes the inventory cursor.

## How to get to it (user POV)

- Any `Add cards` action in Collection or Catalog calls it (see [Collection: add cards](./collection-add-cards.md)). There is no direct user entry; the browser spec is the user path, this file proves the server side.

## Driving it with npm run verify

Preconditions:

- Doctor reports `DB-backed: ready`.

- **All holdings tests.** `npm run verify -- --suite api --pytest-workers 2 -- api/tests/test_holdings.py`. `verification.log` reports 3 passed: `test_add_replay_increment_privacy_and_boundaries`, `test_concurrent_adds_and_failure_rollback`, `test_maximum_quantity_and_inventory_cursor_refresh`.
- **One test.** Append `-k replay` (or a node id) after the file.

## Gotchas

- A bare `pytest api/tests/test_holdings.py` fails: the tests need the runner's migrated database and environment.
- On Linux the first run of a new selection prepares under exclusive admission, then requeues; that is expected.
