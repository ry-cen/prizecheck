# Catalog search

A collector searches the catalog by name or set number, opens a card and chooses the exact Edition (printing and finish) they hold.

## Sub-features

- `catalog-query` searches by text and shows matching cards.
- `catalog-details` opens a card's details with its art or an art-unavailable image.
- `catalog-edition` chooses an Edition in the `Editions` group and shows it under `Selected Edition`.

## How to get to it (user POV)

- The `Catalog` link in the main navigation, then the `Search the catalog` searchbox.
- The `Add cards` dialog in Collection uses the same search (see [Collection: add cards](./collection-add-cards.md)).

## Driving it with npm run verify

Preconditions:

- Doctor reports `browser: ready`. The spec promotes its own generation in the run's database and starts an art stand-in (`web/tests/support/art-upstream.ts`).

- **Search and choose an Edition.** `npm run verify -- --suite browser --browser-workers 1 -- web/tests/catalog-search.spec.ts`. After sign-in the spec clicks `Catalog`, types in `Search the catalog`, opens `Pikachu 01` from `Catalog results`, picks a button in `Editions` and checks `Selected Edition`, then `Close card details`. Proof: `verification.log` reports the test passed.
- **Other states.** `catalog-states.spec.ts`, `catalog-failures.spec.ts` and `catalog-gallery.spec.ts` cover empty, failed and gallery states.
- **API side.** `npm run verify -- --suite api --pytest-workers 2 -- api/tests/test_catalog_search.py`.

## Gotchas

- The run's catalog is the fixture import; a card that only exists in production data is not there.
- Artwork comes from the stand-in upstream; a missing image shows `Artwork unavailable for <card>`, which is a valid state, not a failure.
