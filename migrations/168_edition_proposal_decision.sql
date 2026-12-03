-- Owner decisions on Editions proposed from TCGplayer price subtypes (#705). Proposals themselves are derived on every
-- read from the catalog and the TCGCSV rows; only the owner's decision is stored. One decision per proposal key
-- (Printing, product, subtype), so a retried decision cannot apply twice and a rejection keeps the proposal away.
-- descriptor is the descriptor proposed:
--   correct_finish: edition_id is the Edition whose finish the owner reviewed, descriptor its corrected descriptor. An
--                   approval rewrote catalog_edition.descriptor to it; descriptor_key, the Edition's identity, is
--                   unchanged (ADR 0027). This row is the audit, the Edition row the state.
--   add_edition:    descriptor is the proposed Edition; an approval names the Edition it created (an owner-approved
--                   missing-card report and catalog override, report_id) in edition_id.
-- An Edition an approved row names is owner-approved (catalog_targets.OWNER_APPROVED): the owner owns it. The import
-- carries it and takes the TCGdex variant that shows its finish as that Edition, and nothing but an owner action
-- changes its mapping (ADR 0027).
CREATE TABLE edition_proposal_decision (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 kind text NOT NULL CHECK(kind IN ('correct_finish','add_edition')),
 decision text NOT NULL CHECK(decision IN ('approved','rejected')),
 printing_id uuid NOT NULL REFERENCES catalog_printing(id),
 product_id bigint NOT NULL CHECK(product_id>0),
 sub_type_name text NOT NULL CHECK(length(sub_type_name) BETWEEN 1 AND 60),
 edition_id uuid REFERENCES catalog_edition(id),
 descriptor jsonb NOT NULL,
 report_id uuid REFERENCES missing_card_report(id),
 evidence jsonb NOT NULL,
 reason text NOT NULL CHECK(length(reason) BETWEEN 1 AND 2000),
 reviewer_id text NOT NULL REFERENCES inventory_owner(user_id),
 reviewed_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(printing_id,product_id,sub_type_name),
 CHECK(kind<>'correct_finish' OR (edition_id IS NOT NULL AND report_id IS NULL)),
 CHECK((kind='add_edition' AND decision='approved')=(report_id IS NOT NULL)),
 CHECK(kind<>'add_edition' OR (decision='approved')=(edition_id IS NOT NULL)));
CREATE TRIGGER edition_proposal_decision_append_only BEFORE UPDATE OR DELETE ON edition_proposal_decision
 FOR EACH ROW EXECUTE FUNCTION catalog_append_only();
-- catalog_targets.OWNER_APPROVED asks this for every Edition the import and the mapping refresh read.
CREATE INDEX edition_proposal_decision_approved ON edition_proposal_decision(edition_id) WHERE decision='approved';
