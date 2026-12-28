# Riftbound catalog track

The Riftbound entry applies core first, then these thirteen files: shared catalog
structure, sixteen restored core references, thirteen verified set codes,
Riftbound snapshot/evidence state, the fourteenth review kind, card pictures,
card facts, Riftbound's own Standard, card review, the facts a Format check needs, card details, prices and
the publishing switch. Nothing here applies to a live database.

The catalog definitions come from PostgreSQL introspection of the Pokémon history.
The parity test compares all shared objects, including view columns, against that
history. Pokémon merge columns and game-specific triggers are excluded.

Riftbound uses `source='tcgcsv'` and the decimal TCGCSV product id as `source_id`;
manual rows have no source id. `basic_energy` defaults to `not_applicable` to keep
the shared column without asserting a Pokémon fact. Reviews use Riftbound's
thirteen reasons. Set codes have no marketplace-id fallback in collector output.

The planner, writer, sync job and quality verdict computation are separate work.

`005_group_pull_review.sql` appends the fourteenth review kind, `group_pull_held`.

`006_card_pictures.sql` gives the art views their addresses (#935, [ADR 0020](../../docs/adr/0020-card-art-store.md)).
The views keep the shared shape. A Printing whose `source` is `tcgcsv` and whose
product id has at most nine digits gets `/api/riftbound/art/{printing_id}/small`
and `/large`; every other Printing has no art. No catalog reload is needed.
`riftbound_picture_setting` holds one row that turns every picture off
(`scripts/riftbound_pictures.py`).

`007_card_facts.sql` adds `riftbound_card_facts`: each Printing's card types, domains, energy cost and power cost (#883).
The migration fills it from the stored group snapshots, so cards already loaded need no reload. After that the catalog
writer replaces a card's row whenever a load accepts the card.

`008_standard_target_format.sql` narrows the core check on `deck_list.target_format` to `standard`, which in this
database means Riftbound Standard (#959). It is the only core constraint this track redefines. It changes no rows, and a
row with any other value stops the migration with nothing changed. The file gives the statement that undoes it.

`009_card_review.sql` adds two tables (#945). `riftbound_held_card` holds the cards held for review now: a load replaces
the rows of every set it reads. A Printing is held when a row has its `printing_id`. A card that
the source stops listing is kept and is not held. Don't use pending `catalog_review`
rows for that, because nothing closes them. `riftbound_identity_evidence.reading` keeps what the accepted card says, so a load can tell what another card has different.
`riftbound_card_decision` holds the owner's decisions, which every load
applies. A decision counts only for the card as the owner saw it; if the source changes the card, it is held again.

`010_format_facts.sql` adds what a Format check needs to `riftbound_card_facts` (#959): `domains_recorded`, `tags` and
`is_unique`. Null means not recorded, so a check reads it as unknown. The migration fills them from the stored group
snapshots, except for a card that a load once read differently from the accepted one or that the owner rejected. The
catalog writer replaces them with the rest of the row. An earlier release runs with these columns in place and leaves them
alone. After going back to this release, load the cards with `--force`: until then, a card that release changed can check
wrongly.

`011_card_details.sql` adds `might`, `rarity` and `rules_source` to `riftbound_card_facts` (#947). It fills them from the
stored group snapshots. A card that was ever held or flagged for review with another version of its record, or that the
owner rejected, stays empty until a load accepts it, so run one `--force` load after this migration. `rules_source` is the text as the source wrote it, seller's notes and markup included:
read it through `catalog/rules_text.py`, never straight to a page.

`012_prices.sql` adds two tables (#1006, [ADR 0030](../../docs/adr/0030-riftbound-prices-by-product-and-finish.md)).
`riftbound_price` holds TCGplayer's market price for each product and finish, held cards included. `finish` is the one the
source's price row names, which is only ever `normal` or `foil`, so it is not always the finish of the Card Edition. A null
`market_price` means the source lists the product without a market price. `riftbound_price_state` holds one row: the publish
time of the last load whose price step did not end with exit code 5, and the switch that `scripts/riftbound_prices.py` sets. The daily
card load fills both tables, so no reload is needed. An earlier release ignores them.

`013_publishing_setting.sql` adds `riftbound_publishing_setting` (#1084,
[ADR 0032](../../docs/adr/0032-riftbound-publishes-to-its-own-public-folder.md)): one row that turns publishing on and off,
off by default. `scripts/riftbound_publishing.py` sets it. Published Decks use the core tables `deck_publication` and
`publication_command`, which this migration doesn't touch. An earlier release ignores the new table.

Each API process keeps the Catalog's sets and filter facets in memory until `catalog_state` or a set code changes (#1080). A
later migration that changes visible cards, or their types, domains or costs, must also add one to
`catalog_state.revision`, or a process that stays up keeps giving the old answer until the next load. Don't move
`last_success` instead: the card load compares it with the owner's decisions and would skip those made before it.
