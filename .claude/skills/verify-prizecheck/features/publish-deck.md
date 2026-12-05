# Publish a Deck

A collector builds a Deck, publishes it as an Unlisted snapshot and shares the link. A signed-out visitor reads the public Published Deck page: header, the priced Deck List in its views, the card popup, the format result and the exports. Nothing about the owner's Collection or storage shows there.

## Sub-features

- `deck-build` creates a Deck and shows each copy's state, groups and cost in Spread, Stacked and List.
- `deck-publish` publishes an Unlisted snapshot from the `Publish` dialog and offers `View public snapshot`.
- `published-read` shows the public page signed out, at desktop and phone sizes.
- `published-revoke` revokes a snapshot for good.

## How to get to it (user POV)

- `Decks` in the `Main views` navigation → `Create Deck`, then `Publish` → `Publish Unlisted snapshot`.
- A visitor opens the shared `/published/<token>` link.

## Driving it with npm run verify

Preconditions:

- Doctor reports `browser: ready`. `publications.spec.ts` and the Deck specs exempt their Decks from the publish gate with `web/tests/support/publish-gate.ts`; `published-deck.spec.ts` builds its Decks with `page_world` from `api/tests/test_published_deck_page.py` instead.

- **Build a Deck.** `npm run verify -- --suite browser --browser-workers 1 -- web/tests/deck-builder.spec.ts`. The Deck page's `Deck List` region shows group headings, and `Spread` is checked by default on desktop; on a phone the Deck List opens in `Stacked`.
- **Publish and read it signed out.** `npm run verify -- --suite browser --browser-workers 1 -- web/tests/publications.spec.ts`. A second page opens the snapshot link signed out and reads `59 cards` without the owner's private name, then republishes and reads `61 cards`.
- **The public page in full.** `npm run verify -- --suite browser --browser-workers 1 -- web/tests/published-deck.spec.ts`, at each viewport it lists.
- **Exports on the public page.** `npm run verify -- --suite browser --browser-workers 1 -- web/tests/published-live-export.spec.ts web/tests/published-mass-entry.spec.ts`.
- **API side.** `npm run verify -- --suite api --pytest-workers 2 -- api/tests/test_publications.py api/tests/test_published_deck_page.py api/tests/test_publish_gate.py`. `test_publications.py` covers publishing, republishing and changing visibility.

## Gotchas

- `deck-builder.spec.ts:347` (every copy's state in Spread, Stacked and List) has run close to its 30 s timeout under load; run browser specs one worktree at a time.
- The Published Deck page keeps its required not-endorsed notice; that is expected copy, not a provenance leak.
- `published-cost.spec.ts` and the auth `published-cost.test.ts` start multi-process price stacks and are slow.
