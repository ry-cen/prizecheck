-- Pokémon's Deck Lists keep the order its deck builder showed them in (#880). Core migration 004 numbered every Deck's
-- lines by Edition id, the order Deck detail returned them in, but Pokémon's builder sorted each card-type group itself
-- (groupLines in web/src/games/pokemon/decks/deckListModel.ts): most copies first, then name, set name and collector
-- number, then Edition id. The groups are drawn in a fixed order and a line's group never depends on its position, so
-- storing that one order over the whole Deck List leaves every group's lines where the builder showed them.
--
-- The names come from the builder's display read (api/app/games/pokemon/decks/line_display.py, DISPLAY_QUERY). The builder
-- compared them with the browser's English collation, numbers numerically ("2" before "10"); the ICU collations below
-- order them the same way. They live in pg_temp only while this migration runs, so it needs PostgreSQL built with ICU
-- (the postgres:16 images are) but no collation imported at initdb.
--
-- Every line has its catalog rows (deck_list_line_edition_id_fkey), so every line is renumbered.
-- The new positions start past every existing one, so no two lines of a Deck share a position while the UPDATE runs
-- (deck_list_line_position_key is checked row by row), and the sequence then moves past them.
-- Expand-only and data-only: the previous release never reads position.
LOCK TABLE deck_list_line IN ACCESS EXCLUSIVE MODE;

CREATE COLLATION pg_temp.deck_list_name (provider = icu, locale = 'en');
CREATE COLLATION pg_temp.deck_list_number (provider = icu, locale = 'en-u-kn-true');

UPDATE deck_list_line l SET position = ordered.n + ordered.base
  FROM (SELECT line.owner_id, line.deck_id, line.edition_id,
               (SELECT coalesce(max(position), 0) FROM deck_list_line) AS base,
               row_number() OVER (PARTITION BY line.owner_id, line.deck_id ORDER BY
                 line.quantity DESC,
                 coalesce(pd.display_name, ci.display_name) COLLATE pg_temp.deck_list_name,
                 coalesce(pd.set_name, '') COLLATE pg_temp.deck_list_name,
                 coalesce(pd.collector_number, '') COLLATE pg_temp.deck_list_number,
                 line.edition_id::text COLLATE "C") AS n
          FROM deck_list_line line
          JOIN catalog_edition e ON e.id = line.edition_id
          JOIN catalog_printing p ON p.id = e.printing_id
          JOIN catalog_identity ci ON ci.id = p.identity_id
          LEFT JOIN catalog_printing_display pd ON pd.printing_id = p.id) ordered
 WHERE l.owner_id = ordered.owner_id AND l.deck_id = ordered.deck_id AND l.edition_id = ordered.edition_id;

SELECT setval('deck_list_line_position_seq', coalesce((SELECT max(position) FROM deck_list_line), 0) + 1, false);
DROP COLLATION pg_temp.deck_list_name;
DROP COLLATION pg_temp.deck_list_number;
