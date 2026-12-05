# Collection: add cards

A collector makes a Location (such as a binder), adds exact Editions to it from the catalog, and sees the copies and Editions counted in Collection.

## Sub-features

- `location-create` adds a Location with `Add location`.
- `add-cards` opens `Add cards to <Location>`, searches, and adds counted copies with the `Add to a Location` bar.
- `add-undo` undoes or dismisses an Add from its toast.
- `collection-totals` searches Collection totals and opens a card's copies by Location.

## How to get to it (user POV)

- Collection → `Add location`, open the Location, then `Add cards`.
- Catalog: + on any tile, then the add bar (`catalog-add-mode.spec.ts`).

## Driving it with npm run verify

Preconditions:

- Doctor reports `browser: ready`. `holdings.spec.ts` and `collection.spec.ts` sign in with `signInAsOwner`; only `workspace-*.spec.ts` specs start each test as a new owner.

- **Add to a Location by keyboard.** `npm run verify -- --suite browser --browser-workers 1 -- web/tests/holdings.spec.ts`. The spec adds a Location, opens `Add cards to <leaf>`, picks Editions, presses `Add 3 cards`, and `main` reads `3 copies · 1 edition`. It also checks the `Added 2 cards to <leaf>.` toast and that Escape closes the dialog without adding anything.
- **Add a Location.** `npm run verify -- --suite browser --browser-workers 1 -- web/tests/workspace-location-create.spec.ts`.
- **Add cards from Collection.** `npm run verify -- --suite browser --browser-workers 1 -- web/tests/catalog-add-mode.spec.ts:315` (Collection's `Add cards` opens the gallery on the open Location; `Add N cards` leaves you there with one Undo).
- **Undo and Dismiss.** `npm run verify -- --suite browser --browser-workers 1 -- web/tests/workspace-actions.spec.ts:280` runs Add Dismiss from both entry points (Catalog and the Collection popup).
- **Totals and copies by Location.** `npm run verify -- --suite browser --browser-workers 1 -- web/tests/collection.spec.ts`. The `Card details` aside lists `Copies by location`.
- **API side.** See [Holdings API](./holdings-api.md).

## Gotchas

- `workspace-actions.spec.ts` loops over viewports and is long; select one test with `file:line` while iterating.
- A new `workspace-*.spec.ts` must call `startAsNewOwner` in its `signIn`, or the guardrails fail.
