"""Sort while scanning's facts (scan sorting #806, spec "Standing", Stage 3): ``POST /api/scanner/printings`` with
``with_standing`` through signed, budgeted HTTP against PostgreSQL.

With it, each Printing carries the card facts a category Pile matches on, and each of its active Card Editions the
standing ``routeCopies`` needs, with the Scan Tray as the scope: every Holding is outside it. Without it the answer
carries neither and reads no price. Every test starts new collectors.
"""
import json
import time
from uuid import uuid4

import pytest

from app.main import connect  # noqa: F401
from app.games.pokemon.prices import prices
from test_catalog_targets import isolated_rules  # noqa: F401  (an autouse fixture)
from test_deck_cost import store  # noqa: F401  (a fixture)
from test_deck_counting import deck, hold, line, new_owner
from test_friend_copies import place
from test_prices import client, headers_for, seed, world

PATH = "/api/scanner/printings"


def post(owner, printing_ids, with_standing=None, **options):
    body = {"printing_ids": [str(value) for value in printing_ids]}
    if with_standing is not None:
        body["with_standing"] = with_standing
    raw = json.dumps(body, separators=(",", ":")).encode()
    return client.post(PATH, content=raw, headers=headers_for(raw, path=PATH, user=owner, **options))


def answer(owner, printing_ids, with_standing=None, **options):
    response = post(owner, printing_ids, with_standing, **options)
    assert response.status_code == 200, response.text
    return response.json()


def printings():
    """The world's Printing ids by source id: meta-1 (Normal and Reverse Holo), meta-2 and pager-0 (one Edition each)."""
    with connect() as conn:
        return {row["source_id"]: str(row["id"]) for row in conn.execute("SELECT id, source_id FROM catalog_printing")}


def attributes(printing, card_kind, types=None, trainer_type=None):
    """Sets a Printing's derived card attributes, as an import derives them."""
    with connect() as conn:
        conn.execute("""INSERT INTO catalog_derived_attribute(printing_id,rules_version,card_kind,types,trainer_type)
          VALUES (%s,1,%s,%s,%s) ON CONFLICT (printing_id) DO UPDATE
          SET card_kind=EXCLUDED.card_kind,types=EXCLUDED.types,trainer_type=EXCLUDED.trainer_type""",
                     (printing, card_kind, types, trainer_type))


def test_without_with_standing_the_answer_has_no_facts_or_standing_and_reads_no_price(store, monkeypatch):
    found = world()
    ids = printings()
    seed(store, found["normal"], "5")
    owner, unsorted = new_owner()
    hold(owner, unsorted, str(found["normal"]["id"]), 1)
    monkeypatch.setattr(prices, "_read_rows", lambda *a, **k: pytest.fail("a scan without a Sorting Setup read a price"))
    for flag in (None, False):
        body = answer(owner, [ids["meta-1"]], flag)
        assert body["standing"] is None
        assert [printing["facts"] for printing in body["printings"]] == [None]
    # Nothing is read against the budget, so even a spent one answers.
    assert answer(owner, [ids["meta-1"]], ms=0)["standing"] is None


def test_with_standing_each_printing_has_its_facts_and_each_active_edition_its_standing_in_the_tray(store):
    found = world(pagers=1)
    ids = printings()
    normal, reverse, plain = (str(found[key]["id"]) for key in ("normal", "reverse-holofoil", "unspecified"))
    pager = str(found["pagers"][0]["id"])
    attributes(ids["meta-1"], "pokemon", ["Fire", "Colorless"])
    attributes(ids["meta-2"], "trainer", trainer_type="item")
    with connect() as conn:
        # pager-0 has no card attributes, and its only Edition is no longer active.
        conn.execute("DELETE FROM catalog_derived_attribute WHERE printing_id=%s", (ids["pager-0"],))
        conn.execute("""UPDATE catalog_generation_edition SET active=false WHERE edition_id=%s
          AND generation_id=(SELECT active_generation FROM catalog_state)""", (pager,))
    seed(store, found["normal"], "5")
    seed(store, found["reverse-holofoil"], "12.5")
    owner, unsorted = new_owner()
    binder = place(owner, "Binder")
    # A Deck is short 3 Normals and the Binder's one loose copy can fill one: the tray's first 2 Normals are needed.
    line(owner, deck(owner, "Charizard", 0), normal, 3)
    hold(owner, binder, normal, 1)
    # Every Holding is outside the tray, Unsorted's included.
    hold(owner, unsorted, reverse, 2)
    stranger, stranger_unsorted = new_owner()
    hold(stranger, stranger_unsorted, plain, 7)

    body = answer(owner, [ids["meta-2"], ids["meta-1"], ids["pager-0"]], True)
    assert {printing["id"]: printing["facts"] for printing in body["printings"]} == {
        ids["meta-1"]: {"category": "Pokemon", "elemental_types": ["Fire", "Colorless"], "trainer_type": None},
        ids["meta-2"]: {"category": "Trainer", "elemental_types": [], "trainer_type": "item"},
        ids["pager-0"]: {"category": None, "elemental_types": [], "trainer_type": None}}
    # Every active Edition of the answered Printings, in Edition id order; a stranger's copies never count.
    assert body["standing"] == sorted([
        {"edition_id": normal, "owned_outside": "1", "deck_need": "2", "price_cents": "500"},
        {"edition_id": reverse, "owned_outside": "2", "deck_need": "0", "price_cents": "1250"},
        {"edition_id": plain, "owned_outside": "0", "deck_need": "0", "price_cents": None},
    ], key=lambda row: row["edition_id"])
    # Unknown Printings have no Editions to stand for.
    nothing = answer(owner, [uuid4()], True)
    assert (nothing["printings"], nothing["standing"]) == ([], [])


def test_an_exhausted_budget_answers_inventory_unavailable_and_reads_no_price(store, monkeypatch):
    world()
    ids = printings()
    owner, _ = new_owner()
    monkeypatch.setattr(prices, "_read_rows", lambda *a, **k: pytest.fail("an exhausted budget read a price"))
    response = post(owner, [ids["meta-1"]], True, ms=0)
    assert (response.status_code, response.json()["detail"]["code"]) == (503, "INVENTORY_TEMPORARILY_UNAVAILABLE")


@pytest.mark.slow(reason="wall-clock: waits out the rest of a 1.5 s budget on a price read")
def test_a_price_read_that_runs_out_of_budget_leaves_the_facts_and_counts_and_no_price(store, monkeypatch):
    found = world()
    ids = printings()
    normal = str(found["normal"]["id"])
    seed(store, found["normal"], "0.25")
    owner, unsorted = new_owner()
    hold(owner, unsorted, normal, 2)
    line(owner, deck(owner, "Charizard", 0), normal, 3)

    def slow_rows(ids, timeout_ms):
        time.sleep(timeout_ms / 1000 + 0.3)
        return {}
    monkeypatch.setattr(prices, "_read_rows", slow_rows)
    body = answer(owner, [ids["meta-1"]], True, ms=1500)
    assert [printing["facts"] is not None for printing in body["printings"]] == [True]
    assert {row["edition_id"]: (row["owned_outside"], row["deck_need"], row["price_cents"]) for row in body["standing"]}[
        normal] == ("2", "1", None)
    assert all(row["price_cents"] is None for row in body["standing"])
