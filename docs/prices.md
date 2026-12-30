# Exact-Edition prices

Prices are TCGplayer market prices for one exact reviewed Edition, imported once a day from TCGCSV and stored in
PostgreSQL ([ADR 0019](adr/0019-tcgcsv-daily-prices.md)). No read fetches a source, waits for one, or writes anything.
There is no refresh or force route, and no collector screen shows a price's age, source or check time (AGENTS.md).

Everything below is about Pokémon, except [Riftbound](#riftbound).

## Import

`scripts/price_import_job.py` (`app.games.pokemon.prices.price_import`) runs as a step of the daily catalog refresh
(`prizecheck-deploy.sh catalog-refresh`). It reads TCGCSV's `last-updated.txt`, the Pokémon group list, and each group's
products and prices; it upserts each group in one transaction into `tcgplayer_product` and `tcgplayer_price`, never
deletes, and records one `price_import` row. A group that cannot be read completely is left as it was, so a failed day
leaves every stored price in place. Only this module talks to tcgcsv.com. Exit codes and options are in the script's
header: 0 imported, unchanged or locked out by another run; 1 database unreachable; 2 failed; 3 partial. After a good
import it rebinds and publishes (below).

## Binding

`app.games.pokemon.prices.price_binding.rebind` binds each verified Edition to one TCGplayer product subtype in
`edition_price_binding`. The product is the reviewed mapping (`catalog_edition_metadata.product_id` while `verified`,
ADR 0007); the subtype is derived by `sub_type_for` from the Edition's descriptor. A binding records the mapping revision
it was made for. An Edition the rules cannot bind gets a binding `reason` (`no_product_rows`, `uncovered_variant`,
`ambiguous`, `shared_price`, `unspecified_variant`) and no price. `rebind` is always a full pass and holds advisory lock
914713, the same lock the public publish takes. Metadata review and catalog rule activation rebind when they change a
mapping.

**Matching rule versions.** TCGdex repeats a card's whole TCGplayer block (one entry per finish) inside every variant. Matching rule v1 refuses any block with more than one product. v2 reads only the entry the reviewed finish table names for the Edition's descriptor and then applies every v1 check to it. Live TCGdex variants also list their `thirdParty` IDs, which reach the Edition descriptor; v1 and v2 read that key as an extra facet, so those Editions named no finish. v3 sets `thirdParty` aside before reading the finish and otherwise applies v2; the lookup's `thirdParty.tcgplayer` is still checked against the selected product. TCGdex also often keeps the TCGplayer block on the card instead of inside each variant: a variant with no block of its own borrows the card's block (`tcgdex_record.priced_variant`, decided by `MatchingRulesV3.borrowed_block` so v3's digest covers it), only when it is a plain finish the reviewed finish table covers, the block has a product for that finish, and no sibling variant reads as the same finish once `thirdParty` is set aside. Stamped, subtype and special-foil variants, finishes the block does not list, and such contending siblings borrow nothing. The import applies this whichever matching rule is active; it changes the candidate a v1 or v2 activation reads as well, which is acceptable because a release applies only its newest matching version. Activation re-evaluates unverified Editions, and also gives a matching-rule Edition verified without a quote variant the one the new rule names, when its accepted candidate is unchanged and the rule confirms the same product (`catalog_targets.complete_quote_variant`). Its state, product and basis stay as they are; its `matching_activation_id` becomes the activation that named the variant. Deploying a release applies its newest matching version ([ADR 0021](adr/0021-deploy-applies-newest-catalog-rules.md)): a batched, resumable rollout re-evaluates unverified Editions and completes quote variants. Before it evaluates a batch, it gives candidates stored before the import kept the card-level TCGplayer ID (`mapping_candidate.card_tcgplayer`, read by v5 and later) that key, rebuilt from the stored `source_record.thirdParty` by the import's own function (`catalog_targets.card_tcgplayer_candidate`); this is enrichment and moves no mapping revision.

## Editions proposed from TCGplayer subtypes (#705)

TCGdex is the only source of Edition variants, so a new set whose TCGdex data is incomplete misses Editions or names a
finish wrongly, and those Editions go unpriced (Delta Reign had no reverse holo Editions, and ten normal Editions whose
products TCGplayer sells only as Holofoil and Reverse Holofoil were `uncovered_variant`). `app.games.pokemon.prices.edition_proposals`
derives proposals on every read from the active catalog and the TCGCSV rows; nothing is stored until the owner decides.
For each verified Edition's product, a Normal, Holofoil or Reverse Holofoil subtype that no Edition of the Printing binds is:

- a **correction** (`correct_finish`) when exactly one plain normal or holo Edition on the product binds nothing because
  its finish is not offered, exactly one Normal or Holofoil subtype is free, and no other Edition of the Printing has
  that subtype's finish and no Edition row shows it. Approval rewrites the Edition's `descriptor` to that finish, every other key kept, and
  republishes its public record. Its id, identity (`descriptor_key`), public reference, holdings and mapping stay
  ([ADR 0027](adr/0027-owner-corrected-finish.md)). Every surface then shows the new finish, and `sub_type_for` binds it
  from the descriptor as it binds any Edition.
- an **addition** (`add_edition`) when no plain Edition of the Printing has that finish and no Edition row of the
  Printing, active or not, shows the new descriptor's physical facets. Approval creates the Edition with the sibling's
  descriptor and that finish, as an owner-approved missing-card Edition (report and `catalog_override`), with a
  maintainer mapping to the same product.

Special Editions (stamps, foils, sizes, the Unspecified Variant), vintage subtypes, a finish an Edition already has
(however it is mapped) and a key an Edition row holds (a corrected Edition's identity) are never proposed. A Printing
with a labelled missing-card Edition (`{label: "Reverse Holo"}`) gets no proposal: its finishes are a person's to read. The owner sees each set under Owner controls, Metadata, TCGplayer finishes,
with the product, its number and every subtype's market price, and approves or rejects the set's proposals in one
decision (`POST /api/admin/edition-proposals/sets/{set_id}/decision`). The decision binds to a digest of the proposal
keys, kinds, descriptors, products and offered subtype names (not market prices), re-detects under the catalog lock
(409 `PROPOSALS_CHANGED` when any of those moved; the screen then reloads the set) and is stored append-only in
`edition_proposal_decision`, one per Printing, product and subtype, so a rejected proposal stays away. An approval
rebinds after commit, and every later price import keeps the binding.

Each Edition an approved decision names is owner-approved (`catalog_targets.OWNER_APPROVED`), and the owner owns it
([ADR 0027](adr/0027-owner-corrected-finish.md)). The catalog import carries it as it was and never re-evaluates its
mapping, so no TCGdex candidate quarantines it, and a Printing that returns after a tombstone gets it back active. It
claims TCGdex variants by one ordered rule (`catalog.owner_claims`), each step over the variants no earlier step
claimed: the variant that is exactly its identity, then the variants that show its finish, then those with its
identity's finish that no other Edition row is exactly. Flag-only records' `{finish: …}` read as the same finish. It
claims by its identity only while no other owned Edition shows that finish. One claimed variant is that Edition. Two
(TCGdex lists the old finish beside the corrected one), or one variant two owned Editions claim, send the Printing to a
person (`variant_ambiguity`) and create no Edition, as does a record that lists no variant at all. Every path that
creates an Edition (a proposal, a missing-card approval, the import) refuses a finish an Edition row of the Printing
already shows.

## Private reads

`app.games.pokemon.prices.prices.private_edition_quotes(edition_ids, budget)` reads every requested Edition in one
REPEATABLE READ transaction (`PRICE_QUERY`): the Edition, its reviewed metadata, its binding (only when the binding's
product and mapping revision match the verified mapping) and the imported price row. Only the market price is ever shown
(`chosen_amount`); there is no fallback to mid or low, and a null or non-positive market price is no price. A stale
binding therefore leaves an Edition unpriced and never prices it from the wrong product. The read never touches the
record store. `stored_edition_quotes` answers from the same query for write paths (below). The bounded read, the quote and
its display amount are game-free (`app.core.prices.quotes`): a game passes in its own database, query, row labels, lane and
time limit, so it can never answer with another game's prices. The route's request, its limits and its answer are shared
too (`app.core.prices.edition_prices`).

## Public price records

`app.games.pokemon.prices.public_prices.publish` makes the public record store hold `price:<edition_ref>` =
`{mapping_revision, product_id, amount}` for every priced Edition, and nothing else (no date, subtype or source). It is a
full pass under advisory lock 914713, writes only differences in compare-and-swap batches of at most 128 keys, and
re-reads and retries a lost batch (four rounds). The registry table `public_price_ref` stays a superset of the store, so a
crash leaves extra registry rows and never an orphan record. Published Deck cost and Discover read these records; they
never read PostgreSQL. A `quarantine:edition` record delivered through the catalog outbox unprices a row even while its
`price:` record remains.

## Failure and PRICE_READS

- A partial import commits successful groups and keeps the previous rows for failed groups. A wholly failed import leaves stored prices unchanged. Owner controls show each import's outcome and warn when
  the newest good import, or TCGCSV's own update time, is over 48 hours old.
- A publish failure is recorded on the import run (`public_error`) and shown to the owner; the previous `price:` records
  stay.
- `PRICE_READS` (`app.core.prices.price_reads`) is the kill switch. Unset, empty or `on` reads normally; any other value
  (such as `off`) answers every private row `unavailable`/`no_price` without a query, and the public routes read no
  `price:` record. It is read at call time.

## Statuses

`status` is `quote`, `unavailable` or `failed`. `reason` explains every non-quote row.

| status      | reason                               | meaning                                                                                          |
| ----------- | ------------------------------------ | ------------------------------------------------------------------------------------------------ |
| unavailable | `not_found`                          | no such Edition, or (public) a legacy or unproven snapshot row                                   |
| unavailable | `unspecified_variant`                | Unspecified Variant: finish not established                                                      |
| unavailable | `unverified` / `quarantined`         | not matched, or matching under review                                                            |
| unavailable | `no_price`                           | verified, but no usable binding or market price (or `PRICE_READS` is off)                        |
| failed      | `store_unavailable`                  | public routes only: the record store could not be read                                           |
| failed      | `deadline`, `validation_unavailable` | the budget ran out, or PostgreSQL could not answer. The quote is withheld and `withheld` is true |

Display and age:

- `amount` is the exact decimal text and matches `^(0|[1-9]\d{0,11})(\.\d{1,6})?$` (`quote_contract.parse_amount`).
  `display_amount` is the only rounded form: half-up to cents with thousands separators (`$0.44`); a positive amount below
  one cent shows `<$0.01`. Rounding happens only in `format_usd`, never in the client.
- `provider_updated_at` is TCGCSV's `source_updated_at` for the row and `checked_at` its `seen_at`. `age` is `known` when
  the provider time is set, and `stale` is true only when it is strictly over 48 hours old. These fields stay in the API
  for Deck cost's counts; collector screens do not render them.

## HTTP

`POST /api/prices/editions` with `{"edition_ids": [uuid...]}` (1 to 64, de-duplicated in order, extra fields forbidden). It returns `{prices: [{edition_id, status, reason, amount, display_amount, currency, provider_updated_at, checked_at, age, stale}], withheld}` with `cache-control: no-store`; `withheld` is true when any row is `deadline` or `validation_unavailable`.

- `force`, `source_url`, `target` and any unknown field give 422. There is no refresh or force route.
- A body over 16 KiB (measured in bytes) gives 413, in the gateway and in the API.
- A missing or forged budget gives 401. A gateway abort gives 504 `{detail:{code:'PRICE_DEADLINE'}}`.
- The route is synchronous: its PostgreSQL read runs on a bounded worker lane (below).

## Budget

The gateway takes a monotonic receipt time before it reads the body or looks up the session, and gives budgeted routes three seconds from there (it aborts at 2.9 s so the 504 is written by 3.0 s). The session lookup on a budgeted route runs on its own pool (four connections, with 3 s statement, lock and acquire timeouts; `auth/src/auth.ts`), so a lookup the gateway abandons at the deadline ends in PostgreSQL and never holds a connection that sign-in or another route needs. It signs what is left:

- `x-internal-budget-ms`: milliseconds left when sent. The API clamps it to 3000.
- `x-internal-budget-time`: epoch milliseconds when the gateway signed, 30 s replay window. The gateway aborts `x-internal-budget-ms` after this moment, so the API subtracts the time elapsed since it (transit, queueing, the body read) from the budget. The identity stamp `x-internal-time` stays in epoch seconds.
- `x-internal-caller`: `user:<id>`, or `anon:<keyed digest>` on public routes (ticket 12).
- `x-internal-budget-signature = HMAC(secret, "budget\n{method}\n{path}\n{bodyhash}\n{caller}\n{ms}\n{time}")`.

The existing `x-internal-*` identity message is unchanged. Client-supplied `x-internal-*` headers never reach the API (the gateway builds its upstream headers from scratch), and the API ignores any other deadline header.

`app.core.prices.price_budget`:

- `Budget(hard, caller, wait_until=hard-0.5)` with `remaining()`, `wait_remaining()`, `expired()` and `pg_timeout_ms(final=False)`. The timeout is never 0, because PostgreSQL reads 0 as "no timeout". The final phase leaves a 50 ms margin to answer.
- `trusted_budget(request)` is the FastAPI dependency. It verifies the budget signature against the exact method, path, body hash, caller, milliseconds and time. A route that identifies a user also depends on `verified_user` and checks `budget.caller == f"user:{user_id}"`.
- `BUDGETED_ROUTES` / `is_budgeted(method, path)` list the budgeted routes. Keep them in step with `BUDGETED_ROUTES` in `auth/src/server.ts`. Today they are `POST /api/prices/editions`, `GET /api/decks/{id}/cost`, `GET /api/public/decks/{token}/versions/{version}/cost`, `GET /api/want-list/cost`, `POST /api/trades/value`, `POST /api/sorting/standing` and `POST /api/scanner/printings`.

Read order in `private_edition_quotes(edition_ids, budget)`:

1. With `PRICE_READS` off, every row is `no_price` without a query.
2. If the wait window is already spent, withhold everything (`deadline`) without touching PostgreSQL.
3. One REPEATABLE READ transaction with `statement_timeout`/`lock_timeout` from the budget reads every row. A failure is
   `deadline` once the wait window has passed, otherwise `validation_unavailable`.
4. If the monotonic clock is past `hard`, every row becomes `deadline`.

PostgreSQL work runs in a worker thread that the request waits on with its own clock, because libpq raises any connect timeout below two seconds to two. An abandoned worker ends on its own statement and lock timeouts. The lane helper is `app.core.inventory.bounded_work`. The worker threads come from a lane of at most 16 per API process (`prices.POSTGRES_LANE`), and a read that finds every slot taken past its own deadline answers `deadline`.

## Operational counters

`finished` in `api/app/core/app_builder.py` skips budgeted routes: a count would make a read route write. Other `/api/` requests hand their count to the background writer in `api/app/core/ops/operation_counts.py` and return without waiting on PostgreSQL. The cost is that price requests are not counted in `operations_hour`.

## Gateway attachment pass-through

For any Pokémon `/api/` response whose `content-disposition` starts with `attachment`, the gateway forwards that header, `content-type`, `x-robots-tag` and `cache-control: no-store`, and pipes the body with back-pressure instead of buffering it. A client disconnect cancels the upstream read, and a failure after the status line destroys the connection. This carries the private and Published Deck Live and Mass Entry `.txt` downloads (the published ones are unbudgeted anonymous reads). All other responses are buffered as before and forward only `content-type` and `x-robots-tag`. Only budgeted routes carry an abort deadline, so downloads are not cut at three seconds. Riftbound streams attachments from its own listed download routes only, and the gateway answers 503 to any type of answer from it that is not listed (`RIFTBOUND_ANSWERS` in `auth/src/upstreams.ts`).

## Private Deck exports read the Deck List (Deck Lists 08)

`GET /api/decks/{deck_id}/exports/live` and `GET /api/decks/{deck_id}/exports/tcgplayer` read the same capture as Deck cost (`capture_deck_list`), not the Deck's Holdings. TCGplayer's answer, revision checks and text download are game-free, in `app.core.decks.mass_entry_export`. Both views add `deck_list_revision`.

- **Pokémon TCG Live** exports the whole Deck List: every line at its full quantity, whether owned, elsewhere or not owned. Copies the Deck holds beyond its list are left out. `empty` (and 422 `DECK_EMPTY` from `live.txt`) means the Deck List has no lines.
- **TCGplayer Mass Entry** takes `?scope=not_owned` (the default) or `?scope=deck_list`; any other value is 422. `not_owned` (Buy missing) sends the copies each line still needs under the account's Want List counting setting (decklist import #208, `api/app/core/decks/copy_allocation.py`), `deck_list` every line at its full quantity. The view echoes `scope`. From `tcgplayer.txt` an empty selection is 422 `DECK_EMPTY` for `deck_list` and 422 `NOTHING_NOT_OWNED` for `not_owned`. The generated client's `getMassEntryExport` and `massEntryDownloadHref` default to `not_owned`; a client exporting the whole Deck List passes `deck_list`.
- Both `.txt` downloads keep the required `owner_revision` (409 `INVENTORY_CHANGED`) and take an optional `deck_list_revision` (409 `DECK_LIST_CHANGED` on a mismatch); `tcgplayer.txt` takes the same `scope` as its view.
- The Mass Entry view also names `want_list_counting` and `settings_revision`. Changing the setting moves neither revision above, so `tcgplayer.txt` takes an optional `settings_revision` too: with `scope=not_owned`, a mismatch is 409 `SETTINGS_CHANGED`. `deck_list` ignores it.

## Deck cost (ticket 09)

`GET /api/decks/{deck_id}/cost` (`app.games.pokemon.decks.cost`, over the game-free `app.core.decks.deck_cost`) answers Estimated Deck Cost and Pricing Coverage for every copy of one private Deck. It is budgeted like the Edition route (same gateway signing, same three seconds from receipt) and takes no body and no options; query parameters and cache headers change nothing.

One access:

1. Captures the complete Deck, its Holdings and its Deck List with each line's ownership states, with `deck_list_capture.capture_deck_list` under the budget (`statement_timeout`/`lock_timeout` from `pg_timeout_ms()`, run under `quotes.capture_within`). The capture locks the owner row and commits before any store I/O, so no inventory lock or connection is held while prices are read or awaited.
2. Calls `private_edition_quotes` **once** with every distinct Edition the Deck holds or lists: one PostgreSQL read. The Deck is never split into 64-id requests.
3. Folds the views with the captured quantities. Quantities are Python integers and amounts are integer micro-dollars, so the subtotal is exact for any bigint quantity; the only rounding is the final display (half-up to cents, `<$0.01` for a positive sub-cent subtotal).

Answer (`DeckCost`, `cache-control: no-store`; every count is a base-10 string):

| status       | when                                                                                                                                       | fields                                                                                                               |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------- |
| `empty`      | the Deck holds no copies (no price read)                                                                                                   | `amount: "0"`, `display_amount: "$0.00"`, all counts `"0"`                                                           |
| `priced`     | every row was evaluated and at least one copy has a valid quote                                                                            | `amount`, `display_amount`, `priced_copies`, `total_copies`, `stale_copies`, `unknown_age_copies`, `fallback_copies` |
| `no_quotes`  | every row was evaluated and no copy has a valid quote                                                                                      | counts with `priced_copies: "0"`; no amount                                                                          |
| `incomplete` | a row failed with `deadline`, `store_unavailable` or `validation_unavailable`, or the capture failed (`inventory_unavailable`, `deadline`) | `reason` and `total_copies` (null when the capture itself failed); no amount and no coverage                         |

- Only `status: quote` rows count. Quarantined, unverified, Unspecified Variant and `no_price` rows are evaluated but unpriced, so an unknown price never enters the subtotal as zero.
- `stale_copies` and `unknown_age_copies` count priced copies by provider age (strictly over 48 h, or unknown). `fallback_copies` is always `"0"`: no read refreshes any more, and the field stays for the clients.
- `owner_revision` is the captured inventory revision. The client discards an answer for any other revision; a newer one makes the page reload its checks and ask again.
- A Deck owned by someone else is 404 once the capture runs; an exhausted budget or a failed capture answers `incomplete` without checking ownership.

### Deck List cost and cost to complete (Deck Lists 08)

The answer also carries `deck_list_revision`, `deck_list_cost` and `cost_to_complete`. The top-level fields above stay the Estimated Deck Cost of the Deck's Holdings, unchanged for today's client (its Deck cost summary pairs them with the Holdings-based `checks.total`); the planned UI overhaul moves to the new figures and retires them, as it does `checks` for `deck_list_checks`.

- `deck_list_cost` covers every Deck List line at its full quantity, owned or not.
- `cost_to_complete` covers only the copies each line still needs under the account's Want List counting setting (decklist import #208), exactly the Deck detail's `to_get` and the Buy missing export. Under **Every Deck built at once** (the default) each Deck counts the copies it holds for its line, then Spare Copies go to Decks oldest first (creation time, the Deck id breaking ties); copies another Deck holds for its own line are needed. Under **One Deck at a time** every copy outside the Deck counts, which is the Deck detail's `not_owned`. Copies the setting counts cost nothing here: they would be moved in rather than bought.
- The answer names `want_list_counting` and `settings_revision` (both null when nothing was captured). The setting moves neither `owner_revision` nor `deck_list_revision`, so the deck builder also discards an answer for another settings revision.
- Each is a `DeckCostFigures` object: `status, reason, total_copies, priced_copies, stale_copies, unknown_age_copies, fallback_copies, amount, display_amount, currency`, with the statuses, counts, labels and arithmetic of the table above (`app.core.prices.cost.summarize`). An unknown price is never $0: an unpriced not-owned copy leaves the cost to complete `no_quotes` or partly covered.
- `cost_to_complete` is `empty` (`$0.00`, every count `"0"`) when no copy needs buying, a real zero. `deck_list_cost` is `empty` when the Deck List has no lines.
- The three figures share the one price read, and each is folded from its own rows only: a failed row makes incomplete only the figures that contain it.
- When nothing was captured (an exhausted budget or a failed capture), both objects are `incomplete` with the top-level reason and no total, and `deck_list_revision` is null.
- `deck_list_revision` is the captured Deck List revision. A Deck List edit does not move `owner_revision`, so a client showing the new figures discards an answer for another Deck List revision too.

The client is game-free: `web/src/prices/useDeckCost.ts` holds the read, and `DeckCost.tsx` and `DeckCostLine.tsx` beside it hold the words. It asks once per Deck and per change to its Deck List, the Collection or the counting setting, and gives up after about 3.5 s. Above an open Deck in the Collection it renders the cards in the Deck as `$1.61 · 5/6 cards priced · Incomplete subtotal: 1 card without a price`, `$0.00 · No cards`, `No prices yet` or `Price unavailable` (also for a client timeout or a 504), and states that the estimate excludes shipping and taxes. The Deck List cost and the cost to complete read `$1.61 deck (5/6 priced) · $0.43 to complete (1/2 priced)`, `Deck: no prices yet` or `Deck price unavailable`.

## Want List cost and Buy on TCGplayer (decklist import #210)

`GET /api/want-list/cost` (`app.games.pokemon.decks.want_list_cost`, over the game-free `app.core.decks.want_list_cost`, optional `deck=<id>`) prices what `GET /api/want-list` shows for the same scope. It is a separate request so the page draws before prices arrive, and it is budgeted like Deck cost (same gateway signing, same three seconds from receipt). The budget signs the path, not the query: `deck` is the caller's own scope, and a Deck that isn't one of theirs (or isn't a Deck) is 404 `DECK_NOT_FOUND` once the capture runs.

One access:

1. One Want List capture (`want_list_capture.capture_want_list`) under the budget's statement and lock timeouts, run under `quotes.capture_within`. It holds the owner row lock and commits before any store I/O.
2. One `private_edition_quotes` call over every distinct Edition the scope still needs (need > 0): one PostgreSQL read. Editions the Collection already covers are not read. Nothing to get means no price read.
3. Each figure is `app.core.prices.cost.summarize` over its own copies (`DeckCostFigures`, with the statuses, counts and labels of Deck cost): `total` (the combined total, or the scoped Deck's needs), each section's `cost`, each section line's `cost` with `price_each` (the per-copy display price of a priced Edition, else null), and each combined row's `cost`. An unpriced copy is never $0, and a failed row makes only the figures containing it `incomplete`.

The answer names `want_list_counting`, `settings_revision`, `owner_revision` and `deck_lists_digest`, exactly as `GET /api/want-list` does (each section also carries its `deck_list_revision`). `deck_lists_digest` covers every Deck's id and Deck List revision, whatever the scope, because a Deck List edit moves neither other revision and an older Deck's list changes a newer Deck's need under Every Deck built at once. The client shows a cost only for the Want List answer with the same scope and those four values; when nothing was captured (an exhausted budget or a failed capture), all four are null, `total` is `incomplete` with the reason, and `sections` and `combined` are empty.

`GET /api/want-list/exports/tcgplayer` (`app.games.pokemon.exports.want_list_mass_entry`, optional `deck=<id>`) is the TCGplayer Mass Entry export of the same copies: the combined total with no `deck`, that Deck's needs with one. It reuses the private Deck export's rows and formatter (`deck_mass_entry.input_rows`, `formatted`) and the game-free view and download (`app.core.decks.mass_entry_export`), so the link, text, coverage reason and less-specific rows are the Deck export's, and a scoped export equals that Deck's Buy missing. It names the same four values as the cost. `.../tcgplayer.txt` takes the required pins `owner_revision` (409 `INVENTORY_CHANGED`), `deck_lists` (the digest, 409 `DECK_LIST_CHANGED`) and `settings_revision` (409 `SETTINGS_CHANGED`), and answers 422 `NOTHING_NOT_OWNED` when nothing is needed. Neither export route reads a price or carries a budget, so a download is never cut at three seconds.

The Decks index reads no Want List: each Deck card shows its own cost read (`cost_to_complete`), and the Deck page's "Want List" button opens the Want List scoped to that Deck.

## Cheaper versions (#794)

A Card Edition's candidate versions are what the copy sheet's swap list offers (`reprints_of`): the active Editions of its Printing and of its effective Reprint Group, or of every Basic Energy of its type (`import_owned.groups`). A candidate is playable only when its stored Format Standing (`format_standing`) is no worse than the named Edition's in every Format, ranking legal above unknown above not legal. A Pokémon printing keeps its own standing whatever its Reprint Group (`pokemon_reprint_inheritance` is off in every rules file), so an older reprint can be out of Standard while the named one is in it; it is never offered. Copy limits count by Card Identity, so a switch never makes the Deck's format result or its copy-limit result worse. While any Format's stored standings are stale, only the Editions of the named Edition's own Printing are offered, since they share its standing.

Both routes answer cheaper versions only when asked, with `?cheaper=true`: the deck builder asks for Deck cost, and the Want List page asks for Want List cost. The Decks index, the Deck heading, the Collection Deck banner and the Deck page's Want List panel leave it off. Without it, `cheaper_versions` and `cheaper_total` are `null`, `cheapest_versions` is empty, and no catalog read is made.

When asked, the route makes one more read before its price read: `cheaper_versions.read_playable`, one REPEATABLE READ catalog transaction for every Deck List line (Deck cost) or every Edition still needed (Want List cost). It may spend at most a third of the wait budget left and connects with the price read's two-second `connect_timeout`, so the price read always keeps the larger part of the budget. A catalog read that fails or runs past its share makes only the cheaper-versions figures `incomplete`; the cost figures are unchanged. The one price read then covers the asked Editions and all their playable versions.

- The cheapest version of a line is `core.decks.printing.choose_edition` over the line's own Edition first, then its playable versions in catalog order: the cheapest stored quote, the earliest winning a tie, across every finish. An unpriced Edition is never chosen and never $0.
- A line switches only when its own Edition has a price and a version costs strictly less. Only its still-needed copies switch (the `cost_to_complete` copies, under the counting setting); owned copies stay on the named Edition, so a partly owned line splits into both.
- `CheaperVersions`: `status` (`priced` or `incomplete`), `reason`, `total_copies` and `priced_copies` (the still-needed copies and those whose own Edition is priced, as `cost_to_complete` counts them; fewer priced than total marks the saving partial), the exact `amount` and `display_amount` of the saving (`"0"` and `$0.00` when nothing is cheaper), and `lines`. Each line names the `named` and `cheaper` Editions (display data, `price_each`, and `listed`, the copies the Deck List names each for now), the `copies` that switch and their exact `saving`. The client writes a switch as Deck List totals: the named line less the copies, the cheaper line plus them.
- Deck cost carries `cheaper_versions` and `cheapest_versions`: the cheapest priced version (possibly its own) of every Deck List line, owned in full or not, which the copy sheet's swap list marks Cheapest. A line owned in full adds nothing to `cheaper_versions`. Want List cost carries `cheaper_versions` on each section and `cheaper_total` (`CheaperSaving`, no lines) for the combined total, whose rows' needs are the sum or the largest need as the counting setting says.
- The page marks a partial saving the way the costs beside it mark theirs: "(5/6 priced)" on the deck builder's cost line, "+ 1 unpriced" on the Want List.

## Trade value (trading #277)

`POST /api/trades/value` (`app.games.pokemon.trading.trade_value`) estimates each side of a Trade Proposal while it is built in the proposal builder, and of a received proposal still waiting for an answer. The body is `{lines: [{side: 'you_give'|'you_get', edition_id, quantity}]}`, read as a declared request model with extra fields refused (so cash can never be sent to it). It is budgeted like Deck cost (same gateway signing, same three seconds from receipt), and the caller check and `trusted_budget` answer 401 before the body is validated or any price is read. The gateway's 16 KiB budgeted-body limit bounds the size.

Refusals, in order: 422 `INVALID_QUANTITY`, 422 `DUPLICATE_EDITION` for a repeat on one side, 422 `TOO_MANY_LINES` for more than 100 lines in all. One Edition on both sides is allowed and read once: a single `private_edition_quotes` call covers every distinct Edition, and each side is folded with `app.core.prices.cost.summarize`.

Each side answers only `status` (`priced`, `empty`, `no_quotes`, `incomplete`), `display_total` (for `priced` and `empty`), `priced_copies` (null only for `incomplete`) and `total_copies`. A partial estimate is `priced` with `priced_copies` below `total_copies`; `incomplete` means the read failed. No provider, check time, refresh state, reason or exact amount is returned, and nothing compares or subtracts the two sides.

## Sorting standing (scan sorting #804)

`POST /api/sorting/standing` (`app.games.pokemon.sorting.standing`) answers, a page of up to 100 Card Editions at a time, what Sort Unsorted needs to route the copies one of the collector's Storage Leaves holds: `owned_outside`, `deck_need` (`app.core.decks.deck_need`, spec [Deck need](planning/scan-sorting/spec.md#deck-need)) and `price_cents`. The body is `{location_id, cursor}`. It is budgeted like Want List cost: one inventory read under the owner lock, bounded by the budget and committed first, then one `private_edition_quotes` call for the page. `price_cents` is the market price in US cents, rounded half-up, or `null` for a quote that is unpriced or not read in time; the answer never says why. An inventory read that runs out of time is 503 `INVENTORY_TEMPORARILY_UNAVAILABLE`. A missing or foreign Location is 404 `LOCATION_NOT_FOUND` and a Deck or an Organizational Location 409 `NOT_STORAGE_LEAF`. Each page names `owner_revision`; a cursor stays valid when it moves, and the web app reads every page again when the pages' revisions differ.

The scanner's `POST /api/scanner/printings` (`app.games.pokemon.scanner.scanner`) is budgeted too. With `with_standing: true` it answers the same `{edition_id, owned_outside, deck_need, price_cents}` for every active Card Edition of the Printings it resolves, with the Scan Tray as the scope (`deck_need.TRAY`), so Sort while scanning can pick a Pile when a card locks. The inventory read and the price read run as they do for Sort Unsorted, through the same `bounded_read` and `priced`. Without it the answer carries no standing and reads no price.

## Published Deck cost (ticket 12)

`GET /api/public/decks/{token}/versions/{version}/cost` (`app.games.pokemon.publications.published_cost`) answers Estimated Deck Cost and Pricing Coverage for the active frozen snapshot of one Published Deck. It is budgeted (same gateway signing and three seconds from receipt) and anonymous: the gateway classifies every `/api/public/` path as anonymous, never looks up a session for it and signs the budget with `anon:<keyed digest>`. The API refuses any other caller (a `user:` caller or a malformed `anon:` caller is 401).

The only inputs are the token and the version in the path. The version sits in the path because the budget signature binds the path and not the query. Any query string, any non-zero `content-length` and any `transfer-encoding` header is 422 `INVALID_REQUEST`; the token must match the publication token syntax and the version `[1-9][0-9]{0,17}`, otherwise 404. Rows, references and quantities are derived server-side from the snapshot (`app.games.pokemon.publications.public_deck`); the request cannot name an Edition or a quantity.

| status | code                            | when                                                                                                                 |
| ------ | ------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| 404    | `PUBLISHED_DECK_NOT_FOUND`      | bad syntax, token not active at entry, or token no longer active at the final check (a revoke during the wait)       |
| 409    | `PUBLISHED_DECK_CHANGED`        | the active version is not the requested one at entry or at the final check, or the frozen content changed in between |
| 503    | `PUBLIC_PROJECTION_UNAVAILABLE` | the manifest is unreadable or invalid at entry (including a malformed frozen quantity)                               |
| 422    | `INVALID_REQUEST`               | a query string or a body                                                                                             |
| 401    |                                 | missing or forged budget, `user:` caller, malformed `anon:` caller                                                   |

Every error body is `{"detail": {"code": ...}}` with `cache-control: no-store` and `x-robots-tag: noindex, nofollow`. POST is 405.

Answer (`PublishedDeckCost`): `version, digest, status, reason, total_copies, priced_copies, amount, display_amount, currency, editions`. `status`, `reason`, `total_copies`, `priced_copies`, `amount`, `display_amount` and the labels are those of the private Deck cost, but the public route leaves out its two price-age counts (`stale_copies`, `unknown_age_copies`) and its count of copies shown from the labelled cache (`fallback_copies`): no price age is sent. `app.core.prices.cost.summarize` is the one fold behind both routes (an empty snapshot is `$0.00` with every count `"0"`; `no_quotes` is `0/N`; `incomplete` carries a reason and no coverage).

`editions` (app redesign #183) lists each frozen Edition's own price for the Published Deck page: one `{edition_ref, amount}` per distinct public Edition reference, in snapshot order, where `amount` is the exact per-copy amount of a priced row (`status: quote`, stale quotes included) and null otherwise. It comes from the same views as the totals, so it adds no store read, and it carries no price age. Legacy rows have no reference and no entry. A withheld or `incomplete` answer has `editions: []`.

The pipeline for one access:

1. Read the snapshot (`public_deck.read_active`): the manifest only, bounded by the request's own clock (the projection adapter's five-second timeout never applies). Compute the digest.
2. `public_catalog.marketplace_states` over the distinct Edition references that can be proven: the `catalog:edition`, `quarantine:edition` and `price:` records, read together at one generation inside the final reserve. There is no admission and no wait; a row without a valid `price:` record is `no_price`.
3. Revalidate the snapshot (token, version, digest). Only then is the answer built.

Withheld answers. If the entry deadline, the final-check deadline or the final manifest read fails, the answer is `incomplete` with `reason` (`deadline`, or `validation_unavailable`) and `digest`, `total_copies` and every count null: nothing unvalidated is returned. A store read failure with the snapshot revalidated is `incomplete` with the frozen `total_copies` and the digest, as for the private route.

The digest is `sha256(json.dumps(record['snapshot'], sort_keys=True, separators=(',', ':'), ensure_ascii=False).encode('utf-8'))` over the stored snapshot. It is computed per request, never stored (no migration), never a request input, and checked server-side only: the server refuses a digest change within one request (409). The client guards by version: it discards an answer for another version, and a 409 or 404 makes the page read its snapshot again and price the new version.

Reference proof. A row is price-eligible only if its `edition_ref` and `printing_ref` are both present, the store's `catalog:edition:<edition_ref>` record names the same `printing_ref`, and the Edition has a verified product and a `price:` record matching its product and mapping revision, and passes the public catalog checks. Otherwise it is unpriced and still counts in `total_copies`. Legacy rows (no `edition_ref`) are unproven: readable, unpriced and counted in the total; no lookup by set, number or name is attempted, and a republish is the only way to capture references. A row whose reference resolves to another Printing, or is unknown to the public catalog, is treated the same way. Rows repeating one reference have their quantities summed; if they disagree on `printing_ref`, the Edition is unproven. A malformed frozen quantity makes the whole snapshot invalid (503 at entry, `validation_unavailable` at the final check); a row is never dropped silently.

Eligibility comes from the store's `catalog:edition` and `quarantine:edition` records, never from PostgreSQL. A quarantine committed in PostgreSQL hides private prices at once but reaches Published Deck pages only after outbox delivery (`catalog_outbox_pending` shows the lag).

Isolation. The route never touches a session, the gateway's auth database, the API's PostgreSQL or private inventory, and it writes no record: a per-Deck quote or total is never stored, and the record-store generation is unchanged by a cost access. The tests prove it: `api/tests/test_published_cost.py` patches `psycopg.connect` to raise and sets an unreachable `DATABASE_URL` for every public call, and `auth/tests/published-cost.test.ts` runs an isolated gateway and API whose database URLs are counting listeners (absent, forged and valid cookies cause zero connections to either, with controls showing the counters are live).

## Stored reads on write paths (Deck Lists 06)

`prices.stored_edition_quotes` reads what PostgreSQL holds now, for a write that chooses by price but displays none: adding a card to a Deck List by its Card Printing (`POST /api/decks/{deck_id}/deck-list/printings`, `app.games.pokemon.decks.printing`). It labels rows exactly as the Edition route does and writes nothing. The route carries no gateway budget. The read bounds its own PostgreSQL work to `STORED_READ_SECONDS` (1 s) and runs before the command takes the owner lock, so no inventory lock is held while it reads. It returns `None` when PostgreSQL could not answer; the command then answers 503 `PRICES_UNAVAILABLE` and writes nothing.

Every `status: quote` row is a price, whatever its provider or check age; everything else is unpriced. The command chooses the lowest amount (exact decimal comparison; ties go to catalog order, `descriptor_key, id`), or the first Edition in catalog order when none is priced, and says which in `chosen_by` (`cheapest_price` or `catalog_order`). The line stores only the Edition.

## Client

`web/src/prices/EditionPrice.tsx` holds the price slot that both games' screens show: its words, its queue and its time limit. Each game makes a store from its own API client in `web/src/games/<game>/EditionPrice.tsx`, so neither game's cache or requests reach the other's. What a page shows of a Deck's cost is shared the same way: each game passes its own read ([Deck cost](#deck-cost-ticket-09)). The rest of this section is true of both.

`EditionPrice` is mounted for rendered rows only: card detail Editions and catalog result rows, leaf and Deck Holdings rows (including pages added by "More cards"), and Collection rows. A slot asks for its price once, when it first comes within two viewport heights of the visible area (one shared `IntersectionObserver` with `rootMargin: 200% 0px`; where there is none, at mount). Slots that come near together are batched into requests of at most 64 ids, at most two in flight. It shows "Checking prices…" only in the price slot, and gives up after about 3.5 s with a labelled fallback. It renders `display_amount` as given and never shows an amount for a non-quote status.

## Riftbound

Riftbound's prices are TCGplayer market prices from TCGCSV too, stored in Riftbound's own database
([ADR 0030](adr/0030-riftbound-prices-by-product-and-finish.md)). The spec is
[planning/riftbound-prices/spec.md](planning/riftbound-prices/spec.md).

The price shows under each card in the Catalog and the deck builder's Library, beside each Edition in the card popup, and in
Collection's card details. Collection's **Prices** choice, off by default and kept on the account, also shows it under each
tile. [Client](#client) says how a page asks. What a Deck costs, and what it costs to complete, shows in the deck builder, in
the Decks list and above an open Deck in the Collection. The Want List and Buy the
Rest show what the cards still needed would cost.

### Loading

`scripts/riftbound_catalog_job.py` loads the cards, then `app.games.riftbound.catalog.prices` stores the prices from the same
download in a transaction of its own. `riftbound_price` has one row for each TCGplayer product and finish. There is no
mapping or binding: `catalog_printing.source_id` is the product id. A load updates rows and never deletes one.

- An amount that isn't a price keeps the stored one: a value that isn't a number, a negative one, one of 10^12 or more, one
  with more than six decimals, or a row without `marketPrice`. Null and zero are stored as null, "no market price".
- Different prices for one product and finish keep the stored one.
- A group keeps all its stored prices when more than half of them, of at least four, would become null at once. The owner can
  accept that with `--accept-missing-prices GROUP_ID`.
- A group keeps all its stored prices when its answer has no amount that could be stored: it is empty, or its rows for
  cards with a stored price are unreadable or contradict each other, and no other group prices those cards.
- A card that no group lists any more keeps its price, even when a row for it says that it has none.
- A download with no such amount in any group stores nothing.

These whole-group and whole-download cases, and any error while prices are stored, end the job with exit code 5: the
cards loaded, and the prices it names did not. `riftbound_price_state.source_updated_at` then stays, so every run tries
again. `scripts/riftbound_prices.py` turns the prices off and on and prints what is stored. The steps are in [Turn
Riftbound on for dev](operations/riftbound-dev-enablement.md#prices).

### Reading

`POST /api/riftbound/prices/editions` (`app.games.riftbound.prices`) takes the same request and gives the same answer as
[Pokémon's route](#http). One query reads the Editions, their stored prices and the off switch:

- A Normal or Foil Edition shows its product's row of that finish. Neither ever shows the other's price.
- A Metal Edition shows its product's price whichever finish the source names. Only the rows with the product's newest
  publish time count, and those without an amount are left out. If two amounts are left, there is no price.
- The finish is the one in `descriptor`. `descriptor_key` keeps the old finish of a corrected Edition.
- A card that left the Catalog, or that the source no longer lists, keeps its price.

The reasons are `not_found`, `unspecified_variant`, `no_price`, `deadline` and `validation_unavailable`. Nothing maps an
Edition to a product, so there is no `unverified` or `quarantined`.

**Time limit.** This route and the Deck and Want List costs below each set their own three seconds when their handler
starts. The gateway's [budget](#budget) is signed with Pokémon's key, which Riftbound's API never holds, so the time a request
spends in the gateway isn't counted. The gateway doesn't cut these routes off after three seconds either, so there is no 504
`PRICE_DEADLINE`, and a page needs its own limit. Reads run in a lane of 16 of their own.

**The switch.** After `scripts/riftbound_prices.py off`, every row answers `no_price` from the next read, with no restart. A
missing `riftbound_price_state` row means off too. `PRICE_READS` is Pokémon's alone.

### Deck cost

`GET /api/riftbound/decks/{deck_id}/cost` (`app.games.riftbound.decks.cost`) answers as [Pokémon's route](#deck-cost-ticket-09)
does: the cost of the cards in the Deck, `deck_list_cost` and `cost_to_complete`, with the same statuses, counts and
revisions. It takes no options, and there are no cheaper versions, so the answer has no `cheaper_versions` or
`cheapest_versions`.

- The capture commits before the price read, so changing the Collection or the Deck List never waits for prices.
- One query prices every Edition the Deck holds or lists, however many there are. An empty Deck reads no price.
- Legends, Battlefields, Runes and sideboard cards count like any other card.
- `cost_to_complete` covers the copies that [Buy Missing](#buy-on-tcgplayer) sends, across its two lists.
- A missing Deck, another collector's Deck and a Location that isn't a Deck all answer 404 `DECK_NOT_FOUND`.
- When the time runs out, the answer is `incomplete` with status 200, as for Pokémon.

### Published Deck cost

`GET /api/riftbound/public/decks/{token}/versions/{version}/cost` (`app.games.riftbound.publications.public_deck`, #1086)
needs no session. It prices the published Deck List from the public card file, whose amounts are the ones above, and never opens
the database. It has the same statuses and totals, and for each `edition_ref` a `status`, an `amount` and a `display_amount`.
It says no price time. A Deck that can't be read within the route's three seconds is `incomplete` with the reason `deadline`,
no digest and no figures. When the card file itself can't be read in that time, the answer is 503. [public-projections.md](public-projections.md#public-reads-1086) has the other statuses.

### Want List cost

`GET /api/riftbound/want-list/cost` (`app.games.riftbound.decks.want_list_cost`, optional `deck=<id>`) gives the answer of
[Pokémon's route](#want-list-cost-and-buy-on-tcgplayer-decklist-import-210) from the same shared code, without cheaper
versions. It reads the Want List once, then the prices of the cards still needed in one query, or none when nothing is. Both
reads share the lane and the three seconds above. A Want List that couldn't be read in time answers 200 with an `incomplete`
total and no revisions.

### Buy on TCGplayer

`GET /api/riftbound/decks/{deck_id}/exports/tcgplayer` and `GET /api/riftbound/want-list/exports/tcgplayer`, each with a
pinned `.txt` download, are Pokémon's Mass Entry exports ([Private Deck exports](#private-deck-exports-read-the-deck-list-deck-lists-08)) with
Riftbound's product line, `Riftbound League of Legends Trading Card Game`. They read no prices.

A Riftbound card is one TCGplayer product in every finish, and TCGplayer picks one finish for a whole list. So the Foils of
cards that also come in Normal are a second list, `foil`, null when there are none; every other copy is in the main list.
The download takes `list=main` (the default) or `list=foil`. The finish is the one in `descriptor`, never in
`descriptor_key`, which keeps the finish an owner's correction replaced.

One card with no product id turns its own list from a link into text. In that text a card goes by its name alone when it has
no product id, or its set has no code.

## Known limits

- API thread-pool queueing before the handler is not counted; the gateway abort is the hard gate.
- Clock skew between hosts is assumed negligible; headers carry remaining milliseconds.
- On the public routes, a malformed `price:` record leaves only its own row unpriced; a store outage fails the read (`store_unavailable`).
- Prices are read when a slot first comes near the viewport. An open page does not poll, and a slot that never comes near is never asked for.
