# Pokémon folder split: classification and waves

**Status:** plan for [#801](https://github.com/ry-cen/prizecheck/issues/801), step 1, made on `dev` at `e33644d1`
(2026-12-07); the files `dev` added up to `b581db40` (2026-12-09) have rows too. Rules:
[ADR 0023](../../adr/0023-split-core-and-games-by-composition.md) and [frontend composition](frontend-composition.md).

**Progress, 2026-12-11.** Every wave but A7 has merged into `dev`, in the order of the [waves table](#waves), ending at
`4f5e2a93`. A cleanup pull request that moves no file, #857, landed between W11 and A8. A7 is skipped: the owner decided on 2026-12-10 that `app.db` stays where it is. The scan's findings, the counts, the paths and the
sizes below describe `dev` at the commits above, before any move. Where a wave found a class or target wrong, its row is
corrected and names the wave.

## Classes

- **pokemon**: knows a Pokémon value (Formats, card kinds, TCGdex or TCGplayer, a `/api/pokemon` route, the Pokémon
  notice) or exists only for Pokémon's pages: Collection, Catalog, Decks and the Want List, the scanner, Trades,
  Loans and their item threads, Discover, the Published Deck, Reports and the owner's catalog review. Moves to
  `web/src/games/pokemon/` or `api/app/games/pokemon/`.
- **shared**: game-free, and used by Riftbound or by account pages (sign-in, Settings' account sections, Friends,
  Invite Link). Stays at the top of `web/src/`, or moves to `api/app/core/`.
- **mixed**: shared mechanics with a Pokémon value inside. The row says what Pokémon passes in after the split
  (keyword-only or required, no default).

**How it was checked.** Web imports come from `scripts/web_imports.mjs`, the parser `scripts/check_web_boundaries.py`
uses, resolved by its rules; "Riftbound uses it" means a non-test file under `web/src/games/riftbound/` imports it, and
"reaches" means it does so through other files. With the tables below, a scratch check finds no shared file importing
a pokemon file, and Riftbound reaches pokemon files only through mixed ones. API imports come from an AST walk of
`api/app`, function-level imports included.

**Reading the web table.** A `folder/**` row covers every file in that folder that no other row names. A test
(`*.test.ts`, `*.test.tsx`) follows the module with its name in the same folder, shown as "+1 test"; a test with no
such module follows its folder row. Tests stay where their module goes.

**Counts, as of the plan date; the corrected rows are not recounted.** Web, outside `games/`, `ui/`, `shell/` and
`commands/`: 769 tracked files in 116 rows, 676 pokemon (175 of them scanner fixtures), 69 shared, 24 mixed (17 modules
and 7 tests). API: 47 tracked files in 46 rows
(`social/name_filter_words.txt` goes with `name_rules`); targets below.

## What the scan found

- Riftbound already reaches Pokémon code. `games/riftbound/CatalogAdd.tsx` imports `catalog/catalogText.ts`, which
  imports `games/pokemon/formats.ts`; Riftbound also reaches Pokémon's `catalog_browse_generated.ts` and
  `collection_generated.ts` through `catalog/addQueue.ts` and five `workspace/` modules. The web check reads direct
  imports only, so it passes.
- Seven Riftbound files import `TreeNode` from Pokémon's `location_generated.ts`.
- `shell/` is not all shared. `main.tsx`, `shell/lazyPages.ts`, `Shell.tsx`, `routes.ts`, `HeaderActions.tsx`,
  `openScanner.ts` and `shell/ios/` are Pokémon's app: they name its pages or read its Collection.
- `ui/variantLabel.ts` holds Pokémon's finish words (`Reverse Holo`) and TCGdex descriptor keys; Riftbound imports its
  `UNSPECIFIED_VARIANT`.
- Pokémon's files import each other in cycles: `decks/`, `trades/`, `loans/`, `inbox/`, `threads/` and three
  `social/` files form one cycle of 234 files, and `owner/` with two top-level review pages another. Moving a file
  into `games/pokemon/` while a Pokémon file at the top still imports it fails the web check, so without help the
  waves must go importers first (`main.tsx` down) and move that cycle in one pull request. Wave W0 lets the check know
  which top-level files are Pokémon's, so any wave order passes.
- Riftbound's API reaches nine root modules through `core/inventory/capabilities.py`: `location_tree`,
  `deck_deletion`, `deck_pick_list`, `inventory_core`, `copy_allocation`, `borrowed_copies` and three `social`
  modules. All are core; none is Pokémon-valued.
- `app.db` reads `DATABASE_URL`, the database that holds Pokémon's tables and identity's. Riftbound's core routes get
  their connection from `GameRuntime.connect` instead.

## Web: the folders outside the table

- `games/`: `games/pokemon/` holds `formats.ts` and `deckGroups.ts`; `games/riftbound/` is Riftbound's. Not shared, by
  definition.
- `ui/`: shared, except the rows below.
- `commands/`: shared (`attempt.ts`).
- `shell/`: shared, except the rows below.

The rows in `shell/` and `ui/` that are not shared:

| Path | Class | Why |
| --- | --- | --- |
| `shell/lazyPages.ts` | pokemon | Pokémon's table of lazy pages |
| `shell/HeaderActions.tsx` | pokemon | phone header of Pokémon's shell; mounts the Inbox |
| `shell/openScanner.ts` | pokemon | opens Pokémon's scanner |
| `shell/ios/**` (11 files) | pokemon | iOS prototype of Pokémon's Collection (`collection_generated.ts`) |
| `shell/AppNavigation.test.ts`, `shell/CatalogNavigation.test.ts`, `shell/PublishedDeckPanel.test.ts` | pokemon | they test `main.tsx` and `public/PublishedDeckPanel.tsx` |
| `shell/Shell.tsx` | mixed | Pokémon's app frame (tabs, Loan and scanner providers); `public/PublicLayout.tsx` imports its `Wordmark`: move `Wordmark` to a shared file, the rest is pokemon |
| `shell/routes.ts`, `shell/useRoute.ts`, `shell/keptPages.ts` (and their tests) | pokemon | Pokémon's page table and router; nothing outside Pokémon's app uses them once `SignIn.tsx` and `DeadEnd.tsx` take what they need as props or from `public/publicRoutes.ts` (corrected in S5; the plan had a shared router that takes a page table) |
| `ui/variantLabel.ts` | mixed | Pokémon finish words and TCGdex keys; Riftbound uses only `UNSPECIFIED_VARIANT`: the constant stays in `ui/unspecifiedVariant.ts` and the rest moves (corrected in S4; the plan took the finish words in) |
| `ui/PriceCredit.tsx` | pokemon | credits Pokémon's price source; only Pokémon's Settings shows it (corrected in W11; the plan had no row) |
| `ui/editionPrice.test.ts` | pokemon | test of `EditionPrice.tsx` (corrected in W11; the plan had no row) |

## Web table

**Top of `web/src/`**

| Path | Class | Why |
| --- | --- | --- |
| `CatalogReview.tsx` | pokemon | owner review of Pokémon catalog changes |
| `DeckCost.tsx` | pokemon | a Deck's cost from Pokémon prices |
| `DeckLiveExport.tsx` | pokemon | Pokémon TCG Live export |
| `DeckMassEntryExport.tsx` | pokemon | TCGplayer Mass Entry export |
| `EditionCorrections.tsx` | pokemon | Pokémon Edition corrections |
| `EditionPrice.tsx` | pokemon | Pokémon Edition prices |
| `ExportOutput.tsx` | pokemon | used only by the two Deck export pages |
| `MetadataReport.tsx` | pokemon | Pokémon card-attribute reports |
| `MetadataReview.tsx` | pokemon | owner review of Pokémon card attributes |
| `MissingCardReports.tsx` | pokemon | Pokémon missing-card reports |
| `PublishedLiveExport.tsx` | pokemon | TCG Live export of a Published Deck |
| `PublishedMassEntryExport.tsx` | pokemon | TCGplayer export of a Published Deck |
| `catalog_browse_generated.ts` | pokemon | generate_catalog_browse_client.py; /api/pokemon/catalog |
| `collection_generated.ts` | pokemon | generate_collection_client.py; Pokémon's /api/collection and its facets (CardCategory, ElementalType, TrainerType) |
| `decks_generated.ts` | pokemon | generate_decks_client.py; Pokémon Decks with CardKind |
| `discovery_generated.ts` | pokemon | generate_discovery_client.py; Discover with Pokémon Formats |
| `format_checks_generated.ts` | pokemon | generate_format_checks_client.py; Pokémon Format checks |
| `generated.ts` | pokemon | generate_client.py; /api/pokemon/catalog, missing-card and owner routes |
| `live_export_generated.ts` | pokemon | generate_live_export_client.py; TCG Live export |
| `main.tsx` | pokemon | the Pokémon app's entry (web/index.html), as games/riftbound/connected/main.tsx is Riftbound's |
| `mass_entry_generated.ts` | pokemon | generate_mass_entry_client.py; TCGplayer Mass Entry |
| `metadataReportLink.ts` | pokemon | link to the Pokémon attribute report |
| `metadata_generated.ts` | pokemon | generate_metadata_client.py; Pokémon card attributes |
| `prices_generated.ts` | pokemon | generate_prices_client.py; Pokémon prices |
| `publications_generated.ts` | pokemon | generate_publications_client.py; Pokémon Published Decks |
| `reconciliation_generated.ts` | pokemon | generate_reconciliation_client.py; Pokémon catalog reviews |
| `scanner_generated.ts` | pokemon | generate_scanner_client.py; Pokémon scanner |
| `sorting_generated.ts` | pokemon | generate_sorting_client.py; `/api/sorting/standing`, which Pokémon's app serves (`games/pokemon/sorting/standing.py`); imported by `scanner_generated.ts` and Sort Unsorted |
| `trade_send_generated.ts` | pokemon | generate_trade_send_client.py; only Pokémon's Trades page sends trades |
| `trades_generated.ts` | pokemon | generate_trades_client.py; trades with /api/pokemon/trades/value |
| `want_list_cost_generated.ts` | pokemon | generate_want_list_cost_client.py; /api/pokemon/want-list/cost |
| `want_list_generated.ts` | pokemon | generate_want_list_client.py; /api/pokemon/want-list |
| `collection_import_generated.ts` | mixed | generate_collection_import_client.py; core import shapes that Riftbound-reached collectionImport/ uses, plus /api/pokemon/collection-imports requests: generator writes the shapes to a shared file and the requests to games/pokemon |
| `holdings_generated.ts` | mixed | generate_holdings_client.py; core Holding shapes plus Pokémon's /api/holdings requests (batchAddHoldings, which Riftbound-reached cardActions.ts calls): same generator split |
| `location_generated.ts` | mixed | generate_location_client.py; core TreeNode shapes (7 Riftbound files import them) plus Pokémon's /api/location-tree requests: same generator split |
| `moves_generated.ts` | mixed | generate_moves_client.py; core MoveError and Move shapes plus Pokémon's /api/moves requests: same generator split |
| `settings_generated.ts` | mixed | generate_settings_client.py; core settings shapes (WantListCounting, preferences) plus Pokémon's /api/settings requests: same generator split |
| `assets.d.ts` | shared | asset module types |
| `base.css` | shared | base styles |
| `gameScope.ts` (+1 test) | shared | the GameId both games key browser state by |
| `inventoryUndo.ts` | pokemon | Pokémon's Undo client: it calls `/api/moves/undo`. Riftbound uses only `inventoryUndoLifecycle.ts` (corrected in W11) |
| `inventoryUndoLifecycle.ts` | shared | Undo lifetime; Riftbound uses it |
| `inventoryUndoNotice.ts` | pokemon | the dismissals of that Undo client; Riftbound does not use it (corrected in W11) |
| `profile_generated.ts` | shared | generate_profile_client.py; account-wide profile and invite routes |
| `signInMessages.ts` | shared | sign-in failure words |
| `social_generated.ts` | mixed | generate_social_client.py; account-wide social routes (friends, inbox, threads, loans, trades) plus the three requests whose router A8 gave to Pokémon (corrected in S6) |
| `tailwind.css` | shared | styles; Riftbound's pages load it |
| `tokens.css` | shared | design tokens; Riftbound's pages load it |

**`catalog/`**

| Path | Class | Why |
| --- | --- | --- |
| `catalog/**` (23 files) | pokemon | rest of catalog/: Pokémon's Catalog page (Formats, set eras, TCGdex art) |
| `catalog/AddBar.tsx` | shared | Riftbound's Catalog add uses it |
| `catalog/PinnedControls.tsx` | shared | Riftbound uses it |
| `catalog/QuickAdd.tsx` | shared | Riftbound uses it |
| `catalog/addQueue.ts` | mixed | Riftbound uses it; generic already except `editionWords`, which is Pokémon's and moves (corrected in S2) |
| `catalog/cardActions.ts` (+1 test) | mixed | Riftbound uses it; holds Pokémon's batch-add sender as the default: take the sender as a required argument |
| `catalog/catalogText.ts` (+1 test) | mixed | Riftbound uses it; re-exports Pokémon Formats, standing words and Browse kinds (allow-list line): Pokémon callers import those from games/pokemon |
| `catalog/recoveryNotice.ts` (+1 test) | pokemon | words for Pokémon's Undo client; Riftbound took only "Queue cleared." from it, which is now in `catalog/catalogText.ts` (corrected in W11) |
| `catalog/useAddToast.ts` (+1 test) | pokemon | the Catalog's add toast, on Pokémon's Undo client (corrected in W11) |
| `catalog/usePlaces.ts` | pokemon | reads Pokémon's `/api/location-tree`; every caller of the hook is Pokémon's (corrected in S2) |
| `catalog/useStoredAddQueue.ts` (+1 test) | shared | Riftbound uses it; it imports no game, the game is a required field, and sign-out has to know every game's storage key (corrected in S2, no change made) |

**`collectionImport/`**

| Path | Class | Why |
| --- | --- | --- |
| `collectionImport/**` (11 files) | shared | rest of collectionImport/: Riftbound's Collection Import uses it through importPort |
| `collectionImport/CollectionImportPage.tsx` | pokemon | Pokémon's Collection Import page |
| `collectionImport/ExportHelp.tsx` | pokemon | export help naming Pokémon sources |
| `collectionImport/route.ts` | pokemon | the path of Pokémon's Collection Import page |

**`decks/`**

| Path | Class | Why |
| --- | --- | --- |
| `decks/**` (92 files) | pokemon | Pokémon Decks, Deck import and the Want List |

**`discover/`**

| Path | Class | Why |
| --- | --- | --- |
| `discover/**` (2 files) | pokemon | Discover of Pokémon Published Decks |

**`inbox/`**

| Path | Class | Why |
| --- | --- | --- |
| `inbox/**` (3 files) | pokemon | the Inbox lists Pokémon trades and loans |

**`loans/`**

| Path | Class | Why |
| --- | --- | --- |
| `loans/**` (34 files) | pokemon | loans of Pokémon copies |

**`owner/`**

| Path | Class | Why |
| --- | --- | --- |
| `owner/**` (21 files) | pokemon | owner review of the Pokémon catalog |

**`public/`**

| Path | Class | Why |
| --- | --- | --- |
| `public/**` (10 files) | shared | rest of public/: sign-in, public layout, invite and dead-end pages |
| `public/LandingPage.tsx` | pokemon | the landing page describes Pokémon cards and carries the Pokémon notice |
| `public/OwnerBar.tsx` | pokemon | part of the Published Deck page |
| `public/PublicPageView.tsx` | pokemon | maps public paths to Pokémon's lazy pages |
| `public/PublishedCardPopup.tsx` | pokemon | part of the Published Deck page |
| `public/PublishedDeckPage.tsx` | pokemon | a Published Deck is a Pokémon Deck |
| `public/PublishedDeckPanel.tsx` | pokemon | part of the Published Deck page |
| `public/PublishedExportDialog.tsx` | pokemon | part of the Published Deck page |
| `public/publishedDeckModel.ts` | pokemon | part of the Published Deck page (allow-list line ends when it moves) |

**`reports/`**

| Path | Class | Why |
| --- | --- | --- |
| `reports/**` (7 files) | pokemon | Pokémon missing-card reports |

**`scanner/`**

| Path | Class | Why |
| --- | --- | --- |
| `scanner/**` (297 files) | pokemon | Pokémon scanner, its models and parity fixtures |

**`settings/`**

| Path | Class | Why |
| --- | --- | --- |
| `settings/**` (7 files) | shared | rest of settings/: account sections (privacy, blocked, discovery) |
| `settings/ForTradeLocationsSection.tsx` | pokemon | Pokémon's Locations |
| `settings/HiddenLocationsSection.tsx` | pokemon | Pokémon's Locations |
| `settings/SettingsPage.tsx` | pokemon | Pokémon's Settings page: composes the account sections with Pokémon's Location and Want List sections |
| `settings/WantListCountingSection.tsx` | pokemon | Pokémon's Want List setting |
| `settings/wantListCounting.ts` | shared | Riftbound's Want List uses it; imports only the mixed settings client |

**`social/`**

| Path | Class | Why |
| --- | --- | --- |
| `social/**` (4 files) | shared | rest of social/: friends, block and suspension words |
| `social/FriendCollectionPage.tsx` | pokemon | a friend's Pokémon Collection |
| `social/FriendsDrawer.tsx` | mixed | the friends list; reads the loans-ending words and the Inbox's loans-changed hook: take both from Pokémon's shell |
| `social/FriendsWhoHaveThis.tsx` | pokemon | part of the Pokémon Catalog card popup |
| `social/WantListFriends.tsx` | pokemon | part of the Pokémon Want List |
| `social/confirmationRetry.ts` | pokemon | retry of Pokémon trade and loan confirmations |
| `social/friendCards.ts` (+1 test) | mixed | friend paths are game-free (sign-in uses friendHandleAt); copy and Printing text is Pokémon's: split the paths out |
| `social/friendshipEnding.ts` | pokemon | names the Pokémon loans an unfriend ends |

**`sorting/`**

| Path | Class | Why |
| --- | --- | --- |
| `sorting/**` (3 files) | pokemon | Sorting Setups and their Piles, with Pokémon's `CardCategory` conditions; only Sort Unsorted in Pokémon's Collection uses them, and Riftbound does not reach them |

**`threads/`**

| Path | Class | Why |
| --- | --- | --- |
| `threads/**` (30 files) | pokemon | item threads of Pokémon trades and loans |

**`trades/`**

| Path | Class | Why |
| --- | --- | --- |
| `trades/**` (72 files) | pokemon | trades of Pokémon copies |

**`workspace/`**

| Path | Class | Why |
| --- | --- | --- |
| `workspace/**` (41 files) | pokemon | rest of workspace/: Pokémon's Collection page and its Location, Move and Sort Unsorted dialogs (Riftbound reaches none of the new ones) |
| `workspace/SortLocationDialog.tsx`, `workspace/sortLocation.ts` | shared | both games' Sort Unsorted since #953; each game's Sorting Setups and requests are in its own folder |
| `workspace/StarterLocationsDialog.tsx`, `workspace/starterLocations.ts` | shared | both games' Starter Locations since #953; each game's sets are in its own folder |
| `workspace/GalleryControls.tsx` | mixed | Riftbound uses it; typed on Pokémon's CollectionSet: take the set type in |
| `workspace/KitLayer.tsx` | shared | Riftbound reaches it |
| `workspace/LocationNav.tsx` | shared | Riftbound uses it |
| `workspace/SelectionBar.tsx` | shared | Riftbound reaches it |
| `workspace/StaleBanner.tsx` | shared | Riftbound uses it |
| `workspace/accountPreferences.ts` (+1 test) | shared | Riftbound uses it; it imports no game and its key function requires the game (corrected in S3, no change made) |
| `workspace/collectionIdle.ts` (+1 test) | shared | Riftbound reaches it |
| `workspace/galleryModel.ts` (+1 test) | mixed | Riftbound uses it; Pokémon facets (CardCategory, ElementalType, TrainerType): take the facet types and lists in |
| `workspace/galleryPrefs.ts` | pokemon | Pokémon's stored Collection preferences; moves whole (corrected in S3) |
| `workspace/inventoryUndoLifecycle.test.ts` | shared | test of the shared inventoryUndoLifecycle.ts; stays |
| `workspace/inventoryUndoNotice.test.ts` | pokemon | test of `inventoryUndoNotice.ts`; moves with it (corrected in W11) |
| `workspace/locationNames.ts` | shared | Location name casefolding; Riftbound uses it (moved here from `games/riftbound/local/`) |
| `workspace/locationTree.ts` (+1 test) | shared | Riftbound uses it |
| `workspace/media.ts` | shared | Riftbound uses it |
| `workspace/selectionModel.ts` (+1 test) | mixed | Riftbound uses it; typed on Pokémon's BorrowedMoveItem: declare the shape it reads |
| `workspace/useDebouncedValue.ts` | shared | Riftbound reaches it |
| `workspace/useSelection.ts` (+1 test) | mixed | Riftbound uses it; its type parameters default to Pokémon's `GalleryHolding`: callers name their Holding type (corrected in S3) |
| `workspace/useStaleCollection.ts` | mixed | Riftbound uses it; calls Pokémon's getCollectionRevision, default game "pokemon": take the reader and game in |
| `workspace/useStorageLeaves.ts` | shared | Riftbound uses it |

## API table

Every module at the top of `api/app/` and in `api/app/social/`. "Owner" is its line in
`scripts/python_module_owners.txt`. "Root imports" are the other top-level modules it imports today; a module that
moves to core may keep importing a top-level module marked `core` (the Python check allows it) until that one moves
too. After A6 the moved modules import no top-level module but `db` and `identity`, which stay importable from core
until the identity work.
"Pins" are the rules in `scripts/python_architecture_rules.py` that name the module: as an `ALLOWED_IMPORTS` key (its
own list), as an import target in another module's list, or by rule name. A move renames the module in every pin, keeps
each list exact, and keeps the planted-violation tests in `tests/tooling/test_python_architecture_rules.py` firing.

| Module | Owner | Target | Root imports | Pins | Wave |
| --- | --- | --- | --- | --- | --- |
| `api/app/__init__.py` | core (`app`) | stays: the package | — | — | — |
| `api/app/borrowed_copies.py` | core | `core/inventory/borrowed_copies.py` (Riftbound reaches it) | — | allowed-imports target | A1 |
| `api/app/card_accepts.py` | core | `core/trading/card_accepts.py` | — | allowed-imports target | A1 |
| `api/app/catalog_import.py` | root | stays: `-m` entry shim (D11) | — | — | — |
| `api/app/catalog_refresh.py` | root | stays: `-m` entry shim (D11) | — | — | — |
| `api/app/catalog_targets.py` | root | stays: alias shim for the unedited Playwright specs (D11) | — | — | — |
| `api/app/copy_allocation.py` | core | `core/decks/copy_allocation.py` (Riftbound reaches it) | `borrowed_copies`, `social`, `social.counts` | — | A5 |
| `api/app/copy_picks.py` | core | `core/inventory/copy_picks.py` | — | — | A1 |
| `api/app/db.py` | core | stays, as A7 is skipped (question 2) | — | allowed-imports target | A7, skipped |
| `api/app/deck_deletion.py` | core | `core/decks/deck_deletion.py` (Riftbound reaches it) | `inventory_core`, `location_tree`, `social`, `social.counts` | — | A5 |
| `api/app/deck_pick_list.py` | core | `core/decks/deck_pick_list.py` (Riftbound reaches it) | `copy_allocation`, `inventory_core`, `location_tree`, `social`, `social.counts` | — | A5 |
| `api/app/host_readiness.py` | root | stays: `-m` entry shim (D11) and identity exception (`owner_binding`, `user` SQL) | — | — | — |
| `api/app/identity.py` | core | identity exception: stays until the identity work (`owner_binding` SQL) | — | allowed-imports target | — |
| `api/app/inventory_core.py` | core | `core/inventory/inventory_core.py` (Riftbound reaches it) | `social`, `social.counts` | — | A4 |
| `api/app/loan_inventory.py` | core | `core/loans/loan_inventory.py` | `copy_allocation`, `copy_picks`, `db`, `deck_deletion`, `identity`, `inventory_core`, `loan_picks`, `location_tree`, `social`, `social.counts`, `social.discovery`, `social.friend_copies`, `social.friends`, `social.loans`, `social.owners`, `social.threads` | — | A6 |
| `api/app/loan_picks.py` | core | `core/loans/loan_picks.py` (new subpackage; none fits) | `social`, `social.counts` | allowed-imports target | A6 |
| `api/app/location_tree.py` | core | `core/inventory/location_tree.py` (Riftbound reaches it) | `social`, `social.counts`, `social.hidden_locations` | allowed-imports target | A4 |
| `api/app/main.py` | (no line) | stays: composition root | `db` | — | — |
| `api/app/operations.py` | core | identity exception: stays until the identity work (`auth_rate_event`, `auth_send_event` SQL) | `db`, `identity` | — | — |
| `api/app/public_catalog.py` | root | stays: alias shim (D11) | — | — | — |
| `api/app/public_prices.py` | root | stays: alias shim (D11) | — | — | — |
| `api/app/public_projection.py` | core | `core/publications/public_projection.py` | `public_records` | allowed-imports target | A2 |
| `api/app/public_records.py` | core | `core/publications/public_records.py` | `public_projection` | allowed-imports target | A2 |
| `api/app/riftbound_main.py` | root | stays: Riftbound entry | — | — | — |
| `api/app/settings.py` | core | `core/inventory/settings.py` | `db`, `identity`, `location_tree` | — | A4 |
| `api/app/swap_hints.py` | mixed | split: hint ranking to `core/decks/swap_hints.py`, taking the Reprint Group member SQL keyword-only; Pokémon's `catalog_reprint_group_member` CTE to `games/pokemon/decks/swap_hints.py` | `card_accepts`, `copy_allocation`, `settings` | — | A9 |
| `api/app/trade_list.py` | core | `core/trading/trade_list.py` | `db`, `identity`, `social`, `social.counts`, `social.hidden_locations` | allowed-imports target, listable-callers, for-trade-callers | A6 |
| `api/app/trade_picks.py` | core | `core/trading/trade_picks.py` | `copy_picks`, `loan_picks`, `trade_list` | allowed-imports target | A6 |
| `api/app/want_list.py` | mixed | split: Pokémon's capture with Swap hints to `games/pokemon/decks/want_list_capture.py`; `DeckSwitch` and `deck_switch_candidates`, which are game-free, to `core/trading/deck_switches.py` (corrected while preparing A9) | `card_accepts`, `copy_allocation`, `db`, `swap_hints` | allowed-imports target | A9 |
| `api/app/social/__init__.py` | core | `core/social/__init__.py` (Riftbound reaches it) | — | allowed-imports key, allowed-imports target, social-area-complete | A3 |
| `api/app/social/conversations.py` | core | `core/social/conversations.py` | `db`, `identity`, `location_tree`, `social.discovery`, `social.friends`, `social.owners`, `social.threads`, `social.trades` | allowed-imports key, allowed-imports target, message-callers, social-area-complete | A3 |
| `api/app/social/counts.py` | core | `core/social/counts.py` (Riftbound reaches it) | — | allowed-imports key, reserving-picks-callers, social-area-complete | A3 |
| `api/app/social/discovery.py` | core | `core/social/discovery.py` | `db`, `identity`, `location_tree`, `social.owners` | allowed-imports key, allowed-imports target, discovery-callers, reach-callers, social-area-complete | A3 |
| `api/app/social/friend_copies.py` | core | `core/social/friend_copies.py` | `social`, `social.counts` | social-inventory-readers, allowed-imports key, allowed-imports target, friends-of-readers, several-owners-readers, reserving-picks-callers, reach-callers, listable-callers, social-area-complete | A3 |
| `api/app/social/friend_reads.py` | mixed | split: router and Reprint Group CTE to `games/pokemon/social/friend_reads.py`; the reads to `core/social/friend_reads.py`, taking the matched Editions as ids (corrected in A8) | `card_accepts`, `db`, `identity`, `location_tree`, `social`, `social.friend_copies`, `social.name_rules`, `want_list` | allowed-imports key, allowed-imports target, friends-of-readers, social-area-complete | A8 |
| `api/app/social/friends.py` | core | `core/social/friends.py` | `db`, `identity`, `location_tree`, `social`, `social.conversations`, `social.discovery`, `social.loans`, `social.name_rules`, `social.owners`, `social.profile`, `social.threads`, `social.trades` | allowed-imports key, allowed-imports target, friends-of-readers, social-area-complete | A3 |
| `api/app/social/hidden_locations.py` | core | `core/social/hidden_locations.py` (Riftbound reaches it) | — | social-inventory-readers, allowed-imports key, social-area-complete | A3 |
| `api/app/social/inbox.py` | core | `core/social/inbox.py` | `db`, `identity`, `social.loans`, `social.trades` | allowed-imports key, social-area-complete | A3 |
| `api/app/social/loans.py` | core | `core/social/loans.py` | `borrowed_copies`, `db`, `identity`, `loan_picks`, `location_tree`, `social.friends`, `social.owners`, `social.threads` | allowed-imports key, allowed-imports target, social-area-complete | A3 |
| `api/app/social/name_rules.py` | core | `core/social/name_rules.py` (+ `name_filter_words.txt`) | — | allowed-imports key, social-area-complete | A3 |
| `api/app/social/owners.py` | core | `core/social/owners.py` | `location_tree` | allowed-imports key, allowed-imports target, social-area-complete | A3 |
| `api/app/social/profile.py` | core | `core/social/profile.py` | `db`, `identity`, `location_tree`, `public_projection`, `public_records`, `social`, `social.name_rules` | allowed-imports key, allowed-imports target, social-area-complete | A3 |
| `api/app/social/reports.py` | core | `core/social/reports.py` | `db`, `identity`, `location_tree`, `social.conversations`, `social.discovery`, `social.friends`, `social.loans`, `social.owners`, `social.threads`, `social.trades` | allowed-imports key, message-callers, social-area-complete | A3 |
| `api/app/social/threads.py` | core | `core/social/threads.py` | `db`, `identity`, `location_tree`, `social.discovery`, `social.friends`, `social.loans`, `social.owners`, `social.trades` | allowed-imports key, allowed-imports target, social-area-complete | A3 |
| `api/app/social/trade_matches.py` | mixed | `core/social/trade_matches.py`, the whole module, router included: its only game dependency is the Want List capture, and `core/decks/want_list` has one (corrected while preparing A8) | `card_accepts`, `db`, `identity`, `location_tree`, `social`, `social.conversations`, `social.discovery`, `social.friend_copies`, `social.friend_reads`, `social.friends`, `social.name_rules`, `social.owners`, `social.trades`, `trade_list`, `want_list` | allowed-imports key, social-area-complete | A8 |
| `api/app/social/trades.py` | core | `core/social/trades.py` | `db`, `identity`, `location_tree`, `social.discovery`, `social.friends`, `social.owners`, `social.threads`, `trade_picks` | allowed-imports key, allowed-imports target, social-area-complete | A3 |

## Waves

One pull request each, S5 in three, stacked in this order on the move script's own pull request, #818. S1 was planned
before S2 and ran after S4: the shared `cardActions.ts`, `usePlaces.ts` and `galleryPrefs.ts` called the requests it
moves, and doing it first would have added three allow-list lines for S2 and S3 to remove. #842 and W11 were not in the
plan.

Every wave that moves files runs a rerunnable codemod, `scripts/move_modules.py`, from a manifest in `waves/`. It moves
files with `git mv` and rewrites import lines, patch strings, generator `TARGET` paths, the paths that config and scripts name
(`.prettierignore`, `vitest.config.ts`, `check_guardrails.py`, `check_bundle_boundary.py`, the scanner scripts), docs
that name a moved path, and the owner and allow-list files; it passes `npm run check`, `npm run guardrails` and the tests it moves. A web move also rewrites
the paths in `scripts/web_boundary_allowlist.txt` that name a moved file. "Edits" counts the files outside the move
whose import lines change; sizes are the plan's estimates, but for S1 and W11. "In flight" is the open pull requests and the worktrees under `.claude/worktrees/` and
`~/.t3/worktrees/prizecheck/` on 2026-12-07 that touch a moved or edited file; a worktree with no pull request and a
pre-rewrite base is marked "local". Waves that name only local worktrees go first; the rest wait for what they name.

| # | Wave | Status | Moves or splits | Size | Needs | In flight |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | A1 | done, #820 | pure move: `card_accepts` to `core/trading/`; `borrowed_copies`, `copy_picks` to `core/inventory/` | 3 modules, ~27 files name them | — | none |
| 2 | A2 | done, #823 | pure move: `public_projection`, `public_records` (they import each other) to `core/publications/` | 2 modules, ~63 files | — | none |
| 3 | W0 | done, #826 | tooling: `scripts/web_module_owners.txt` lists the top-level files this table marks pokemon (by folder where it can); `check_web_boundaries.py` treats them as Pokémon's, so shared or Riftbound imports of them fail as imports of `games/pokemon/` do, and a line naming no file fails. The allow-list drops the 6 lines whose importer becomes Pokémon's and adds the 19 mixed-to-pokemon edges in this table (20 lines). `vitest.config.ts` includes `web/src/games/pokemon/**` | checker, its test, two lists, one config line, `docs/agents/verification.md` | — | #810 and local card-reports-merge, ios-kickoff-baseline: one `vitest.config.ts` line |
| 4 | W1 | done, #827 | pure move: the pokemon rows of `public/`, `settings/`, `social/` | 17 files, 29 edits | W0 | local catalog-one-mode, card-reports-merge: one import line in `catalog/CatalogCardPopup.tsx` |
| 5 | W2 | done, #828 | pure move: `discover/`, `owner/`, `CatalogReview.tsx`, `MetadataReview.tsx`, `EditionCorrections.tsx`, `discovery_generated.ts`, `reconciliation_generated.ts` | 28 files, 14 edits | W0 | none |
| 6 | W3 | done, #830 | pure move: `scanner/` (175 of them fixtures), `scanner_generated.ts` and `sorting_generated.ts`, which the scanner client imports as a sibling | 299 files, 14 edits | W0 | local catalog-sticky-search: one import line in `shell/Shell.tsx` |
| 7 | W4 | done, #831 | pure move: `decks/import/`, the four export pages, `ExportOutput.tsx`, `live_export_generated.ts`, `mass_entry_generated.ts` | 25 files, 13 edits | W0 | none |
| 8 | W5 | done, #833 | pure move: `trades/`, `trades_generated.ts`, `trade_send_generated.ts` | 74 files, 30 edits | W0 | local catalog-one-mode, card-reports-merge: `catalog/CatalogCardPopup.tsx` |
| 9 | W6 | done, #836 | pure move: rest of `decks/`, `DeckCost.tsx`, `EditionPrice.tsx` and the deck, format check, price, publication and Want List clients | 100 files, 44 edits | W0 | #815 (`workspace/Gallery.tsx`); local catalog-one-mode, catalog-sticky-search, card-reports-merge |
| 10 | W7 | done, #838 | pure move: `threads/`, `inbox/`, `loans/` | 67 files, 28 edits | W0 | #815 (`workspace/Workspace.tsx`); local catalog-sticky-search (`Shell.tsx`, `Workspace.tsx`), catalog-one-mode, card-reports-merge |
| 11 | A3 | done, #839 | pure move: `app.social` and 14 of its modules to `core/social/`; `friend_reads` and `trade_matches` stay in `app/social/` until A8. `SOCIAL_PACKAGES` lists both packages | 15 modules, ~80 files | A1, A2 | #812 (`games/pokemon/app.py`), #811 and #815 (`location_tree.py` import lines), #813 (`inventory_core.py`) |
| 12 | A4 | done, #841 | pure move: `location_tree`, `inventory_core`, `settings` to `core/inventory/` | 3 modules, ~66 files | A3 | #811, #815 (`location_tree.py`), #813 (`inventory_core.py`, `core/inventory/moves.py`, `game-runtime.md`), #812 (`games/pokemon/app.py`) |
| 13 | Tool | done, #842 | tooling: `move_modules.py` lists every joined old path it can't follow and leaves joins under other roots alone | script and its test | A4 | not planned |
| 14 | A5 | done, #843 | pure move: `copy_allocation`, `deck_deletion`, `deck_pick_list` to `core/decks/` | 3 modules, ~32 files | A4 | #812, #813 (`game-runtime.md`) |
| 15 | A6 | done, #844 | pure move: `trade_list`, `trade_picks` to `core/trading/`; `loan_picks`, `loan_inventory` to a new `core/loans/` | 4 modules, ~28 files | A4 | #812 |
| 16 | W8 | done, #845 | pure move: `reports/`, `MetadataReport.tsx`, `MissingCardReports.tsx`, `metadataReportLink.ts`, `generated.ts`, `metadata_generated.ts` | 12 files, 34 edits | W0 | local card-reports-merge (`reports/`, `MetadataReport.tsx`), catalog-one-mode |
| 17 | W9 | done, #846 | pure move: the pokemon rows of `catalog/`, `catalog_browse_generated.ts` | 24 files, 18 edits | W0 | local catalog-one-mode (most of `catalog/`), catalog-sticky-search, card-reports-merge |
| 18 | W10 | done, #847 | pure move: the pokemon rows of `workspace/` and `collectionImport/`, `sorting/`, `collection_generated.ts` | 47 files, 33+ edits | W0 | #815, #813 (`inventoryActionsModel.test.ts`); local catalog-one-mode, catalog-sticky-search, ios-kickoff-baseline (`shell/ios/`) |
| 19 | S2 | done, #849 | split: `catalog/catalogText.ts`, `addQueue.ts`, `cardActions.ts`; `usePlaces.ts` moves whole and `useStoredAddQueue.ts` needs no change | 4 modules, 3 allow-list lines removed | W9 | local catalog-one-mode, catalog-sticky-search (`games/riftbound/CatalogAdd.tsx`) |
| 20 | S3 | done, #850 | split: `workspace/GalleryControls.tsx`, `galleryModel.ts`, `selectionModel.ts`; `useSelection.ts` and `useStaleCollection.ts` take the Holding type, game and reader in; `galleryPrefs.ts` moves whole; `accountPreferences.ts` needs no change | 6 modules, 5 lines removed | W10 | none |
| 21 | S4 | done, #851 | split: `social/FriendsDrawer.tsx`, `social/friendCards.ts`, `ui/variantLabel.ts` (only `UNSPECIFIED_VARIANT` stays) | 3 modules, 3 lines removed | W1, W7 | none |
| 22 | S1 | done, #852 | split: the generators of the five mixed clients write the core shapes to the shared file, which keeps its name, and Pokémon's requests to `games/pokemon/`. Only the files that use a request change; Riftbound's seven `TreeNode` imports need no edit | 5 generators, 10 generated files; 29 files' imports changed | S2, S3 | #811, #815 (location client), #813 (moves client) |
| 23 | S5 | done, #853, #854, #855 | split and move, Pokémon's app: S5a takes `Wordmark` and what the public pages read out of `Shell.tsx` and `routes.ts`; S5b moves `main.tsx` (and `web/index.html`'s entry), `Shell.tsx`, `lazyPages.ts`, `HeaderActions.tsx`, `openScanner.ts`, `routes.ts`, `useRoute.ts`, `keptPages.ts` and the shell tests to `games/pokemon/`, and **empties `scripts/web_boundary_allowlist.txt`**; S5c moves `shell/ios/` and deletes `web_module_owners.txt` and the stale `vitest.config.ts` lines | 19 files, 13 edits | S1 to S4 | #815, #810 (`vitest.config.ts`); local catalog-sticky-search (`Shell.tsx`, `PublicLayout.tsx`), catalog-one-mode, ios-kickoff-baseline |
| 24 | W11 | done, #856 | split and move, what the plan had missed: "Queue cleared." to `catalog/catalogText.ts`, then `inventoryUndo.ts`, `inventoryUndoNotice.ts`, `catalog/useAddToast.ts`, `catalog/recoveryNotice.ts`, `ui/PriceCredit.tsx` and their tests | 9 files moved | S5 | not planned |
| 25 | A7 | skipped | pure move: `db` to `core/db.py`. Skipped; `db` stays at the top with the identity exceptions (question 2) | 1 module, ~82 files | A6 | #813 (`game-runtime.md`) |
| 26 | A8 | done, #860 | `social.trade_matches` to `core/social/` whole; split `social.friend_reads`: its router and the Reprint Group CTE to `games/pokemon/social/`, the reads to `core/social/`, taking the matched Editions as ids rather than the CTE | 2 modules, ~8 files | A3 | #812 (`games/pokemon/app.py`, router order unchanged) |
| 27 | A9 | done, #861 | split and move: `swap_hints` (ranking to `core/decks/`, Reprint Group CTE to `games/pokemon/decks/`), then `want_list`: the capture to `games/pokemon/decks/want_list_capture.py`, `DeckSwitch` and `deck_switch_candidates` to `core/trading/deck_switches.py`. **Leaves `python_module_owners.txt` with no `mixed` line**; the top-level `core` lines left are `app`, `identity`, `operations` and `db` | 2 modules, ~19 files | A8 | #813 (`game-runtime.md`) |
| 28 | S6 | done, #862 | split, after A8 made their router Pokémon's: `getFriendCollection`, `getWantListMatches`, `getCardMatches` and `Printings` from `social_generated.ts` to `games/pokemon/social_generated.ts` | 1 file, 12 edits | A8 | not planned |

After A9 the top of `api/app/` holds `main`, `riftbound_main`, `db`, the five entry and alias shims, and the identity
exceptions `identity`, `operations` and `host_readiness`. `db` is there by the owner's decision (question 2).

New files that land meanwhile get a row when they arrive. `dev` up to `b581db40` added `sorting/`, `sorting_generated.ts`,
seven `workspace/` files and `workspace/locationNames.ts`, all in the tables above. It added no module at the top of
`api/app/`: `core/decks/deck_need.py` is core and imports `borrowed_copies` (A1) and `social.counts` (A3), and
`games/pokemon/sorting/standing.py` is Pokémon's and imports `location_tree` (A4). Each wave's script rewrites them.

## Questions the plan asked

1. **Account pages.** This plan keeps sign-in, Settings' account sections, Friends and Invite Link shared and moves
   Trades, Loans, their threads and the Inbox to Pokémon, because those list Pokémon copies. If the owner wants the
   Inbox and threads shared now, they become mixed rows and S4 grows by them. **Built as planned** (W5, W7).
2. **`app.db`.** It reads `DATABASE_URL`, Pokémon's and identity's database. Moving it to `core/db.py` (A7) matches its
   `core` owner line; keeping it at the top with the identity exceptions matches how Riftbound's core routes connect
   (`GameRuntime.connect`). **The owner decided on 2026-12-10 that `db` stays at the top** as a
   documented exception, so A7 is skipped. ADR 0023 has the amendment (#861).
3. **W0.** It adds a checked owner list for `web/src`, like `python_module_owners.txt`. Without it the waves go
   importers first, the 234-file cycle moves in one pull request, and most waves wait for `workspace/Workspace.tsx`
   and `Gallery.tsx`, which #815 changes. **Built** (#826), and deleted by S5c (#855) once no file needed it.
4. **`routes.ts` and `Shell.tsx` in S5** needed a small design. **Settled in S5:** nothing outside Pokémon's
   app uses the router, so it moved whole, and `Wordmark` has its own file, `shell/Wordmark.tsx`.
