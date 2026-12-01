# Publish a Deck

A collector builds a Deck, publishes it as an Unlisted snapshot and shares the link. A signed-out visitor reads the public Published Deck page: header, the priced Deck List in its views, the card popup, the format result and the exports. Nothing about the owner's Collection or storage shows there.

## Sub-features

- `deck-build` creates a Deck and shows each copy's state, groups and cost in Spread, Stacked and List.
- `deck-publish` publishes an Unlisted snapshot from the `Publish` dialog and offers `View public snapshot`.
- `published-read` shows the public page signed out, at desktop and phone sizes.
- `published-revoke` revokes a snapshot for good.

## How to get to it (user POV)

- `Decks` in the main navigation → `Create Deck`, then `Publish` → `Publish Unlisted snapshot`.
- A visitor opens the shared `/published/<token>` link.

## Driving it with npm run verify

Preconditions:

- Doctor reports `browser: ready`. Specs exempt their Decks from the publish gate with `web/tests/support/publish-gate.ts`.

- **Build a Deck.** `npm run verify -- --suite browser --browser-workers 1 -- web/tests/deck-builder.spec.ts`. The Deck page's `Deck List` region shows group headings, and `Spread` is checked by default.
- **Publish and read it signed out.** `npm run verify -- --suite browser --browser-workers 1 -- web/tests/publications.spec.ts`. A second page opens the snapshot link signed out and reads `59 cards` without the owner's private name.
- **The public page in full.** `npm run verify -- --suite browser --browser-workers 1 -- web/tests/published-deck.spec.ts`, at each viewport it lists.
- **API side.** `npm run verify -- --suite api --pytest-workers 2 -- api/tests/test_published_deck_page.py api/tests/test_publish_gate.py`.

## Gotchas

- `deck-builder.spec.ts:325` has run close to its 30 s timeout under load; run browser specs one worktree at a time.
- The Published Deck page keeps its required not-endorsed notice; that is expected copy, not a provenance leak.
- `published-cost.spec.ts` and the auth `published-cost.test.ts` start multi-process price stacks and are slow.
