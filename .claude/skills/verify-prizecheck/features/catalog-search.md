# Catalog search

A collector searches the catalog by name or set number, opens a card and chooses the exact Edition (printing and finish) they hold.

## Sub-features

- `catalog-query` searches by text and shows matching cards.
- `catalog-details` opens a card's details with its art or an art-unavailable image.
- `catalog-edition` chooses an Edition in the `Editions` group and shows it under `Selected Edition`.

## How to get to it (user POV)

- The `Catalog` link in the `Main views` navigation, then the `Search the catalog` searchbox.
- A card link (`/catalog/...`) opens the same card details; Back and Forward move between cards (`catalog-card-url.spec.ts`).
- The `Add cards` dialog in Collection uses the same search (see [Collection: add cards](./collection-add-cards.md)).

## Driving it with npm run verify

Preconditions:

- Doctor reports `browser: ready`. The spec promotes its own generation in the run's database and starts an art stand-in (`web/tests/support/art-upstream.ts`).

- **Search and choose an Edition.** `npm run verify -- --suite browser --browser-workers 1 -- web/tests/catalog-search.spec.ts`. After sign-in the spec clicks `Catalog`, types in `Search the catalog`, opens `Pikachu 01` from `Catalog results`, picks a button in `Editions` and checks `Selected Edition`, then `Close card details`. It also pages results past the first 60, opens a `Reverse Holo` tile, and checks `Artwork unavailable`, "No cards match this search." and "Results refreshed from page one". Proof: `verification.log` reports the test passed.
- **Gallery and card links.** `npm run verify -- --suite browser --browser-workers 1 -- web/tests/catalog-gallery.spec.ts web/tests/catalog-card-url.spec.ts`.
- **Other states.** `catalog-states.spec.ts` and `catalog-failures.spec.ts` mostly cover adding cards from the catalog, Retry and Clear search; a failed search is one test in `catalog-failures.spec.ts`.
- **API side.** `npm run verify -- --suite api --pytest-workers 2 -- api/tests/test_catalog_search.py api/tests/test_catalog_browse.py`. The gallery reads `GET /api/catalog/editions`, which `test_catalog_browse.py` covers; `test_catalog_search.py` covers `/search` and `/printings`.

## Gotchas

- The run's catalog is the fixture import; a card that only exists in production data is not there.
- The `Search the catalog` searchbox and `Catalog results` names also appear in import, decklist and scanner screens; scope selectors to `main` on the Catalog page.
- Artwork comes from the stand-in upstream; a missing image shows `Artwork unavailable for <card>`, which is a valid state, not a failure.
