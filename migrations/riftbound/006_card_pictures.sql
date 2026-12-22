-- Riftbound's card pictures are TCGplayer's, linked and never copied (#935, ADR 0020 amendment).
--
-- A Printing with a TCGCSV product id that fits TCGplayer's picture address gets an address under Riftbound's own route,
-- /api/riftbound/art/{printing_id}/{size} (app.games.riftbound.art). Every other Printing keeps no art. A Printing's
-- product id never changes, so the address carries no version. low_image_url holds the route address too, as a reviewed
-- Edition picture's does in Pokémon (migration 163): the shared reads build image_url from it.
--
-- One setting turns every picture off (scripts/riftbound_pictures.py). It is a row and not an environment variable, so it
-- needs no host file, applies to the next read and lets the reads say there is no picture. No row reads as off.

CREATE TABLE riftbound_picture_setting (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  enabled boolean NOT NULL DEFAULT true
);

INSERT INTO riftbound_picture_setting DEFAULT VALUES;

CREATE OR REPLACE VIEW catalog_printing_art AS
SELECT p.id AS printing_id, NULL::text AS tcgdex_url, art.address || 'small' AS low_image_url,
  art.address || 'large' AS high_image_url, art.address || 'small' AS small_art_url, art.address || 'large' AS large_art_url,
  NULL::text AS art_version, NULL::text AS large_upgrade_url, NULL::text AS stored_upgrade_url
FROM catalog_printing p
LEFT JOIN LATERAL (
  SELECT '/api/riftbound/art/' || p.id || '/' AS address
  WHERE p.source = 'tcgcsv' AND p.source_id ~ '^[1-9][0-9]{0,8}$'
    AND (SELECT enabled FROM riftbound_picture_setting)
) art ON true;

CREATE OR REPLACE VIEW catalog_edition_art AS
SELECT e.id AS edition_id, e.printing_id AS printing_id, NULL::jsonb AS linked_art, false AS art_scoped, false AS art_withheld,
  NULL::text AS art_set_id, NULL::text AS art_number, art.low_image_url, art.high_image_url, NULL::text AS stored_upgrade_url,
  false AS reference_only, art.small_art_url, art.large_art_url
FROM catalog_edition e JOIN catalog_printing_art art ON art.printing_id = e.printing_id;
