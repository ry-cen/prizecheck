# Game runtime: what one game's API supplies to the shared core

**Status:** implemented for #683 (WP-A), under [ADR 0023](../../adr/0023-split-core-and-games-by-composition.md). No Riftbound route changed.

## The seam

`app.core.game_runtime.GameRuntime` holds six things a game owns: `connect` (its database), `verify` (its gateway sign-in check), `cursor_secret` (its cursor key, read lazily), `counter` (its own request counter), `capabilities` (the core route groups it serves) and `root_unsorted` (what its Location commands may do to the root Unsorted). An entry passes one to `build_app(runtime=...)`; the builder stores it on `app.state.game_runtime`.

Core handlers take `user_id = Depends(verified_user)` and `game = Depends(game_runtime)` from `app.core.game_runtime` and open `game.connect()`. The wrapper keeps `app.identity.verified_user`'s three `Header` parameters, so the API contract is unchanged, and it awaits the runtime's verifier exactly once. An app with no runtime fails closed with a 500 before any database is opened.

## Rule

The core handlers for Collection, Holdings, Moves, Locations, Decks, the Want List, the Pick List and imports never import `app.db` or `app.identity`. Their reads and commands take `connect=` and `cursor_secret=` from the caller. `test_core_seam_modules_name_no_entry_globals` in `api/tests/test_game_runtime.py` pins this for a list of modules, not for all of core. It does not check a module outside the list, even one that a listed module imports.

Other core modules may import `app.db` ([ADR 0023](../../adr/0023-split-core-and-games-by-composition.md), amendment of 2026-12-10). Those that do include Friends, Loans, the Trade List, account settings, a Deck's captured contents, card art and readiness. Most of them also import `app.identity`. Riftbound's app loads neither `app.db` nor `app.identity`: its core routes connect through `GameRuntime.connect`.

The same test reads every core module for the name `INTERNAL_AUTH_SECRET` and allows it only in `prices/price_budget.py`.

## Cursors

`encode_cursor`, `cursor_key`, `decode_cursor`, `deck_cursor_encode` and `deck_cursor_decode` require a keyword `secret`. Pokémon's is `INTERNAL_AUTH_SECRET`, so old cursors still decode. Riftbound's is HMAC-SHA256 of its own gateway key over a fixed label, so a cursor never crosses games even if both are configured with the same secret. A missing key keeps its errors: 400 INVALID_CURSOR when decoding, a `KeyError` (500) when signing.

Request signatures carry no game label, so the two games must not share a gateway key.

## Counters

Each runtime has its own `OperationCounter`. `build_app` binds a database writer to it and the lifespan stops only that counter. Pokémon's runtime uses the process-wide counter, so importing `app.riftbound_main` no longer rebinds Pokémon's writer. A legacy build with only `connect=` still shares the process counter. Tests that replace a writer do it after the build.

## Capabilities

A `Capability` names a group of core routes, and `app.core.inventory.capabilities.ROUTES` maps each one to its router. A test checks that every capability has routes.

| Capability | Routes |
| --- | --- |
| `COLLECTION_READS` | `GET /api/collection/editions/{id}`, `/sets`, `/revision` (`app.core.inventory.collection_routes`) |
| `LOCATION_TREE_READ` | `GET /api/location-tree` (the `tree` route of `app.core.inventory.location_tree`) |
| `COLLECTION_WRITES` | `POST /api/holdings/batch` (batch Add), and the selection, Move, Inventory Removal, sort and Undo routes of `app.core.inventory.moves`: `POST /api/moves/manifests`, `PUT …/{id}/items`, `DELETE …/{id}`, `POST …/{id}/commit`, `POST …/{id}/remove`, `POST /api/moves/sort` ([ADR 0028](../../adr/0028-sort-to-several-locations-with-one-undo.md)), `GET /api/moves/undo`, `POST` and `DELETE /api/moves/undo/{id}` |
| `LOCATION_COMMANDS` | `POST /api/location-tree`, `POST /api/location-tree/batch`, `PATCH` and `DELETE /api/location-tree/{id}` (create, create several, rename and move, delete) |
| `DECKS` | `POST` and `GET /api/decks`, `GET` and `PATCH /api/decks/{id}`, `POST /api/decks/{id}/deck-list/changes`, `PUT /api/decks/{id}/cover` (`app.core.decks.routes`), and `DELETE /api/decks/{id}` (the `delete_deck` route of `app.core.decks.deck_deletion`): create, rename and move, the index, the detail, the batch Deck List change, the cover and delete to Unsorted |
| `DECK_PICK_LIST` | `GET /api/decks/{id}/pick-list` and `POST /api/decks/{id}/pick-list/confirm` (`app.core.decks.deck_pick_list`): a Deck's Pick List and Gather |

`COLLECTION_WRITES` is one capability because a batch Add's Undo record is undone through the Moves routes. It leaves out the single Add (`POST /api/holdings`) and the Move without Undo (`…/commit-without-undo`). `LOCATION_COMMANDS` leaves out Hidden and For trade, which need Friends and Trading. `DECKS` leaves out the per-line Deck List routes, the Target Format, format checks, cost, publication, export and import routes. `DECK_PICK_LIST`'s Gather writes one Move's Undo record, undone through `COLLECTION_WRITES`.

Riftbound's app mounts `routers_for(RIFTBOUND)` after its own Catalog, card picture and Collection listing routes and before its own Want List and Format check, so it serves those and exactly what its runtime declares (#683, WP-B, WP-C and WP-E1). Pokémon declares every capability but keeps mounting its own routers in their historical order, because the route and endpoint snapshots pin each handler's module. A test checks that each route its capabilities name is among them. `GET /api/collection/holdings` is each game's own route, because its filters are the game's card facets (`app.games.pokemon.inventory.collection`, `app.games.riftbound.collection`, #948); both build the page with the same core read and models.

The core routes also return the social fields Pokémon shows: lent copies, borrowed copies, and Hidden and For-trade Locations. Riftbound has no Friends, Loans or Trades, so they always read empty there. Its generated client (`web/src/games/riftbound/inventory_generated.ts`) leaves them out. It covers every inventory route Riftbound serves, and `scripts/generate_riftbound_inventory_client.py` fails when that set changes.

## Decks

`DECKS` gives a game the Deck fundamentals with no Format (#663, WP-E1 in #683). The core answers carry no Target Format. The core baseline's `deck_list.target_format` column still defaults to `'standard'`, so every Riftbound Deck List stores that value when its Deck is created, but no core route reads, sets or returns it. Dropping or replacing that default for Riftbound belongs to Deck formats and legality in M8 of #683. The index row is a Deck's tree fields with `deck_list_total` and `in_deck`. The detail is the Deck, the owner revision, the Deck List and each line's ownership (in this Deck, elsewhere, lent, not owned). The index row's `cover` and the detail's `cover_edition_id` are the Deck's cover card (#950), changed with `PUT /api/decks/{id}/cover`. A Deck List line carries the display fields a Holding of the same Edition carries (`HoldingView`'s card fields, read by `app.core.inventory.collection.edition_display`) and its `card_types`. With no pick, a line of the game's own cover type leads (Riftbound's Legend), and otherwise the line with the most copies. Card Types and that cover type come from the runtime's `deck_rules` (`app.core.decks.deck_rules`). The batch change answers the new Deck List and ownership, kept for replay. A new line needs an Edition that is active in the game's own catalog (422 `EDITION_UNAVAILABLE`); a line whose Edition was retired can still be changed or removed.

Pokémon keeps its Deck routes in `app.games.pokemon.decks.routes`, because the endpoint snapshot pins each handler's module, and their answers add the Target Format and format results, and choose the automatic cover by Pokémon's own rule. Its create, index, batch change and cover handlers call the same core functions the core routes call: `app.core.decks.store.new_deck`, `app.core.decks.index.deck_page`, `app.core.decks.store.apply_deck_list_changes` and `app.core.decks.store.change_cover`. Each takes the game's `root_unsorted`; the batch change also takes how the game builds and replays its answer. Rename was already shared (`apply_edit`), and so was delete (`app.core.decks.deck_deletion`, which now passes the runtime's `root_unsorted`).

## Want List, Pick List, Gather and Put away

`DECK_PICK_LIST` gives a game a Deck's Pick List with its confirmation (Gather), M6 of #683. The Want List's capture, counting and answer are `app.core.decks.want_list`, which takes the runtime's `connect` and `root_unsorted`. Each game serves `GET /api/want-list` itself, and adds what a line offers to switch to through the capture's `extra` read and the answer's `line_extra`, so the core Want List imports neither Swap hints nor Will accept. Pokémon's `app.games.pokemon.decks.want_list` reads its own line display and adds the Swap hint. Riftbound's `app.games.riftbound.decks.want_list` shows the display fields a Holding carries and adds `versions`, every owned version of the line's card (#952). Its cost (`GET /api/want-list/cost`) is each game's own route over `app.core.decks.want_list_cost`. Both games' Mass Entry exports (Buy missing) take their copies, pins and answer from `app.core.decks.mass_entry_export`; Riftbound's (`app.games.riftbound.exports`) adds `foil`, a second list, since TCGplayer picks one finish for a whole list. What is offered is core's (`app.core.decks.swap_hints`), which takes the Editions that may stand in for a line from the game: Pokémon's share its Reprint Group, Riftbound's its Card Identity, less any held for review (`app.games.riftbound.decks.owned_versions`). The Pick List routes (`app.core.decks.deck_pick_list`) take the runtime's database, so both games serve the same handlers. A Gather is one Move with one Undo record. Put away has no route of its own: it is a Move out of one Deck committed with `put_away`, which the core commit already checks (422 `PUT_AWAY_NEEDS_ONE_DECK`); its Undo returns the copies to the Deck as surplus. The Pick List's `put_away` lists a Deck's copies beyond its Deck List with their Holding versions; the Riftbound Deck detail shows no surplus, pending the owner's decision.

The social parts read empty for a game without Friends: lent and borrowed copies, Loan reservations and Loan picks. Riftbound's client leaves the Want List line's `lent` and `borrowed` out.

Riftbound's Decks client is `web/src/games/riftbound/decks_generated.ts`. `scripts/generate_riftbound_decks_client.py` covers exactly the Deck, Want List and Pick List routes Riftbound serves, except the Format check and publications, which have their own clients (`format_checks_generated.ts` and `publications_generated.ts`), and leaves `lent` out of the ownership type, as the inventory client leaves out the social fields.

## Root Unsorted

A runtime's `root_unsorted` is a `RootUnsorted` value. The Location commands (`app.core.inventory.location_tree`) read it, so the policy is the game's and the handlers stay shared.

| Value | Game | Behaviour |
| --- | --- | --- |
| `MANAGEABLE` | Pokémon, Riftbound | An empty root Unsorted can be renamed, moved or deleted, and it can be given child Locations. |
| `FIXED` | None | The root Unsorted is never renamed, moved or deleted, empty or not, and no Location or Deck goes under it. Each attempt answers 409 `UNSORTED_FIXED` and changes nothing. |

The root Unsorted is the top-level Storage Leaf named Unsorted. It is created with a new owner, on the first tree read or the first write that locks the owner; an owner row that has no Location and no recorded command gets one on its next Location tree, Decks or settings read, or its next write through `owner_and_rows`. Under `MANAGEABLE` a collector who renamed, moved or deleted it keeps that choice: a new one is made only when cards need it, as when a Deck that holds cards is deleted or, in Pokémon, a Trade or Loan puts cards there. Riftbound was `FIXED` until #956. In both games a Location created in or moved into a stocked Storage Leaf can put its cards in a nested Location named Unsorted (`create_unsorted_child`).

## Composing a new game

1. Write `games/<game>/runtime.py` with its own `connect`, `verify`, `cursor_secret`, a fresh `OperationCounter()` and its `root_unsorted` policy.
2. Declare its capabilities and mount `routers_for(<GAME>)`. Mount any other core router, or named routes of one chosen with `app.core.routing.only` (which fails at construction on a missing or ambiguous name), explicitly.
3. Build the entry with `build_app(..., runtime=<GAME>)`.
