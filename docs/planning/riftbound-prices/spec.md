# Riftbound prices, Estimated Deck Cost and Buy

**Status:** the owner answered this spec's five decisions on 2026-12-24, and the two questions about finishes that followed from them. Nothing is open. Slices 1 and 2 have started.

**Tracking:** [#958](https://github.com/ry-cen/prizecheck/issues/958), part of [#683](https://github.com/ry-cen/prizecheck/issues/683).

**Read against:** `dev` at `7a0be497`. Source data published 2026-12-23, read 2026-12-24.

## What we are building

- Riftbound cards, Decks and the Want List show USD estimates. Each price belongs to one exact Card Edition, finish included.
- Decks show the Deck List's cost and the cost to complete it, each with Pricing Coverage.
- **Buy on TCGplayer** opens a TCGplayer Mass Entry list of the missing copies.
- A card with no price says so. It never shows as $0 and never counts as $0 in a total.

Decided already by the owner: prices come from TCGCSV, the Catalog refreshes daily, and Riftbound matches Pokémon as closely as possible. This spec therefore also takes over these Pokémon decisions from [ADR 0019](../../adr/0019-tcgcsv-daily-prices.md):

- The price shown is the market price. Low and mid never stand in for it.
- A card the source stops listing keeps its last price.
- No collector can refresh a price.

Out of scope: cheaper versions ([#976](https://github.com/ry-cen/prizecheck/issues/976)), published prices ([#960](https://github.com/ry-cen/prizecheck/issues/960)), Trade values ([#964](https://github.com/ry-cen/prizecheck/issues/964)), price history, and the [follow-ons](#follow-ons-that-wait-for-prices).

## How Pokémon does it

| Part | How it works | Riftbound |
| --- | --- | --- |
| Quote | `POST /api/prices/editions` takes 1 to 64 Edition ids. Each row is a `quote`, `unavailable` with a reason, or `failed` | Same request and answer |
| Which price an Edition gets | A reviewed Marketplace Mapping names the TCGplayer product ([ADR 0007](../../adr/0007-edition-marketplace-metadata-boundary.md)). `price_binding.py` then derives the finish and stores it | Neither is needed. See [One Edition, one price](#one-edition-one-price) |
| Import | `price_import.py` upserts per group and never deletes. A bad group keeps its old rows | Same rules, inside Riftbound's own Catalog job |
| Freshness | A quote is `stale` when the source's own time is over 48 hours old. The API returns this. Collector screens don't show it | Same |
| Estimated Deck Cost, Pricing Coverage | `core/prices/cost.py` `summarize` adds exact micro-dollars and counts priced copies | Same sums, shared |
| Deck figures | `GET /api/decks/{id}/cost` answers the cost of the Deck's Holdings, of the Deck List, and to complete it | Same answer |
| Want List totals | `GET /api/want-list/cost` answers the combined total, each Deck, each line and each combined row | Same answer |
| Buy | `core/decks/mass_entry.py` makes a link, or text when a link can't carry the list. The two Buy exports are per Deck and for the Want List | Shared formatter, with Riftbound's product line and set codes |
| Time limit | The gateway signs a three-second budget for each price route | Riftbound sets its own limit. See [Reading prices](#reading-prices) |
| Price choice | The `prices` preference (on or off), kept on the account | Same |
| Price sorts, Location totals | Pokémon has neither. The Collection sorts by name, set and quantity, and no Location shows a total, except that an open Deck shows its cost above its cards | The open Deck's cost only. See [Follow-ons](#follow-ons-that-wait-for-prices) |
| Published prices | `price:` records in a public store | Not built until #960 |
| Cheaper versions ([#794](https://github.com/ry-cen/prizecheck/issues/794)) | Uses Reprint Groups and Format Standing | Not in this work. [#976](https://github.com/ry-cen/prizecheck/issues/976), after #952 and #959 |

### What has to move to core

`summarize`, `DeckCost`, the Mass Entry formatter and the Want List capture are in `api/app/core` already. These parts are game-free in substance but still sit in, or are tied to, Pokémon:

- `QuoteView`, `format_usd` and the bounded read in `games/pokemon/prices/prices.py`;
- the steps that turn a capture and its quotes into a cost, in `games/pokemon/decks/cost.py` and `want_list_cost.py`;
- the export views and text download in `games/pokemon/exports/deck_mass_entry.py` and `want_list_mass_entry.py`;
- the cheaper-version fields, which go the other way: they leave the core `DeckCost` for Pokémon's own answer;
- `core/decks/deck_list_capture.py`, which opens `app.db`, Pokémon's database. It must take `connect` and `root_unsorted` as arguments, as `core/decks/want_list.py` does.

Move them as [ADR 0023](../../adr/0023-split-core-and-games-by-composition.md) says: code that exists and holds no game value goes to core, and each game passes its own values in. Riftbound's routes live in `api/app/games/riftbound/` and import nothing from `games/pokemon`. Pokémon's API snapshots stay byte-identical.

## The source

TCGCSV republishes TCGplayer's product and price data. Riftbound is category 89.

**Updates.** Its [docs](https://tcgcsv.com/docs) say it updates "exactly once per day". `last-updated.txt` read `2026-12-21T20:06:23+0000` on 2026-12-22.

**Terms.** It publishes usage guidelines and no formal licence.

- The [FAQ](https://tcgcsv.com/faq) says "Permission is implicit" and that there are no attribution rules. A thank-you link is "always appreciated".
- The docs ask for one sync a day, a check of `last-updated.txt` first, a named User-Agent and 100 ms between requests. They also ask that no user-facing page requests the data. The Riftbound job does all of this already.
- Neither page speaks for TCGplayer's or Riot's own rights in the data. The owner chose the source knowing this, and confirmed it on 2026-12-24.

**What a price row holds.** One row per product and finish, in USD:

```json
{"productId": 652772, "lowPrice": 0.01, "midPrice": 0.2, "highPrice": 15.0, "marketPrice": 0.07, "directLowPrice": null, "subTypeName": "Normal"}
{"productId": 652772, "lowPrice": 0.04, "midPrice": 0.25, "highPrice": 3.0, "marketPrice": 0.14, "directLowPrice": null, "subTypeName": "Foil"}
```

`subTypeName` is only ever `Normal` or `Foil` in today's data. A row names no condition or language.

**How many cards have a price.** I matched the dev site's active Catalog (read-only) to the price files published 2026-12-23:

| Measure | Count |
| --- | --- |
| Accepted Printings | 1,713 |
| With a price on every Edition | 1,646 |
| With a price on only one of two finishes | 6, all Runes. Normal has the price |
| With no price | 61 |
| Their Editions | 2,322: 1,576 Foil, 702 Normal, 44 Unspecified Variant |
| Editions with a market price | 2,255 (97%): 1,566 Foil and 689 Normal |
| Price rows in the source | 2,463: 1,643 Foil and 820 Normal. No product and finish appears twice |

The 67 Editions without a price:

| Editions | Why | Which |
| --- | --- | --- |
| 44 | The source has no price row, so the load has no finish for it | 42 Metal tournament prizes ("Best Of", "Prize Wall") and 2 serial-numbered bundle cards |
| 23 | A price row, but no market price | 13 Metal "Prize Wall" Legends, 6 Foil Runes, 3 serial-numbered bundle cards, and the promo Poppy, Defender of the Meek (Alternate Art) |

Apart from the six Foil Runes, every one is a rare prize, promo or bundle card. A Deck without those should be fully priced. All 86 Metal cards get a [Metal finish](#the-metal-finish) and the 2 bundle cards become Foil. The Editions are then 1,577 Foil, 659 Normal and 86 Metal, with none unspecified, and the same 2,255 have a price. Another 70 cards are held for review and are not in the Catalog.

Foil costs at least twice as much as Normal on 553 of the 603 cards that have both prices, so a price from the wrong finish would mislead.

### What the card loader keeps today

`riftbound_catalog_job.py` downloads `/products` and `/prices` for each group. It uses the price rows only to learn which finishes exist.

- **No table holds a price.** `plan.py` strips prices from each group snapshot before it is stored.
- **A raw copy survives, but don't use it.** `catalog_generation.raw_gzip` holds the full answers, but only for the last two Catalog versions that changed. A day on which only prices change stores nothing.
- **The parsed prices are always empty.** `price_observation` in `normalize.py` reads `low`, `mid`, `high`, `market` and `directLow`. The source writes `lowPrice`, `midPrice`, `highPrice`, `marketPrice` and `directLowPrice`. No test caught this, because the fixtures use the same wrong names. It does no harm today, because nothing reads the values. Slice 1 must fix the names and the fixtures.

## The design

### One Edition, one price

A Riftbound Card Printing is one TCGplayer product. `catalog_printing.source_id` is the product id, it is unique, and it never changes. An Edition of it is `{"finish": "normal"}`, `{"finish": "foil"}`, `{"finish": "metal"}` or an Unspecified Variant. For Normal and Foil, the product id and the finish therefore name exactly one price row.

- `Normal` prices the normal Edition and `Foil` prices the foil Edition. Neither ever prices the other.
- A Metal Edition uses its product's row whichever finish the source names. See [The Metal finish](#the-metal-finish).
- An Unspecified Variant has no price, even when its product has price rows. After the [finish correction](#the-metal-finish), no card on the dev site has one.
- Any other descriptor has no price until a rule is written for it.
- A manual Printing has no product id, so it has no price.

No mapping, binding table or review step is needed. A Marketplace Mapping exists in Pokémon because its card identity comes from another source.

### The Metal finish

The owner decided on 2026-12-24 that every Metal prize card has a **Metal** finish, and that every card of the serial-numbered T1 bundle is **Foil**.

**Which cards.** The rule reads the approved version labels, never a list of names. It compares a name's exact set of labels, as `approved_version` in `normalize.py` reads them:

| Labels, in lower case | Finish | Cards | Their finish today |
| --- | --- | --- | --- |
| `metal`, `prize wall` | Metal | 49 | 43 Normal (30 priced), 6 with none |
| `metal`, `best of` | Metal | 37 | 1 Foil (priced), 36 with none |
| `t1 worlds champion signature edition bundle`, `serial numbered` | Foil | 5 | 3 Foil, 2 with none (Xin Zhao, Vigilant and Seraphine, Not Alone) |

So 88 Editions change: 86 become Metal and 2 become Foil. The 3 bundle cards that are Foil don't change. For these labels the source's finish decides nothing. It says Normal for one Metal card and nothing for another, depending on whether it had a price row that day. A card with any other label takes the source's finish, as today. A new label needs the owner's approval, as every label does ([version-labels.md](../riftbound/version-labels.md)), and its finish with it if it should have a set one.

**What a load does.** For a card with one of these labels:

| The card has | The load |
| --- | --- |
| No Edition: it is new, or held until now | Creates one Edition with the label's finish |
| One Edition with another finish or none | Corrects it to the label's finish, in place |
| One Edition with the label's finish | Changes nothing |
| Two or more, at least one with the label's finish | Changes nothing, and names the card |
| Two or more, none with the label's finish | Corrects the Unspecified Edition if there is one, leaves the rest, and names the card |

- **It never adds an Edition to a labelled card that has one**, whatever finish the source names. When the source still says Normal or Foil on the next day, that row only updates the stored price.
- **It never removes an Edition or moves a copy.** Two Editions both stay, and every load names the card in the job's output until the owner decides. No labelled card has two today. The source could cause it before this ships, by naming a finish the card doesn't have, and so could a [rollback](#what-a-rollback-does-to-finishes).
- **It covers every Printing in the active Catalog**, including those that load doesn't write, such as a held card or a set the source no longer lists. The label is read from the name the Catalog shows.
- **A finish the job doesn't know still holds the card**, as today. An Edition the card already has stays.
- **A card whose label stops setting a finish keeps the finish it has.** Only a change to the approved rules can do that: a rename at the source doesn't change the name the Catalog shows. For any card, a load adds a finish only when no Edition has that finish's key or shows that finish. It never writes the source's finish over an Edition it has.

**Copies already recorded.** This is the kind of owner-approved correction that [ADR 0027](../../adr/0027-owner-corrected-finish.md) describes for Pokémon. Only `descriptor` changes, to `{"finish": "metal"}` or `{"finish": "foil"}`. The Edition's id, `descriptor_key` and public reference stay, so a corrected Normal Edition keeps the key `{"finish": "normal"}`. Every reader takes the finish from `descriptor`, never from `descriptor_key`. Copies, Deck List lines, Deck covers, unfinished imports and Undo all point at the id, and the Want List is worked out from Deck Lists. So nothing moves, no copy can be lost, and no card appears twice. No collector on the dev site has one of these cards in a Location, a Deck List or an import today.

- The correction happens in the Catalog's own transaction. A second load changes nothing.
- `content_digest` hashes only `descriptor_key` today. It must cover `descriptor` too, so that the correction makes a new Catalog version and open pages reload.
- Run the job once with `--force` after the Metal deploy, and after any later return to it from an older release. Otherwise the correction waits for the source's next publish.

If removing an Edition is ever wanted, it needs its own ticket. It would have to check that nothing refers to the Edition: every table outside the Catalog that holds an Edition's id, with or without a foreign key, and Undo records that haven't expired, which hold Edition ids inside JSON.

**Prices.** `riftbound_price` keeps the source's own finish names, so the correction touches no price. The 31 priced Metal cards show the same amount before and after it. The other 55 say **Price unavailable** until the source has a price. The match to a Metal Edition is made when a price is read:

1. Take the product's stored rows, and keep those with the newest publish time among them. If the source renames the finish, the old row stays stored but no longer counts. A delisted product keeps its last row, and so its price.
2. Leave out a row with no market price.
3. One row left, Normal or Foil: that is the price. None: no price. Two: no price, because nothing says which one is right.

No Metal product has two rows today. A bundle card is an ordinary Foil Edition: the Foil row prices it, and a Normal row never does. The 5 have no price yet.

#### What a rollback does to finishes

The previous release shows a corrected card as it is stored, "Metal" or "Foil", and nothing changes back. No release before this one shows Riftbound prices. The daily load doesn't run after a rollback, but a load by hand there follows the source's finish:

- **The 44 Metal cards corrected from Normal or Foil** keep the key of the finish the source names today, so that load adds nothing. Only a finish the source newly names would add a second Edition.
- **The 42 Metal cards and 2 bundle cards corrected from no finish** get a second Edition if the source has a Normal or Foil row for them by then. A bundle card could then have two Foil Editions.
- **A Metal card this release created** has the key `{"finish": "metal"}`, so it gets a second Edition if the source names Normal or Foil.
- **A new card** gets the source's finish.

After the return to this release, the next load corrects the new cards. It leaves any second Edition in place and names the card.

**What else it touches**

| Part | Effect |
| --- | --- |
| Standard check | None. It reads the card's name, set and facts, never its finish |
| Filters | None. Riftbound has no finish filter |
| Imports | None. A card with one Edition matches whatever finish the file names. An import row already marked "Finish Unknown" keeps that mark until the import is saved |
| Decklist export | None. It writes no finish |
| Buy | By product id. Metal copies always go in the main list. The bundle cards follow the ordinary Foil rule |
| Labels | Every screen says "Metal". The popup's Edition list says "Metal, Best Of", not "Metal, Best Of · Metal". A bundle card adds "· Foil", like any other Foil |
| Held cards | Decisions stand: they don't record a finish. A labelled card accepted later follows the same rule as a new one |
| API | The `finish` and `descriptor` fields that exist gain the value `metal`. No new route, parameter or field |
| Database | No schema change beyond the two approved tables |

### Storage

A Riftbound migration, at the next free number when it is built (`012` today), adds two tables.

```sql
CREATE TABLE riftbound_price (
  source_id text NOT NULL CHECK (source_id ~ '^[1-9][0-9]{0,18}$'),  -- catalog_printing.source_id
  finish text NOT NULL CHECK (finish IN ('normal', 'foil')),         -- as the source names it, never 'metal'
  market_price numeric(18,6) CHECK (market_price > 0),               -- null: listed, with no market price
  seen_at timestamptz NOT NULL,
  source_updated_at timestamptz NOT NULL,
  PRIMARY KEY (source_id, finish)
);
CREATE TABLE riftbound_price_state (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  source_updated_at timestamptz,             -- the last publish whose price step ended without code 5. Null before the first
  enabled boolean NOT NULL DEFAULT true      -- the off switch
);
INSERT INTO riftbound_price_state DEFAULT VALUES;
```

- **Keyed by product, not by Edition.** Cards held for review have prices too. Storing them means that a card the owner accepts later has its price at once.
- **Market price only.** Pokémon stores low, mid, high and direct low and shows none of them. A later column would fill on the next day's load.
- **One row per product and finish, no history.** Each load replaces the amount. Rows are never deleted, so the table stays at about 2,500 rows and grows only with new cards.
- **Own tables in Riftbound's own database.** Its API has no connection to Pokémon's database, so the two games' prices can't mix. Don't reuse the `tcgplayer_price` name: a reader may otherwise expect Pokémon's columns.

### Loading prices in the daily job

Prices load in the existing job. A second job would download the same files again, which the source asks us not to do. A full run makes about 30 requests.

1. **Decide whether to run.** Today the job stops when the source has published nothing since the last Catalog load and the owner has decided no held card since. It must also run when the publish time is newer than `riftbound_price_state.source_updated_at`, or when that is null.
2. **Download everything, then load the Catalog**, as today.
3. **Store prices in a second transaction**, after the Catalog has committed. Use the groups that the Catalog load accepted.
4. **Advance `source_updated_at`** in the same transaction. A run that ends with code 5 doesn't advance it, so running the job again can't clear the warning while the old prices are still there. A refused single amount doesn't stop the advance.

Rules for step 3:

- Upsert, never delete. A row or a whole group that disappears keeps its last price.
- Read each amount exactly: `Decimal(str(value))` from the parsed JSON. Refuse what Pokémon's `clean_amount` refuses: anything that isn't a JSON number (`true` included), and any amount that is negative, non-finite, 10^12 or more, or longer than six decimals. Keep the stored amount. Store zero as null. The Catalog load holds a whole group for a number it can't store, such as infinity, but it lets other bad amounts through. One that reached PostgreSQL would undo every group's prices.
- Skip a finish other than Normal and Foil. The Catalog load already sends it to review.
- If one product and finish appears twice with different prices, in one group or two, keep the stored price. Two equal rows count as one.
- Keep a group's stored prices when its answer has no price rows but market prices are stored for its products.
- Keep them too when a group loses most of its prices at once. As in Pokémon, take the rows received that already have a stored market price. If there are at least four, and more than half now arrive as null, keep the whole group. A zero counts as null here, because it is stored as null.
- The null guard would warn on every publish if the prices really are gone, and that would hide a real Catalog failure behind the same warning. So the owner can run the job once with `--accept-missing-prices GROUP_ID`. That run skips the null guard for the products in that group's `/products` answer, stores the nulls, and exits 0 if nothing else went wrong. A group that isn't listed, or that the Catalog load holds, is reported and changes nothing. A price whose row is absent is still kept. An answer with no price rows at all has no such option: it is a fault in the source.
- Prices don't enter `content_digest`, so a day of price changes doesn't create a new Catalog version or invalidate an open page's cursor.

**Exit codes.** The job uses 0 to 4 today. Add 5: the Catalog loaded, but the prices of a whole group or of the whole run were not stored. The daily timer (#946) already treats every code but 0 as a failure and shows the job's last line, so that line must say that the cards loaded and the prices did not.

| What happens | Catalog | Prices | `source_updated_at` | Exit |
| --- | --- | --- | --- | --- |
| The database is unreachable, another load is running, or the job breaks before the Catalog commits | Unchanged | Unchanged | Stays | 1, 3 or 4, as today |
| The download fails | Unchanged | Unchanged | Stays | 2, as today |
| The Catalog write fails, or no group is acceptable | Unchanged | Unchanged | Stays | As today |
| The price transaction fails | New version stays | All unchanged | Stays, so the next run downloads again | 5 |
| A guard keeps a group's prices | New version stays | That group unchanged, the rest new | Stays, so a second run reports it again | 5 |
| The Catalog load holds a group | As today | That group unchanged, the rest new | Advances | 0, as today. The Catalog report already names the group |
| An amount is refused, rows conflict, or a finish is unknown | New version stays | That row unchanged, the rest new | Advances | 0. The job logs the count and the product ids |

**Fit with the daily load.** The timer runs this same script between 05:00 and 05:30 UTC, so it needs no price step of its own. Its code is on `dev`, but the dev site had not deployed it on 2026-12-24. Prices should not reach collectors until it runs there every day.

**Cards already loaded.** They need no reload and no `--force`. The state row starts null, so the first run after the deploy downloads and stores every price. Until then every card says it has no price. Run the job once by hand after the deploy.

### Reading prices

`POST /api/riftbound/prices/editions` reads PostgreSQL only. One query joins the Edition, its Printing and `riftbound_price`:

```sql
LEFT JOIN riftbound_price r ON p.source = 'tcgcsv' AND r.source_id = p.source_id
  AND (e.descriptor = jsonb_build_object('finish', r.finish)
       OR e.descriptor = '{"finish": "metal"}')
```

A Metal Edition can join two rows. Keep those with the newest `source_updated_at`, then leave out any with no market price: one row left is its price, and two mean no price. Every load therefore sets `source_updated_at` on each row it stores, even when the amount is unchanged.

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
| No price at all | The card says **Price unavailable**, and a Want List line says **No price**. A deck builder row shows a dash, which a screen reader reads as "No price", as in Pokémon. A total leaves the copy out and says how many copies are priced |
| Only one finish priced | That Edition shows its price. The other says **Price unavailable**. No finish borrows a price |
| No copy in a Deck is priced | "Deck: no prices yet", with no amount |
| Nothing left to buy | $0.00 to complete. This is a true zero |
| Stale prices | The last price stays on screen, with no age shown, as in Pokémon. The owner hears of it from the job's alert |
| A card held for review and never accepted | It isn't in the Catalog, so there is nothing to price. Its price is stored for when the owner accepts it |
| A Metal card the source has no price for | **Price unavailable**. In Buy it goes by its product id like any other card, in the main list, though TCGplayer may have none for sale |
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

The answer keeps Pokémon's fields for the main list and adds `foil`, which holds the same link, text and count fields for the Foil list, or null when there is none. The download takes `list=main` (the default) or `list=foil`. When every copy belongs in the Foil list, the main list's status is `empty` and the dialog shows only the Foil list. A card "also comes in Normal" when its Printing has a normal Edition in the Catalog. If a daily load adds a Normal Edition while the dialog is open, a copy could move between the lists. That is rare, and reopening the dialog corrects it.

Pokémon's general warning about finish and condition stays, since a Normal copy could still be filled by a Foil. The split goes beyond Pokémon, and the owner approved it on 2026-12-22.

**Which copies.** A Deck's Buy covers the copies it still needs under the collector's Want List counting setting, or the whole Deck List if they choose it. The Want List's Buy covers exactly what that page shows. The routes, revision checks and `.txt` downloads match Pokémon's. The gateway passes a Riftbound download through only from listed paths (`downloads` in `auth/src/server.ts`), so add both.

## API changes

The first seven routes are new to Riftbound; the last one exists. Names, meanings and refusals are Pokémon's except where this section says otherwise.

| Route | Parameters | Answer |
| --- | --- | --- |
| `POST /api/riftbound/prices/editions` | Body: `edition_ids`, 1 to 64 | Prices |
| `GET /api/riftbound/decks/{deck_id}/cost` | None | Deck cost |
| `GET /api/riftbound/want-list/cost` | `deck`, optional | Want List cost |
| `GET /api/riftbound/decks/{deck_id}/exports/tcgplayer` | `scope`: `not_owned` (default) or `deck_list` | Deck Buy |
| `GET /api/riftbound/decks/{deck_id}/exports/tcgplayer.txt` | `owner_revision`, required. `scope`, `deck_list_revision`, `settings_revision` and **`list`**, optional | A text file |
| `GET /api/riftbound/want-list/exports/tcgplayer` | `deck`, optional | Want List Buy |
| `GET /api/riftbound/want-list/exports/tcgplayer.txt` | `owner_revision`, `settings_revision` and `deck_lists`, required. `deck` and **`list`**, optional | A text file |
| `GET` and `PUT /api/riftbound/settings/preferences` | `changes.prices`: true or false | Gains `preferences.prices`, false by default |

The fields of each answer. Bold marks what Pokémon doesn't have.

| Answer | Fields |
| --- | --- |
| Prices | `withheld` and `prices[]`: `edition_id`, `status`, `reason`, `amount`, `display_amount`, `currency`, `provider_updated_at`, `checked_at`, `age`, `stale` |
| Cost figure, used below | `status`, `reason`, `total_copies`, `priced_copies`, `stale_copies`, `unknown_age_copies`, `fallback_copies`, `amount`, `display_amount`, `currency` |
| Deck cost | `deck_id`, a cost figure for the Deck's Holdings, `deck_list_cost` and `cost_to_complete` (a cost figure each), `owner_revision`, `deck_list_revision`, `want_list_counting`, `settings_revision` |
| Want List cost | `deck_id`, `want_list_counting`, `settings_revision`, `owner_revision`, `deck_lists_digest`, `total` (a cost figure); `sections[]`: `deck_id`, `deck_list_revision`, `cost`, `lines[]` (`edition_id`, `need`, `price_each`, `cost`); `combined[]`: `edition_id`, `need`, `cost` |
| Buy list, used below | `status` (`link`, `text` or `empty`), `url`, `fallback_reason`, `text`, `inline`, `byte_length`, `lines[]` (`quantity`, `text`, `less_specific`), `line_count`, `less_specific_count`, `total_copies` |
| Deck Buy | A Buy list for the main list, `scope`, `owner_revision`, `deck_list_revision`, `catalog_revision`, `want_list_counting`, `settings_revision`, and **`foil`**: a second Buy list, or null |
| Want List Buy | A Buy list for the main list, `deck_id`, `want_list_counting`, `settings_revision`, `owner_revision`, `deck_lists_digest`, and **`foil`** |

- **Left out of Pokémon's answers:** the `cheaper` parameter and the cheaper-version fields. #976 adds them.
- **`list`** is `main` (default) or `foil`. Asking for a list with no copies answers 422 with Pokémon's code for an empty export, even when the other list has some.
- **An out-of-date revision** answers 409, as in Pokémon.
- `fallback_copies` is always "0". It stays so that both games' screens can share one cost type.
- `provider_updated_at` and `checked_at` stay in the answer, as in Pokémon, and no screen shows them.

## What the collector sees

Prices appear wherever Riftbound has the screen that Pokémon prices, with the same words. The shared components named below hold the exact text, including the text for a price that is loading, missing, failed or timed out: `EditionPrice.tsx`, `DeckCost.tsx`, `DeckCostLine.tsx`, `DeckListViews.tsx` and `WantListCost.tsx`.

| Screen | Shows |
| --- | --- |
| Catalog and deck builder Library | The price under each card. The popup shows the price of each Edition it lists |
| Collection | A **Prices** choice in the display controls, off until the collector turns it on, as in Pokémon, and the price in the card details. An open Deck shows the cost of the cards in it, its Deck List cost and the cost to complete above its cards |
| Deck builder | Each line's total in Rows, and "$123.45 deck (52/58 priced) · $40.10 to complete (12/14 priced)" in the header |
| Complete Deck panel | A new **Buy the Rest** section: the cards to buy with the cost of each line, and **Buy Missing** |
| Decks list | The cost to complete each Deck |
| Want List | Each line, each Deck and the combined total, such as "$0.75 + 1 unpriced" |
| Want List page | **Buy on TCGplayer** |

- While a price loads, its place says "Checking prices…". A price is asked for only when it is near the screen, up to 64 at a time.
- The Want List's Buy dialog says that costs are market prices in USD and exclude shipping and taxes.
- No screen names TCGCSV, shows a time, or gives a reason such as `no_price`. That includes Settings, which leaves out Pokémon's "Prices from TCGCSV" line. "TCGplayer" appears only as the place Buy opens.
- `EditionPrice.tsx` and the cost components become shared code that takes the game's client. Each game keeps its own price cache. `check_bundle_boundary.py` must still find no Riftbound module in Pokémon's bundles.

## Follow-ons that wait for prices

This spec only names these. None is designed here.

- **Missing cost on My Decks.** Pokémon's Decks list shows the cost to complete each Deck. Slice 5 brings that to Riftbound, so it needs no ticket of its own. ([#690](https://github.com/ry-cen/prizecheck/issues/690) is a different problem: a closed dialog forgets a write whose result is unknown.)
- **Pull Out Value.** This Pokémon Sorting Setup sends cards of $5 or more to a Location called Valuable. [#953](https://github.com/ry-cen/prizecheck/issues/953) leaves it out of Riftbound because it needs prices. It can follow slice 3 and #953. The Starter Location called Valuable is only a name and needs no prices.
- **Price sorts and Location totals.** Neither game sorts by price or totals a Location that isn't a Deck, so these would be new features for both ([decision 3](#answered-on-2026-12-24)).
- **Cheaper versions** ([#976](https://github.com/ry-cen/prizecheck/issues/976)), **published prices** ([#960](https://github.com/ry-cen/prizecheck/issues/960)) and **Trade values** ([#964](https://github.com/ry-cen/prizecheck/issues/964)) have tickets already.

## Build slices

Each slice is one pull request to `dev` with an independent review, except slice 1, which is two.

| Slice | Ticket | Needs |
| --- | --- | --- |
| 1. Load and store prices | [#1006](https://github.com/ry-cen/prizecheck/issues/1006) | Nothing |
| 2. Share the price and cost code | [#1007](https://github.com/ry-cen/prizecheck/issues/1007) | Nothing |
| 3. Price API | [#1008](https://github.com/ry-cen/prizecheck/issues/1008) | 1, 2 |
| 4. Prices on cards | [#1009](https://github.com/ry-cen/prizecheck/issues/1009) | 3, and the daily load running on the dev site |
| 5. Estimated Deck Cost | [#1010](https://github.com/ry-cen/prizecheck/issues/1010) | 4 |
| 6. Want List cost | [#1011](https://github.com/ry-cen/prizecheck/issues/1011) | 4 |
| 7. Share the export code | [#1012](https://github.com/ry-cen/prizecheck/issues/1012) | 2 |
| 8. Buy on TCGplayer | [#1013](https://github.com/ry-cen/prizecheck/issues/1013) | 7 |

Slices 1 and 2 can be built side by side, and so can 5 and 6. Buy reads no prices, so 7 and 8 need not wait for 3 to 6.

Slices 3, 5, 6 and 8 add routes, so each updates the pinned lists in `test_riftbound_catalog_read_api.py` and `test_riftbound_inventory_reads.py`, the snapshots in `riftbound_contract/`, and `test_riftbound_decks.py` where it adds a Deck route. Slice 6 also removes the check that `/api/want-list/cost` is missing.

### 1. Load and store prices

The migration, the job's price step, the exit code, the `on`/`off` script and the [Metal finish](#the-metal-finish). This is two pull requests: prices first, then Metal.

- [ ] `price_observation` reads the source's real field names, and the fixtures use rows copied from the source.
- [ ] A load of the copied rows stores 0.07 for Brazen Buccaneer in Normal and 0.14 in Foil, exactly.
- [ ] Tests cover a null, zero, negative and oversized market price, a non-number, more than six decimals, an unknown finish, duplicate rows, a vanished row, an empty group, the null guard and `--accept-missing-prices`. One bad row never stops the others.
- [ ] A load that changes only prices leaves the Catalog revision alone.
- [ ] A Catalog loaded before the migration gets its prices from one ordinary run.
- [ ] A failed price write keeps the new Catalog and every old price, exits 5, and is tried again on the next run. Each other row of the exit-code table has a test.
- [ ] The first load corrects each labelled Edition to its label's finish: Unspecified, Normal and Foil to Metal, and an Unspecified serial-numbered bundle card to Foil. It includes cards it doesn't write. Each Edition's id, key and public reference, and a Holding and a Deck List line on it, are unchanged. The Catalog revision moves once.
- [ ] A second load changes nothing, whether the source still says Normal or Foil, names the other finish, names both, or has no row. The card still has one Edition, and the rows are stored under the source's finish.
- [ ] A serial-numbered bundle card that is already Foil doesn't change. Nor does a card with any other label, including the T1 bundle labels without "Serial Numbered".
- [ ] A labelled card with two Editions keeps both, and each load names it. If either has the label's finish, neither changes. If none has, the Unspecified one is corrected. A Normal and Foil pair stays as it is.
- [ ] A new labelled card, or a held one the owner accepts, loads with one Edition in the label's finish, whether the source says Normal, Foil or nothing.
- [ ] A card whose label no longer sets a finish keeps its corrected finish, and gains no Edition with a finish it already shows.
- [ ] The previous release's job, run after the correction, leaves a corrected finish as it is. After it has added a second Edition to a card, this release's job keeps both and names the card.
- [ ] The popup lists "Metal, Best Of" and "Metal, Prize Wall", with no second "Metal".
- [ ] The previous release's job and API run on the new schema.
- [ ] The dev runbook says how to load, check and turn off prices. It says today that a failed run leaves the Catalog as it was, which code 5 makes untrue. It also says to run the job once with `--force` after the Metal deploy, and after a return to it from an older release.

**Tests:** `test_riftbound_catalog_job.py`, `test_riftbound_catalog_plan.py`, `test_riftbound_catalog_writer.py`, `test_riftbound_held_cards.py`, `test_riftbound_normalise.py`, `test_riftbound_catalog_track.py`, `test_riftbound_migrate.py`, `cardDetailsPopup.test.ts`, and the tooling tests that pin the migration list.

### 2. Share the price and cost code

Move the quote, cost and Deck List capture parts listed in [What has to move to core](#what-has-to-move-to-core). No behaviour changes.

- [ ] Pokémon's price, Deck cost and Want List cost tests pass. Only imports, patch targets and the capture's new arguments change in them, never an expected value.
- [ ] Pokémon's API snapshots are byte-identical, and `check_python_boundaries.py` passes. The shared cost models leave out the cheaper-version fields, which Pokémon adds to its own.
- [ ] A Deck List capture runs against a database passed to it. Pokémon's three callers (`cost.py`, `deck_mass_entry.py`, `deck_live_export.py`) pass theirs.

### 3. Price API

`POST /api/riftbound/prices/editions`, its generated client and the `prices` preference. No screen changes.

- [ ] The Normal and Foil Editions of one card answer with their own prices. An Edition with no price answers `no_price` beside one that has it.
- [ ] A Metal Edition answers with its product's one row, Normal or Foil; with the newest row after the source renames the finish; with the priced row when the other from the same publish has no market price; and with `no_price` for no row or two priced rows from the same publish.
- [ ] A bundle card corrected to Foil answers with the Foil row, and with `no_price` when only a Normal row exists.
- [ ] A Metal Edition beside a Normal or Foil one: each answers by its own rule, so both can show the same price.
- [ ] An unknown Edition id and an Unspecified Variant answer as unavailable. A 65th id and an unknown field are refused.
- [ ] A slow or stopped database answers within the limit.
- [ ] With both games' apps in one process, neither answers for the other's Editions.
- [ ] The switch hides every price without a restart.

### 4. Prices on cards

Prices in the Catalog, Library, card popup and Collection, and the Collection's **Prices** choice in place of `prices={false}` in `CollectionView.tsx`.

- [ ] Each Edition in the popup shows its own price, and one without a price says so. A Metal card without one reads "Metal" and **Price unavailable**.
- [ ] The Prices choice is remembered like Card Size and Names.
- [ ] A failed or late price read leaves the rest of the page working.
- [ ] No screen shows a source name, a time or a reason code.
- [ ] Pokémon's price specs pass with the shared component, and `check_bundle_boundary.py` passes.
- [ ] Browser specs cover a priced card, an unpriced card and a failed read, at desktop and phone widths.

### 5. Estimated Deck Cost

`GET /api/riftbound/decks/{deck_id}/cost`, and the figures in the deck builder, in the Decks list and above an open Deck's cards in the Collection.

- [ ] The three figures and their coverage match hand-worked totals, with one unpriced card and one Deck with no prices.
- [ ] Legends, Battlefields, Runes and sideboard cards all count.
- [ ] The cost to complete covers the `need` copies of the Deck List capture, which **Buy Missing** also sends.
- [ ] A cost read for an older Deck List revision is never shown.
- [ ] The API gives an exact total for a line of 9,007,199,254,740,993 copies. [#957](https://github.com/ry-cen/prizecheck/issues/957) covers such a count on screen.
- [ ] Another collector's Deck answers as a missing one does.
- [ ] `test_riftbound_serves_the_deck_fundamentals_and_no_format_route` lists the new route and no longer expects `/cost` to be missing.

### 6. Want List cost

`GET /api/riftbound/want-list/cost`, and the figures on the Want List and on each line of **Buy the Rest**. If slice 8 hasn't shipped, build the section here without its button.

- [ ] The total, each Deck, each line and each combined row match the Want List they were read with, under both counting settings.
- [ ] A cost for an older Want List is dropped, and the page reads again once.
- [ ] An unpriced copy shows as "+ 1 unpriced", never as $0.

### 7. Share the export code

Move the export views and text download listed in [What has to move to core](#what-has-to-move-to-core). No behaviour changes.

- [ ] Pokémon's Deck, Want List and Published Deck export tests pass. Only imports and patch targets change in them.
- [ ] Pokémon's API snapshots are byte-identical, and `check_python_boundaries.py` passes.

### 8. Buy on TCGplayer

The Deck and Want List exports, their downloads and the dialog, opened from the Want List and from the Complete Deck panel's **Buy the Rest** section. The builder's **Export** offers it too, as in Pokémon, so a Deck with nothing missing can still send its whole list. If slice 6 hasn't shipped, build the section here without costs.

- [ ] The link uses the full product line name. A test pins it.
- [ ] Text lines carry the set code and number. A card from a set with no code has its name only.
- [ ] A Deck missing a Normal card, a Foil of a card that also comes in Normal, and a Foil-only card gives two lists. Only the second card is in the Foil list, and the two lists together hold every missing copy once.
- [ ] A Metal copy is in the main list, even when its Edition's key says Normal or Foil.
- [ ] A manual card, a list too long for a link and a count over 999 each give complete text.
- [ ] A changed Deck List, Collection or counting setting refuses an old download.
- [ ] Both downloads reach the browser as files through the gateway. An empty list is refused with 422.
- [ ] A person opens one real link, and pastes one text list with an Alternate Art and a Signature card, on TCGplayer. They also open one Foil list with Normal turned off. Every card is found, and the Foil list gives Foil copies. Nothing is bought. Record the result in the pull request.

Until slice 6 ships, leave the Want List dialog's sentence about estimated costs out.

#958's last criterion, that the games' prices never mix, is met by separate databases and tested in slice 3.

## Proposed documentation changes

**A new ADR**, "Riftbound prices are TCGCSV market prices keyed by product and finish", at the next free number when slice 1 is built. It would record that:

- ADR 0019's market-price, never-delete and no-refresh rules apply to Riftbound;
- a Riftbound Printing is its TCGplayer product, so ADR 0007's reviewed mapping doesn't apply;
- a Metal Edition takes its product's price whichever finish the source names, and a load never adds a second Edition beside it. The finish of a Metal or serial-numbered bundle card comes from its approved label, not from the source, and an existing Edition is corrected in place as in ADR 0027. If a card already has two Editions, both stay;
- prices load in the Catalog job, in their own transaction, with an off switch in the database;
- Riftbound's price routes set their own time limit.

Nothing here conflicts with an accepted ADR. [ADR 0020](../../adr/0020-card-art-store.md) already treats the product id as a Riftbound Printing's identity.

**`CONTEXT.md`** needs one line under Marketplace Mapping: in Riftbound, a Card Printing is itself a TCGplayer product. Estimated Deck Cost and Pricing Coverage need no change.

**`docs/prices.md`** gets a Riftbound section in slice 1. The pages that list Riftbound's finishes gain Metal: `catalog-read-api.md`, `public-routing.md`, `connected-catalog.md` and `version-labels.md`. `version-labels.md` also says which labels set a finish, and that approving a label includes deciding whether it does. The rule at the top of `normalize.py`, that finishes come from the source, gets the same exception.

## Owner's decisions

### Answered on 2026-12-24

1. **The API is approved:** the seven routes, the `prices` preference and the two tables.
2. **Metal prize cards get a Metal finish.** See [The Metal finish](#the-metal-finish). This replaces the spec's proposal to leave them without a finish. The owner first decided it for the 42 with no finish, then for the other 44 too: "Yes, the other 44 Metal cards should say Metal too."
3. **Price sorts and Location totals stay out of #958.** Pokémon has no price sort, and shows a total only for a Deck.
4. **TCGCSV is accepted as the source.** The owner relies on its statement that permission is implicit, and needs no formal licence. If it stops, the last prices stay on screen until the owner turns them off.
5. **The eight slices are filed** as #1006 to #1013.
6. **The 2 serial-numbered bundle cards without a finish are Foil**, like the other 3 with their label: "Yes, the 2 serial-numbered bundle cards should be Foil."

### Answered on 2026-12-22

1. **Cheaper versions are a separate ticket**, [#976](https://github.com/ry-cen/prizecheck/issues/976), after [#952](https://github.com/ry-cen/prizecheck/issues/952) (switch a line to an owned version) and #959 (Standard). It needs a rule for which Riftbound versions are interchangeable.
2. **Riftbound's Settings page does not show "Prices from TCGCSV".** Pokémon's page does. TCGCSV says a thank-you link is appreciated but not required.
3. **Buy puts Foil copies in their own list** when the card also comes in Normal. TCGplayer's finish choice covers a whole list, so in one list a Foil could arrive as the cheaper Normal.

## What I could not verify

- **A real Riftbound cart.** I read TCGplayer's page code and lists. I did not open a link in a browser or submit a list, so name matching, `197*/166` style numbers and the finish it picks are unproven. Slice 8 has a check by hand.
- **TCGplayer's Mass Entry help page.** It refused automated reading (403). The line format above comes from the page's code, and agrees with [earlier research](../tcg-collection-tracker/wayfinder/research/deck-export-formats.md).
- **How stable the product line name is.** It is not documented. If TCGplayer renames it, the link opens with no Riftbound product line chosen.
- **Prices over time.** I read the files published on 2026-12-21 and 2026-12-23, not a longer run. How often market prices go null, and whether another finish will appear, is unknown.
- **A price load.** The coverage counts match the dev site's Editions to the source's price files. No price has been stored or served.
- **Rights in the price data** beyond TCGCSV's own statements.
