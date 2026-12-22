# Riftbound catalog track

The Riftbound entry applies core first, then these seven files: shared catalog
structure, sixteen restored core references, thirteen verified set codes,
Riftbound snapshot/evidence state, the fourteenth review kind, card pictures
and card facts. Nothing here applies to a live database.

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
