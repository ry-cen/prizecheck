-- The cards held for review now, and what the owner decided about held cards (#945).
--
-- catalog_review keeps every question a load ever raised and never closes one. riftbound_held_card is the present state: a
-- load replaces the rows of each set it reads, and a set it could not read keeps its rows. A Printing is held now when a row
-- names it in printing_id; the Catalog then still shows the card as it was last accepted. printing_id is null for a held
-- card that is not in the Catalog, or that loads from another set's listing. A card that the source stops listing is kept
-- in the Catalog and is not held. The table is empty until the first load after this migration.

CREATE TABLE riftbound_held_card (
  source_id text NOT NULL,
  group_id integer NOT NULL CHECK (group_id > 0),
  printing_id uuid REFERENCES catalog_printing(id),
  reasons text[] NOT NULL CHECK (cardinality(reasons) > 0),
  card_sha256 text NOT NULL CHECK (card_sha256 ~ '^[0-9a-f]{64}$'),
  card jsonb NOT NULL CHECK (jsonb_typeof(card) = 'object'),
  PRIMARY KEY (source_id, group_id)
);

CREATE INDEX riftbound_held_card_printing ON riftbound_held_card(printing_id);

-- What the card behind a Card Identity's evidence says, so a load can name and show what another card has different. It is null
-- for evidence stored before this migration until a load finds that card again.
ALTER TABLE riftbound_identity_evidence ADD COLUMN reading jsonb CHECK (jsonb_typeof(reading) = 'object');

-- The owner's latest decision about a card in a set. It counts for the card exactly as it was shown (card_sha256), and an acceptance
-- only for the reasons it was then held for. The catalog writer applies it on every load that can read the set.
CREATE TABLE riftbound_card_decision (
  source_id text NOT NULL,
  group_id integer NOT NULL CHECK (group_id > 0),
  decision text NOT NULL CHECK (decision IN ('accept', 'reject')),
  card_sha256 text NOT NULL CHECK (card_sha256 ~ '^[0-9a-f]{64}$'),
  reasons text[] NOT NULL CHECK (cardinality(reasons) > 0),
  card jsonb NOT NULL CHECK (jsonb_typeof(card) = 'object'),
  note text NOT NULL CHECK (btrim(note) <> ''),
  decided_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (source_id, group_id)
);
