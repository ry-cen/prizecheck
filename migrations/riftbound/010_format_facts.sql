-- What a Format check needs and #883's facts don't have (#959): a card's tags, whether it is Unique, and whether the source
-- recorded its Domain. Null means not recorded, so a check reads the fact as unknown and never as "none".
--
--   domains_recorded  true: `domains` is the card's, and an empty one means it has no Domain. Otherwise it isn't known.
--   tags              champion and region tags together. Empty: the source says it has none.
--   is_unique         whether its rules text has the Unique keyword.
--
-- #883's filters don't read these columns. An earlier release doesn't write them, so a card it adds reads as unknown and a
-- card it changes keeps the values from before. After going back to this release, load the cards with --force.
ALTER TABLE riftbound_card_facts
  ADD COLUMN domains_recorded boolean,
  ADD COLUMN tags text[],
  ADD COLUMN is_unique boolean;

-- Cards already loaded get them here, as in 007_card_facts.sql: from each group's last accepted record, by facts_of's rules,
-- which test_riftbound_card_facts.py holds this statement to. The record may be newer than the acceptance: a load stores it
-- for a card that it holds, or that the owner rejected. Such a record raised a catalog_review row with a fingerprint other
-- than the accepted card's, unless the card is held only because it changed after a rejection. A card with either sign keeps
-- null here until a load accepts it again. 007_card_facts.sql read its card type from the same record, so a check trusts
-- card_types only where domains_recorded is not null.
WITH record AS MATERIALIZED (
  SELECT g.group_id::text AS set_id, r->'key'->>'product_id' AS source_id, r->'domains' AS domains, r->'tags' AS tags,
    field.domain AS domain_field, field.tag AS tag_field, btrim(field.description, space.characters) AS rules_text,
    space.characters
  FROM riftbound_group_snapshot g CROSS JOIN LATERAL jsonb_array_elements(g.snapshot->'printings') r
    -- A field the source gives twice says nothing: nobody knows which value is the card's.
    CROSS JOIN LATERAL (
      SELECT CASE WHEN count(*) FILTER (WHERE e->>0 = 'Domain') = 1 THEN min(e->>1) FILTER (WHERE e->>0 = 'Domain') END AS domain,
        CASE WHEN count(*) FILTER (WHERE e->>0 = 'Tag') = 1 THEN min(e->>1) FILTER (WHERE e->>0 = 'Tag') END AS tag,
        CASE WHEN count(*) FILTER (WHERE e->>0 = 'Description') = 1
          THEN min(e->>1) FILTER (WHERE e->>0 = 'Description') END AS description
      FROM jsonb_array_elements(r->'extended_entries') e
    ) field
    -- Every character Python's strip() takes off.
    CROSS JOIN (VALUES (E'\u0009\u000a\u000b\u000c\u000d\u001c\u001d\u001e\u001f\u0020\u0085\u00a0'
      '\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000')) AS space(characters)
)
UPDATE riftbound_card_facts f SET
  -- The source writes None for no value. A value with a separator the loader doesn't know was kept whole, so it names no
  -- Domain or tag.
  domains_recorded = coalesce(btrim(domain_field, characters) = 'None'
    OR record.domains <> '[]' AND domain_field !~ '[,/|&+\n\t]', false),
  tags = CASE WHEN btrim(tag_field, characters) = 'None' OR record.tags <> '[]' AND tag_field !~ '[,/|&+\n\t]'
    THEN ARRAY(SELECT DISTINCT v COLLATE "C" FROM jsonb_array_elements_text(record.tags) v ORDER BY 1) END,
  is_unique = CASE WHEN rules_text ~* '\[unique\]' THEN true
    WHEN coalesce(rules_text, '') <> '' AND rules_text !~* 'unique' THEN false END
FROM catalog_state s
JOIN catalog_generation_printing gp ON gp.generation_id = s.active_generation
JOIN record ON record.source_id = gp.source_id AND record.set_id = gp.set_id
WHERE f.printing_id = gp.printing_id
  AND NOT EXISTS (SELECT 1 FROM catalog_review v
    WHERE v.source_id = gp.source_id AND v.source_fingerprint <> gp.source_fingerprint)
  AND NOT EXISTS (SELECT 1 FROM riftbound_card_decision d WHERE d.source_id = gp.source_id AND d.decision = 'reject');
