-- A Deck List line's place in its Deck List (#880): lines keep the order they were added in, and a reorder edit moves one
-- line before or after another (api/app/core/decks/store.py). A Deck's lines read smallest position first; only the order
-- of the values matters, never the values.
--
-- Every position is drawn from deck_list_line_position_seq, so a line written later always sorts after every line already
-- there: a new line goes to the end, a quantity change (ON CONFLICT ... DO UPDATE SET quantity) keeps its place, and a line
-- removed and added again goes to the end. The column default draws it, so a writer that names no position appends: the
-- previous release, and the functions that list a card moved or lent into a Deck (deck_list_cover_holdings and
-- deck_list_cover_borrowed). A reorder gives the moved lines new values from the same sequence.
--
-- The backfill keeps every Deck List showing the order it showed before. Riftbound's deck builder draws the lines in the
-- order Deck detail returned them, by Edition id, so that is the order stored here, numbered from 1 in each Deck. Pokémon's
-- deck builder sorted the lines itself, so the Pokémon track stores that order over this one (170_deck_list_display_order).
--
-- Expand-only: the previous release names no position, so its inserts append and its reads keep their own ORDER BY.
-- A core migration: deck_list_line is in every game's database. Safe to run again, as every core file is: where the column
-- is already there (a Pokémon database whose ledger predates the core track), nothing changes and every line keeps its
-- place.
-- Take the one lock this migration needs before any change. Deck List writers hold the inventory-owner row first and then
-- write deck_list_line, so they wait here and none holds this table while waiting for something this migration holds.
LOCK TABLE deck_list_line IN ACCESS EXCLUSIVE MODE;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_attribute
              WHERE attrelid = 'deck_list_line'::regclass AND attname = 'position' AND NOT attisdropped) THEN
    RETURN;
  END IF;

  CREATE SEQUENCE deck_list_line_position_seq AS bigint;
  ALTER TABLE deck_list_line ADD COLUMN position bigint;

  UPDATE deck_list_line l SET position = numbered.n
    FROM (SELECT owner_id, deck_id, edition_id,
                 row_number() OVER (PARTITION BY owner_id, deck_id ORDER BY edition_id) AS n
            FROM deck_list_line) numbered
   WHERE l.owner_id = numbered.owner_id AND l.deck_id = numbered.deck_id AND l.edition_id = numbered.edition_id;

  -- The next position is past every backfilled one.
  PERFORM setval('deck_list_line_position_seq', coalesce((SELECT max(position) FROM deck_list_line), 0) + 1, false);
  ALTER SEQUENCE deck_list_line_position_seq OWNED BY deck_list_line.position;

  ALTER TABLE deck_list_line
    ALTER COLUMN position SET DEFAULT nextval('deck_list_line_position_seq'),
    ALTER COLUMN position SET NOT NULL,
    ADD CONSTRAINT deck_list_line_position_key UNIQUE (owner_id, deck_id, position);
END $$;
