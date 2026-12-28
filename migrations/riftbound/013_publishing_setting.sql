-- Whether collectors can publish Riftbound Decks and anyone can open the published ones (#1084, ADR 0032).
--
-- One setting turns publishing on and off (scripts/riftbound_publishing.py). It starts off. No row reads as off. Public pages
-- never read this row: the script copies it into the public card file, which is what they read.
--
-- An earlier release runs with the table in place and ignores it.
CREATE TABLE riftbound_publishing_setting (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  enabled boolean NOT NULL DEFAULT false
);
INSERT INTO riftbound_publishing_setting DEFAULT VALUES;
