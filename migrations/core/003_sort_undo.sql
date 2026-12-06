-- Sort (#805, ADR 0028): an Inventory Undo record of a new `sort` kind for the copies one sort moved from one source to
-- several destinations. The record names no source or destination of its own (source_id and destination_id NULL) and
-- counts its one source (source_count 1). Its payload items are {edition_id, quantity, from_id, to_id}: the source is
-- repeated on every item under from_id, never under source_id. Undoing it returns each item's copies from to_id to from_id.
-- Expand-only, as 026 and 046: the previous application keeps working against this schema. It lists a `sort` record like
-- any other, and its Undo reads a NULL source for every item (none on the record, none under the item's source_id) and
-- answers UNDO_INCOMPATIBLE instead of misapplying it.
-- A core migration: inventory_undo is in every game's database, so Pokémon and a new game widen the same checks.
-- Take the one lock this migration needs before any ALTER, as 046 does. inventory_undo is the only table it changes, so
-- there is no order to keep with another table's lock, and no ALTER below upgrades a weaker lock while a writer waits.
LOCK TABLE inventory_undo IN ACCESS EXCLUSIVE MODE;

-- A Move or Removal names its one source, or how many sources when there are several; an add names none and always has
-- its Location; a sort names neither on the record and has exactly one source.
ALTER TABLE inventory_undo
  DROP CONSTRAINT inventory_undo_action_check,
  ADD CONSTRAINT inventory_undo_action_check CHECK (action IN ('move','remove','add','sort')),
  DROP CONSTRAINT inventory_undo_source_present,
  ADD CONSTRAINT inventory_undo_source_present CHECK (CASE
    WHEN action = 'add' THEN source_id IS NULL AND source_count = 0 AND destination_id IS NOT NULL
    WHEN action = 'sort' THEN source_id IS NULL AND destination_id IS NULL AND source_count = 1
    ELSE source_count > 0 AND (source_id IS NOT NULL OR source_count > 1) END);
