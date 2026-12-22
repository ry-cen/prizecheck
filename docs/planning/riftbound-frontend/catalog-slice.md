# Riftbound local Catalog (#660)

This is a fixture-backed frontend slice, not a live or deployed product. Start it with `npm run dev:riftbound`, then open `http://127.0.0.1:5173/src/games/riftbound/local/index.html`. It requires only the worktree's Node dependencies; no auth, API or database server. Search for `001`, open either Edition, close with Escape, use Back/Forward, clear search, and use Next page to exercise the slice.

The HTML lives under the game’s local directory and is absent from the production Rollup inputs. The Pokémon entry, routes, menus, generated clients and preference files are unchanged. There is no shared-to-Riftbound import or new allow-list edge. The production bundle check rejects Riftbound modules even in private lazy chunks. The local HTML explicitly composes the synthetic reader; a failed request never switches readers or supplies fixtures as fallback.

## Adapter and fixtures

`web/src/games/riftbound/catalog.ts` owns the narrow `CatalogReader` contract: sets, facets (the card types, domains and cost limits to filter by), paged Edition listing and Edition detail, each taking an AbortSignal. The query supports case-insensitive name/collector-number substring search, one set, one domain, one card type, and a lowest and highest energy and power cost (#883). A card with no cost shows until either end of that cost is chosen. Pages contain eight Editions. An Edition carries a distinct Printing identity, set, collector number, supplied finish, optional art and orientation; no gameplay or format rules are inferred. All names and data are synthetic and make no claim about the actual card pool. The fixture works its facets out from its own cards.

Fourteen Editions include two finishes of the same Printing, another Printing of the same named card in another set, missing art, and original inline landscape Battlefield art. Images use containment. Fixtures make no network requests. `?scenario=empty`, `?scenario=failure`, `?scenario=detail-failure`, `?scenario=facets-failure` and `?scenario=slow` expose empty catalog, fail-once list/detail/facet reads with Retry, and delayed initial reads. No matches has its own clear-filters action.

The view uses the shared PageHeader, SearchField, Chip, PickerChip, ScrollArea, Button and CardPopup/Dialog. Tile frame and names-line tokens come from the game-neutral CopyTile styles. Pokémon is the visual/interaction baseline: top navigation on desktop, header plus bottom Catalog tab on phones, one search field and horizontally scrolling filter row, Edition tiles, centered detail on desktop and bottom sheet on phones. Game-specific differences are supplied facets, finish labels and landscape art. Unavailable inventory, deck, social, scanner, owner and import/export actions are absent. Explicit numbered paging is used for this narrow read contract.

## State ownership and integration gap

All list addresses use the `#riftbound:` namespace; listing keys include `riftbound` and every query field. Detail and React row keys are game-prefixed too. There is no global read cache, storage or shared kept-page state. List state stays mounted when leaving for the local home; no Pokémon preference key/value is read or written. Abort plus effect-lifetime guards reject stale success/failure, including adapters that ignore abort; keyed rendering suppresses previous selections before effects run. Opening a card from a tile pushes one marked detail entry; Previous/Next replace it, and local dismissal of a marked entry steps Back so no duplicate list entry remains. A deep-linked detail entry is replaced on dismissal instead. A card opened from a tile returns focus to the tile of the last card shown, after both local dismissal and history traversal. A deep-linked card has no opening tile, so the shared Dialog's own focus return applies. A second dismissal while the first Back is still settling is ignored.

#650 supplies persistence and shared reader proof, not a mounted read API. #661 must define and generate the actual game-specific read client and explicitly compose a production reader after routing/contract decisions. It must map only supported facets and supplied finishes, preserve cancellation/error semantics and remove the local-only bundle restriction only with an authorized production composition. This slice chooses no public URL, auth strategy, sync mechanism or live data source.

## Verification and limits

The normal unit runner includes `web/src/games/riftbound/**/*.test.ts`. Contract tests cover facets, paging, separate Editions/Printings and namespaced history. The hook regression deliberately uses readers that ignore AbortSignal. A stale load settles after a newer selection has rendered, and again while the view is inactive, and the test checks the rendered state immediately after each, so it fails if either stale-success or stale-failure guard is removed. The focused browser spec covers search, set/type filters, paging, history, focus, mobile/desktop, all read states, landscape art and absence of API/auth calls. Matching Pokémon/Riftbound gallery, detail and no-match screenshots, keyboard/focus interactions and control-style comparisons are captured at 1600 and 390 pixels; paired loading, empty and failure screenshots run at 1280 and 390 pixels. The wide desktop comparison verifies the shared 1280px content cap. Production bundle tooling tests plant leaks in entry, scanner and private lazy chunks.

Results and exact-head review evidence are reported with the task handoff. Full API, auth, scanner-model, operations and full/sharded hosted suites are outside this frontend slice; an unrun stage is not a pass. No production or live-data validation is claimed.

The first guardrails run under the supported exclusive wrapper ran 679 tooling tests and failed six existing `test_case_collisions` subtests: temporary fixtures under `.scratch/tmp` discover the parent Git repository where tests expect no valid Git metadata. No harness patch is part of #660. The follow-up retains exclusive host admission and sets TMPDIR=/tmp for tooling fixtures to avoid parent-repository discovery.

Parity differences follow capabilities: Pokémon has inventory/add/report actions, ownership and legality presentation; the local Riftbound read contract has none, so those controls and data are omitted. Pokémon uses smart search and cursor/infinite loading; this synthetic contract explicitly supports substring search and numbered pages. Both use the same controls, filter-row placement, tile frames, close/step affordances and responsive modal. Existing Pokémon empty/import and failure wording is preserved; the Riftbound reader uses plain read-state wording without operational details.

The interim independent Sol/high review inspected frozen tree `0d1d7a12650b6ac12ff18c557c38cd3557dbdba7` (diff SHA256 `7519d2ee27a381be454a11fe7c5feb35ace6d154ce6be95f37953574f797b2b1`) against base `1bac5801`. It requested fixing hash-changing skip navigation, the missing wide-desktop cap, and paired interaction/state evidence. All three are addressed in the subsequent implementation; final exact-commit review remains required.

## Branch and PR base

Started on `feature/660-riftbound-frontend-catalog` at fresh `origin/dev` `1bac580100876c5c16e08e21045759a26f5dcaec`. The historical `riftbound` branch and `integration/riftbound-backend` remain untouched. At base audit, #650 was merged and `integration/riftbound-backend` was still at `e4ff50c93df7689769a840702628846d2030bf75`, lacking 15 dev commits; historical `riftbound` was at `f90a6d27`. Neither was a verified current base for this fresh-dev frontend slice. The owner then supplied `integration/riftbound-frontend` at `1bac580100876c5c16e08e21045759a26f5dcaec` as the Riftbound-only base; draft PR #670 targets it. This slice does not target dev or advance any shared integration branch.

The first focused browser run (`20261114T104842Z-40d78d79`) had 5 passes and 3 failures. Paired control-style checks exposed a missing token stylesheet import in the local entry; the same omission left phone tab-bar spacing undefined and blocked paging. The local entry now imports tokens before Tailwind, matching the existing app/scanner entries. The first unit run on Node 26 had 2,944 passes and 17 failures in unchanged `loanCreationAuthority.test.ts` due unavailable `window.localStorage`; the Riftbound tests passed. The attempted Node 22 rerun still launched Node 26 because this host’s noninteractive BASH_ENV rewrites PATH. Disabling experimental Node web storage restored jsdom-owned storage for the full unit suite. No unrelated test or production-code repairs were made.

The token repair passed all seven Riftbound browser tests in run `20261114T105509Z-3bc85668`; the prior run separately passed the existing Pokémon Catalog search regression. Manual paired screenshot inspection identified a remaining phone heading-size difference, now matched to Pokémon with an explicit paired font-size assertion. Paired screenshots cover game-specific capability differences without changing Pokémon.

## Verification evidence for `d3fbd80d`

This section covers the first commit only. Evidence for the repair commits is under "Repair commits and their evidence" below.

- `npm run check`: TypeScript, scanner lock and generated clients passed; repeated by `npm run build`.
- `npm run guardrails`: 679 tooling tests passed with `TMPDIR=/tmp` under exclusive admission. The earlier six fixture/Git-discovery failures remain recorded above.
- `NODE_OPTIONS=--no-experimental-webstorage npm run test:unit`: 162 files, 2,961 tests passed on Node 26.13.1. No unit test was disabled or changed to bypass the host storage issue.
- `npm run build`, `npm run check:bundle` and `npx prettier --check .`: passed. Bundle check inspected 15 lazy pages, both production HTML entries and all production chunks for Riftbound leaks. The combined shell reported signal 143 after the formatting success, so its final Python compile step was unconfirmed and is repeated explicitly in the normal commit gate.
- Focused browser run `20261114T105509Z-3bc85668`: all seven Riftbound tests passed; cleanup recorded no failures and stopped the disposable database. Existing Pokémon Catalog search passed separately in `20261114T104842Z-40d78d79` (the same run recorded the three subsequently fixed Riftbound failures).
- Final heading-parity run `20261114T111418Z-77ae23a8`: both paired 1600px/390px tests passed (zero failures, flakes or skips). Gallery, detail, no-match, loading, empty and error screenshot evidence lives in the retained browser run artifacts; paired gallery/detail screenshots were manually inspected. Only the two paired tests were repeated after matching the phone heading size.

The browser commands were selector-scoped local `verify:local --suite browser --shard 1/1 --browser-workers 1` runs. This uses one local shard of the explicitly selected specs; no full browser selection or paid hosted full/sharded suite ran. No separate API, auth, scanner-model, operations, deployment or live-data suite ran. These stages are unrun, not passes.

## Repair commits and their evidence

An Opus audit of `d3fbd80d` found three defects. Closing a card left a duplicate list entry, so the next Back did nothing. Stepping pushed one entry per card, so Back after closing could reopen an earlier card. Focus went back to the original tile after stepping. The audit also found a redundant `aria-pressed` on the desktop Catalog link. `37451159` fixed these. A review then found that two quick dismissals could both step Back, and `e2da5403` added a guard. A fresh Opus review found that the late-response hook test could not fail, and `b98ca78a` made it fail if either stale-read guard is removed. Two review nits were declined. Closing after Back, a search edit and Forward lands on the edited list, which matches browser Back. A hand-edited out-of-range page shows the no-match state; that is outside this slice.

Checks at `b98ca78a158ab2ae3acb0b7081f002c687e8ce6a`:

- `NODE_OPTIONS=--no-experimental-webstorage npm run test:unit`: 162 files, 2,962 tests passed.
- `npm run build` and `npm run check:bundle`: passed.
- Commit hooks for each repair commit: Prettier, type/client checks and 679 guardrail tests passed (`TMPDIR=/tmp`).
- Focused browser run `20261115T095116Z-3826471c` (`verify:local --suite browser --shard 1/1 --browser-workers 1` with `riftbound-catalog.spec.ts` and `catalog-search.spec.ts`): 8 passed, 0 failed, 0 flaky, 0 skipped. This includes both paired Pokémon/Riftbound visual tests and the Pokémon Catalog search regression.
- The double-dismissal regression failed at both widths with the guard removed (5 passed, 2 failed), and passed with it restored.
- Two earlier attempts without `--shard 1/1` ran the harness's tooling preflight, which hit the six known `test_case_collisions` fixture failures. The specs did not run in those attempts.

Independent Sol/high review approved `e2da5403` and `b98ca78a`. Fresh Opus review approved `b98ca78a`. This informal review is not a GitHub approval. The same unrun suites listed above remain unrun.

## Transient host-admission blocker

After verification, the normal compile/commit gate was queued with all hooks enabled. Host admission then retained foreign reservation `758082491c723463ac802461` from `t3-df452f43-afba7747b06add5c`: its owner exited without verified resource cleanup and the system requires an audit. The waiting #660 commit operation was canceled without clearing or recovering the other checkout’s reservation. The foreign reservation subsequently disappeared through external owner recovery; no other checkout was changed by this task. The normal compile/commit gate was requeued once admission showed no retained reservations. The change was then committed as `d3fbd80d`. This was an external cleanup blocker, not an approval denial. No hooks or admission protections were bypassed.
