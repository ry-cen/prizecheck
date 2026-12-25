# A sort moves cards to several Locations with one Undo

**Status:** accepted. Owner decision, 2026-12-06, on [#805](https://github.com/ry-cen/prizecheck/issues/805), answering open questions 1 and 2 of the [scan sorting spec](../planning/scan-sorting/spec.md). It amends [ADR 0005](0005-collector-workspace-multi-source-direction.md)'s Move contract as the [collector workspace spec](../planning/collector-workspace/spec.md#multi-source-move-removal-and-undo-resolves-49) settled it, and the [card scanner spec](../planning/card-scanner/spec.md)'s "one Storage Leaf destination". It keeps [ADR 0014](0014-collection-import-in-scope.md)'s "no undo" for a Card Scan.

**Context.** A new collector usually starts with one box of cards in no order. Scanning it puts every card in Unsorted. To organise, the collector then sorts twice: once in the app, moving cards out of Unsorted group by group, and once by hand. Scan sorting lets them sort once. A Sorting Setup sends each copy to a Pile, and each Pile has a Location.

Two earlier decisions stand in the way. The collector workspace spec settled a Move's commit as "One destination Storage Leaf", so sorting Unsorted into five Piles takes five Moves and five Undo records. An owner keeps five Undo records and can undo only the newest, so one wrong sort would cost five taps and push every earlier record out. The card scanner spec saves a Card Scan into one Storage Leaf, so a scan cannot send each Pile to its own Location.

**Decision.**

_A sort._ `POST /api/moves/sort` moves copies from one source Storage Leaf to several destination Storage Leaves in one command. Its body is `{ source_id, items: [{ edition_id, expected_version, quantity, destination_id }], idempotency_key }`, with at most 300 items. One Card Edition may appear once per destination, so its copies can split across Piles. Like a Move's commit, the command does the following.

- Runs in one transaction under the owner lock and advances the owner revision once.
- Checks that the source and every destination are the owner's Storage Leaves. It answers 404 `LOCATION_NOT_FOUND` with the `source_id` or `destination_id` when one is gone or has gained children.
- Checks every item's Holding version and quantity (409 `STALE_HOLDING`, `INSUFFICIENT_QUANTITY`) and every destination's total (409 `QUANTITY_OVERFLOW`). It changes nothing when any check fails.
- Replays by idempotency key, with the digest over the whole body. Another body under the same key answers 409 `IDEMPOTENCY_KEY_REUSED`.

A sort also refuses a Deck as its source (422 `SOURCE_IS_DECK`), because the Sort Unsorted dialog sorts only Storage Leaves that aren't Decks, and a Deck as a destination (422 `DESTINATION_IS_DECK`), because the Pick List puts cards into Decks. It refuses the source as a destination with 409 `SAME_LOCATION`, as a Move's commit and the Pick List do. It does not use the Move manifest, as the Pick List's confirmation does not, so a selection the collector is staging in Collection stays.

_One Undo for the whole sort._ The sort writes one Inventory Undo record of a new kind, `sort`. Undo takes each item's copies out of its destination and puts them back in the source, all or nothing. It answers 409 `UNDO_INCOMPATIBLE` and changes nothing when the source or a destination is no longer a Storage Leaf, a destination holds fewer copies than arrived there, or a return would overflow. The five-record limit and the newest-only rule are unchanged.

_The record's shape keeps the previous release safe._ The previous release treats every record kind except `add` as a Move, and answers `UNDO_INCOMPATIBLE` when an item's source reads NULL (`api/app/core/inventory/moves.py`, `undo_inventory`). So a `sort` record names no source or destination of its own (`source_id` and `destination_id` NULL) and counts one source (`source_count` 1). Its payload is a JSON array of `{ edition_id, quantity, from_id, to_id }`, with the source repeated on every item under `from_id`, never under `source_id`. An item with `source_id` would read to the previous release as a Removal and return copies that are still in their destinations. The command writes the record with `write_undo`, not `record_undo`, which copies a single source into `source_id`.

Migration `core/003_sort_undo.sql` widens `inventory_undo_action_check` to allow `sort` and adds a `sort` branch to `inventory_undo_source_present`: `source_id IS NULL AND destination_id IS NULL AND source_count = 1`. It only widens checks, so the previous release's CI passes against it. It is a core migration, because `inventory_undo` is in every game's database.

_A Card Scan may save to one Storage Leaf per Pile._ Stage 3 of scan sorting ([#806](https://github.com/ry-cen/prizecheck/issues/806)) lets a Card Scan with a Sorting Setup save each Pile's rows to that Pile's Storage Leaf in one save. A scan without a Sorting Setup still saves to one Storage Leaf. A Deck is still never a scanner destination, and the save still writes no Undo record. A Pile may route copies by price (`price_at_least`) while scanning, but the scanner still never shows a price, so the card scanner spec's "Prices or values while scanning" stays out of scope for what the collector sees.

**Consequences.**

- A sort and its Undo cost the collector one tap each, and a sort takes one of the five Undo records.
- A Move's commit still has one destination, and an Inventory Removal is unchanged.
- During an activation overlap, or after a rollback, the previous release lists a `sort` record and offers its Undo. Undoing it answers `UNDO_INCOMPATIBLE` and changes nothing, and the collector can dismiss it. `api/tests/test_sort_moves.py` runs the previous release's Undo statements against a `sort` record.
- The gateway accepts up to 64 KiB on this route for both games, as on Pokémon's Decklist Import (`auth/src/server.ts`), under nginx's 64k. 300 items with every number at its largest come to about 57 KB. A sort that needs more than 300 items, one per Card Edition and Pile, takes more than one command, and each takes one of the five Undo records.
- Riftbound serves the same command from its own database since [#953](https://github.com/ry-cen/prizecheck/issues/953), and both games' Collections share one dialog (`web/src/workspace/SortLocationDialog.tsx`). Each game has its own Sorting Setups.
- `CONTEXT.md`'s **Card Scan** says "all into one chosen Storage Leaf". It changes when #806 lands.

**Rejected options.**

- Several destinations on the Move manifest's commit. Staged items are keyed by source and Card Edition, so one Edition could not split across Piles without changing that key, and starting the sort would discard the selection the collector is staging in Collection.
- One Move per Pile, each with its own Undo record. A five-Pile sort would take all five Undo records and need five Undos in order.
- Writing the source under each item's `source_id`. The previous release would undo the record as a Removal and put copies back in the source while they stay in their destinations.
