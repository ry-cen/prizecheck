"""Sort Unsorted's standing (scan sorting #804, spec "Deck need" and "Standing"): ``POST /api/sorting/standing`` through
signed, budgeted HTTP against PostgreSQL, and the tray scope through ``core.decks.deck_need.read_standing``.

For each Card Edition a Location holds, ``deck_need`` is the copies the Decks are short (own and Borrowed Copies in each
Deck) less the Spare Copies in other Storage Leaves that aren't Decks, and at most the Location's unpromised copies;
``owned_outside`` is every copy owned outside the Location, lent copies included. Every test starts new collectors.
"""
import json
import time
from uuid import UUID

import pytest

from app.main import connect  # noqa: F401
from app.core.decks.deck_need import TRAY, read_standing
from app.games.pokemon.prices import prices
from app.games.pokemon.sorting import standing as sorting
from test_borrowed_copies import lend
from test_catalog_targets import isolated_rules  # noqa: F401  (an autouse fixture)
from test_deck_cost import store  # noqa: F401  (a fixture)
from test_deck_counting import deck, hold, line, new_owner
from test_friend_copies import node, place
from test_holdings import call
from test_loans import accept, pair, sent, view
from test_prices import client, headers_for, seed, world
from test_trade_promises import seed_trade
from want_list_swap_fixtures import seed_swap_catalog

PATH = "/api/sorting/standing"


def ask(owner, location, cursor=None, **options):
    raw = json.dumps({"location_id": location, "cursor": cursor}, separators=(",", ":")).encode()
    return client.post(PATH, content=raw, headers=headers_for(raw, path=PATH, user=owner, **options))


def page(owner, location, cursor=None, **options):
    response = ask(owner, location, cursor, **options)
    assert response.status_code == 200, response.text
    assert response.headers["cache-control"] == "no-store"
    return response.json()


def facts(owner, location):
    """Every page's Editions as {edition: (owned_outside, deck_need)}."""
    found, cursor = {}, None
    while True:
        body = page(owner, location, cursor)
        found.update({row["edition_id"]: (row["owned_outside"], row["deck_need"]) for row in body["editions"]})
        cursor = body["next_cursor"]
        if cursor is None:
            return found


def tray(owner, edition):
    """The tray scope's (owned_outside, deck_need) for one Edition."""
    with connect() as conn:
        found = read_standing(conn, owner, [UUID(edition)], TRAY)[UUID(edition)]
    return str(found.owned_outside), str(found.deck_need)


def code(response):
    return response.status_code, response.json()["detail"]["code"]


def unsorted_of(owner):
    return node(owner, "Unsorted")["id"]


# ------------------------------------------------------------------ Deck need


def test_a_short_deck_counts_loose_copies_outside_the_scope_and_the_tray_counts_them_all(store):
    iono = seed_swap_catalog()["PAL 185"]
    owner, unsorted = new_owner()
    binder = place(owner, "Binder")
    charizard = deck(owner, "Charizard", 0)
    line(owner, charizard, iono, 3)
    hold(owner, binder, iono, 1)
    hold(owner, unsorted, iono, 4)
    # The Deck is short 3; the Binder's one loose copy can fill one, so 2 of Unsorted's copies go to the Deck.
    assert facts(owner, unsorted) == {iono: ("1", "2")}
    # Sorting the Binder instead, Unsorted's 4 copies fill the Deck.
    assert facts(owner, binder) == {iono: ("4", "0")}
    # In the tray every loose copy is outside: 5 copies fill the 3 the Deck is short.
    assert tray(owner, iono) == ("5", "0")
    # With no loose copy anywhere else, every copy in the tray the Deck is short of is needed.
    other = new_owner()[0]
    line(other, deck(other, "Gardevoir", 0), iono, 3)
    assert tray(other, iono) == ("0", "3")


def test_a_deck_filled_with_borrowed_copies_is_not_short(store):
    iono = seed_swap_catalog()["PAL 185"]
    ash, misty = pair()
    charizard = deck(ash, "Charizard", 0)
    line(ash, charizard, iono, 2)
    unsorted = unsorted_of(ash)
    hold(ash, unsorted, iono, 2)
    assert facts(ash, unsorted) == {iono: ("0", "2")}
    lend(ash, misty, iono, 2, charizard)
    # Misty's 2 copies fill Charizard's line; they are not Ash's, so they are not owned outside Unsorted either.
    assert facts(ash, unsorted) == {iono: ("0", "0")}
    assert tray(ash, iono) == ("2", "0")


def test_copies_promised_to_a_loan_never_fill_a_deck(store):
    iono = seed_swap_catalog()["PAL 185"]
    ash, misty = pair()
    binder = place(misty, "Binder")
    charizard = deck(misty, "Charizard", 0)
    line(misty, charizard, iono, 2)
    hold(misty, binder, iono, 3)
    unsorted = unsorted_of(misty)
    hold(misty, unsorted, iono, 2)
    # The Binder's 3 loose copies fill the Deck's 2.
    assert facts(misty, unsorted) == {iono: ("3", "0")}
    # Ash borrows 3; the Loan Pick List takes them from the Binder, the largest loose Holding.
    loan = sent(ash, misty, [(iono, 3)])
    assert accept(misty, view(misty, loan), [(iono, 3)]).status_code == 200
    # The Binder's copies are promised, so both of Unsorted's copies go to the Deck. They are still Misty's.
    assert facts(misty, unsorted) == {iono: ("3", "2")}
    # In the tray the promise leaves Unsorted's 2 Spare Copies to fill the Deck.
    assert tray(misty, iono) == ("5", "0")


def test_copies_promised_to_a_trade_never_fill_a_deck_and_stay_owned(store):
    iono = seed_swap_catalog()["PAL 185"]
    ash, misty = pair()
    binder = place(misty, "Binder")
    charizard = deck(misty, "Charizard", 0)
    line(misty, charizard, iono, 2)
    hold(misty, binder, iono, 3)
    unsorted = unsorted_of(misty)
    hold(misty, unsorted, iono, 2)
    assert facts(misty, unsorted) == {iono: ("3", "0")}
    # Misty's side of a Trade gives Ash 3 copies, picked from the Binder.
    seed_trade(misty, ash, gives=[(iono, 3)], picks=[("proposer", misty, binder, iono, 3)])
    # The Binder's copies are promised, so both of Unsorted's copies go to the Deck. Misty still holds all 5.
    assert facts(misty, unsorted) == {iono: ("3", "2")}
    assert tray(misty, iono) == ("5", "0")


def test_copies_promised_from_the_scope_are_never_sent_to_a_deck(store):
    iono = seed_swap_catalog()["PAL 185"]
    ash, misty = pair()
    charizard = deck(misty, "Charizard", 0)
    line(misty, charizard, iono, 2)
    unsorted = unsorted_of(misty)
    hold(misty, unsorted, iono, 3)
    assert facts(misty, unsorted) == {iono: ("0", "2")}
    # Ash borrows 2; the Loan Pick List takes them from Unsorted, the only loose Holding.
    loan = sent(ash, misty, [(iono, 2)])
    assert accept(misty, view(misty, loan), [(iono, 2)]).status_code == 200
    # The Deck is still short 2, but only 1 of Unsorted's copies is unpromised, so only 1 goes to the Deck.
    assert facts(misty, unsorted) == {iono: ("0", "1")}
    # In the tray, Unsorted's 1 Spare Copy fills one of the 2.
    assert tray(misty, iono) == ("3", "1")


def test_lent_copies_are_owned_outside_the_scope(store):
    iono = seed_swap_catalog()["PAL 185"]
    ash, misty = pair()
    unsorted = unsorted_of(misty)
    hold(misty, unsorted, iono, 2)
    # Misty lends Ash 3 copies from a Binder and both confirm the handover: they are in no Holding and still Misty's.
    lend(ash, misty, iono, 3)
    # With keep 4, routeCopies sends Unsorted's copies to beyond from copy 2 onward (3 + 2 > 4).
    assert facts(misty, unsorted) == {iono: ("3", "0")}
    assert tray(misty, iono) == ("5", "0")


def test_another_decks_surplus_never_fills_a_short_deck(store):
    iono = seed_swap_catalog()["PAL 185"]
    owner, unsorted = new_owner()
    short, full = deck(owner, "Charizard", 0), deck(owner, "Gardevoir", 1)
    line(owner, short, iono, 2)
    hold(owner, full, iono, 3)
    line(owner, full, iono, 1)
    hold(owner, unsorted, iono, 2)
    # Gardevoir holds 2 copies beyond its line, but a sort never takes cards out of a Deck.
    assert facts(owner, unsorted) == {iono: ("3", "2")}
    # In the tray, Unsorted's own 2 copies fill Charizard.
    assert tray(owner, iono) == ("5", "0")


def test_two_decks_naming_one_edition_add_up_their_shortfalls(store):
    iono = seed_swap_catalog()["PAL 185"]
    owner, unsorted = new_owner()
    binder = place(owner, "Binder")
    charizard, gardevoir = deck(owner, "Charizard", 0), deck(owner, "Gardevoir", 1)
    hold(owner, charizard, iono, 1)
    line(owner, charizard, iono, 2)
    line(owner, gardevoir, iono, 3)
    hold(owner, binder, iono, 1)
    hold(owner, unsorted, iono, 5)
    # Charizard is short 1 and Gardevoir 3; the Binder's copy fills one of the 4.
    assert facts(owner, unsorted) == {iono: ("2", "3")}
    assert facts(owner, binder) == {iono: ("6", "0")}
    assert tray(owner, iono) == ("7", "0")


# ------------------------------------------------------------------ the route


def test_each_page_names_the_revision_and_the_next_cursor_until_the_last(store, monkeypatch):
    found = world()
    editions = sorted(str(found[key]["id"]) for key in ("normal", "reverse-holofoil", "unspecified"))
    owner, unsorted = new_owner()
    for edition in editions:
        hold(owner, unsorted, edition, 1)
    monkeypatch.setattr(sorting, "PAGE_SIZE", 2)
    first = page(owner, unsorted)
    assert [row["edition_id"] for row in first["editions"]] == editions[:2]
    assert first["location_id"] == unsorted and first["next_cursor"] is not None
    # The Collection changes between pages: the next page still answers, under the new revision.
    hold(owner, place(owner, "Binder"), editions[0], 1)
    second = page(owner, unsorted, first["next_cursor"])
    assert [row["edition_id"] for row in second["editions"]] == editions[2:]
    assert second["next_cursor"] is None
    assert second["owner_revision"] > first["owner_revision"]
    assert page(owner, unsorted)["owner_revision"] == second["owner_revision"]
    assert code(ask(owner, unsorted, "not-a-cursor")) == (400, "INVALID_CURSOR")
    # An empty Location has one empty page.
    empty = page(owner, place(owner, "Box"))
    assert (empty["editions"], empty["next_cursor"]) == ([], None)


def test_only_the_owners_own_storage_leaves_are_read(store):
    iono = seed_swap_catalog()["PAL 185"]
    owner, unsorted = new_owner()
    hold(owner, unsorted, iono, 1)
    stranger, _ = new_owner()
    assert code(ask(stranger, unsorted)) == (404, "LOCATION_NOT_FOUND")
    assert code(ask(owner, deck(owner, "Charizard", 0))) == (409, "NOT_STORAGE_LEAF")
    # A Location with a child Location is Organizational.
    place(owner, "Shelf")
    place(owner, "Box", "Shelf")
    assert node(owner, "Shelf")["kind"] == "organization"
    assert code(ask(owner, node(owner, "Shelf")["id"])) == (409, "NOT_STORAGE_LEAF")
    # The budget must be signed for the same collector.
    assert ask(owner, unsorted, caller=f"user:{stranger}").status_code == 401
    assert ask(owner, unsorted, budget=False).status_code == 401


def test_a_price_is_whole_cents_and_an_unpriced_or_unread_quote_is_null_without_a_reason(store, monkeypatch):
    found = world()
    normal, reverse, plain = (str(found[key]["id"]) for key in ("normal", "reverse-holofoil", "unspecified"))
    seed(store, found["normal"], "0.125")
    seed(store, found["reverse-holofoil"], "12.5")
    owner, unsorted = new_owner()
    for edition in (normal, reverse, plain):
        hold(owner, unsorted, edition, 1)

    def prices_of():
        return {row["edition_id"]: row["price_cents"] for row in page(owner, unsorted)["editions"]}
    assert prices_of() == {normal: "13", reverse: "1250", plain: None}
    real_quotes = prices.private_edition_quotes

    def failing_reverse(ids, *args, **kwargs):
        views = real_quotes(ids, *args, **kwargs)
        views[found["reverse-holofoil"]["id"]] = prices._failed([found["reverse-holofoil"]["id"]],
                                                                "validation_unavailable")[found["reverse-holofoil"]["id"]]
        return views
    monkeypatch.setattr(prices, "private_edition_quotes", failing_reverse)
    body = page(owner, unsorted)
    assert {row["edition_id"]: row["price_cents"] for row in body["editions"]} == {normal: "13", reverse: None,
                                                                                  plain: None}
    assert all(set(row) == {"edition_id", "owned_outside", "deck_need", "price_cents"} for row in body["editions"])


def test_an_exhausted_budget_answers_inventory_unavailable_and_reads_no_price(store, monkeypatch):
    owner, unsorted = new_owner()
    monkeypatch.setattr(prices, "_read_rows", lambda *a, **k: pytest.fail("an exhausted budget read a price"))
    assert code(ask(owner, unsorted, ms=0)) == (503, "INVENTORY_TEMPORARILY_UNAVAILABLE")


@pytest.mark.slow(reason="wall-clock: waits out the rest of a 1.5 s budget on a price read")
def test_a_price_read_that_runs_out_of_budget_leaves_the_counts_and_no_price(store, monkeypatch):
    found = world()
    normal = str(found["normal"]["id"])
    seed(store, found["normal"], "0.25")
    owner, unsorted = new_owner()
    hold(owner, unsorted, normal, 2)
    line(owner, deck(owner, "Charizard", 0), normal, 1)

    def slow_rows(ids, timeout_ms):
        time.sleep(timeout_ms / 1000 + 0.3)
        return {}
    monkeypatch.setattr(prices, "_read_rows", slow_rows)
    body = page(owner, unsorted, ms=1500)
    assert body["editions"] == [{"edition_id": normal, "owned_outside": "0", "deck_need": "1", "price_cents": None}]
