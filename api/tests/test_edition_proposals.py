"""Editions proposed from TCGplayer price subtypes (#705): detection, the owner's decision and the next binding pass.

The catalog fixture is shaped like Delta Reign on production (2026-12-01): TCGdex lists one ``{type: normal}`` variant
per card. Heracross's product is sold as Normal and Reverse Holofoil (the set has no reverse holo Editions); Cacturne's
only as Holofoil and Reverse Holofoil, so its normal Edition binds nothing (``uncovered_variant``).
"""
import json
from uuid import uuid4

import pytest

from app.db import connect
from app.games.pokemon.catalog.catalog import variant_descriptors
from app.games.pokemon.catalog.review_settlement import settle_backlog
from app.games.pokemon.prices import price_binding, price_import
from app.games.pokemon.prices.catalog_targets import MATCHING, activate_rule
from app.games.pokemon.prices.edition_proposals import Edition, Proposal, propose
from app.games.pokemon.prices.prices import stored_edition_quotes
from test_catalog import reset_catalog
from test_catalog_metadata import Records, owner
from test_catalog_reconciliation import run
from test_missing_cards import request as signed
from test_price_import import Tcgcsv, price, product

NORMAL, HOLO, REVERSE = {"type": "normal", "size": "standard"}, {"type": "holo", "size": "standard"}, {"type": "reverse", "size": "standard"}
PRINTING = uuid4()
CACTURNE, HERACROSS = 727566, 727563
GROUP = 24831


# ---------------------------------------------------------------- propose (pure)


def edition(descriptor, product_id=1):
    return Edition(uuid4(), descriptor, product_id)


def shapes(proposals):
    return [(p.kind, p.product_id, p.sub_type_name, p.descriptor) for p in proposals]


def test_a_set_missing_reverse_holos_proposes_a_reverse_edition_on_the_same_product():
    normal = edition(NORMAL)
    proposals = propose(PRINTING, [normal], {1: frozenset({"Normal", "Reverse Holofoil"})})
    assert shapes(proposals) == [("add_edition", 1, "Reverse Holofoil", REVERSE)]
    assert proposals[0].edition_id == normal.id


def test_a_normal_edition_tcgplayer_sells_only_as_holofoil_is_corrected_and_gains_a_reverse():
    normal = edition(NORMAL)
    proposals = propose(PRINTING, [normal], {1: frozenset({"Holofoil", "Reverse Holofoil"})})
    assert shapes(proposals) == [("correct_finish", 1, "Holofoil", HOLO), ("add_edition", 1, "Reverse Holofoil", REVERSE)]
    assert {p.edition_id for p in proposals} == {normal.id}


def test_a_legacy_finish_descriptor_keeps_its_key_and_lookup_ids_are_set_aside():
    proposals = propose(PRINTING, [edition({"finish": "normal", "thirdParty": {"tcgplayer": 1}})],
                        {1: frozenset({"Normal", "Reverse Holofoil"})})
    assert shapes(proposals) == [("add_edition", 1, "Reverse Holofoil", {"finish": "reverse"})]


def test_a_correction_keeps_every_other_facet_of_the_descriptor():
    proposals = propose(PRINTING, [edition({"finish": "normal", "thirdParty": {"tcgplayer": 1}})],
                        {1: frozenset({"Holofoil", "Reverse Holofoil"})})
    assert shapes(proposals)[0] == ("correct_finish", 1, "Holofoil", {"finish": "holo", "thirdParty": {"tcgplayer": 1}})


@pytest.mark.parametrize("editions,offered", [
    # every offered subtype already has its Edition
    ([edition(NORMAL), edition(REVERSE)], {"Normal", "Reverse Holofoil"}),
    # the binding's own fallback already prices a normal Edition from a product's only Holofoil row
    ([edition(NORMAL)], {"Holofoil"}),
    # a reverse Edition exists but is not verified: mapping it is the metadata review's job, not a new Edition
    ([edition(NORMAL), edition(REVERSE, product_id=None)], {"Normal", "Reverse Holofoil"}),
    # an approved correction made the Edition holo, so it takes the Holofoil subtype itself
    ([edition(HOLO), edition(REVERSE)], {"Holofoil", "Reverse Holofoil"}),
    # a holo Edition exists but is not verified: correcting the normal one would make a second holo Edition
    ([edition(NORMAL), edition(HOLO, product_id=None), edition(REVERSE)], {"Holofoil", "Reverse Holofoil"}),
    # vintage subtypes are not proposed
    ([edition(HOLO)], {"Holofoil", "1st Edition Holofoil"}),
    # special Editions are never corrected or copied
    ([edition({"type": "normal", "size": "standard", "stamp": ["staff"]})], {"Holofoil", "Reverse Holofoil"}),
    ([edition({"label": "Unspecified Variant"})], {"Normal"}),
    # no product rows yet
    ([edition(NORMAL)], set()),
])
def test_nothing_is_proposed_without_a_clear_gap(editions, offered):
    assert propose(PRINTING, editions, {1: frozenset(offered)}) == []


def row(identity, shown=None):
    """An Edition row of the Printing as ``propose`` reads it: its identity and the descriptor it shows."""
    return {"descriptor_key": json.dumps(identity, sort_keys=True), "descriptor": shown or identity}


def test_an_addition_is_never_proposed_over_an_edition_row_the_printing_already_has():
    # An inactive reverse Edition (an earlier generation's, or one the owner withdrew) shows that finish, whatever
    # marketplace IDs its descriptor holds or however TCGdex wrote it; the rest of the set is still proposed.
    for reverse in (REVERSE, {**REVERSE, "thirdParty": {"cardmarket": 1}}, {"finish": "reverse"}):
        rows = [row(NORMAL), row(reverse)]
        assert propose(PRINTING, [edition(NORMAL)], {1: frozenset({"Normal", "Reverse Holofoil"})}, rows) == []
        assert shapes(propose(PRINTING, [edition(NORMAL)], {1: frozenset({"Holofoil", "Reverse Holofoil"})}, rows)) == [
            ("correct_finish", 1, "Holofoil", HOLO)]
    # Nor is a correction to a finish another Edition row shows: collectors would see holo twice.
    holo_row = [row(NORMAL), row({**HOLO, "thirdParty": {"tcgplayer": 2}})]
    assert shapes(propose(PRINTING, [edition(NORMAL)], {1: frozenset({"Holofoil", "Reverse Holofoil"})}, holo_row)) == [
        ("add_edition", 1, "Reverse Holofoil", REVERSE)]


def test_no_addition_takes_the_identity_of_a_corrected_edition():
    # Round 4, A f6: TCGplayer later sells the corrected Edition's old finish. A Normal Edition would need the key the
    # corrected Edition holds, so approving it could only fail; it is not proposed.
    corrected = edition(HOLO)
    rows = [row(NORMAL, HOLO), row(REVERSE)]
    assert propose(PRINTING, [corrected, edition(REVERSE)], {1: frozenset({"Normal", "Holofoil", "Reverse Holofoil"})},
                   rows) == []


@pytest.mark.parametrize("label", ["Reverse Holo", "Poke Ball Reverse", "Holo"])
def test_a_printing_with_a_labelled_edition_gets_no_proposal(label):
    # Round 4, B: a missing-card approval names its finish in words. Whatever finish the words name, proposals leave the
    # Printing to a person instead of guessing.
    rows = [row(NORMAL), row({"label": label})]
    assert propose(PRINTING, [edition(NORMAL)], {1: frozenset({"Normal", "Reverse Holofoil"})}, rows) == []
    # The Unspecified Variant names no finish.
    rows = [row(NORMAL), row({"kind": "unspecified", "label": "Unspecified Variant"})]
    assert shapes(propose(PRINTING, [edition(NORMAL)], {1: frozenset({"Normal", "Reverse Holofoil"})}, rows)) == [
        ("add_edition", 1, "Reverse Holofoil", REVERSE)]


def test_two_editions_that_could_take_one_subtype_get_no_correction_and_no_copy_beside_them():
    first, second = edition(NORMAL), edition({"type": "normal"})
    assert shapes(propose(PRINTING, [first, second], {1: frozenset({"Holofoil", "Reverse Holofoil"})})) == [
        ("add_edition", 1, "Reverse Holofoil", REVERSE)]


# ---------------------------------------------------------------- the owner's path, end to end


def delta_reign(number, name, product_id, keys):
    """A TCGdex card record as Delta Reign's were on 2026-12-01: one generated normal variant, the TCGplayer block on the card."""
    return {"id": f"me06-{number}", "name": name, "localId": number, "category": "Pokemon",
            "set": {"id": "me06", "name": "Delta Reign"},
            "variants": {"normal": True, "reverse": False, "holo": False, "firstEdition": False, "wPromo": False},
            "variants_detailed": [{"type": "normal", "size": "standard", "variantId": "generated"}],
            "thirdParty": {"tcgplayer": product_id},
            "pricing": {"tcgplayer": {"unit": "USD", "updated": "2026-11-30T16:33:48.440Z",
                                      **{key: {"productId": product_id, "marketPrice": 0.2} for key in keys}}}}


def caught_up(record, *variants):
    """``record`` once TCGdex lists ``variants`` (finish names, or whole variant entries) instead of its one normal variant."""
    record = json.loads(json.dumps(record))
    detailed = [{"type": item, "size": "standard", "variantId": f"generated-{item}"} if isinstance(item, str) else item
                for item in variants]
    record["variants_detailed"] = detailed
    record["variants"] = {**record["variants"], **{kind: any(item["type"] == kind for item in detailed)
                                                   for kind in ("normal", "reverse", "holo")}}
    return record


CACTURNE_RECORD = delta_reign("005", "Cacturne", CACTURNE, ("holofoil", "reverse-holofoil"))
HERACROSS_RECORD = delta_reign("001", "Heracross", HERACROSS, ("normal", "reverse-holofoil"))
SOURCE = Records(CACTURNE_RECORD, HERACROSS_RECORD)


def tcgcsv():
    fake = Tcgcsv()
    fake.groups = {GROUP: "ME06: Delta Reign"}
    fake.products = {GROUP: [product(CACTURNE, "Cacturne", "005/103", GROUP), product(HERACROSS, "Heracross", "001/103", GROUP)]}
    fake.prices = {GROUP: [price(CACTURNE, "Holofoil", 0.17), price(CACTURNE, "Reverse Holofoil", 0.29),
                           price(HERACROSS, "Normal", 0.1), price(HERACROSS, "Reverse Holofoil", 0.25)]}
    return fake


def without_pricing(record):
    """A Delta Reign card as TCGdex lists it before the card's TCGplayer block arrives: only its TCGplayer ID."""
    record = json.loads(json.dumps(record))
    record.pop("pricing")
    return record


BARE = Records(without_pricing(CACTURNE_RECORD), without_pricing(HERACROSS_RECORD))


@pytest.fixture(params=[SOURCE])
def world(monkeypatch, request):
    reset_catalog()
    user = owner()
    with connect() as conn:
        conn.execute("TRUNCATE tcgplayer_product, tcgplayer_price, price_import RESTART IDENTITY")
        conn.execute("UPDATE catalog_rule_state SET activation_id=NULL")
    with connect() as conn, conn.transaction():
        activate_rule(conn, MATCHING, 6, user, "https://example.org/rule", "Reviewed against the target")
    monkeypatch.setattr(price_import, "sleep", lambda seconds: None)
    run(request.param)
    import_prices()
    yield user
    with connect() as conn:
        conn.execute("TRUNCATE tcgplayer_product, tcgplayer_price, price_import RESTART IDENTITY")
        conn.execute("UPDATE catalog_rule_state SET activation_id=NULL")


def import_prices():
    """The daily price import: TCGCSV rows, then the binding pass."""
    with connect(autocommit=True) as conn:
        assert price_import.run(conn, tcgcsv().client(), force=True).outcome in ("imported", "unchanged")


def catalog():
    """Every Edition with its mapping and binding, keyed by (card, finish). Two Editions of one finish fail."""
    with connect() as conn:
        rows = conn.execute("""SELECT e.id,e.descriptor_key,e.descriptor,d.display_name,m.mapping_state,m.mapping_reason,
          m.mapping_basis,m.product_id,m.public_revision,b.sub_type_name,b.reason
          FROM catalog_edition e JOIN catalog_printing_display d ON d.printing_id=e.printing_id
          JOIN catalog_edition_metadata m ON m.edition_id=e.id LEFT JOIN edition_price_binding b ON b.edition_id=e.id""").fetchall()
    found = {}
    for row in rows:
        key = (row["display_name"], row["descriptor"]["type"])
        assert key not in found, f"two {key} Editions"
        found[key] = row
    return found


def priced():
    """(card, finish) -> (mapping state, mapping reason, bound subtype, quote amount) for every Edition."""
    rows = catalog()
    quotes = stored_edition_quotes([row["id"] for row in rows.values()])
    return {key: (row["mapping_state"], row["mapping_reason"], row["sub_type_name"],
                  quotes[row["id"]].amount if quotes[row["id"]].status == "quote" else None) for key, row in rows.items()}


APPROVED = {("Cacturne", "holo"): ("verified", None, "Holofoil", "0.17"),
            ("Cacturne", "reverse"): ("verified", None, "Reverse Holofoil", "0.29"),
            ("Heracross", "normal"): ("verified", None, "Normal", "0.1"),
            ("Heracross", "reverse"): ("verified", None, "Reverse Holofoil", "0.25")}


def pending_reviews():
    with connect() as conn:
        return [(row["source_id"], row["kind"]) for row in conn.execute(
            "SELECT source_id,kind FROM catalog_review WHERE status='pending' ORDER BY source_id,kind")]


def proposals(user, set_id="me06"):
    response = signed("GET", f"/api/admin/edition-proposals/sets/{set_id}", user)
    return response.json() if response.status_code == 200 else None


def decide(user, view, decision, keys=None, digest=None):
    return signed("POST", f"/api/admin/edition-proposals/sets/{view['set_id']}/decision", user,
                  {"decision": decision, "keys": keys or [item["key"] for item in view["proposals"]],
                   "evidence_digest": digest or view["evidence_digest"], "reason": "Checked against TCGplayer's listings"})


def approve_all(user):
    response = decide(user, proposals(user), "approve")
    assert response.status_code == 200, response.text
    price_binding.join_spawned_rebinds()
    import_prices()


def nothing_offered_again(user):
    return proposals(user) is None and signed("GET", "/api/admin/edition-proposals", user).json() == []


def test_the_owner_sees_each_sets_proposals_with_their_evidence(world):
    assert signed("GET", "/api/admin/edition-proposals", world).json() == [
        {"set_id": "me06", "set_name": "Delta Reign", "corrections": 1, "additions": 2}]
    view = proposals(world)
    assert [(p["name"], p["kind"], p["sub_type_name"], p["descriptor"]) for p in view["proposals"]] == [
        ("Heracross", "add_edition", "Reverse Holofoil", REVERSE),
        ("Cacturne", "correct_finish", "Holofoil", HOLO),
        ("Cacturne", "add_edition", "Reverse Holofoil", REVERSE)]
    cacturne = view["proposals"][1]
    assert cacturne["sibling_descriptor"] == NORMAL
    assert (cacturne["product_id"], cacturne["product_name"], cacturne["product_number"], cacturne["group_id"]) == (
        CACTURNE, "Cacturne", "005/103", GROUP)
    assert cacturne["offered"] == [{"sub_type_name": "Holofoil", "market_price": "0.170000"},
                                   {"sub_type_name": "Reverse Holofoil", "market_price": "0.290000"}]
    other = f"other-{uuid4()}"
    with connect() as conn:
        conn.execute("INSERT INTO inventory_owner(user_id) VALUES (%s)", (other,))
    assert signed("GET", "/api/admin/edition-proposals", other).status_code == 403
    assert signed("GET", "/api/admin/edition-proposals/sets/none", world).status_code == 404


def test_no_edition_is_created_or_priced_without_an_owner_decision(world):
    before = catalog()
    assert {key: (row["mapping_state"], row["sub_type_name"], row["reason"]) for key, row in before.items()} == {
        ("Cacturne", "normal"): ("verified", None, "uncovered_variant"),
        ("Heracross", "normal"): ("verified", "Normal", None)}
    run(SOURCE)
    import_prices()
    assert {key: (row["id"], row["sub_type_name"]) for key, row in catalog().items()} == {
        key: (row["id"], row["sub_type_name"]) for key, row in before.items()}
    with connect() as conn:
        assert conn.execute("SELECT count(*) AS n FROM edition_proposal_decision").fetchone()["n"] == 0


def test_approving_a_set_creates_and_corrects_editions_and_the_next_price_import_prices_them(world):
    before = catalog()
    view = proposals(world)
    response = decide(world, view, "approve")
    assert response.status_code == 200, response.text
    assert {key: response.json()[key] for key in ("corrected", "added", "rejected")} == {"corrected": 1, "added": 2, "rejected": 0}
    price_binding.join_spawned_rebinds()
    import_prices()
    after = catalog()
    # The corrected Edition keeps its id and identity (so its holdings stay put), now reads holo everywhere, is
    # republished, and is priced as the Holofoil.
    corrected = after["Cacturne", "holo"]
    assert (corrected["id"], corrected["descriptor_key"], corrected["descriptor"]) == (
        before["Cacturne", "normal"]["id"], before["Cacturne", "normal"]["descriptor_key"], HOLO)
    assert corrected["public_revision"] > before["Cacturne", "normal"]["public_revision"]
    assert {key: (row["mapping_state"], row["product_id"], row["sub_type_name"]) for key, row in after.items()} == {
        ("Cacturne", "holo"): ("verified", CACTURNE, "Holofoil"),
        ("Cacturne", "reverse"): ("verified", CACTURNE, "Reverse Holofoil"),
        ("Heracross", "normal"): ("verified", HERACROSS, "Normal"),
        ("Heracross", "reverse"): ("verified", HERACROSS, "Reverse Holofoil")}
    assert priced() == APPROVED
    # An added Edition is an owner-approved catalog Edition: the next catalog import keeps it, keeps it mapped and
    # raises no variant review.
    run(SOURCE)
    import_prices()
    again = catalog()
    assert {key: (row["id"], row["mapping_state"], row["mapping_basis"], row["sub_type_name"]) for key, row in again.items()} == {
        key: (row["id"], row["mapping_state"], row["mapping_basis"], row["sub_type_name"]) for key, row in after.items()}
    assert pending_reviews() == []
    with connect() as conn:
        assert conn.execute("""SELECT count(*) AS n FROM catalog_override o JOIN missing_card_report r ON r.id=o.report_id
          WHERE o.action='approve_edition' AND r.status='approved' AND r.reporter_id IS NULL""").fetchone()["n"] == 2
        assert conn.execute("""SELECT descriptor FROM edition_proposal_decision WHERE kind='correct_finish'""").fetchone()[
            "descriptor"] == HOLO
    assert nothing_offered_again(world)


def test_a_rejected_proposal_changes_nothing_and_stays_away(world):
    before = catalog()
    view = proposals(world)
    heracross = [item["key"] for item in view["proposals"] if item["name"] == "Heracross"]
    response = decide(world, view, "reject", keys=heracross)
    assert response.json()["rejected"] == 1 and response.json()["created_edition_ids"] == []
    run(SOURCE)
    import_prices()
    assert {key: row["id"] for key, row in catalog().items()} == {key: row["id"] for key, row in before.items()}
    assert [item["name"] for item in proposals(world)["proposals"]] == ["Cacturne", "Cacturne"]


def test_a_decision_binds_to_the_proposals_the_owner_was_shown(world):
    view = proposals(world)
    stale = decide(world, view, "approve", digest="0" * 64)
    assert (stale.status_code, stale.json()["detail"]["code"]) == (409, "PROPOSALS_CHANGED")
    unknown = decide(world, view, "approve", keys=["not-a-key"])
    assert (unknown.status_code, unknown.json()["detail"]["code"]) == (422, "UNKNOWN_PROPOSAL")
    # TCGplayer's subtypes moved after the owner looked: the decision is refused and nothing is written.
    with connect() as conn:
        conn.execute("DELETE FROM tcgplayer_price WHERE product_id=%s AND sub_type_name='Reverse Holofoil'", (HERACROSS,))
    moved = decide(world, view, "approve")
    assert (moved.status_code, moved.json()["detail"]["code"]) == (409, "PROPOSALS_CHANGED")
    with connect() as conn:
        assert conn.execute("SELECT count(*) AS n FROM edition_proposal_decision").fetchone()["n"] == 0
        assert conn.execute("SELECT count(*) AS n FROM catalog_edition").fetchone()["n"] == 2
    other = f"other-{uuid4()}"
    with connect() as conn:
        conn.execute("INSERT INTO inventory_owner(user_id) VALUES (%s)", (other,))
    assert decide(other, proposals(world), "approve").status_code == 403


def test_a_market_price_move_after_the_owner_looked_still_approves(world):
    # Finding 5: the digest covers what the decision changes (keys, kinds, descriptors, products, offered subtypes), not
    # the market prices the daily import moves.
    view = proposals(world)
    with connect() as conn:
        conn.execute("UPDATE tcgplayer_price SET market_price=market_price+0.01 WHERE product_id=%s", (HERACROSS,))
    response = decide(world, view, "approve")
    assert response.status_code == 200, response.text


def test_decisions_are_append_only(world):
    decide(world, proposals(world), "reject")
    with connect() as conn, pytest.raises(Exception, match="append-only"):
        conn.execute("UPDATE edition_proposal_decision SET decision='approved'")


# ---------------------------------------------------------------- later TCGdex imports keep the owner's decision


def test_tcgdex_listing_the_corrected_finish_keeps_the_owners_editions(world):
    # Finding 1: TCGdex later lists Cacturne as holo and reverse, as TCGplayer sells it.
    approve_all(world)
    run(SOURCE)
    import_prices()
    before = {key: row["id"] for key, row in catalog().items()}
    run(Records(caught_up(CACTURNE_RECORD, "holo", "reverse"), HERACROSS_RECORD))
    import_prices()
    assert pending_reviews() == []
    assert {key: row["id"] for key, row in catalog().items()} == before
    assert priced() == APPROVED
    assert nothing_offered_again(world)
    run(Records(caught_up(CACTURNE_RECORD, "holo", "reverse"), HERACROSS_RECORD))
    import_prices()
    assert (pending_reviews(), priced()) == ([], APPROVED)


def test_tcgdex_listing_normal_holo_and_reverse_sends_the_printing_to_a_person(world):
    # Finding 1: the normal variant TCGdex adds beside holo is the corrected Edition's own identity. That is a physical
    # conflict for a person; the import still completes and no Edition gains a second generation row.
    approve_all(world)
    before = {key: row["id"] for key, row in catalog().items()}
    run(Records(caught_up(CACTURNE_RECORD, "normal", "holo", "reverse"), HERACROSS_RECORD))
    assert pending_reviews() == [("me06-005", "variant_ambiguity")]
    assert {key: row["id"] for key, row in catalog().items()} == before
    with connect() as conn:
        assert conn.execute("""SELECT count(*) AS n FROM catalog_generation_edition ge JOIN catalog_state s
          ON s.active_generation=ge.generation_id WHERE ge.active""").fetchone()["n"] == 4


def test_tcgdex_listing_the_added_reverse_with_its_own_marketplace_ids_keeps_one_edition(world):
    # Finding 2: as hgss2-82 is listed today, the reverse variant carries thirdParty.tcgplayer itself.
    approve_all(world)
    run(SOURCE)
    import_prices()
    before = {key: row["id"] for key, row in catalog().items()}
    reverse = {"type": "reverse", "size": "standard", "variantId": "generated-reverse", "thirdParty": {"tcgplayer": HERACROSS}}
    run(Records(CACTURNE_RECORD, caught_up(HERACROSS_RECORD, "normal", reverse)))
    import_prices()
    assert {key: row["id"] for key, row in catalog().items()} == before
    assert (pending_reviews(), priced()) == ([], APPROVED)


@pytest.mark.parametrize("stale_imports", [0, 1, 2], ids=["next_import", "one_import_late", "two_imports_late"])
def test_tcgdex_listing_the_added_reverse_later_keeps_the_owners_mapping(world, stale_imports):
    # Finding 3: until TCGdex lists the variant, the owner's Edition has no source candidate; that is no evidence
    # against the owner's mapping and no baseline for it either.
    approve_all(world)
    for _ in range(stale_imports):
        run(SOURCE)
        import_prices()
        assert priced() == APPROVED
    before = {key: row["id"] for key, row in catalog().items()}
    listed = Records(CACTURNE_RECORD, caught_up(HERACROSS_RECORD, "normal", "reverse"))
    run(listed)
    import_prices()
    assert {key: row["id"] for key, row in catalog().items()} == before
    assert (pending_reviews(), priced()) == ([], APPROVED)
    run(listed)
    import_prices()
    assert priced() == APPROVED


def test_a_candidate_naming_another_product_leaves_the_owners_mapping_as_the_owner_made_it(world):
    # The owner owns an Edition they approved: only an owner action changes its mapping (ADR 0027).
    approve_all(world)
    other = {"type": "reverse", "size": "standard", "variantId": "generated-reverse",
             "pricing": {"tcgplayer": {"unit": "USD", "reverse-holofoil": {"productId": 999001, "marketPrice": 1}}}}
    run(Records(CACTURNE_RECORD, caught_up(HERACROSS_RECORD, "normal", other)))
    import_prices()
    assert catalog()["Heracross", "reverse"]["product_id"] == HERACROSS
    assert (pending_reviews(), priced()) == ([], APPROVED)


def test_an_inactive_edition_with_a_proposed_descriptor_does_not_block_the_set(world):
    # Finding 4: an earlier generation's reverse Edition of Heracross, no longer active, holds the proposed key.
    with connect() as conn:
        printing = conn.execute("SELECT printing_id FROM catalog_printing_display WHERE display_name='Heracross'").fetchone()["printing_id"]
        edition_id = conn.execute("INSERT INTO catalog_edition(printing_id,descriptor_key,descriptor) VALUES (%s,%s,%s) RETURNING id",
                                  (printing, json.dumps(REVERSE, sort_keys=True), json.dumps(REVERSE))).fetchone()["id"]
        conn.execute("""INSERT INTO catalog_generation_edition(generation_id,edition_id,printing_id,active)
          SELECT active_generation,%s,%s,false FROM catalog_state WHERE singleton""", (edition_id, printing))
    view = proposals(world)
    assert [(item["name"], item["kind"]) for item in view["proposals"]] == [
        ("Cacturne", "correct_finish"), ("Cacturne", "add_edition")]
    response = decide(world, view, "approve")
    assert response.status_code == 200, response.text
    assert nothing_offered_again(world)


# ---------------------------------------------------------------- the owner owns what the owner approved (ADR 0027)


def listed(kind, tcgplayer=None, cardmarket=None):
    """A TCGdex variant with the marketplace IDs TCGdex lists inside it."""
    ids = {key: value for key, value in (("tcgplayer", tcgplayer), ("cardmarket", cardmarket)) if value is not None}
    return {"type": kind, "size": "standard", "variantId": f"generated-{kind}", "thirdParty": ids}


def ids():
    return {key: row["id"] for key, row in catalog().items()}


def active_editions(name):
    with connect() as conn:
        return [row["descriptor"] for row in conn.execute("""SELECT e.descriptor FROM catalog_edition e
          JOIN catalog_printing_display d ON d.printing_id=e.printing_id JOIN catalog_generation_edition ge ON ge.edition_id=e.id
          JOIN catalog_state s ON s.active_generation=ge.generation_id WHERE d.display_name=%s AND ge.active""", (name,))]


@pytest.mark.parametrize("world", [BARE], indirect=True, ids=["card_level_ids"])
@pytest.mark.parametrize("catch_up", ["plain", "marketplace_ids", "block_arrives"])
def test_a1_owner_editions_keep_their_mapping_on_a_set_with_only_card_level_ids(world, catch_up):
    # A1: TCGdex lists the owner's variants with no pricing block, only the card's or the variant's TCGplayer ID.
    approve_all(world)
    before = ids()
    assert priced() == APPROVED
    records = {
        "plain": Records(caught_up(without_pricing(CACTURNE_RECORD), "holo", "reverse"),
                         caught_up(without_pricing(HERACROSS_RECORD), "normal", "reverse")),
        "marketplace_ids": Records(
            caught_up(without_pricing(CACTURNE_RECORD), listed("holo", CACTURNE), listed("reverse", CACTURNE)),
            caught_up(without_pricing(HERACROSS_RECORD), listed("normal", HERACROSS), listed("reverse", HERACROSS))),
        "block_arrives": SOURCE}[catch_up]
    for _ in range(2):
        run(records)
        import_prices()
        assert (ids(), pending_reviews(), priced()) == (before, [], APPROVED)


@pytest.mark.parametrize("variants", [
    (listed("normal", CACTURNE), listed("holo", CACTURNE), listed("reverse", CACTURNE)),
    (listed("normal", cardmarket=11), "holo", "reverse"),
    (listed("normal", cardmarket=11), "holo"),
    ("normal", "holo"),
], ids=["all_with_ids", "old_finish_with_ids", "old_finish_with_ids_and_holo", "old_finish_and_holo"])
def test_a2_tcgdex_listing_the_old_finish_beside_the_corrected_one_goes_to_a_person(world, variants):
    # A2: whatever marketplace IDs the old finish carries, it is a physical conflict, and no Edition is created.
    approve_all(world)
    before = ids()
    run(Records(caught_up(CACTURNE_RECORD, *variants), HERACROSS_RECORD))
    import_prices()
    assert pending_reviews() == [("me06-005", "variant_ambiguity")]
    assert (ids(), priced()) == (before, APPROVED)


def test_a3_an_added_edition_whose_variant_tcgdex_drops_again_keeps_its_mapping(world):
    approve_all(world)
    before = ids()
    for variants in (("normal", "reverse"), (), ("normal", "reverse"), ()):
        run(Records(CACTURNE_RECORD, caught_up(HERACROSS_RECORD, *variants) if variants else HERACROSS_RECORD))
        import_prices()
        assert (ids(), pending_reviews(), priced()) == (before, [], APPROVED), variants


TWIN = 727999


def test_a3_an_added_edition_beside_thirdparty_twins_keeps_its_mapping(world, monkeypatch):
    # A3 on a Printing whose holo variants only their marketplace IDs tell apart (ADR 0026's twins).
    def twin(*variants):
        record = delta_reign("050", "Twin", TWIN, ("holofoil", "reverse-holofoil"))
        record.pop("thirdParty")
        record["variants_detailed"] = list(variants)
        return record

    original = tcgcsv

    def with_twin():
        fake = original()
        fake.products[GROUP].append(product(TWIN, "Twin", "050/103", GROUP))
        fake.prices[GROUP] += [price(TWIN, "Holofoil", 1.5), price(TWIN, "Reverse Holofoil", 2.5)]
        return fake
    monkeypatch.setitem(globals(), "tcgcsv", with_twin)
    a = {"type": "holo", "size": "standard", "variantId": "a", "thirdParty": {"cardmarket": 828209}}
    b = {"type": "holo", "size": "standard", "variantId": "b", "thirdParty": {"tcgplayer": TWIN, "cardmarket": 825969}}
    reverse = {"type": "reverse", "size": "standard", "variantId": "r", "thirdParty": {"tcgplayer": TWIN, "cardmarket": 7}}
    run(Records(CACTURNE_RECORD, HERACROSS_RECORD, twin(a, b)))
    import_prices()
    approve_all(world)
    with connect() as conn:
        def twins():
            return sorted((row["descriptor_key"], row["id"], row["mapping_state"], row["mapping_reason"]) for row in conn.execute(
                """SELECT e.id,e.descriptor_key,m.mapping_state,m.mapping_reason FROM catalog_edition e
                JOIN catalog_printing p ON p.id=e.printing_id JOIN catalog_edition_metadata m ON m.edition_id=e.id
                WHERE p.source_id='me06-050'"""))
        approved = twins()
        # Twin a has no TCGplayer ID, so only b and the owner's reverse are mapped.
        assert sorted(row[2:] for row in approved) == [("unverified", "rule_failed"), ("verified", None), ("verified", None)]
        assert pending_reviews() == []
        for variants in ((a, b, reverse), (a, b), (a, b, reverse)):
            run(Records(CACTURNE_RECORD, HERACROSS_RECORD, twin(*variants)))
            import_prices()
            assert (twins(), pending_reviews()) == (approved, []), len(variants)


def test_a4_an_addition_is_never_proposed_beside_an_edition_row_that_presents_its_finish(world):
    # A4: an earlier TCGdex reverse Edition of Heracross with marketplace IDs, no longer active.
    with connect() as conn:
        printing = conn.execute("SELECT printing_id FROM catalog_printing_display WHERE display_name='Heracross'").fetchone()["printing_id"]
        old = {**REVERSE, "thirdParty": {"cardmarket": 1}}
        edition_id = conn.execute("INSERT INTO catalog_edition(printing_id,descriptor_key,descriptor) VALUES (%s,%s,%s) RETURNING id",
                                  (printing, json.dumps(old, sort_keys=True), json.dumps(old))).fetchone()["id"]
        conn.execute("""INSERT INTO catalog_generation_edition(generation_id,edition_id,printing_id,active)
          SELECT active_generation,%s,%s,false FROM catalog_state WHERE singleton""", (edition_id, printing))
    assert [(item["name"], item["kind"]) for item in proposals(world)["proposals"]] == [
        ("Cacturne", "correct_finish"), ("Cacturne", "add_edition")]
    approve_all(world)
    run(Records(CACTURNE_RECORD, caught_up(HERACROSS_RECORD, "normal", listed("reverse", HERACROSS, 2))))
    assert len([value for value in active_editions("Heracross") if value["type"] == "reverse"]) == 1




def active(name):
    """{finish: (Edition id, mapping state, mapping reason, bound subtype)} for a card's active Editions."""
    with connect() as conn:
        rows = conn.execute("""SELECT e.id,e.descriptor,m.mapping_state,m.mapping_reason,b.sub_type_name FROM catalog_edition e
          JOIN catalog_printing_display d ON d.printing_id=e.printing_id JOIN catalog_generation_edition ge ON ge.edition_id=e.id
          JOIN catalog_state s ON s.active_generation=ge.generation_id JOIN catalog_edition_metadata m ON m.edition_id=e.id
          LEFT JOIN edition_price_binding b ON b.edition_id=e.id WHERE d.display_name=%s AND ge.active""", (name,)).fetchall()
    found = {}
    for row in rows:
        assert row["descriptor"]["type"] not in found, f"two active {row['descriptor']['type']} Editions of {name}"
        found[row["descriptor"]["type"]] = (row["id"], row["mapping_state"], row["mapping_reason"], row["sub_type_name"])
    return found


def test_a4_the_owners_edition_takes_its_variant_before_an_inactive_edition_with_the_same_facets(world):
    # A4, the import's side: an inactive Edition presents the owner's finish (an earlier generation's, made before the
    # owner's decision), and TCGdex lists that finish with marketplace IDs. The variant is the owner's Edition.
    approve_all(world)
    before = active("Heracross")
    with connect() as conn:
        printing = conn.execute("SELECT printing_id FROM catalog_printing_display WHERE display_name='Heracross'").fetchone()["printing_id"]
        old = {**REVERSE, "thirdParty": {"cardmarket": 1}}
        edition_id = conn.execute("INSERT INTO catalog_edition(printing_id,descriptor_key,descriptor) VALUES (%s,%s,%s) RETURNING id",
                                  (printing, json.dumps(old, sort_keys=True), json.dumps(old))).fetchone()["id"]
        conn.execute("""INSERT INTO catalog_generation_edition(generation_id,edition_id,printing_id,active)
          SELECT active_generation,%s,%s,false FROM catalog_state WHERE singleton""", (edition_id, printing))
    run(Records(CACTURNE_RECORD, caught_up(HERACROSS_RECORD, "normal", listed("reverse", HERACROSS, 2))))
    import_prices()
    assert (active("Heracross"), pending_reviews()) == (before, [])


def test_b1_a_missing_card_edition_with_the_finish_a_corrected_edition_shows_is_a_possible_duplicate(world):
    approve_all(world)
    with connect() as conn:
        printing = conn.execute("SELECT printing_id FROM catalog_printing_display WHERE display_name='Cacturne'").fetchone()["printing_id"]
    for descriptor in (HOLO, {**HOLO, "thirdParty": {"cardmarket": 3}}, NORMAL):
        begun = signed("POST", "/api/admin/missing-card-reports", world,
                       {"kind": "edition", "printing_id": str(printing), "descriptor": descriptor,
                        "evidence_url": f"https://www.tcgplayer.com/product/{CACTURNE}", "note": "Seen on TCGplayer"})
        assert begun.status_code in (200, 201), begun.text
        decided = signed("POST", f"/api/admin/missing-card-reports/{begun.json()['id']}/decision", world,
                         {"decision": "approve", "reason": "Seen on TCGplayer"})
        assert (decided.status_code, decided.json().get("detail", {}).get("code")) == (409, "POSSIBLE_DUPLICATE"), descriptor
    assert set(active("Cacturne")) == {"holo", "reverse"}


DHELMISE, REBEL_CLASH = 213073, 2626
FINISH_KEYS = {"normal": "normal", "holo": "holofoil", "reverse": "reverse-holofoil"}


def dhelmise(full_block):
    """swsh2-3 as TCGdex lists it: three variants, each with its finish's entry, or (since 2026) the whole block."""
    def variant(kind):
        keys = FINISH_KEYS.values() if full_block else (FINISH_KEYS[kind],)
        return {"type": kind, "size": "standard", "variantId": f"v-{kind}",
                "pricing": {"tcgplayer": {"unit": "USD", **{key: {"productId": DHELMISE, "marketPrice": 1} for key in keys}}}}
    return {"id": "swsh2-3", "name": "Dhelmise", "localId": "3", "category": "Pokemon",
            "set": {"id": "swsh2", "name": "Rebel Clash"}, "variants_detailed": [variant(kind) for kind in FINISH_KEYS]}


def test_b2_settlement_releases_a_candidate_conflict_whose_block_names_its_own_product(world, monkeypatch):
    # B2: production's 18 Editions quarantined candidate_conflict before #705, each block repeating its own product.
    original = tcgcsv

    def with_dhelmise():
        fake = original()
        fake.groups[REBEL_CLASH] = "SWSH02: Rebel Clash"
        fake.products[REBEL_CLASH] = [product(DHELMISE, "Dhelmise", "003/192", REBEL_CLASH)]
        fake.prices[REBEL_CLASH] = [price(DHELMISE, "Normal", 0.11), price(DHELMISE, "Holofoil", 0.22),
                                    price(DHELMISE, "Reverse Holofoil", 0.33)]
        return fake
    monkeypatch.setitem(globals(), "tcgcsv", with_dhelmise)
    run(Records(CACTURNE_RECORD, HERACROSS_RECORD, dhelmise(False)))
    import_prices()
    assert {kind: row[1:] for kind, row in active("Dhelmise").items()} == {
        "normal": ("verified", None, "Normal"), "holo": ("verified", None, "Holofoil"),
        "reverse": ("verified", None, "Reverse Holofoil")}
    with connect() as conn:
        conn.execute("""UPDATE catalog_edition_metadata m SET mapping_state='quarantined',mapping_reason='candidate_conflict'
          FROM catalog_edition e JOIN catalog_printing p ON p.id=e.printing_id WHERE e.id=m.edition_id AND p.source_id='swsh2-3'""")
    run(Records(CACTURNE_RECORD, HERACROSS_RECORD, dhelmise(True)))
    assert {row[2] for row in active("Dhelmise").values()} == {"candidate_conflict"}
    result = settle_backlog(world, apply=True, out=lambda line: None)
    assert result["actions"] == {"default_accepted": 3}
    import_prices()
    assert {kind: row[1:] for kind, row in active("Dhelmise").items()} == {
        "normal": ("verified", None, "Normal"), "holo": ("verified", None, "Holofoil"),
        "reverse": ("verified", None, "Reverse Holofoil")}


def test_b2_settlement_keeps_a_candidate_conflict_whose_block_names_another_product(world):
    run(Records(CACTURNE_RECORD, HERACROSS_RECORD, dhelmise(False)))
    with connect() as conn:
        conn.execute("""UPDATE catalog_edition_metadata m SET mapping_state='quarantined',mapping_reason='candidate_conflict'
          FROM catalog_edition e JOIN catalog_printing p ON p.id=e.printing_id WHERE e.id=m.edition_id AND p.source_id='swsh2-3'""")
    record = dhelmise(True)
    for item in record["variants_detailed"]:
        item["pricing"]["tcgplayer"] = {key: {"productId": 999002} for key in FINISH_KEYS.values()}
    run(Records(CACTURNE_RECORD, HERACROSS_RECORD, record))
    settle_backlog(world, apply=True, out=lambda line: None)
    assert {row[1:3] for row in active("Dhelmise").values()} == {("quarantined", "candidate_conflict")}


def test_b3_a_correction_moves_the_catalog_revision(world):
    view = proposals(world)
    with connect() as conn:
        before = conn.execute("SELECT revision FROM catalog_state").fetchone()["revision"]
    response = decide(world, view, "approve", keys=[item["key"] for item in view["proposals"] if item["kind"] == "correct_finish"])
    assert response.status_code == 200, response.text
    price_binding.join_spawned_rebinds()
    with connect() as conn:
        assert conn.execute("SELECT revision FROM catalog_state").fetchone()["revision"] > before


def test_b4_a_one_product_block_naming_another_printings_product_is_a_duplicate_mapping(world):
    def card(source_id, name, number, block):
        return {"id": source_id, "name": name, "localId": number, "category": "Pokemon", "set": {"id": "swsh2", "name": "Rebel Clash"},
                "variants_detailed": [{"type": "normal", "size": "standard", "variantId": "v",
                                       "pricing": {"tcgplayer": {"unit": "USD", **block}}}]}
    other = card("swsh2-4", "Other", "4", {"normal": {"productId": 555, "marketPrice": 1}})
    run(Records(CACTURNE_RECORD, HERACROSS_RECORD, other, card("swsh2-5", "Mine", "5", {"normal": {"productId": 444}})))
    run(Records(CACTURNE_RECORD, HERACROSS_RECORD, other,
                card("swsh2-5", "Mine", "5", {"normal": {"productId": 555}, "reverse-holofoil": {"productId": 555}})))
    with connect() as conn:
        row = conn.execute("""SELECT m.mapping_state,m.mapping_reason,m.product_id FROM catalog_edition_metadata m
          JOIN catalog_edition e ON e.id=m.edition_id JOIN catalog_printing p ON p.id=e.printing_id WHERE p.source_id='swsh2-5'""").fetchone()
    assert (row["mapping_state"], row["mapping_reason"], row["product_id"]) == ("quarantined", "duplicate_mapping", 444)


# ---------------------------------------------------------------- round 4: one ordered claim rule (ADR 0027)


def edition_rows(name):
    """Every Edition row of a card: (shown descriptor, active now, owned, mapping state, bound subtype)."""
    with connect() as conn:
        return sorted(((json.dumps(row["descriptor"], sort_keys=True), row["active"], row["owned"], row["mapping_state"],
                        row["sub_type_name"]) for row in conn.execute("""SELECT e.descriptor,ge.active,m.mapping_state,b.sub_type_name,
          EXISTS (SELECT 1 FROM edition_proposal_decision d WHERE d.edition_id=e.id AND d.decision='approved') AS owned
          FROM catalog_edition e JOIN catalog_printing_display d ON d.printing_id=e.printing_id
          LEFT JOIN catalog_generation_edition ge ON ge.edition_id=e.id
            AND ge.generation_id=(SELECT active_generation FROM catalog_state WHERE singleton)
          LEFT JOIN catalog_edition_metadata m ON m.edition_id=e.id LEFT JOIN edition_price_binding b ON b.edition_id=e.id
          WHERE d.display_name=%s""", (name,))), key=str)


def printing_of(name):
    with connect() as conn:
        return conn.execute("SELECT printing_id FROM catalog_printing_display WHERE display_name=%s", (name,)).fetchone()["printing_id"]


def filler(n):
    return {"id": f"fill-{n}", "name": f"Filler {n}", "localId": str(n), "category": "Pokemon",
            "set": {"id": "fill", "name": "Filler"}, "variants": {"normal": True, "holo": False, "reverse": False}}


FILLERS = [filler(n) for n in range(1, 131)]


def flags_only(record, **flags):
    """``record`` as TCGdex lists a card with no ``variants_detailed``: its variant flags only."""
    record = json.loads(json.dumps(record))
    record.pop("variants_detailed")
    record["variants"] = {"normal": False, "reverse": False, "holo": False, "firstEdition": False, "wPromo": False, **flags}
    return record


def no_variants(record, how):
    record = json.loads(json.dumps(record))
    if how == "keys_gone":
        record.pop("variants_detailed")
        record.pop("variants")
    else:
        record["variants_detailed"] = []
        record["variants"] = {key: False for key in record["variants"]}
    return record


def with_cacturne_normal(monkeypatch):
    """TCGplayer now also sells Cacturne as Normal, the finish the owner corrected away."""
    original = tcgcsv

    def fake():
        value = original()
        value.prices[GROUP].append(price(CACTURNE, "Normal", 0.05))
        return value
    monkeypatch.setitem(globals(), "tcgcsv", fake)


def test_the_owners_editions_claim_by_identity_then_finish_then_old_finish():
    """``owner_claims``' order, as the import sees it (ADR 0027)."""
    corrected = {"type": "normal", "size": "standard", "thirdParty": {"tcgplayer": 2}}
    shows = {**corrected, "type": "holo"}
    owned = {json.dumps(corrected, sort_keys=True): shows}
    twin = {"type": "normal", "size": "standard", "thirdParty": {"cardmarket": 1}}
    # A f5: the corrected Edition's identity is exactly one variant, so its twin stays the twin's Edition.
    assert variant_descriptors({"variants_detailed": [twin, corrected]}, [twin], [], owned) == ([twin], False)
    # A f2: the flags path's finishes are the finishes Editions show.
    for flag in ("holo", "normal"):
        assert variant_descriptors({"variants": {flag: True}}, [], [], owned) == ([], False)
    # A f6b: an owned Edition that shows normal claims the normal variant, not the identity of the corrected one.
    owned[json.dumps(NORMAL, sort_keys=True)] = NORMAL
    assert variant_descriptors({"variants_detailed": [corrected]}, [], [], owned) == ([], False)
    assert variant_descriptors({"variants_detailed": [corrected, shows]}, [], [], owned) == ([], False)
    # TCGdex lists the old finish beside the corrected one, and nothing else shows it: a person decides.
    del owned[json.dumps(NORMAL, sort_keys=True)]
    assert variant_descriptors({"variants_detailed": [corrected, shows]}, [], [], owned)[1] is True


def test_c1_settlement_keeps_a_conflict_whose_block_names_a_second_product(world, monkeypatch):
    # Round 4, B finding 1: only a block that names the Edition's own product, and no other, is released.
    original = tcgcsv

    def with_dhelmise():
        fake = original()
        fake.groups[REBEL_CLASH] = "SWSH02: Rebel Clash"
        fake.products[REBEL_CLASH] = [product(DHELMISE, "Dhelmise", "003/192", REBEL_CLASH)]
        fake.prices[REBEL_CLASH] = [price(DHELMISE, "Normal", 0.11), price(DHELMISE, "Holofoil", 0.22),
                                    price(DHELMISE, "Reverse Holofoil", 0.33)]
        return fake
    monkeypatch.setitem(globals(), "tcgcsv", with_dhelmise)
    run(Records(CACTURNE_RECORD, HERACROSS_RECORD, dhelmise(False)))
    import_prices()
    assert {row[1:3] for row in active("Dhelmise").values()} == {("verified", None)}
    mixed = dhelmise(True)
    for item in mixed["variants_detailed"]:
        item["pricing"]["tcgplayer"]["reverse-holofoil"] = {"productId": 999002, "marketPrice": 1}
    run(Records(CACTURNE_RECORD, HERACROSS_RECORD, mixed))
    settle_backlog(world, apply=True, out=lambda line: None)
    assert {row[1:3] for row in active("Dhelmise").values()} == {("quarantined", "candidate_conflict")}


def test_c2_a_printing_with_a_labelled_missing_card_edition_gets_no_proposal(world):
    # Round 4, B finding 2: the missing-card screens send {label: ...} descriptors (web/src/games/pokemon/owner/MissingQueue.tsx).
    begun = signed("POST", "/api/admin/missing-card-reports", world,
                   {"kind": "edition", "printing_id": str(printing_of("Heracross")), "descriptor": {"label": "Reverse Holo"},
                    "evidence_url": "https://www.tcgplayer.com/product/1", "note": "Seen"})
    assert begun.status_code in (200, 201), begun.text
    decided = signed("POST", f"/api/admin/missing-card-reports/{begun.json()['id']}/decision", world,
                     {"decision": "approve", "reason": "Seen"})
    assert decided.status_code == 200, decided.text
    view = proposals(world)
    assert [(item["name"], item["sub_type_name"]) for item in view["proposals"]] == [
        ("Cacturne", "Holofoil"), ("Cacturne", "Reverse Holofoil")]
    assert decide(world, view, "approve").status_code == 200


@pytest.mark.parametrize("approve", [True, False], ids=["owned", "not_owned"])
def test_c3_a_returning_printing_gets_its_owned_editions_back(world, approve):
    # Round 4, A f1: TCGdex drops Cacturne for one import (under the 1% gate), then lists it again.
    if approve:
        approve_all(world)
    run(Records(CACTURNE_RECORD, HERACROSS_RECORD, *FILLERS))
    import_prices()
    before = edition_rows("Cacturne")
    run(Records(HERACROSS_RECORD, *FILLERS))
    import_prices()
    assert {row[1] for row in edition_rows("Cacturne")} == {False}
    for _ in range(2):
        run(Records(CACTURNE_RECORD, HERACROSS_RECORD, *FILLERS))
        import_prices()
        assert edition_rows("Cacturne") == before


@pytest.mark.parametrize("flags", [{"normal": True}, {"holo": True, "reverse": True}], ids=["old_finish", "owned_finishes"])
def test_c4_a_flags_only_record_is_claimed_by_the_owned_editions(world, flags):
    # Round 4, A f2: TCGdex lists Cacturne by its flags only. {finish: holo} is the finish the corrected Edition shows,
    # {finish: normal} the one it was created with.
    approve_all(world)
    before = edition_rows("Cacturne")
    for _ in range(2):
        run(Records(flags_only(CACTURNE_RECORD, **flags), HERACROSS_RECORD))
        import_prices()
        assert (edition_rows("Cacturne"), pending_reviews()) == (before, [])


@pytest.mark.parametrize("approve", [True, False], ids=["owned", "not_owned"])
@pytest.mark.parametrize("how", ["keys_gone", "empty_list_flags_false"])
def test_c5_tcgdex_dropping_every_variant_goes_to_a_person_and_creates_no_edition(world, approve, how):
    # Round 4, A f4: whether or not the owner approved Cacturne's Editions, they stay as they were and no Unspecified
    # Edition is created. (The import quarantines a TCGdex Edition's mapping for the review; the owner's keep theirs.)
    if approve:
        approve_all(world)
    before = edition_rows("Cacturne")
    run(Records(no_variants(CACTURNE_RECORD, how), HERACROSS_RECORD))
    import_prices()
    assert pending_reviews() == [("me06-005", "variant_ambiguity")]
    after = edition_rows("Cacturne")
    if not approve:
        after, before = [row[:3] for row in after], [row[:3] for row in before]
    assert after == before


def test_c6_tcgplayer_selling_the_corrected_finish_again_offers_nothing_undecidable(world, monkeypatch):
    # Round 4, A f6: a Normal Edition would take the corrected Edition's identity (its key), so it is not proposed, and
    # unchanged imports stay quiet.
    approve_all(world)
    before = edition_rows("Cacturne")
    with_cacturne_normal(monkeypatch)
    import_prices()
    assert nothing_offered_again(world)
    for _ in range(2):
        run(SOURCE)
        import_prices()
        assert (edition_rows("Cacturne"), pending_reviews()) == (before, [])


IDS_WORLD = Records(caught_up(CACTURNE_RECORD, listed("normal", CACTURNE)), HERACROSS_RECORD)


@pytest.mark.parametrize("world", [IDS_WORLD], indirect=True, ids=["variant_lists_its_tcgplayer_id"])
def test_c6_a_normal_addition_beside_a_corrected_edition_keeps_imports_quiet(world, monkeypatch):
    # Round 4, A f6b: the Normal Edition shows normal, so it claims TCGdex's normal variant; the corrected Edition
    # claims by its identity only while no owned Edition shows that finish. No two owned Editions claim one variant.
    approve_all(world)
    with_cacturne_normal(monkeypatch)
    import_prices()
    view = proposals(world)
    assert [(item["name"], item["kind"], item["descriptor"]) for item in view["proposals"]] == [
        ("Cacturne", "add_edition", NORMAL)]
    approve_all(world)
    after = edition_rows("Cacturne")
    assert [row[4] for row in after] == ["Holofoil", "Normal", "Reverse Holofoil"]
    caught_up_ids = Records(caught_up(CACTURNE_RECORD, listed("normal", CACTURNE), listed("holo", CACTURNE),
                                      listed("reverse", CACTURNE)), HERACROSS_RECORD)
    for records in (IDS_WORLD, IDS_WORLD, caught_up_ids, caught_up_ids):
        run(records)
        import_prices()
        assert (edition_rows("Cacturne"), pending_reviews()) == (after, [])


def test_c7_correcting_one_thirdparty_twin_leaves_an_unchanged_import_quiet(world, monkeypatch):
    # Round 4, A f5: the corrected twin's identity is exactly one variant, so it claims that one and not its twin.
    def twin(*variants):
        record = delta_reign("050", "Twin", TWIN, ("holofoil", "reverse-holofoil"))
        record.pop("thirdParty")
        record["variants_detailed"] = list(variants)
        return record
    original = tcgcsv

    def with_twin():
        fake = original()
        fake.products[GROUP].append(product(TWIN, "Twin", "050/103", GROUP))
        fake.prices[GROUP] += [price(TWIN, "Holofoil", 1.5), price(TWIN, "Reverse Holofoil", 2.5)]
        return fake
    monkeypatch.setitem(globals(), "tcgcsv", with_twin)
    a = {"type": "normal", "size": "standard", "variantId": "a", "thirdParty": {"cardmarket": 828209}}
    b = {"type": "normal", "size": "standard", "variantId": "b", "thirdParty": {"tcgplayer": TWIN, "cardmarket": 825969}}
    records = Records(CACTURNE_RECORD, HERACROSS_RECORD, twin(a, b))
    run(records)
    import_prices()
    assert [(item["kind"], item["sub_type_name"]) for item in proposals(world)["proposals"] if item["name"] == "Twin"] == [
        ("correct_finish", "Holofoil"), ("add_edition", "Reverse Holofoil")]
    approve_all(world)
    before = edition_rows("Twin")
    for _ in range(2):
        run(records)
        import_prices()
        assert (edition_rows("Twin"), pending_reviews()) == (before, [])


# ---------------------------------------------------------------- round 5


def returning(card, how):
    """``card``'s record as TCGdex lists it again after dropping it, in a shape that sends the Printing to a person."""
    record = json.loads(json.dumps(CACTURNE_RECORD if card == "Cacturne" else HERACROSS_RECORD))
    if how == "ambiguous_claim":
        return caught_up(record, "normal", "holo", "reverse")
    if how == "no_variant":
        return no_variants(record, "keys_gone")
    record["variants_detailed"][0]["newFacet"] = "x"
    return record


@pytest.mark.parametrize("card,how,approve", [("Cacturne", "ambiguous_claim", True), ("Cacturne", "no_variant", True),
                                              ("Heracross", "new_facet", True), ("Heracross", "new_facet", False)],
                         ids=["ambiguous_claim", "no_variant", "new_facet", "new_facet_not_owned"])
def test_d1_a_printing_returning_for_review_gets_its_owned_editions_back(world, card, how, approve):
    # Round 5, finding 1: TCGdex drops a card for one import, then lists it in a shape a person must review. The owner's
    # Editions are active again with their mappings once TCGdex lists it plainly, as TCGdex Editions are active again.
    if approve:
        approve_all(world)
    others = [record for record in (CACTURNE_RECORD, HERACROSS_RECORD) if record["name"] != card]
    full = Records(CACTURNE_RECORD, HERACROSS_RECORD, *FILLERS)

    def shown():
        # A TCGdex Edition's mapping is the review's to settle; the owner's never changes.
        return [row if row[2] else row[:3] for row in edition_rows(card)]
    run(full)
    import_prices()
    before = shown()
    for records in (Records(*others, *FILLERS), Records(returning(card, how), *others, *FILLERS)):
        run(records)
        import_prices()
    for _ in range(2):
        run(full)
        import_prices()
        assert shown() == before


SECOND_PRODUCT = 728001


@pytest.mark.parametrize("second", [REVERSE, {**NORMAL, "thirdParty": {"cardmarket": 1}}], ids=["reverse", "misfiled"])
def test_d2_one_decision_proposes_each_finish_once_per_printing(second):
    # Round 5, finding 2: a Printing whose two Editions are verified to two products, each sold as Holofoil and Reverse
    # Holofoil. Correcting the normal Edition to holo makes the Printing's holo Edition, so nothing else becomes holo.
    first = edition(NORMAL, 1)
    shown = shapes(propose(PRINTING, [first, edition(second, 2)],
                           {1: frozenset({"Holofoil", "Reverse Holofoil"}), 2: frozenset({"Holofoil", "Reverse Holofoil"})},
                           [row(NORMAL), row(second)]))
    holo = [proposal for proposal in shown if proposal[3]["type"] == "holo"]
    assert holo == [("correct_finish", 1, "Holofoil", HOLO)]


def test_d2_two_products_of_one_printing_get_one_holo_edition(world, monkeypatch):
    original = tcgcsv

    def with_second_product():
        fake = original()
        fake.products[GROUP].append(product(SECOND_PRODUCT, "Cacturne (Reverse Holo)", "005/103", GROUP))
        fake.prices[GROUP] += [price(SECOND_PRODUCT, "Holofoil", 0.5), price(SECOND_PRODUCT, "Reverse Holofoil", 0.6)]
        return fake
    monkeypatch.setitem(globals(), "tcgcsv", with_second_product)
    record = json.loads(json.dumps(CACTURNE_RECORD))
    record["variants_detailed"].append({"type": "reverse", "size": "standard", "variantId": "rev", "pricing": {
        "tcgplayer": {"unit": "USD", "reverse-holofoil": {"productId": SECOND_PRODUCT, "marketPrice": 0.6}}}})
    run(Records(record, HERACROSS_RECORD))
    import_prices()
    approve_all(world)
    holo = [row for row in edition_rows("Cacturne") if json.loads(row[0])["type"] == "holo"]
    assert [row[1] for row in holo] == [True]


def test_d2_approval_refuses_a_second_edition_showing_one_finish(world, monkeypatch):
    # However the proposals were made, approving them never gives a Printing two Editions that show the same finish.
    from app.games.pokemon.prices import edition_proposals

    def doubled(printing_id, editions, offered, rows=()):
        found = propose(printing_id, editions, offered, rows)
        return found + [Proposal("add_edition", printing_id, SECOND_PRODUCT, "Holofoil", item.edition_id, HOLO)
                        for item in found if item.kind == "correct_finish"]
    monkeypatch.setattr(edition_proposals, "propose", doubled)
    before = edition_rows("Cacturne")
    response = decide(world, proposals(world), "approve")
    assert response.status_code == 409, response.text
    assert response.json()["detail"]["code"] == "PROPOSALS_CHANGED"
    assert edition_rows("Cacturne") == before
