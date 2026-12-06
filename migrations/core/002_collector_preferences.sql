-- A collector's display and sort preferences, kept on the account so every signed-in device starts from the same choices
-- (#793, api/app/core/inventory/preferences.py). One row per owner and game:
--   preferences: a JSON object of the choices the collector has made, by the game's names (Pokémon keeps sort, card_size,
--                names and prices; Riftbound card_size and names). A choice never made is absent and reads as its default;
--   revision:    advanced by every write that changes the document.
-- A preference write never touches inventory_owner, so neither the inventory revision nor the settings revision moves and
-- the inventory Undo cleanup trigger (AFTER UPDATE OF revision) never fires for it.
--
-- Expand-only: an older release ignores the table. Safe to run again: the table is created only if missing.

CREATE TABLE IF NOT EXISTS collector_preferences (
  owner_id text NOT NULL REFERENCES inventory_owner(user_id) ON DELETE CASCADE,
  game text NOT NULL,
  preferences jsonb NOT NULL,
  revision bigint NOT NULL,
  PRIMARY KEY (owner_id, game),
  CONSTRAINT collector_preferences_object CHECK (jsonb_typeof(preferences) = 'object'),
  CONSTRAINT collector_preferences_revision CHECK (revision >= 1)
);
