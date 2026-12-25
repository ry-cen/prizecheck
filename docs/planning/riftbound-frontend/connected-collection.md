# Connected Riftbound Collection and Locations: local proof (#662, WP-D2)

A local proof on the same chain as the connected Catalog ([connected-catalog.md](connected-catalog.md)), not production identity (#531) and not a launch. The backend routes are WP-B (#718) and WP-C (#721).

**Chain.** Collection page → generated client (`web/src/games/riftbound/inventory_generated.ts`, from `scripts/generate_riftbound_inventory_client.py`) → `/api/riftbound/collection/...`, `/holdings/batch`, `/moves/...`, `/location-tree` → the gateway → `app.riftbound_main` → the Riftbound database.

**Entry.** `connected/main.tsx` reads `/auth/session` once. Signed in, it supplies the Collection reader and writer (`connected/collection.ts`) with the session's user id as the owner key; signed out, the Catalog alone, whose reads answer 401. There is no fixture fallback, and the fixture entry (`local/`) is unchanged.

**Adapter** (`connected/collection.ts`).

| API | Page |
| --- | --- |
| Holdings, 500 a page with `next_cursor` | read page by page only until they cover the shown page of 24 copy tiles; totals from the first page |
| 409 `INVENTORY_CHANGED` or `CATALOG_CHANGED` | the listing starts again, three tries in all |
| `quantity`, `copy_count`, `copies` (decimal strings) | parsed once with `parseQuantity`; a value that isn't a whole number fails the read |
| `location_id`, `name` | the chosen Storage Leaf and the search; a search over 120 characters matches nothing and sends no `name` |
| `set_id`, `type`, `domain`, `energy_min`, `energy_max`, `power_min`, `power_max` | the Filters (#948), sent only when on; a bound of 0 is sent. `GET /collection/sets` fills the set picker |
| an empty filtered listing | one unfiltered read tells "No cards in your Collection yet." from no matches, where the page offers Clear Filters or Clear Search |
| `descriptor.finish` | the Catalog's finish labels; `image_url` is not shown (no Riftbound art route) |
| `GET /location-tree` (depth, then name) | tree order (`inTreeOrder`), only the tree fields and `copyCount` |
| batch Add, one Edition | Add with its Undo record |
| Move and Remove | start a selection, stage it 80 items a request (under the gateway's 16 KiB), commit with the attempt's key |
| a retry of the same attempt | commits the selection it staged, so a lost answer replays; stages again only on 404 or 410 for the selection, which proves nothing applied under that key |
| `undo_id` on a write | offered while `GET /moves/undo` lists it as the newest, with its `expires_at`; otherwise no Undo, and the change stays confirmed |
| `POST /location-tree/batch` | Starter Locations: the chosen set in one request. Every refusal is a `CollectionError` (`REFUSED` when its code has no name there), so the next press starts a new create; a network failure or a 5xx keeps the key |
| `POST /moves/sort` | Sort Unsorted and Sort This Location (#953): up to 300 Card Edition and Location pairs in one request with one Undo. A refusal moves nothing; the Locations and the cards are read again before the next press. A network failure or a 5xx keeps the request and its key, so the next press learns whether it applied |
| a Location's cards, for that sort | the whole Location, and the Location once per Card Type that has a Pile (`type`), since a listing's rows carry no Card Type. Every page must name one owner revision, or the read starts again, three tries in all |
| refusal codes the Collection names, `UNSORTED_FIXED` among them | `CollectionError`; anything else, a network failure included, is a failure to save |

**Undo.** `web/src/inventoryUndoLifecycle.ts` draws the notice and its Undo for both games (`useUndoNotice`, formerly Pokémon's `useUndoToast`) and expires the offer at its record's `expires_at` (`useUndoExpiry`). Riftbound's `useCollectionFeedback` now keeps its notice the way Pokémon's Collection does: Undo with one key per record across retries; an incompatible Undo shows "Undo unavailable" with "Dismiss Undo"; dismissing it offers the next earlier record from `GET /moves/undo`, or says there is none (#955); an expired, missing or superseded record gives way to the newest one left. The toast's close button deletes the record it offers too, so a dismissed Undo is never offered again.

**Identity.** Each test signs its own collector in (`stack.signIn(page)` in `web/tests/support/riftbound-stack.ts`), and the gateway signs that collector's user id with Riftbound's key (#785). `web/tests/riftbound-connected-collection.spec.ts` signs a second collector in, in a second browser context, to prove two owners apart.

**Run.** On macOS: `python3 scripts/local_test_db.py run --backend docker -- npm run verify -- --suite browser --shard 1/1 --browser-workers 1 -- web/tests/riftbound-connected-collection.spec.ts`.
