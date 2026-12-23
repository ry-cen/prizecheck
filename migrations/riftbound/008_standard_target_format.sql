-- Riftbound's own Standard (#959): its database accepts only `standard` as a Deck List's Target Format. The core baseline
-- also allows Pokémon's `expanded` and `glc`, which name nothing here.
--
-- No row changes. No Riftbound route has written the column, so every row should hold the default. If one holds anything
-- else, this statement fails and the run stops with nothing changed: look at the row, don't overwrite it.
--
-- Earlier releases only insert the default, so an application rollback needs no database step. To undo this as well:
--   ALTER TABLE deck_list DROP CONSTRAINT deck_list_target_format_check,
--     ADD CONSTRAINT deck_list_target_format_check CHECK (target_format IN ('standard', 'expanded', 'glc'));
ALTER TABLE deck_list DROP CONSTRAINT deck_list_target_format_check,
  ADD CONSTRAINT deck_list_target_format_check CHECK (target_format = 'standard');
