# Collection: add cards

A collector makes a Location (such as a binder), adds exact Editions to it from the catalog, and sees the copies and Editions counted in Collection.

## Sub-features

- `location-create` adds a Location with `Add location`.
- `add-cards` opens `Add cards to <Location>`, searches, and adds counted copies with the `Add to a Location` bar.
- `add-undo` undoes or dismisses an Add from its toast.
- `collection-totals` searches Collection totals and opens a card's copies by Location.

## How to get to it (user POV)

- Collection → `Add location`, open the Location, then `Add cards`.
- Catalog in add mode (`catalog-add-mode.spec.ts`).

## Driving it with npm run verify

Preconditions:

- Doctor reports `browser: ready`. Workspace specs start each test as a new owner.

- **Add to a Location by keyboard.** `npm run verify -- --suite browser --browser-workers 1 -- web/tests/holdings.spec.ts`. The spec adds a Location, opens `Add cards to <leaf>`, picks Editions, presses `Add 3 cards`, and `main` reads `3 copies · 1 edition`.
- **Undo and Dismiss.** `npm run verify -- --suite browser --browser-workers 1 -- web/tests/workspace-actions.spec.ts`.
- **Totals and copies by Location.** `npm run verify -- --suite browser --browser-workers 1 -- web/tests/collection.spec.ts`. The `Card details` aside lists `Copies by location`.
- **API side.** See [Holdings API](./holdings-api.md).

## Gotchas

- `workspace-actions.spec.ts` loops over viewports and is long; select one test with `file:line` while iterating.
- A new `workspace-*.spec.ts` must call `startAsNewOwner` in its `signIn`, or the guardrails fail.
