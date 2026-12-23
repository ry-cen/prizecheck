-- What the card popup shows beside #883's facts (#947): a card's Might, its rarity and its rules text. Null means not known,
-- and the popup leaves the fact out.
--
--   rules_source  the Description as the source writes it, markup and seller's notes included. app.games.riftbound.catalog
--                 .rules_text makes it readable when it is read, so nothing else may show this column.
--
-- An earlier release doesn't write these columns, so a card it adds has none and a card it changes keeps the values from
-- before. After going back to this release, load the cards with --force.
ALTER TABLE riftbound_card_facts
  ADD COLUMN might smallint CHECK (might >= 0),
  ADD COLUMN rarity text,
  ADD COLUMN rules_source text;

-- Most cards already loaded get them here. The source is each group's last accepted record and the
-- rules are facts_of's, which test_riftbound_card_facts.py holds this statement to. The record may be newer than the
-- acceptance: a load stores it for a card that it holds, or that the owner rejected. Such a record raised a catalog_review
-- row with a fingerprint other than the accepted card's, unless the card is held only because it changed after a rejection.
-- A card with either sign keeps null here until a load accepts it again. That takes in a card that was once held or flagged
-- and is accepted now, because nothing closes a review row: one load with --force fills those.
WITH record AS MATERIALIZED (
  SELECT g.group_id::text AS set_id, r->'key'->>'product_id' AS source_id, r->'card_types' AS card_types,
    btrim(r->'extended'->>'Might', space.characters) AS might, btrim(r->'extended'->>'Rarity', space.characters) AS rarity,
    r->>'description_html' AS rules, btrim(r->>'description_html', space.characters) AS trimmed_rules
  FROM riftbound_group_snapshot g CROSS JOIN LATERAL jsonb_array_elements(g.snapshot->'printings') r
    -- Every character Python's strip() takes off, which is what the loader trims a value by.
    CROSS JOIN (VALUES (E'\u0009\u000a\u000b\u000c\u000d\u001c\u001d\u001e\u001f\u0020\u0085\u00a0'
      '\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000')) AS space(characters)
)
UPDATE riftbound_card_facts f SET
  might = CASE WHEN record.might ~ '^0{1,2}$' AND NOT record.card_types ?| ARRAY['Unit', 'Champion Unit', 'Signature Unit'] THEN NULL
    WHEN record.might ~ '^[0-9]{1,2}$' THEN record.might::smallint END,
  rarity = CASE WHEN record.rarity NOT IN ('', 'None') THEN record.rarity END,
  rules_source = CASE WHEN record.trimmed_rules <> '' THEN record.rules END
FROM catalog_state s
JOIN catalog_generation_printing gp ON gp.generation_id = s.active_generation
JOIN record ON record.source_id = gp.source_id AND record.set_id = gp.set_id
WHERE f.printing_id = gp.printing_id
  AND NOT EXISTS (SELECT 1 FROM catalog_review v
    WHERE v.source_id = gp.source_id AND v.source_fingerprint <> gp.source_fingerprint)
  AND NOT EXISTS (SELECT 1 FROM riftbound_card_decision d WHERE d.source_id = gp.source_id AND d.decision = 'reject');
