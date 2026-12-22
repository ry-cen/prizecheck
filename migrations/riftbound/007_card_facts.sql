-- What a collector filters Riftbound cards by (#883): Card Type, Domain, Energy Cost and Power Cost, one row per Printing.
--
-- The catalog writer replaces a card's row whenever a load accepts the card, by app.games.riftbound.catalog.normalize's
-- facts_of. A null cost means the source gives the card none. It is keyed by the Printing, not by the generation, so any
-- read that has a Printing can join it. A Printing with no row has no known facts.

CREATE TABLE riftbound_card_facts (
  printing_id uuid PRIMARY KEY REFERENCES catalog_printing(id),
  card_types text[] NOT NULL,
  domains text[] NOT NULL,
  energy_cost smallint CHECK (energy_cost >= 0),
  power_cost smallint CHECK (power_cost >= 0)
);

-- Cards already loaded get their facts here, so a host needs no reload. The source is each group's last accepted record
-- (riftbound_group_snapshot) and the rules are facts_of's, which test_riftbound_card_facts.py holds this statement to.
-- A card held for review keeps its accepted name and number, but its record here may be newer than that acceptance; the
-- next load that accepts the card writes its row again.
WITH record AS MATERIALIZED (
  SELECT g.group_id::text AS set_id, r->'key'->>'product_id' AS source_id,
    ARRAY(SELECT DISTINCT v COLLATE "C" FROM jsonb_array_elements_text(r->'card_types') v ORDER BY 1) AS card_types,
    ARRAY(SELECT DISTINCT v COLLATE "C" FROM jsonb_array_elements_text(r->'domains') v ORDER BY 1) AS domains,
    btrim(r->>'energy_cost', space.characters) AS energy, btrim(r->>'power_cost', space.characters) AS power
  FROM riftbound_group_snapshot g CROSS JOIN LATERAL jsonb_array_elements(g.snapshot->'printings') r
    -- Every character Python's strip() takes off, which is what the loader trims a cost by.
    CROSS JOIN (VALUES (E'\u0009\u000a\u000b\u000c\u000d\u001c\u001d\u001e\u001f\u0020\u0085\u00a0'
      '\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000')) AS space(characters)
), card AS (
  SELECT *, card_types <> '{}' AND card_types <@ ARRAY['Rune', 'Legend', 'Battlefield'] AS statless FROM record
)
INSERT INTO riftbound_card_facts (printing_id, card_types, domains, energy_cost, power_cost)
SELECT gp.printing_id, card.card_types, card.domains,
  CASE WHEN statless AND energy = '0' THEN NULL WHEN energy ~ '^[0-9]{1,2}$' THEN energy::smallint END,
  CASE WHEN statless AND power = '0' THEN NULL WHEN power ~ '^[0-9]{1,2}$' THEN power::smallint
    WHEN NOT statless AND coalesce(power, '') IN ('', 'None') AND energy ~ '^[0-9]{1,2}$' THEN 0 END
FROM catalog_state s
JOIN catalog_generation_printing gp ON gp.generation_id = s.active_generation
JOIN card ON card.source_id = gp.source_id AND card.set_id = gp.set_id;
