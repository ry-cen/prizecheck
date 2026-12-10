# Holdings API

The API behind adding copies to a collector's Collection: an Add is idempotent on replay, increments counts, stays private to its owner, rolls back on failure, and stops at the maximum quantity (2^63-1 copies of one Edition in one Location; at most 200 Editions in one batch).

## Sub-features

- `holdings-add` adds copies, replays safely and keeps other collectors out.
- `holdings-concurrency` serializes concurrent Adds and rolls back a failed one.
- `holdings-limits` enforces the maximum quantity and refreshes the inventory cursor.
- `holdings-batch` adds up to 200 Editions in one revision, replays by key, and takes them back with one newest-only Undo.

## How to get to it (user POV)

- Every `Add cards` action in Collection or Catalog adds through `POST /api/holdings/batch` (`web/src/games/pokemon/catalog/pokemonAdd.ts`), covered by `test_batch_add.py` (see [Collection: add cards](./collection-add-cards.md)). `POST /api/holdings` and `GET /api/holdings/{location_id}` have no caller in the web app; specs use them to set up data, and `test_holdings.py` proves their server side.

## Driving it with npm run verify

Preconditions:

- Doctor reports `DB-backed: ready`.

- **All holdings tests.** `npm run verify -- --suite api --pytest-workers 2 -- api/tests/test_holdings.py`. `verification.log` reports 3 passed: `test_add_replay_increment_privacy_and_boundaries`, `test_concurrent_adds_and_failure_rollback`, `test_maximum_quantity_and_inventory_cursor_refresh`.
- **Batch add, the path collectors use.** `npm run verify -- --suite api --pytest-workers 2 -- api/tests/test_batch_add.py`: 5 tests, covering one-revision adds and replay by key, all-or-nothing refusal, Undo and adds into a Deck.
- **One test.** Append `-k replay` (or a node id) after the file.

## Gotchas

- A bare `pytest api/tests/test_holdings.py` fails: the tests need the runner's migrated database and environment.
- On Linux the first run of a new selection prepares under exclusive admission, then requeues; that is expected.
