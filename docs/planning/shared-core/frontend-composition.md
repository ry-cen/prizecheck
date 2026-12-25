# Frontend composition: a narrow follow-on to ADR 0023

**Status:** authorized by the owner on 2026-10-30, after the core/game assessments of `dev` at `ce9e3e1`. Base: [ADR 0023](../../adr/0023-split-core-and-games-by-composition.md), which split the backend and left the web app unsplit.

This is a narrow follow-on, not a rewrite of the web app's architecture. It applies ADR 0023's rule to `web/src` for two bounded pieces of Pokémon vocabulary and adds a check that keeps the rule from slipping back. Everything else in `web/src` stays where it is; [#801](https://github.com/ry-cen/prizecheck/issues/801) has since moved the rest of Pokémon's files ([waves](waves)).

## The rule

- **Shared code is a library.** A file outside `web/src/games/<game>/` is shared. It imports no game and names no game's values in the pieces moved so far.
- **The game composes.** `web/src/games/pokemon/` owns the Pokémon values it holds. Shared code that needs one takes it as a required argument with no default, so a missed call site fails to typecheck.
- **Composition points are listed.** A shared module that passes a game's values into shared code (a page, or a text module that keeps an old export in place) is a mixed composition point. It is named in `scripts/web_boundary_allowlist.txt`, which is empty since #801's wave S5 moved Pokémon's app frame and page table: no shared module composes a game. `scripts/check_web_boundaries.py` fails on any other shared-to-game import and on any game-to-game import. See [verification](../../agents/verification.md#web-boundaries).
- **No registry, no `GAME` flag, no inheritance and no second-game framework.** A new piece moves only code that exists today.
- **Nothing a collector sees changes**: words, order, tones, headings, labels, accessible names and routes stay the same, and so do the API and its OpenAPI document.

## What moved

1. **Formats and legality words**: `web/src/games/pokemon/formats.ts`. The Formats in their order, each with a short name (`GLC`, for chips, pills and deck cards) and a long name (`Gym Leader Challenge`, for pickers and sentences), the standing words, and the standing tones the Catalog and deck builder card popups share. The five lists that repeated them now derive from it, each under `games/pokemon/`:
   - `catalog/browseText.ts`: `FORMATS` (short) and `FORMAT_NAMES` (long);
   - `decks/targetFormat.ts`: `TargetFormat`, `TARGET_FORMATS` (long), `formatLabel`, and `statusOf`'s words and tones;
   - `discover/discoverText.ts`: `FORMAT_CHIPS`, `FORMAT_LABELS` (short);
   - `owner/reprintValues.ts`: `legalityText` (short names, standing words).
2. **Deck List grouping**: `web/src/games/pokemon/deckGroups.ts`. `POKEMON_DECK_GROUPING` holds the group order, headings and the group a line belongs to, and `kindText` holds a line's card-type words. `decks/deckListModel.ts` (under `games/pokemon/` too since #801's wave W6) names no group: `groupLines(lines, grouping)` and `deckListModel(detail, grouping)` take a `DeckGrouping` as a required parameter and keep copies, places, loans and prices. The deck builder (`DeckBuilderPage.tsx`) and the Published Deck (`publishedDeckModel.ts`) pass Pokémon's grouping in, and the copy sheet (`CopySheet.tsx`) reads `kindText` from the game. The three Tool words stay distinct: the group heading `Tools`, the line's `Trainer · Tool`, and Catalog's `Tool` chip.
3. **The Friends drawer's game parts** (#801, wave S4): `web/src/games/pokemon/social/PokemonFriends.tsx`. The drawer, `web/src/social/FriendsDrawer.tsx`, stays shared, since Friends belong to the account. `games/pokemon/shell/Shell.tsx` renders it through `PokemonFriends`, which passes the two things the drawer takes from a game: what to read again after a friendship changes, and the words for what ending one cancels.
4. **The app's entry point, frame and router** (#801, wave S5): `web/src/games/pokemon/main.tsx`, which `web/index.html` names, and `web/src/games/pokemon/shell/` (`Shell.tsx`, `HeaderActions.tsx`, `lazyPages.ts`, `openScanner.ts`, `routes.ts`, `keptPages.ts`, `useRoute.ts`). The shared pages take what they need from shared code or as props: `shell/Wordmark.tsx`, `DEFAULT_PATH` in `public/publicRoutes.ts`, `activationRead` in `shell/keptRead.ts`, and the signed-in page being visited, which `public/SignIn.tsx` takes as `visiting`.
5. **The Undo client and the Catalog's add toast** (#801, wave W11): `web/src/games/pokemon/inventoryUndo.ts`, which calls Pokémon's `/api/moves/undo`, `inventoryUndoNotice.ts` beside it, and `useAddToast.ts` and `recoveryNotice.ts` in `games/pokemon/catalog/`. `web/src/inventoryUndoLifecycle.ts` stays shared: it draws the Undo notice for both games and calls no API. The price credit moved with them, to `games/pokemon/settings/PriceCredit.tsx`, since only Pokémon's Settings shows it.
6. **A Format check's result** (#959): `web/src/ui/formatResult.ts` holds the result's shape and the standing words and tones, which `formats.ts` and `decks/targetFormat.ts` export again. `ui/FormatResultButton.tsx`, `ui/FormatResultsDialog.tsx` and `ui/IssueMark.tsx` draw it, and `ui/FormatStandings.tsx` draws one card's standing in each Format. Each game passes in the Format's name, its cards' names and its own read, and Pokémon also passes its rules version.
7. **The TCGplayer export** (#1013): `web/src/exports/` holds the Mass Entry panel, the text output, the prepared export that is dropped once the page has moved on, the choice of copies and the Want List's Buy dialog. Each game reads its own routes and passes in the lists, their downloads and what makes an export out of date. The panel takes a second list, `foil`, which only Riftbound sends. Pokémon TCG Live's export stays in `games/pokemon/`.

Characterization tests (`web/src/games/pokemon/catalog/formatVocabulary.test.ts`, `web/src/games/pokemon/decks/deckGrouping.test.ts`) were written against the code before the move and still pass unchanged after it. They live in folders that `vitest.config.ts` already includes.

## Deferred

These need their own authorization. The Collection and Catalog facets (`KINDS`), `galleryPrefs`, `queryToParams`, the exports and the scanner were on this list until #801 moved them:

- identity-line and Variant consolidation;
- client base paths;
- a router and page table that both games share: Pokémon's moved whole, since nothing else uses it.
