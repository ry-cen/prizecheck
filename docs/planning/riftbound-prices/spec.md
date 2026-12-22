# Riftbound prices, Estimated Deck Cost and Buy

**Status:** draft for the owner. Nothing here is built. [#958](https://github.com/ry-cen/prizecheck/issues/958) asks for this spec before the work is split into tickets.

**Tracking:** [#958](https://github.com/ry-cen/prizecheck/issues/958), part of [#683](https://github.com/ry-cen/prizecheck/issues/683). [#946](https://github.com/ry-cen/prizecheck/issues/946) (daily Catalog refresh) keeps the prices current.

**Read against:** `dev` at `352201c3`. Source data published 2026-12-21, read 2026-12-22.

## What we are building

- Riftbound cards, Decks and the Want List show USD estimates. Each price belongs to one exact Card Edition, finish included.
- Decks show the Deck List's cost and the cost to complete it, each with Pricing Coverage.
- **Buy on TCGplayer** opens a TCGplayer Mass Entry list of the missing copies.
- A card with no price says so. It never shows as $0 and never counts as $0 in a total.

Decided already by the owner: prices come from TCGCSV, the Catalog refreshes daily, and Riftbound matches Pokémon as closely as possible. This spec therefore also takes over these Pokémon decisions from [ADR 0019](../../adr/0019-tcgcsv-daily-prices.md):

- The price shown is the market price. Low and mid never stand in for it.
- A card the source stops listing keeps its last price.
- No collector can refresh a price.

Out of scope: published prices ([#960](https://github.com/ry-cen/prizecheck/issues/960)), Trade values ([#964](https://github.com/ry-cen/prizecheck/issues/964)), price conditions in sorting, and price history.

## How Pokémon does it

| Part | How it works | Riftbound |
| --- | --- | --- |
| Quote | `POST /api/prices/editions` takes 1 to 64 Edition ids. Each row is a `quote`, `unavailable` with a reason, or `failed` | Same request and answer |
| Which price an Edition gets | A reviewed Marketplace Mapping names the TCGplayer product ([ADR 0007](../../adr/0007-edition-marketplace-metadata-boundary.md)). `price_binding.py` then derives the finish and stores it | Neither is needed. See [One Edition, one price](#one-edition-one-price) |
| Import | `price_import.py` upserts per group and never deletes. A bad group keeps its old rows | Same rules, inside Riftbound's own Catalog job |
| Freshness | A quote is `stale` when the source's own time is over 48 hours old. The API returns this. Collector screens don't show it | Same |
| Estimated Deck Cost, Pricing Coverage | `core/prices/cost.py` `summarize` adds exact micro-dollars and counts priced copies | Shared as it is |
| Deck figures | `GET /api/decks/{id}/cost` answers the cost of the Deck's Holdings, of the Deck List, and to complete it | Same answer |
| Want List totals | `GET /api/want-list/cost` answers the combined total, each Deck, each line and each combined row | Same answer |
| Buy | `core/decks/mass_entry.py` makes a link, or text when a link can't carry the list. The two Buy exports are per Deck and for the Want List | Shared formatter, with Riftbound's product line and set codes |
| Time limit | The gateway signs a three-second budget for each price route | Riftbound sets its own limit. See [Reading prices](#reading-prices) |
| Published prices | `price:` records in a public store | Not built until #960 |
| Cheaper versions ([#794](https://github.com/ry-cen/prizecheck/issues/794)) | Uses Reprint Groups and Format Standing | Later. See [Q1](#questions-for-the-owner) |

### What has to move to core

`summarize`, `DeckCost`, the Mass Entry formatter and the Want List capture are in `api/app/core` already. These parts are game-free in substance but still sit in, or are tied to, Pokémon:

- `QuoteView`, `format_usd` and the bounded read in `games/pokemon/prices/prices.py`;
- the steps that turn a capture and its quotes into a cost, in `games/pokemon/decks/cost.py` and `want_list_cost.py`;
- the export views and text download in `games/pokemon/exports/deck_mass_entry.py` and `want_list_mass_entry.py`;
- `core/decks/deck_list_capture.py`, which opens `app.db`, Pokémon's database. It must take `connect` and `root_unsorted` as arguments, as `core/decks/want_list.py` does.

Move them as [ADR 0023](../../adr/0023-split-core-and-games-by-composition.md) says: code that exists and holds no game value goes to core, and each game passes its own values in. Riftbound's routes live in `api/app/games/riftbound/` and import nothing from `games/pokemon`. Pokémon's API snapshots stay byte-identical.

## The source

TCGCSV republishes TCGplayer's product and price data. Riftbound is category 89.

**Updates.** Its [docs](https://tcgcsv.com/docs) say it updates "exactly once per day". `last-updated.txt` read `2026-12-21T20:06:23+0000` on 2026-12-22.

**Terms.** It publishes usage guidelines and no formal licence.

- The [FAQ](https://tcgcsv.com/faq) says "Permission is implicit" and that there are no attribution rules. A thank-you link is "always appreciated".
- The docs ask for one sync a day, a check of `last-updated.txt` first, a named User-Agent and 100 ms between requests. They also ask that no user-facing page requests the data. The Riftbound job does all of this already.
- Neither page speaks for TCGplayer's or Riot's own rights in the data. The owner chose the source knowing this. The production launch ([#967](https://github.com/ry-cen/prizecheck/issues/967)) is the place to look at it again.

**What a price row holds.** One row per product and finish, in USD:

```json
{"productId": 652772, "lowPrice": 0.01, "midPrice": 0.2, "highPrice": 15.0, "marketPrice": 0.07, "directLowPrice": null, "subTypeName": "Normal"}
{"productId": 652772, "lowPrice": 0.04, "midPrice": 0.25, "highPrice": 3.0, "marketPrice": 0.14, "directLowPrice": null, "subTypeName": "Foil"}
```

`subTypeName` is only ever `Normal` or `Foil` in today's data. A row names no condition or language.

I ran the repository's own `assess_pull` and `plan_run` over the full download, from an empty Catalog:

| Measure | Count |
| --- | --- |
| Groups, all accepted | 13 (The Reckoning is empty until its release) |
| Price rows | 2,463: 1,643 Foil and 820 Normal |
| Cards accepted, as in #945 | 1,245 |
| Their Editions | 1,840 |
| Editions with a market price | 1,834 |
| Editions with a row but no market price | 6, all Foil Runes |
| Cards with both finishes | 595. In 6 of them only Normal has a market price |
| Cards that come only in Foil | 611 |
| Unspecified Variant Editions | 0 |

So Pricing Coverage starts near complete. Foil costs at least twice as much as Normal on 545 of the 589 cards that have both prices, so a price from the wrong finish would mislead.

### What the card loader keeps today

`riftbound_catalog_job.py` downloads `/products` and `/prices` for each group. It uses the price rows only to learn which finishes exist.

- **No table holds a price.** `plan.py` strips prices from each group snapshot before it is stored.
- **A raw copy survives, but don't use it.** `catalog_generation.raw_gzip` holds the full answers, but only for the last two Catalog versions that changed. A day on which only prices change stores nothing.
- **The parsed prices are always empty.** `price_observation` in `normalize.py` reads `low`, `mid`, `high`, `market` and `directLow`. The source writes `lowPrice`, `midPrice`, `highPrice`, `marketPrice` and `directLowPrice`. No test caught this, because the fixtures use the same wrong names. It does no harm today, because nothing reads the values. Slice 1 must fix the names and the fixtures.

## The design

### One Edition, one price

A Riftbound Card Printing is one TCGplayer product. `catalog_printing.source_id` is the product id, it is unique, and it never changes. An Edition of it is `{"finish": "normal"}`, `{"finish": "foil"}` or an Unspecified Variant. The product id and the finish therefore name exactly one price row.

- `Normal` prices the normal Edition and `Foil` prices the foil Edition. Neither ever prices the other.
- An Unspecified Variant has no price, even when its product has price rows.
- Any other descriptor has no price until a rule is written for it.
- A manual Printing has no product id, so it has no price.

No mapping, binding table or review step is needed. A Marketplace Mapping exists in Pokémon because its card identity comes from another source.

### Storage

A Riftbound migration, at the next free number when it is built, adds two tables. #883 takes `007`, and #945 and #959 may take later ones.

```sql
CREATE TABLE riftbound_price (
  source_id text NOT NULL CHECK (source_id ~ '^[1-9][0-9]{0,18}$'),  -- catalog_printing.source_id
  finish text NOT NULL CHECK (finish IN ('normal', 'foil')),
  market_price numeric(18,6) CHECK (market_price > 0),               -- null: listed, with no market price
  seen_at timestamptz NOT NULL,
  source_updated_at timestamptz NOT NULL,
  PRIMARY KEY (source_id, finish)
);
CREATE TABLE riftbound_price_state (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  source_updated_at timestamptz,             -- the last publish whose price step committed. Null before the first
  enabled boolean NOT NULL DEFAULT true      -- the off switch
);
INSERT INTO riftbound_price_state DEFAULT VALUES;
```

- **Keyed by product, not by Edition.** Cards held for review have prices too. Storing them means that a card accepted under #945 has its price at once.
- **Market price only.** Pokémon stores low, mid, high and direct low and shows none of them. A later column would fill on the next day's load.
- **Own tables in Riftbound's own database.** Its API has no connection to Pokémon's database, so the two games' prices can't mix. Don't reuse the `tcgplayer_price` name: a reader may otherwise expect Pokémon's columns.

### Loading prices in the daily job

Prices load in the existing job. A second job would download the same files again, which the source asks us not to do. A full run makes about 30 requests.

1. **Decide whether to run.** Today the job stops when the source has published nothing since the last Catalog load. It must also run when the publish time is newer than `riftbound_price_state.source_updated_at`, or when that is null.
2. **Download everything, then load the Catalog**, as today.
3. **Store prices in a second transaction**, after the Catalog has committed. Use the groups that `assess_pull` called acceptable.
4. **Advance `source_updated_at`** in the same transaction. Only a failed transaction stops the advance, because reading the same publish again can't fix bad data.

Rules for step 3:

- Upsert, never delete. A row or a whole group that disappears keeps its last price.
- Read each amount exactly: `Decimal(str(value))` from the parsed JSON. Refuse what Pokémon's `clean_amount` refuses: anything that isn't a JSON number (`true` included), and any amount that is negative, non-finite, 10^12 or more, or longer than six decimals. Keep the stored amount. Store zero as null. `assess_pull` doesn't check amounts, and a bad one that reached PostgreSQL would undo every group's prices.
- Skip a finish other than Normal and Foil. The Catalog load already sends it to review.
- If one product and finish appears twice with different prices, in one group or two, keep the stored price. Two equal rows count as one.
- Keep a group's stored prices when its answer has no price rows but prices are stored for its products.
- Keep them too when a group loses most of its prices at once. As in Pokémon, take the rows received that already have a stored market price. If there are at least four, and more than half now arrive as null, keep the whole group. A zero counts as null here, because it is stored as null.
- Prices don't enter `content_digest`, so a day of price changes doesn't create a new Catalog version or invalidate an open page's cursor.

**Exit codes.** The job uses 0 to 4 today. Add 5: the Catalog loaded, but the prices of a whole group or of the whole run were not stored. #946's timer must report 5 to the owner like any other failure.

| What happens | Catalog | Prices | `source_updated_at` | Exit |
| --- | --- | --- | --- | --- |
| The download fails | Unchanged | Unchanged | Stays | 1, as today |
| The Catalog write fails, or no group is acceptable | Unchanged | Unchanged | Stays | As today |
| The price transaction fails | New version stays | All unchanged | Stays, so the next run downloads again | 5 |
| A guard keeps a group's prices | New version stays | That group unchanged, the rest new | Advances | 5 |
| `assess_pull` holds a group | As today | That group unchanged, the rest new | Advances | 0, as today. The Catalog report already names the group |
| An amount is refused, rows conflict, or a finish is unknown | New version stays | That row unchanged, the rest new | Advances | 0. The job logs the count and the product ids |

**Fit with #946.** #946 adds the timer, the alert and the runbook around the same script. It needs no price step of its own. Prices can be built first and loaded by hand, but should not reach collectors until #946 runs daily.

**Cards already loaded.** They need no reload and no `--force`. The state row starts null, so the first run after the deploy downloads and stores every price. Until then every card says it has no price. Run the job once by hand after the deploy.

### Reading prices

`POST /api/riftbound/prices/editions` reads PostgreSQL only. One query joins the Edition, its Printing and `riftbound_price`:

```sql
LEFT JOIN riftbound_price r ON p.source = 'tcgcsv' AND r.source_id = p.source_id
  AND e.descriptor = jsonb_build_object('finish', r.finish)
```

It answers Pokémon's shape. The reasons Riftbound uses are `not_found`, `unspecified_variant`, `no_price`, `deadline` and `validation_unavailable`. It has no `unverified` or `quarantined`, because nothing maps an Edition to a product.

**Time limit.** Don't extend the gateway's signed budget to Riftbound. That budget is signed and checked with `INTERNAL_AUTH_SECRET`, which Riftbound must never hold. Riftbound's routes create the same core `Budget` themselves, three seconds from the start of the handler, and pass its timeouts to PostgreSQL. The web page gives up after 3.5 seconds, as in Pokémon. The loss is small: time spent in the gateway is not counted.

**The off switch.** `scripts/riftbound_prices.py off` clears `enabled`. Every row then answers `no_price` from the next read, with no restart. A missing state row also means off. A database row follows the picture switch, where [ADR 0020](../../adr/0020-card-art-store.md) rejected an environment variable because it needs new host files.

### Rollback

- **The application.** The previous release ignores both tables, and its job still loads the Catalog. No database step is needed.
- **Wrong prices.** Turn the switch off, fix the cause, run the job with `--force`, and turn it on.
- **The tables.** Remove them only with a later migration. They hold nothing a collector entered, and a load refills them. The nightly Riftbound backup already covers them.

## Edge cases

| Case | What happens |
| --- | --- |
| No price at all | The card says **Price unavailable**, and a line in a list says **No price**. A total leaves the copy out and says how many copies are priced |
| Only one finish priced | That Edition shows its price. The other says **Price unavailable**. No finish borrows a price |
| No copy in a Deck is priced | "Deck: no prices yet", with no amount |
| Nothing left to buy | $0.00 to complete. This is a true zero |
| Stale prices | The last price stays on screen, with no age shown, as in Pokémon. The owner hears of it from the job's alert |
| A card held for review and never accepted | It isn't in the Catalog, so there is nothing to price. Its price is stored for when #945 accepts it |
| An accepted card that a later load holds | It keeps its price. A review questions the card's text, label or number, never which product it is |
| A retired card or a delisted product | Existing copies keep the last price |
| Counts above 2^53 | The API multiplies whole micro-dollars by whole numbers and sends every count as text. The page never turns a count into a JavaScript number. #957 fixes the Deck screens that still do |
| More than 999 copies of one card in Buy | Text instead of a link, with the exact count. This is Pokémon's limit |
| The price read fails or runs out of time | Pokémon's failure wording for that screen, with no partial total. The rest of the page works |

## Buy on TCGplayer

**Mass Entry supports Riftbound.** The evidence is TCGplayer's own site on 2026-12-22:

| Fact | Evidence |
| --- | --- |
| Riftbound is a Mass Entry product line, id 89, named `Riftbound League of Legends Trading Card Game` | `https://mpapi.tcgplayer.com/v2/massentry/productlines`, the list the [Mass Entry page](https://www.tcgplayer.com/massentry) loads |
| The `productline` in a link must equal that full name, ignoring case. `Riftbound` alone selects nothing | The page's own script, `MassEntry-CHSb0AFJ.js` |
| A link carries `quantity-productId` entries joined by two vertical bars | The same script builds and reads this form |
| A text line is `quantity name [set code] number` | The script's patterns and its shareable-link builder |
| The set codes are `OGN`, `SFD`, `RAD` and so on | `https://mpapi.tcgplayer.com/v2/massentry/sets/89`. They match `catalog_set_code`, which lacks only `REC` and `RFTB` |
| Normal and Foil are both selected when the page opens, and neither the link nor a line can choose one | `https://mpapi.tcgplayer.com/v2/massentry/printings/89` and the page's script |

These addresses are not a documented API. The app must not call them.

**The link** for 3 Brazen Buccaneer and 2 Cleave:

```text
https://www.tcgplayer.com/massentry?productline=Riftbound%20League%20of%20Legends%20Trading%20Card%20Game&c=3-652772%7C%7C2-652774
```

About 135 different cards fit in the formatter's 2,000-byte limit, far more than a Riftbound Deck has. A long Want List falls back to text.

**The text** for the same cards:

```text
3 Brazen Buccaneer [OGN] 002/298
2 Cleave [OGN] 004/298
```

Pokémon sends names only, because it has no verified set codes. Riftbound's name, number and set code all come from TCGplayer's data, so pass them as the formatter's `specificity`. A set with no code falls back to the name.

**Foil copies need their own list.** A product id covers both finishes, so TCGplayer may put the cheaper Normal copy in the cart for a missing Foil. The page's Printing choice applies to the whole list: its script sends one `selectedPrintings` for every card. Turning Normal off for two Foil cards would turn it off for the rest of the Deck too.

So split the export when it holds Foil copies of cards that also come in Normal:

- **The Foil list** has only those copies. The dialog says "Turn off Normal on TCGplayer for this list, so you get Foil copies."
- **The main list** has everything else, including cards that come only in Foil.

The answer keeps Pokémon's fields for the main list and adds `foil`, which holds the same link, text and count fields for the Foil list, or null when there is none. The download takes `list=main` (the default) or `list=foil`. When every copy belongs in the Foil list, the main list's status is `empty` and the dialog shows only the Foil list. A card "also comes in Normal" when its Printing has a normal Edition in the Catalog.

Pokémon's general warning about finish and condition stays, since a Normal copy could still be filled by a Foil. The split goes beyond Pokémon, so [Q3](#questions-for-the-owner) asks the owner to confirm it.

**Which copies.** A Deck's Buy covers the copies it still needs under the collector's Want List counting setting, or the whole Deck List if they choose it. The Want List's Buy covers exactly what that page shows. The routes, revision checks and `.txt` downloads match Pokémon's. The gateway passes a Riftbound download through only from listed paths (`downloads` in `auth/src/server.ts`), so add both.

## What the collector sees

Prices appear wherever Riftbound has the screen that Pokémon prices, with the same words. The shared components named below hold the exact text, including the text for a price that is loading, missing, failed or timed out: `EditionPrice.tsx`, `DeckCostLine.tsx`, `DeckListViews.tsx` and `WantListCost.tsx`.

| Screen | Shows |
| --- | --- |
| Catalog and deck builder Library | The price under each card. The popup shows the price of the Edition it is open on. When [#947](https://github.com/ry-cen/prizecheck/issues/947) lists the card's other Editions there, each shows its own price |
| Collection | A **Prices** choice in the display controls, as in Pokémon, and the price in the card details |
| Deck builder | Each line's total in Rows, and "$123.45 deck (52/58 priced) · $40.10 to complete (12/14 priced)" in the header |
| Decks list | The cost to complete each Deck |
| Want List | Each line, each Deck and the combined total, such as "$0.75 + 1 unpriced" |
| Deck and Want List | **Buy Missing** on a Deck, and **Buy on TCGplayer** on the Want List |

- While a price loads, its place says "Checking prices…". A price is asked for only when it is near the screen, up to 64 at a time.
- The Want List's Buy dialog says that costs are market prices in USD and exclude shipping and taxes.
- No screen names TCGCSV, shows a time, or gives a reason such as `no_price`. "TCGplayer" appears only as the place Buy opens. [Q2](#questions-for-the-owner) asks about the one credit line.
- `EditionPrice.tsx` and the cost components become shared code that takes the game's client. Each game keeps its own price cache. `check_bundle_boundary.py` must still find no Riftbound module in Pokémon's bundles.

## Build slices

Each slice is one pull request to `dev` with an independent review. Slices 1 and 2 need nothing unbuilt and can be built side by side. #958 is ordered after groups A to C, so the owner chooses when they start.

### 1. Load and store prices

The migration, the job's price step, the exit code and the `on`/`off` script.

- [ ] `price_observation` reads the source's real field names, and the fixtures use rows copied from the source.
- [ ] A load stores 0.07 for Brazen Buccaneer in Normal and 0.14 in Foil, exactly.
- [ ] Tests cover a null, zero, negative and oversized market price, a non-number, more than six decimals, an unknown finish, duplicate rows, a vanished row, an empty group and the null guard. One bad row never stops the others.
- [ ] A load that changes only prices leaves the Catalog revision alone.
- [ ] A Catalog loaded before the migration gets its prices from one ordinary run.
- [ ] A failed price write keeps the new Catalog and every old price, exits 5, and is tried again on the next run. Each other row of the exit-code table has a test.
- [ ] The previous release's job and API run on the new schema.
- [ ] The dev runbook says how to load, check and turn off prices.

**Tests:** `test_riftbound_catalog_job.py`, `test_riftbound_normalise.py`, `test_riftbound_catalog_track.py`, `test_riftbound_migrate.py`, and the tooling tests that pin the migration list.
**Depends on:** nothing. Agree the exit code with #946, and the migration number with #883, #945 and #959.

### 2. Share the price and cost code

Move the parts listed in [What has to move to core](#what-has-to-move-to-core). No behaviour changes.

- [ ] Pokémon's price, Deck cost, Want List cost and export tests pass. Only imports, patch targets and the capture's new arguments change in them, never an expected value.
- [ ] Pokémon's API snapshots are byte-identical, and `check_python_boundaries.py` passes.
- [ ] A Deck List capture runs against a database passed to it. Pokémon's three callers (`cost.py`, `deck_mass_entry.py`, `deck_live_export.py`) pass theirs.

**Depends on:** nothing.

### 3. Prices on cards

`POST /api/riftbound/prices/editions`, its generated client, and prices in the Catalog, Library, popup and Collection. The Collection's **Prices** choice is a new `prices` preference in `games/riftbound/runtime.py`, and replaces `prices={false}` in `CollectionView.tsx`.

- [ ] The Normal and Foil Editions of one card show their own prices. An Edition with no price says so beside one that has it.
- [ ] An unknown Edition id and an Unspecified Variant answer as unavailable. A 65th id and an unknown field are refused.
- [ ] A slow or stopped database answers within the limit, and the page still works.
- [ ] With both games' apps in one process, neither answers for the other's Editions.
- [ ] The Prices choice is remembered like Card size and Names.
- [ ] The switch hides every price without a restart.
- [ ] Browser specs cover a priced card, an unpriced card and a failed read, at desktop and phone widths.

**Depends on:** 1, 2 and #946. If #947 has landed, its list of Editions gets prices here. If not, #947 adds them.

### 4. Estimated Deck Cost

`GET /api/riftbound/decks/{deck_id}/cost`, and the figures in the deck builder and the Decks list.

- [ ] The three figures and their coverage match hand-worked totals, with one unpriced card and one Deck with no prices.
- [ ] Legends, Battlefields, Runes and sideboard cards all count.
- [ ] The cost to complete covers the `need` copies of the Deck List capture, which **Buy Missing** also sends.
- [ ] A cost read for an older Deck List revision is never shown.
- [ ] A line of 9,007,199,254,740,993 copies has an exact total.
- [ ] Another collector's Deck answers as a missing one does.
- [ ] `test_riftbound_serves_the_deck_fundamentals_and_no_format_route` lists the new route and no longer expects `/cost` to be missing.

**Depends on:** 3, and #957 for the large-count case on screen.

### 5. Want List cost

`GET /api/riftbound/want-list/cost`, and the figures on the Want List.

- [ ] The total, each Deck, each line and each combined row match the Want List they were read with, under both counting settings.
- [ ] A cost for an older Want List is dropped, and the page reads again once.
- [ ] An unpriced copy shows as "+ 1 unpriced", never as $0.

**Depends on:** 3. It can be built beside slice 4. [#944](https://github.com/ry-cen/prizecheck/issues/944) adds the counting setting to the screen, and the API reads it already.

### 6. Buy on TCGplayer

The Deck and Want List exports, their downloads and the dialog.

- [ ] The link uses the full product line name. A test pins it.
- [ ] Text lines carry the set code and number. A card from a set with no code has its name only.
- [ ] A Deck missing a Normal card, a Foil of a card that also comes in Normal, and a Foil-only card gives two lists. Only the second card is in the Foil list, and the two lists together hold every missing copy once.
- [ ] The pinned route list in `test_riftbound_decks.py` includes the new Deck routes.
- [ ] A manual card, a list too long for a link and a count over 999 each give complete text.
- [ ] A changed Deck List, Collection or counting setting refuses an old download.
- [ ] A person opens one real link, and pastes one text list with an Alternate Art and a Signature card, on TCGplayer. They also open one Foil list with Normal turned off. Every card is found, and the Foil list gives Foil copies. Nothing is bought. Record the result in the pull request.

**Depends on:** 2. It reads no prices, so it can ship before 3 to 5. Until slice 5 ships, leave the Want List dialog's sentence about estimated costs out.

#958's last criterion, that the games' prices never mix, is met by separate databases and tested in slice 3.

## Proposed documentation changes

**A new ADR**, "Riftbound prices are TCGCSV market prices keyed by product and finish", at the next free number when slice 1 is built. It would record that:

- ADR 0019's market-price, never-delete and no-refresh rules apply to Riftbound;
- a Riftbound Printing is its TCGplayer product, so ADR 0007's reviewed mapping doesn't apply;
- prices load in the Catalog job, in their own transaction, with an off switch in the database;
- Riftbound's price routes set their own time limit.

Nothing here conflicts with an accepted ADR. [ADR 0020](../../adr/0020-card-art-store.md) already treats the product id as a Riftbound Printing's identity.

**`CONTEXT.md`** needs one line under Marketplace Mapping: in Riftbound, a Card Printing is itself a TCGplayer product. Estimated Deck Cost and Pricing Coverage need no change.

**`docs/prices.md`** gets a Riftbound section in slice 1.

## Questions for the owner

1. **Should Riftbound offer cheaper versions now?** Pokémon's "Save $X with cheaper versions" switches missing copies to a cheaper reprint or finish. #958 doesn't ask for it, and it needs a rule for which Riftbound versions are interchangeable.
   - A. Make it a separate ticket after [#952](https://github.com/ry-cen/prizecheck/issues/952) (switch a line to an owned version) and #959 (Standard). *Recommended.*
   - B. Add it to this work as a seventh slice, for versions with the same Card Identity.
   - C. Leave it out.
2. **Should Riftbound's Settings page show "Prices from TCGCSV"?** AGENTS.md forbids source names. The owner allowed this one line on Pokémon's Settings page, and TCGCSV says a thank-you link is appreciated but not required.
   - A. Yes, the same line, once #944 adds the page. *Recommended*, to match Pokémon.
   - B. No.
3. **Should Buy put Foil copies in their own list?** TCGplayer's finish choice covers a whole list, and by default a Foil you need may arrive as the cheaper Normal. Pokémon only shows a general warning.
   - A. Yes, a second list for Foil copies of cards that also come in Normal. *Recommended*, because 595 of 1,245 cards come in both.
   - B. One list with Pokémon's general warning. It is simpler, but the collector must check each Foil.

## What I could not verify

- **A real Riftbound cart.** I read TCGplayer's page code and lists. I did not open a link in a browser or submit a list, so name matching, `197*/166` style numbers and the finish it picks are unproven. Slice 6 has a check by hand.
- **TCGplayer's Mass Entry help page.** It refused automated reading (403). The line format above comes from the page's code, and agrees with [earlier research](../tcg-collection-tracker/wayfinder/research/deck-export-formats.md).
- **How stable the product line name is.** It is not documented. If TCGplayer renames it, the link opens with no Riftbound product line chosen.
- **Prices over time.** I read one day's data. How often market prices go null, and whether another finish will appear, is unknown.
- **The live dev database.** I did not read it. The counts come from today's source data and the code on `dev`.
- **Rights in the price data** beyond TCGCSV's own statements.
