"""Which Card Edition a TCGdex variant is when TCGdex adds or changes the variant's marketplace IDs (ADR 0026, #706).

The records copy the shapes of production cards whose Editions TCGdex's thirdParty rollout quarantined: sm3-1 and
bw7-1 gained IDs, base2-17 and svp-162 had them changed, and bw11-100, 30th-001 and sm3-148 changed physically.
sv10-096 is one of the four Printings that list two variants with the same physical facets.
"""
import json

import pytest

from app.games.pokemon.catalog import catalog
from app.games.pokemon.catalog.review_settlement import settle_backlog
from app.games.pokemon.prices.catalog_targets import MATCHING, MATCHING_RULES, activate_rule
from app.main import connect
from test_catalog import reset_catalog
from test_catalog_metadata import Records, owner
from test_catalog_reconciliation import run, shown
from test_holdings import call
from test_metadata_reviews import OWNER, decide, edition_row, evidence, price_store, published, spawned  # noqa: F401

QUOTE_KEY = {"normal": "normal", "reverse": "reverse-holofoil", "holo": "holofoil"}


@pytest.fixture(autouse=True)
def matching_rule():
    reset_catalog()
    with connect() as conn, conn.transaction():
        activate_rule(conn, MATCHING, max(MATCHING_RULES), owner(), "https://example.org/rule", "Reviewed against the target")
    yield
    with connect() as conn:
        conn.execute("UPDATE catalog_rule_state SET activation_id=NULL")


def variant(kind, product, third_party=None, **facets):
    """One TCGdex variant whose own TCGplayer block names ``product``."""
    entry = {"type": kind, "size": "standard", **facets, "variantId": f"{kind}-{product}",
             "pricing": {"tcgplayer": {"unit": "USD", "updated": "2026-11-30T16:33:43Z",
                                       QUOTE_KEY[kind]: {"productId": product, "marketPrice": 0.25}}}}
    if third_party is not None:
        entry["thirdParty"] = third_party
    return entry


def card(number, *variants):
    return {"id": f"vi-{number}", "name": "Furret", "localId": str(number), "category": "Pokemon",
            "set": {"id": "swsh3", "name": "Darkness Ablaze"}, "variants_detailed": list(variants)}


def editions(number):
    with connect() as conn:
        return conn.execute("""SELECT e.id,e.descriptor_key,e.descriptor,m.mapping_state,m.mapping_reason,m.product_id,
          ge.active FROM catalog_edition e JOIN catalog_printing p ON p.id=e.printing_id
          JOIN catalog_edition_metadata m ON m.edition_id=e.id
          LEFT JOIN catalog_generation_edition ge ON ge.edition_id=e.id
            AND ge.generation_id=(SELECT active_generation FROM catalog_state)
          WHERE p.source_id=%s ORDER BY e.descriptor_key""", (f"vi-{number}",)).fetchall()


def reviews(number):
    with connect() as conn:
        return [(row["kind"], row["status"]) for row in conn.execute(
            "SELECT kind,status FROM catalog_review WHERE source_id=%s ORDER BY created_at", (f"vi-{number}",))]


def states(number):
    return [(row["mapping_state"], row["mapping_reason"]) for row in editions(number)]


def same_editions(before, after):
    return [(row["id"], row["descriptor_key"]) for row in before] == [(row["id"], row["descriptor_key"]) for row in after]


def test_a_variant_that_gains_marketplace_ids_keeps_its_verified_edition():
    # sm3-1: both variants gain thirdParty. bw7-1: the one stored variant gains it and a reverse variant appears.
    run(Records(card(1, variant("normal", 101), variant("reverse", 101)), card(2, variant("normal", 102))))
    first, second = editions(1), editions(2)
    assert states(1) == [("verified", None)] * 2 and states(2) == [("verified", None)]
    ids = lambda product: {"cardmarket": product + 5000, "tcgplayer": product}
    run(Records(card(1, variant("normal", 101, ids(101)), variant("reverse", 101, ids(101))),
                card(2, variant("normal", 102, ids(102)), variant("reverse", 102, ids(102)))))
    assert reviews(1) == reviews(2) == []
    assert same_editions(first, editions(1)) and states(1) == [("verified", None)] * 2
    normal = next(row for row in editions(2) if row["descriptor"]["type"] == "normal")
    assert (normal["id"], normal["descriptor_key"], normal["mapping_state"]) == (second[0]["id"], second[0]["descriptor_key"], "verified")
    assert sorted(row["descriptor"]["type"] for row in editions(2)) == ["normal", "reverse"]
    assert all(row["active"] for row in editions(2))


def test_an_edition_stored_with_marketplace_ids_follows_their_change():
    # base2-17: TCGdex changes the stored Edition's Cardmarket ID. svp-162: it changes the TCGplayer ID.
    run(Records(card(3, variant("normal", 103, {"cardmarket": 273798, "tcgplayer": 103}))))
    stored = editions(3)
    assert [row["descriptor"]["thirdParty"] for row in stored] == [{"cardmarket": 273798, "tcgplayer": 103}]
    assert states(3) == [("verified", None)]

    run(Records(card(3, variant("normal", 103, {"cardmarket": 273814, "tcgplayer": 103}))))
    assert reviews(3) == [] and same_editions(stored, editions(3))
    assert [(row["mapping_state"], row["product_id"]) for row in editions(3)] == [("verified", 103)]

    # A changed TCGplayer ID is a changed candidate (ADR 0025): the active rule verifies the Edition again.
    run(Records(card(3, variant("normal", 903, {"cardmarket": 273814, "tcgplayer": 903}))))
    assert reviews(3) == [] and same_editions(stored, editions(3))
    assert [(row["mapping_state"], row["product_id"]) for row in editions(3)] == [("verified", 903)]
    with connect() as conn:
        assert [row["action"] for row in conn.execute(
            "SELECT action FROM catalog_auto_settlement WHERE edition_id=%s", (stored[0]["id"],))] == ["default_accepted"]


@pytest.mark.parametrize("changed", [
    variant("holo", 104, {"cardmarket": 281251, "tcgplayer": 104}),  # bw11-100: normal became holo
    variant("normal", 104, {"cardmarket": 907607, "tcgplayer": 104}, stamp=["30th-anniversary"]),  # 30th-001: a stamp
    variant("normal", 104, {"cardmarket": 299546, "tcgplayer": 104}, foil="rainbow"),  # sm3-148: a foil
], ids=["finish", "stamp", "foil"])
def test_a_physical_change_still_goes_to_a_person(changed):
    run(Records(card(4, variant("normal", 104))))
    stored = editions(4)
    assert states(4) == [("verified", None)]
    run(Records(card(4, changed)))
    assert reviews(4) == [("variant_ambiguity", "pending")]
    assert same_editions(stored, editions(4)) and states(4) == [("quarantined", "physical_conflict")]


def test_physical_twins_keep_their_own_editions():
    # sv10-096 lists two holo variants told apart only by their marketplace IDs. They stay two Editions, matched
    # exactly, while a sibling that gains marketplace IDs is still recognised.
    twins = (variant("holo", 105, {"cardmarket": 828209}), variant("holo", 106, {"tcgplayer": 106, "cardmarket": 825969}))
    run(Records(card(5, variant("normal", 107), *twins)))
    stored = editions(5)
    assert len(stored) == 3
    run(Records(card(5, variant("normal", 107, {"tcgplayer": 107}), *twins)))
    assert reviews(5) == [] and same_editions(stored, editions(5))
    assert all(row["active"] for row in editions(5))

    # A twin whose IDs change is no longer provably the same Edition as either stored twin: a person decides.
    run(Records(card(5, variant("normal", 107, {"tcgplayer": 107}), twins[0],
                     variant("holo", 106, {"tcgplayer": 106, "cardmarket": 999999}))))
    assert reviews(5) == [("variant_ambiguity", "pending")] and same_editions(stored, editions(5))


def exact_descriptors_only(variants, stored, settled=(), owned=None):
    """How the importer matched variants to Editions before ADR 0026: equal descriptors, thirdParty included."""
    keys = [json.dumps(catalog.source_descriptor(item), sort_keys=True) for item in variants]
    return {key: keys.index(key) for key in (json.dumps(value, sort_keys=True) for value in (*stored, *settled))
            if keys.count(key) == 1}


def test_the_next_import_and_settlement_release_reviews_the_old_importer_opened(monkeypatch):
    stored = (card(6, variant("normal", 108), variant("reverse", 108)),  # sm3-1
              card(7, variant("normal", 109, {"cardmarket": 273798, "tcgplayer": 109})),  # base2-17
              card(8, variant("normal", 110)))  # bw11-100
    live = (card(6, variant("normal", 108, {"tcgplayer": 108}), variant("reverse", 108, {"tcgplayer": 108})),
            card(7, variant("normal", 109, {"cardmarket": 273814, "tcgplayer": 109})),
            card(8, variant("holo", 110, {"tcgplayer": 110})))
    run(Records(*stored))
    assert [states(number) for number in (6, 7, 8)] == [[("verified", None)] * 2, [("verified", None)], [("verified", None)]]

    # The 2026-11-09 pull, through the old importer: every card is held for review and loses its price.
    monkeypatch.setattr(catalog, "editions_of", exact_descriptors_only, raising=False)
    run(Records(*live))
    monkeypatch.undo()
    assert [reviews(number) for number in (6, 7, 8)] == [[("variant_ambiguity", "pending")]] * 3
    assert {state for number in (6, 7, 8) for state in states(number)} == {("quarantined", "physical_conflict")}

    run(Records(*live))
    assert reviews(6) == reviews(7) == [("variant_ambiguity", "stale")]
    assert reviews(8) == [("variant_ambiguity", "pending")]
    # Imports never lift a quarantine (ADR 0025); the owner's settlement command does.
    assert {state for number in (6, 7) for state in states(number)} == {("quarantined", "physical_conflict")}

    result = settle_backlog(owner(), apply=True, out=lambda line: None)
    assert result["actions"] == {"released": 3} and result["skipped"] == 0
    assert states(6) == [("verified", None)] * 2 and states(7) == [("verified", None)]
    assert states(8) == [("quarantined", "physical_conflict")] and reviews(8) == [("variant_ambiguity", "pending")]


def bound_owner():
    with connect() as conn:
        return conn.execute("SELECT user_id FROM owner_binding").fetchone()["user_id"]


def approve_missing_edition(number, descriptor):
    """A collector reports an Edition TCGdex does not list, and the owner approves it."""
    with connect() as conn:
        printing = conn.execute("SELECT id FROM catalog_printing WHERE source_id=%s", (f"vi-{number}",)).fetchone()["id"]
        conn.execute("INSERT INTO inventory_owner(user_id) VALUES ('vi-reporter') ON CONFLICT DO NOTHING")
    made = call("POST", "/api/missing-card-reports", "vi-reporter", {"kind": "edition", "printing_id": str(printing),
                "descriptor": descriptor, "evidence_url": "https://example.org/reverse"})
    assert made.status_code == 201, made.text
    decided = call("POST", f"/api/admin/missing-card-reports/{made.json()['id']}/decision", bound_owner(),
                   {"decision": "approve", "reason": "Card in hand", "evidence_url": "https://example.org/reverse"})
    assert decided.status_code == 200, decided.text
    return decided.json()["approved_edition_id"]


def test_an_owner_approved_edition_does_not_hide_the_listed_edition_with_its_facets(monkeypatch):
    # A collector's missing reverse is approved, then TCGdex lists the reverse with marketplace IDs as its own Edition.
    run(Records(card(20, variant("normal", 120))))
    approved = approve_missing_edition(20, {"type": "reverse", "size": "standard"})
    monkeypatch.setattr(catalog, "editions_of", exact_descriptors_only, raising=False)
    run(Records(card(20, variant("normal", 120), variant("reverse", 121, {"cardmarket": 1, "tcgplayer": 121}))))
    monkeypatch.undo()
    stored = editions(20)
    assert len(stored) == 3 and reviews(20) == []

    # TCGdex changes only the listed reverse's Cardmarket ID.
    run(Records(card(20, variant("normal", 120), variant("reverse", 121, {"cardmarket": 2, "tcgplayer": 121}))))
    assert reviews(20) == [] and same_editions(stored, editions(20))
    listed = next(row for row in editions(20) if "thirdParty" in row["descriptor"])
    assert (listed["mapping_state"], listed["product_id"]) == ("verified", 121)
    assert all(row["active"] for row in editions(20))
    assert str(next(row["id"] for row in editions(20) if row["descriptor"] == {"type": "reverse", "size": "standard"})) == approved


def test_a_replaced_twin_does_not_hide_its_survivor():
    # sv10-096: two holo variants told apart only by marketplace IDs. TCGdex drops one, and the owner replaces it.
    duplicate = variant("holo", 105, {"cardmarket": 828209})
    kept = variant("holo", 106, {"tcgplayer": 106, "cardmarket": 825969})
    run(Records(card(5, variant("normal", 107), duplicate, kept)))
    run(Records(card(5, variant("normal", 107), kept)))
    assert reviews(5) == [("variant_ambiguity", "pending")]
    user = bound_owner()
    with connect() as conn:
        review = conn.execute("SELECT id FROM catalog_review WHERE source_id='vi-5'").fetchone()["id"]
    by_cardmarket = {row["descriptor"].get("thirdParty", {}).get("cardmarket"): row["id"] for row in editions(5)}
    decision = call("POST", f"/api/admin/catalog-reviews/{review}/decision", user,
                    {"decision": "deprecate_edition", "reason": "Duplicate listing", "evidence_url": "https://example.org/dup",
                     "edition_id": str(by_cardmarket[828209]), "replacement_edition_id": str(by_cardmarket[825969]),
                     "evidence_digest": shown(user, review)})
    assert decision.status_code == 200, decision.text
    run(Records(card(5, variant("normal", 107), kept)))
    settle_backlog(user, apply=True, out=lambda line: None)
    survivor = lambda: next(row for row in editions(5) if row["id"] == by_cardmarket[825969])
    assert survivor()["mapping_state"] == "verified"

    # TCGdex changes only the survivor's Cardmarket ID.
    run(Records(card(5, variant("normal", 107), variant("holo", 106, {"tcgplayer": 106, "cardmarket": 999999}))))
    assert [review for review in reviews(5) if review[1] == "pending"] == []
    assert (survivor()["mapping_state"], survivor()["product_id"]) == ("verified", 106)


def owner_verifies(number, product):
    """The owner maps the Printing's one Edition to ``product`` by a decision, so its basis is the owner's."""
    with connect() as conn:
        conn.execute("INSERT INTO inventory_owner(user_id) VALUES (%s) ON CONFLICT DO NOTHING", (OWNER,))
        conn.execute("DELETE FROM owner_binding")
        conn.execute("INSERT INTO owner_binding(singleton,user_id) VALUES (true,%s)", (OWNER,))
    edition = editions(number)[0]["id"]
    response = decide(evidence("editions", edition), "correct", {"product_id": product, "quote_variant": "normal"})
    assert response.status_code == 200, response.text
    assert edition_row(edition)["mapping_basis"] == "maintainer"


@pytest.mark.parametrize(("listed", "state"), [(400, ("verified", None)), (401, ("quarantined", "candidate_changed"))],
                         ids=["owner_product", "other_product"])
def test_an_owner_verified_edition_follows_ids_only_when_they_name_the_owner_product(listed, state):
    run(Records(card(10, variant("normal", 400))))
    owner_verifies(10, 400)
    run(Records(card(10, variant("normal", 400, {"cardmarket": 5}))))
    assert reviews(10) == [] and states(10) == [("verified", None)]
    run(Records(card(10, variant("normal", listed, {"cardmarket": 5, "tcgplayer": listed}))))
    assert reviews(10) == [] and states(10) == [state]
    assert editions(10)[0]["product_id"] == 400


@pytest.mark.parametrize(("listed", "state"), [(500, ("verified", None)), (501, ("quarantined", "physical_conflict"))],
                         ids=["owner_product", "other_product"])
def test_settlement_releases_an_owner_verified_edition_whose_ids_name_the_owner_product(monkeypatch, listed, state):
    run(Records(card(11, variant("normal", 500))))
    owner_verifies(11, 500)
    live = card(11, variant("normal", listed, {"cardmarket": 5, "tcgplayer": listed}))
    # The 2026-11-09 pull, through the old importer.
    monkeypatch.setattr(catalog, "editions_of", exact_descriptors_only, raising=False)
    run(Records(live))
    monkeypatch.undo()
    assert states(11) == [("quarantined", "physical_conflict")]
    run(Records(live))
    settle_backlog(OWNER, apply=True, out=lambda line: None)
    assert states(11) == [state] and editions(11)[0]["product_id"] == 500


@pytest.mark.parametrize(("reverse", "state"), [(130, ("verified", None)), (131, ("quarantined", "candidate_conflict"))],
                         ids=["one_product", "two_products"])
def test_a_card_block_that_repeats_one_product_per_finish_is_that_product(reverse, state):
    # Delta Reign (ADR 0027): the Edition is verified from the card's TCGplayer ID, then TCGdex adds the card's block
    # with one entry per finish, which the variant borrows. One product under every key is that product, and the active
    # rule verifies the Edition again; two different products are still a conflict for a person.
    record = {**card(30, {"type": "normal", "size": "standard", "variantId": "generated"}), "thirdParty": {"tcgplayer": 130}}
    run(Records(record))
    assert [(row["mapping_state"], row["product_id"]) for row in editions(30)] == [("verified", 130)]
    block = {"unit": "USD", "normal": {"productId": 130, "marketPrice": 0.2}, "reverse-holofoil": {"productId": reverse}}
    run(Records({**record, "pricing": {"tcgplayer": block}}))
    assert reviews(30) == [] and states(30) == [state] and editions(30)[0]["product_id"] == 130


# ---------------------------------------------------------------- owner-approved Editions (ADR 0027, #705)


NORMAL, HOLO, REVERSE = {"type": "normal", "size": "standard"}, {"type": "holo", "size": "standard"}, {"type": "reverse", "size": "standard"}


def key(descriptor):
    return json.dumps(descriptor, sort_keys=True)


def tcgdex_lists(*descriptors):
    """TCGdex variants with these descriptors."""
    return [{**descriptor, "variantId": f"v{index}"} for index, descriptor in enumerate(descriptors)]


# Cacturne: TCGdex created the Edition as normal, the owner corrected it to holo and approved an added reverse. The
# owner owns both: {identity key: the descriptor it shows}.
OWNED = {key(NORMAL): HOLO, key(REVERSE): REVERSE}


def descriptors(*variants, owned=OWNED):
    return catalog.variant_descriptors({"id": "x", "variants_detailed": list(variants)}, [], [], owned)


@pytest.mark.parametrize("listing", [
    (HOLO, REVERSE),
    (HOLO, {**REVERSE, "thirdParty": {"tcgplayer": 7}}),
    ({**HOLO, "thirdParty": {"cardmarket": 5}}, {**REVERSE, "thirdParty": {"cardmarket": 6}}),
    (NORMAL, REVERSE),  # TCGdex still lists the finish the owner corrected
    ({**NORMAL, "thirdParty": {"tcgplayer": 7}},),
    (REVERSE,),
], ids=["corrected", "ids_on_one", "ids_on_both", "old_finish", "old_finish_with_ids", "one_listed"])
def test_an_owned_edition_is_the_one_variant_with_the_finish_it_shows_or_its_identity(listing):
    variants = tcgdex_lists(*listing)
    found = catalog.editions_of(variants, [], [], OWNED)
    assert {key: variants[index]["type"] for key, index in found.items()} == {
        key(NORMAL if item["type"] in ("normal", "holo") else REVERSE): item["type"] for item in listing}
    # The import carries owned Editions itself: no variant they claim becomes an Edition, and nothing needs a person.
    assert descriptors(*variants) == ([], False)


@pytest.mark.parametrize("listing", [
    (NORMAL, HOLO, REVERSE),
    ({**NORMAL, "thirdParty": {"cardmarket": 11}}, HOLO),
    (HOLO, {**HOLO, "thirdParty": {"tcgplayer": 7}}, REVERSE),
], ids=["old_finish_beside_corrected", "old_finish_with_ids_beside_corrected", "twins_of_the_shown_finish"])
def test_an_owned_edition_with_two_variants_goes_to_a_person_and_creates_no_edition(listing):
    variants = tcgdex_lists(*listing)
    assert key(NORMAL) not in catalog.editions_of(variants, [], [], OWNED)
    assert descriptors(*variants) == ([], True)


def test_the_owned_edition_takes_its_variant_before_another_edition_with_the_same_facets():
    # An inactive TCGdex reverse with marketplace IDs is stored beside the owner's reverse: the variant is the owner's.
    stale = {**REVERSE, "thirdParty": {"cardmarket": 1}}
    variants = tcgdex_lists(NORMAL, {**REVERSE, "thirdParty": {"tcgplayer": 7}})
    assert catalog.editions_of(variants, [NORMAL, stale], [], {key(REVERSE): REVERSE}) == {key(REVERSE): 1, key(NORMAL): 0}
    assert catalog.variant_descriptors({"id": "x", "variants_detailed": variants}, [NORMAL, stale], [],
                                       {key(REVERSE): REVERSE}) == ([NORMAL], False)


def test_variants_no_owned_edition_claims_keep_adr_0026s_rules():
    stamped = {**HOLO, "stamp": ["staff"]}
    variants = tcgdex_lists(HOLO, REVERSE, {**stamped, "thirdParty": {"tcgplayer": 9}})
    assert descriptors(*variants) == ([{**stamped, "thirdParty": {"tcgplayer": 9}}], False)
    assert catalog.editions_of(variants, [stamped], [], OWNED) == {key(NORMAL): 0, key(REVERSE): 1, key(stamped): 2}


def test_owned_editions_claim_flag_derived_variants_too():
    owned = {key({"finish": "normal"}): {"finish": "holo"}, key({"finish": "reverse"}): {"finish": "reverse"}}

    def flags(*finishes):
        return catalog.variant_descriptors({"id": "x", "variants": {kind: kind in finishes for kind in ("normal", "holo", "reverse")}},
                                           [], [], owned)
    assert flags("holo", "reverse") == flags("normal") == ([], False)
    assert flags("normal", "holo", "reverse") == ([], True)


def test_without_owned_editions_matching_is_unchanged():
    variants = tcgdex_lists({**NORMAL, "thirdParty": {"tcgplayer": 7}}, REVERSE)
    assert catalog.editions_of(variants, [NORMAL, REVERSE], []) == catalog.editions_of(variants, [NORMAL, REVERSE], [], {})
