# Collection and Locations parity

Frozen visual reference: Pokémon M7 `ed1231d521dc1210e2ab4ca558e5b2fb9952b1d1`; saved PNGs only, no M7 code imported or copied. Base sources below are relative to `web/src/`. Screenshots `B/<file>` mean `/home/ryan/.t3/worktrees/prizecheck/coord-ui-hillclimb-m4-v-a8e8ff0ae319d51a/.claude/worktrees/score-m7-b/.scratch/hc-review/m7-b/<file>`. `A/<file>` means the corresponding `score-m7-a/.scratch/hc-review/m7-a/shots/<file>`.

| Surface | Pokémon source (base path) and M7 screenshot | Riftbound file (under web/src/games/riftbound/) | Status | Re-check when Pokémon changes |
| --- | --- | --- | --- | --- |
| Desktop top nav | games/pokemon/shell/Shell.tsx; B/desktop-collection.png | RiftboundApp.tsx | mirrored-locally | Nav order, active marker, header spacing |
| Locations heading, All owned, tree read order | workspace/LocationNav.tsx, workspace/locationTree.ts; B/desktop-collection.png | CollectionView.tsx | shared-primitive | Tree ordering, disclosure and current state; folders disclose; leaves are links (`hrefFor`, #669) that choose on a plain click and open in a new tab otherwise |
| Organization-level listing | workspace/LocationNav.tsx; B/desktop-collection.png | local/collectionFixtures.ts | omitted (folders disclose only, matching Pokémon) | Revisit only if Pokémon makes organization listing reachable |
| Page heading and copies/Edition totals | games/pokemon/workspace/Workspace.tsx; B/desktop-collection.png | CollectionView.tsx | mirrored-locally | PageHeader and lowercase pluralized totals share a baseline row; subtle tabular meta and mb-5 spacing |
| Search | workspace/GalleryControls.tsx; B/desktop-collection.png | CollectionView.tsx | shared-primitive | 520 px cap for search and Filters together, as in Pokémon, “Search your cards…” placeholder; fixture substring behavior remains explicit |
| Copy tiles and Location captions | ui/CopyTile.tsx, games/pokemon/workspace/Gallery.tsx; B/desktop-detail-collection-detail.png | CollectionView.tsx | shared-primitive | Small tile token (5 desktop columns at 1280), captions, one-copy toggle and focus ring |
| Copy expansion | games/pokemon/workspace/collectionModel.ts; B/desktop-collection.png | collection.ts | mirrored-locally | Import the game-neutral sort options and display defaults from workspace/galleryModel.ts, never the Pokémon labels in collectionModel.ts; keep ranges and true quantities separate |
| Desktop inspector | games/pokemon/workspace/Inspector.tsx; B/desktop-detail-collection-detail.png | CollectionView.tsx | mirrored-locally | Sticky header offset and bounded scrolling; semibold title, Variant finish, divider, domain/type and exact per-Location quantities |
| Phone Locations drawer | games/pokemon/workspace/Workspace.tsx, ui/Dialog.tsx; A/j3-phone-locations-drawer.png | CollectionView.tsx | shared-primitive | Side drawer, touch rows, focus return to opener |
| Phone details sheet | games/pokemon/workspace/Inspector.tsx, ui/Dialog.tsx; B/phone-detail-collection-detail.png | CollectionView.tsx | shared-primitive | Sheet focus trap, Escape/close, contained art |
| Phone Collection/tab bar | games/pokemon/workspace/Workspace.tsx, games/pokemon/shell/Shell.tsx; B/phone-j1-collection.png | RiftboundApp.tsx, CollectionView.tsx | mirrored-locally | Token-sized grid, tabs and bottom spacing |
| Loading, empty Collection, empty Location, no matches and retry | games/pokemon/workspace/Gallery.tsx; B/desktop-collection.png (populated reference only) | CollectionView.tsx | mirrored-locally | Preserve distinct states; no fixtures as failure fallback |
| Back/Forward and query restoration | games/pokemon/workspace/Workspace.tsx; B/desktop-collection.png | navigation.ts, RiftboundApp.tsx | mirrored-locally | Section query retention, focus and selection clearing |
| Sort control | workspace/GalleryControls.tsx; B/desktop-collection.png | CollectionView.tsx, navigation.ts, connected/collection.ts, local/collectionFixtures.ts | shared-primitive (#739) | The API orders the listing (`sort` on every page request); the fixture store orders the same way, Location ties kept in store order. Kept in the address (`collectionSort`), so Back, Forward and reload restore it; Pokémon stores sort with its filters, which are Pokémon-shaped. A new order starts at page 1 and clears the selection |
| Filters | games/pokemon/workspace/FilterControls.tsx; B/desktop-collection.png | CollectionView.tsx | mirrored-locally (#948) | Set, card type, domain, energy cost and power cost, with the Catalog and Library controls (cardFilters.tsx, SetPicker.tsx) behind the shared Filters button. Kept in the address, so reload restores them; a change replaces the history entry, starts at page 1 and clears the selection |
| Card-size control | workspace/GalleryControls.tsx; B/desktop-collection.png | CollectionView.tsx | shared-primitive (#739) | Small stays the default and the WP1 token (five columns at 1280, three at 375); Medium uses `--tile-medium`. Remembered in this browser per collector under `prizecheck:riftbound:collection-display:v1:<owner>`, written only when changed |
| Names control | workspace/GalleryControls.tsx; B/desktop-collection.png | CollectionView.tsx | shared-primitive (#739) | Off by default. The Names line shows the name, then set code (set name when the set has none) · number · Variant, above the Location caption; remembered with Card size |
| Prices control/data | workspace/GalleryControls.tsx, prices/EditionPrice.tsx; B/desktop-collection.png | CollectionView.tsx, EditionPrice.tsx | shared-primitive (#1009) | Off by default and remembered with Card size and Names, on the account too. The card details show the price whatever the choice. The words, queue and time limit are in prices/EditionPrice.tsx, and each game has its own store |
| Multi-select, SelectionBar and Actions | workspace/SelectionBar.tsx; B/desktop-detail-collection-detail.png | CollectionView.tsx | deferred (WP2) | Single selection is deliberately local in WP1 |
| Add, Move, Remove, Undo | games/pokemon/workspace/useInventoryActions.ts; B/desktop-detail-collection-detail.png | CollectionView.tsx | deferred (WP2) | Approved write/replay/revision contracts first |
| Create, rename, move and settings for Locations | workspace/ManageLocations.tsx, games/pokemon/workspace/LocationSettings.tsx; A/j3-phone-locations-drawer.png | CollectionView.tsx, LocationWrites.tsx | shared-primitive (#954); settings mirrored-locally (WP3) | See Sidebar tools below |
| Loans, social, decks, scanner and import | games/pokemon/workspace/Workspace.tsx; B/desktop-collection.png | CollectionView.tsx | omitted (outside WP1) | Do not inherit game-specific behavior through shared imports |
| M7 stale action reopening detail above retry | games/pokemon/workspace/Workspace.tsx; B/desktop-detail-collection-detail.png | CollectionView.tsx | omitted (defect not copied) | No retained action callback; retry clears selection, selection is view-keyed |
| M7 focus hidden behind fixed phone tabs | games/pokemon/shell/Shell.tsx; B/phone-detail-collection-detail.png | RiftboundApp.tsx | mirrored-locally (defect corrected) | Document scroll-padding-bottom covers both Catalog and Collection; test actual focus bounds |

## Propagating a Pokémon UI change

1. Identify its neutral primitive and the affected rows above; inspect the new visual reference at matching viewports.
2. Propagate shared primitive changes through explicit props. Mirror composition changes only under Riftbound; do not import Pokémon rules, galleryModel or the application shell.
3. Re-check unsupported controls, game-owned labels, exact Edition/Location identity and no preference writes.
4. Run focused unit/browser tests, compare desktop inspector and phone Collection/drawer attachments, and verify keyboard focus clears tabs in both sections.
5. Run the required boundary/build checks and update this map with intentional capability differences.

## WP2 write surfaces

| Surface | Reference under web/src | Riftbound composition | Capability / defect handling |
| --- | --- | --- | --- |
| Single-copy selection bar | workspace/SelectionBar.tsx | CollectionView.tsx | Locally mirrors the centred floating M7 pill: “1 copy selected · 1 edition · 1 location”, with Move…/Remove…/Clear selection inside Actions. Inspector reserves bottom space; phone pill clears tabs. No Pokémon runtime hooks, Loans or multi-select. |
| Add dialog | catalog Add composition, ui/Stepper.tsx, ui/Dialog.tsx | CollectionWrites.tsx, RiftboundApp.tsx | Leaf path picker, Unsorted default, 1–99 Stepper, confirm Add N copies. The fixture's single Add has no Undo; the connected entry's batch Add offers one. |
| Move dialog | games/pokemon/workspace/InventoryDialogs.tsx | CollectionWrites.tsx | Leaf picker excludes source, shows paths, explicit Move 1 copy confirmation. |
| Remove dialog | games/pokemon/workspace/InventoryDialogs.tsx | CollectionWrites.tsx | “Remove 1 copy from your Collection”, explicit Remove 1 copy confirmation. |
| Undo toast | inventoryUndoLifecycle.ts, ui/Toast.tsx | CollectionWrites.tsx | shared-primitive: `useUndoNotice` draws the notice and `useUndoExpiry` expires its offer for both games. Undo; "Undo unavailable" with Dismiss Undo after an incompatible Undo; confirmed success only. |
| M7 defect 1 avoidance | workspace stale-action/detail composition | CollectionView.tsx | Phone details sheet closes while action dialog is mounted. Stale error stays in that sole dialog; reload reads the current version without reopening inspector/detail. |
| Inspector nits and clamp | games/pokemon/workspace/Inspector.tsx:285 | CollectionView.tsx | Muted Variant label with separate value, dashed empty card, clamp guarded against max(1,pages), no heading-focus transfer for automatic clamp. |

The earlier deferred WP2 rows above describe WP1. These rows supersede them for the supported single-copy fixture flows. Location management remains WP3; no Decks are implemented. Screenshots and actual check counts are reported with each implementation/review reply and maintained in the PR body by the planner.

## Feature map: every Pokémon page against Riftbound

Reference for this map: the frozen Pokémon M9 candidate `0d22c23cea23277a1a43d86efadc60043c8ff99c`, from the saved PNGs under the UI hill-climb's `score-m9-a/.scratch/hc-review/m9-a/shots/` and `score-m9-b/.scratch/hc-review/m9-b/`. M9 is unmerged and still being scored, so this map uses it only for layout, read order, controls and state patterns. No M9 code is imported or copied. Earlier rows keep their M7 reference. Each slice records its own reference SHA. Routes come from `web/src/shell/routes.ts` on dev `1bac5801`.

Status values:
- **covered**: matches Pokémon for the supported data.
- **partial**: some flows done; the rest are listed.
- **missing**: not started.
- **intentional difference**: a game-specific capability difference, not unfinished work.

Contract column:
- **verified**: grounded in game-neutral core code, with citations in the slice docs.
- **fixture-only**: a provisional fixture contract with no Riftbound route.
- **gated**: needs an owner, backend or rules decision first.

| Pokémon page or feature (route) | Riftbound status | Contract | Gate or note |
| --- | --- | --- | --- |
| Catalog browse, search, filters, card detail (`/catalog`) | partial: #670 | fixture-only in the fixture entry; the connected entry (`connected/`, #686), served at `/riftbound` where the gateway has Riftbound on (#922), reads the real Catalog API | Filters are Owned, Legal in Standard (#959), set, card type, domain, energy cost and power cost, the last four read from the loaded cards (#883). The card popup shows the same parts as Pokémon's (facts, legality, Editions with copies owned, where the copies are) plus Riftbound's Might and rules text, and opens from the deck builder's Library too (#947). Pokémon smart search and infinite loading are intentional differences. The connected entry supplies Collection and Locations too (WP-D2, [connected-collection.md](connected-collection.md)); Decks only from the fixture entry (`local/`). Identity propagation stays open (#531). |
| Catalog add queue | built (#742, one page since #775): a signed-in collector's + on any tile queues up to 200 Editions, and the add bar, shown while something is queued, adds them as one batch with one Undo; single Add from card detail stays (#672 WP2) | real API in the connected entry; fixture store in `local/` | The queue is kept per collector in `prizecheck:riftbound:add-queue:<owner>:page` (session storage) and a reload restores it through Riftbound's Catalog and Locations only. Only the latest Undo is offered. The fixture's batch Add has no Undo. |
| Collection gallery, inspector, Locations tree (`/collection`) | partial: #672 WP1 | real API in the connected entry (WP-B, WP-D2); fixture store in `local/` | Filters (#948), sort, Card size and Names (#739), Prices (#1009) and the Spread and Piles layouts (#999) are built. An open Deck has Pokémon's banner above its cards (`prices/DeckHeading.tsx`, #1010): what the cards in it cost, its Deck List cost, the cost to complete and the way to the deck builder. |
| Changes made in another tab, window or device (the stale banner and Reload) | built (#748) | real API in the connected entry only; the fixture entry's store lives in one page, so it has no revision to share | As in Pokémon's Collection: each view compares the owner revision it read with the newest one seen, from this tab's reads, a revision-only read when the tab is focused or shown, and the other tabs of the same collector on `prizecheck:riftbound:owner-revision:<user>`. Collection, Decks, a Deck and the Want List show the banner; Reload reads every view again and clears the Collection selection. A Deck List change moves no owner revision, so it shows only when that Deck List is changed or read again, as in Pokémon. A view's own reads never show the banner: the Collection shown again after another page, and Decks after a change made in this tab, read again quietly and keep what they showed until the answer lands. The Location tree's revision counts apart from the tiles'. |
| Move, Remove, Undo | partial: one copy (#672 WP2) | real API in the connected entry (WP-C, WP-D2); fixture store in `local/` | Multi-copy and multi-source moves are not built. Commit without Undo is left out. A Deck's Put Away is in the connected entry (#951). |
| Location create, rename, move, delete (Collection sidebar `+` and gear) | partial: **WP3 fixture commands**, real API in the connected entry (WP-D2) | verified (`api/app/core/inventory/location_tree.py`), fixture store | Unsorted is managed like any other Location, as in Pokémon (#956). |
| Sort Unsorted, Sort This Location (Collection's ⋯ menu; Location settings) | built (#953) | real API in the connected entry only (`connected/sorting.ts`); the fixture entry has no sort | The dialog and the planner are shared (`workspace/SortLocationDialog.tsx`, `workspace/sortLocation.ts`). Riftbound's own setups are By Set and By Card Type (`games/riftbound/sorting.ts`); it has none by Deck need, spares, price or For trade. |
| Hidden Locations and For trade (Location settings) | missing | gated | Friends and Trading capabilities; no Riftbound social backend. |
| Borrowed and Lent entries | missing | gated | Loans backend and social graph. |
| Decks list, Deck editor, Library (`/decks`, `/decks/<id>`) | partial (fixture): #663 WP1 | verified generic semantics, provisional fixture contract | See decks-slice.md. Real Riftbound Deck shape/routes remain #534 / owner. Game sections, counts and targets remain gated. |
| Want List, Pick List, Trade wants (`/decks/want-list`) | partial: connected entry only (M6 item 7, #744) | real API (`connectedWants`, #737) | Decks' My Decks / Want List switch (`want=` in the address), All Decks or one Deck, the combined total and the counting it uses, with a link to change it in Settings (#944). A Deck's Gather All, and the copy sheet's Gather with only its card picked (#747), open the Pick List (`GatherDialog.tsx`, `gather.ts` mirror Pokémon's) and its one Move's inventory Undo goes through the Collection's toast lifecycle, latest Undo only. A Deck's surplus copies show under its Deck List and Put Away moves them to a Location the collector picks (`usePutAway.tsx`, #951); the group and the dialog are Pokémon's (`web/src/workspace/SurplusGroup.tsx`, `MoveDialog.tsx`). Complete Deck lists every version of a needed card the collector owns, by Card Identity, and switches the line to one with an Undo (`SwitchVersions.tsx`, #952), where Pokémon offers one version per line. Buy Missing in Complete Deck and Buy on TCGplayer on the Want List open the Mass Entry export with Pokémon's own panel (`web/src/exports/`, #1013), which shows the Foils of cards that also come in Normal as a second list. Left out: the warning about Decks counting the same spare copies, a switch on the Want List page, Will accept, Trade wants, the Friends who have a card and cheaper versions. The Want List's estimated cost, and the cost of each Deck, line and combined row and of each card under Buy the Rest (#1011), show with Pokémon's own words and rules (`web/src/prices/WantListCost.tsx`), only for the Want List they were read with. The fixture entry shows the Want List, Complete Deck and Buy with `?wants=1`, counted and priced by a small stand-in (`local/wantFixtures.ts`) that has no counting setting, versions, Gather or Put Away. |
| Published Decks and Discover (public routes) | missing | gated | Publishing is excluded by #663. |
| Deck import and export, Pokémon TCG Live export | partial: connected entry only (M6 item 6, #752) | real API (`connectedDecklists`, core `decklist_import.py`) | Decks' Import a list and a Deck's Replace list… and Export, in dialogs (`DecklistDialogs.tsx`, `decklist.ts` mirror Pokémon's import screens). The review groups lines by Riftbound section, puts Pick one and Not found lines first, and offers Drop line, Restore and the finish; matching is Collection Import's (#750). Create Deck makes the Deck in one step; Replace saves the review's batch at its revision (a stale one checks the list again) and its Undo is the Deck List Undo on the toast. Export is plain text, one line per card, or the TCGplayer Mass Entry lists (#1013), in one dialog. Left out: owned-copies allocation, prices, Target Format, catalog search in a line, Copy to my Decks, the Surplus preview (an owner decision), Undo after creating and TCG Live. The fixture entry has none. |
| Collection import, Scan cards (scanner) | missing | intentional difference / gated | Excluded by #662. The scanner models are Pokémon-specific. |
| Loans (`/loans`) and Trades (`/trades`) | missing | gated | Social backend, identity (#531) and #534. |
| Card reports (`/reports`) | missing | gated | Metadata reports need a Riftbound catalog review backend (#534). |
| Settings, account and sign-ins (`/settings`) | partial: connected entry only (#944) | real API (core `settings.py`, `Capability.ACCOUNT_SETTINGS`; the gateway's `/auth/sign-ins`, `/auth/link` and `/auth/unlink`) | The account menu opens Settings (`section=settings` in the address), whose Decks section chooses how the Want List counts; Riftbound keeps its own choice, apart from Pokémon's. Its Sign-Ins section is Pokémon's own (`SignInsSection.tsx`), for the one account both games share, and Connect returns to the game it started from. Privacy, with Blocked Collectors, is Pokémon's own too (#1093), and shows and changes the same record in both games. Left out: Open Discovery. Fixtures make no claim of real account isolation. |
| Owner controls (`/owner`) | missing | gated | Owner catalog review is under #534. |
| Friends drawer | built: connected entry only (#1126) | Pokémon's own routes (`/api/social/*`), since Friends belong to the account | The drawer and its badge are shared (`web/src/social/FriendsDrawer.tsx`). Remove Friend's and Block's question says that the Loans and Trades it cancels are in Pokémon. Left out: a Friend's Collection button. |
| Notifications, Inbox | missing | gated | Social backend. |
| Prices (tiles, inspector, deck costs) | partial (#1009, #1010, #1011) | real API in the connected entry (`POST /api/riftbound/prices/editions`, `GET /api/riftbound/decks/{deck_id}/cost`, `GET /api/riftbound/want-list/cost`); fixture prices in `local/` | Catalog, Library, card popup and Collection show the price of a card. The deck builder, the Decks list and an open Deck in the Collection show Deck costs, with Pokémon's words from `web/src/prices/`. The Want List and Buy the Rest show what the cards still needed would cost. |

### Shared reuse candidates (not done; each needs a narrow, reviewed shared change)

- `games/pokemon/workspace/CreateLocationDialog.tsx` calls `createLocation` from `location_generated` directly. If it took an injected `create` function, both games could share the dialog. Left alone for now because the UI hill-climb is actively changing `workspace/*`.
- `workspace/SelectionBar.tsx` and `InventoryDialogs.tsx` carry Pokémon runtime hooks (galleryModel, useInventoryActions). Riftbound mirrors them locally. Splitting them into presentation-only parts would make one shared component possible. The Undo toast went this way in WP-D2 (`inventoryUndoLifecycle.ts`).
- `workspace/LocationNav.tsx` and `locationTree.ts` are already shared through explicit props, including `hrefFor`, which Riftbound supplies as a `#riftbound:` address.

### How to propagate a Pokémon UI change

1. Find both the per-surface row and the feature-level row, and read the feature's contract column.
2. For shared-primitive surfaces, verify the shared change in Riftbound browser specs. For mirrored-locally surfaces, propagate supported layout, read order and behavior locally and refresh screenshots.
3. For covered or partial features, update supported surfaces and list remaining gaps. Missing or deferred features require their planned slice; intentional differences and omitted surfaces require an explicit scope decision before adding capability.
4. A fixture-only contract remains simulated even when a surface is covered. Verified semantics do not establish real routes; gated contracts and owner decisions must be resolved before propagation crosses those gates.

## WP3 surfaces

Reference SHA: M9 `0d22c23cea23277a1a43d86efadc60043c8ff99c` (saved PNGs, read-only). Fixture-only; real #662 acceptance remains gated on #534.

| Surface | Riftbound composition | Status and omissions |
| --- | --- | --- |
| Sidebar tools | CollectionView.tsx; shared LocationNav | Header plus and gear, row plus and gear; hover/focus/open-row behavior shared. Header gear opens the shared Manage Locations panel (workspace/ManageLocations.tsx, #954): the whole tree with Decks, drag handles, a Move picker from each handle and Add Child. It moves through each game's own API; Riftbound's Add Child opens its own Create Location dialog. Rename and Delete stay in each row gear's settings. |
| Dragging cards onto a Location | CollectionView.tsx; shared workspace/tileDrag.tsx | Same drag, badge and highlighted places as Pokémon, in Spread and Piles, on desktop only (#954). A drop is a Move sent at once by CollectionWriteDialog, with its Undo; the dialog opens only when the drop needs the collector. Keyboard and phone use Actions > Move…. |
| Create | LocationWrites.tsx | Name and parent, Top level, organizations and leaves; a stocked parent offers both conversions, moving its cards into the new Location or into a nested Unsorted. No Deck parent. |
| Settings: rename | LocationWrites.tsx | M9 Location-name title, copies caption and labeled action rows with descriptions and right-aligned buttons. Name, sibling conflict feedback, unchanged-name guard and confirmed heading refresh. Hidden and For trade rows omitted (social gate). |
| Settings: move | LocationWrites.tsx | Excludes self/descendants/Decks and excessive depth; destination version checked. A stocked destination's cards move into a nested Unsorted, as the form says. |
| Settings: delete | LocationWrites.tsx | Visible disabled Delete row explains nonempty Locations. Empty-only, exact cleaned-name confirmation gates submit; deleted current view replaces history with All owned. Deck items omitted (#663). |
| Phone drawer tools | CollectionView.tsx; LocationNav touch | Header tools and always-visible row tools, drawer retained for focus return. |
| Unsorted | LocationWrites.tsx | The same row tools, settings and parent choices as any other Location (#956), and Sort This Location while it holds cards in the connected entry (#953). |

Earlier WP1/WP2 deferred Location rows are superseded by this partial WP3 coverage. No live API, authentication, storage or network behavior is claimed. See collection-slice.md for verified core semantics and contract corrections.

## Decks WP1 surfaces

Reference: frozen M9 `0d22c23cea23277a1a43d86efadc60043c8ff99c`, saved PNGs only. Paths below are under `web/src/games/riftbound/`. This fixture slice does not satisfy #663 real-API criteria.

| M9 surface | Riftbound file | Status |
| --- | --- | --- |
| Desktop/phone navigation | RiftboundApp.tsx | Collection, Decks, Catalog; Layers icon; aria-current. |
| Desktop/phone Decks index | DecksView.tsx | Your Decks, name/create, each Deck's cover card (#950), counts without target and the cost to complete (#1010). |
| Deck header and bottom actions | DecksView.tsx | All Decks, rename, confirmed delete to Unsorted; unsupported bottom actions omitted. |
| Deck tab | DecksView.tsx | Deck List under card-type headings, in the collector's order within each (#950), three ownership counts, the Deck List cost and the cost to complete, and each line's total in Rows (#1010); no game section policy. |
| Library / builder | DecksView.tsx | Exact Edition search/add through CatalogReader; no Printing-only add. |
| Copy sheet | DecksView.tsx | Quantity −/+ and actual per-Location Holdings; the Deck's cover (#950); no price, swap or Gather (the connected entry has Gather since #747). |
| Stale/save lifecycle | deckEdits.ts | Serialized/coalesced writes, same-key transient retry, stale reload/review, unmount guard. |
| Collection Deck integration | CollectionWrites.tsx, LocationWrites.tsx, local/deckFixtures.ts | Move destination, shared Holdings, deletion merge. A Deck's place in the tree is changed in Manage Locations through the Deck edit (`moveDeck`); rename and Delete stay in Decks. |

Gates and omissions (each remains outside WP1):

- Riftbound Deck shape and routes (#534 / owner).
- Core target_format default, which only allows standard/expanded/glc.
- Sections, groups, counts, eligibility and targets (rules owner); no target such as /60.
- Legality and readiness, formats.
- Prices, “to complete” (built since: #1009, #1010).
- Buy missing (the connected entry has it since #1013; the fixture entry with `?wants=1`).
- Publishing, Discover, Published Decks.
- Want List, Pick List, Gather, Put Away and switching to an owned version (the connected entry has them since M6 item 7, #951 and #952; the fixture entry has a Want List with `?wants=1` and none of the rest).
- Printing-only add, which needs Printing→Edition selection.
- Import, export, Replace list (the connected entry has them since M6 item 6; the fixture entry does not).
- Cover policy.
- Deck List Undo: grounded inverse batches but intentionally omitted from WP1; see decks-slice.md.
- Lent presentation.
- Spread/List view switching.
- Surplus is shown in the connected entry only (#951): the Pick List's `put_away`, which core computes with `beyond_list` (`api/app/core/decks/ownership.py:129`), in a group under the whole Deck List in every view, with Put Away and its Undo. The fixture entry has none, so there these copies show only in Collection.
- Competition warning (“Other Decks count the same spare copies”, M9 `j4-phone-deck.png`) is omitted. Core compares other Decks' counted copies with spare copies (`api/app/core/decks/ownership.py:180-186`). WP1 makes no exclusive allocation claim and adds no competition UI.

Decks WP1 core correction: `local/deckListFixtures.ts` mirrors holding-arrival list coverage (baseline.sql:1143,1218), including Collection Add/Move and ordinary Inventory Undo. Leaving a Deck does not shrink its list. `DecksView.tsx` refetches ownership on inventory revision changes; no Deck List Undo or Put away UI is introduced. See decks-slice.md for the formula, retained-Edition distinction and tests.
