-- What each Riftbound product costs (#1006, ADR 0030): TCGplayer's market price in USD, as TCGCSV republishes it. The daily
-- card load writes these rows and never deletes one, so a product the source stops listing keeps its last price.
--
--   source_id  the TCGplayer product id, as in catalog_printing.source_id. A card held for review has its rows here too.
--   finish     the finish the SOURCE names in the price row, never the finish of a Card Edition. The source prices a Metal
--              card as Normal or Foil, so 'metal' is never stored here.
--
-- An earlier release runs with both tables in place and ignores them.
CREATE TABLE riftbound_price (
  source_id text NOT NULL CHECK (source_id ~ '^[1-9][0-9]{0,18}$'),
  finish text NOT NULL CHECK (finish IN ('normal', 'foil')),
  market_price numeric(18,6) CHECK (market_price > 0),               -- null: listed, with no market price
  seen_at timestamptz NOT NULL,
  source_updated_at timestamptz NOT NULL,
  PRIMARY KEY (source_id, finish)
);
CREATE TABLE riftbound_price_state (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  source_updated_at timestamptz,             -- the last publish whose price step ended without code 5. Null before the first
  enabled boolean NOT NULL DEFAULT true      -- the off switch, scripts/riftbound_prices.py. No row means off
);
INSERT INTO riftbound_price_state DEFAULT VALUES;
