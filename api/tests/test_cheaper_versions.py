"""Cheaper versions (#794): what the cheapest playable versions save on the copies a Deck still needs, on Deck cost
(``GET /api/decks/{id}/cost``) and Want List cost (``GET /api/want-list/cost``), through signed, budgeted HTTP against
PostgreSQL.

The world is two Printings of one card, Furret 1 and Furret 2, each with a Normal and a Reverse Holo Edition, in one
Reprint Group. Every assertion is on a route's answer; switches are applied through the Deck List batch route the page
sends them to. Both routes answer cheaper versions only when asked (``cheaper=true``).
"""
import time
from uuid import uuid4

import psycopg
import pytest

from app.main import connect  # noqa: F401
from app.core.prices.cost import Playable
from app.games.pokemon.decks import cheaper_versions
from app.games.pokemon.formats import format_standing
from app.games.pokemon.formats.format_evaluator import FORMATS
from app.games.pokemon.prices import prices
from app.games.pokemon.prices.catalog_targets import MATCHING
from test_catalog import reset_catalog
from test_catalog_reconciliation import run
from test_catalog_metadata import Records
from test_catalog_targets import activate, card, isolated_rules  # noqa: F401  (an autouse fixture)
from test_deck_cost import body_of, path_of, store  # noqa: F401  (a fixture)
from test_deck_counting import counting, deck, detail, hold, new_owner
from test_holdings import call
from test_prices import headers_for, client, seed
from test_scanner_cards import put_in_group

WANT_LIST_COST = "/api/want-list/cost"


def furrets(grouped=True, records=None):
    """Furret 1 and Furret 2, each with a Normal and a Reverse Holo Edition: ``{(number, finish): row}``. ``grouped``
    puts both Printings in one Reprint Group; otherwise each is a group of its own. ``records`` changes a number's
    TCGdex record (its set, its regulation mark). The stored Format Standings are made current, as a catalog import and
    a Reprint Group decision leave them."""
    reset_catalog()
    with connect() as conn:
        conn.execute("DELETE FROM tcgplayer_price")
    activate(MATCHING, 1)
    records = records or {}
    run(Records(card(1, **records.get(1, {})), card(2, **records.get(2, {}))))
    with connect() as conn:
        rows = conn.execute("""SELECT e.id,e.printing_id,m.mapping_revision,m.product_id,m.quote_variant,p.source_id
          FROM catalog_edition e JOIN catalog_edition_metadata m ON m.edition_id=e.id
          JOIN catalog_printing p ON p.id=e.printing_id""").fetchall()
    found = {(int(row["source_id"].removeprefix("meta-")), row["quote_variant"]): row for row in rows}
    assert set(found) == {(n, finish) for n in (1, 2) for finish in ("normal", "reverse-holofoil")}, found
    printings = {row["printing_id"] for row in rows}
    if grouped:
        put_in_group(uuid4(), *printings)
    else:
        for printing in printings:
            put_in_group(uuid4(), printing)
    format_standing.ensure_current()
    return found


def priced(store, editions, prices_by_key):
    for key, amount in prices_by_key.items():
        seed(store, editions[key], amount)


def ids(editions):
    return {key: str(row["id"]) for key, row in editions.items()}


def set_lines(owner, deck_id, changes):
    """Sets Deck List totals ``{edition_id: quantity}`` in one batch, as the page sends a switch or its Undo."""
    revision = detail(owner, deck_id)["deck_list"]["revision"]
    response = call("POST", f"/api/decks/{deck_id}/deck-list/changes", owner,
                    {"revision": revision, "idempotency_key": str(uuid4()),
                     "changes": [{"edition_id": edition, "quantity": str(quantity)} for edition, quantity in changes.items()]})
    assert response.status_code == 200, response.text
    return response.json()


def switches(cheaper):
    """The batch a set of switches writes: each named line lowered by its copies, each cheaper line raised by them."""
    totals = {}
    for line in cheaper["lines"]:
        named, target = line["named"], line["cheaper"]
        totals.setdefault(named["edition_id"], int(named["listed"]))
        totals.setdefault(target["edition_id"], int(target["listed"]))
        totals[named["edition_id"]] -= int(line["copies"])
        totals[target["edition_id"]] += int(line["copies"])
    return totals


def outcome(shown):
    """The Deck's result in each Format: its status and each issue's code, kind and effect (issues name lines by
    Edition, which a switch changes)."""
    return [(result["format"], result["status"],
             sorted((issue["code"], issue["kind"], issue["effect"]) for issue in result["issues"]))
            for result in shown["format_checks"]["results"]]


def deck_list(owner, deck_id):
    return {line["edition_id"]: int(line["quantity"]) for line in detail(owner, deck_id)["deck_list"]["lines"]}


def saving(cheaper):
    return (cheaper["status"], cheaper["amount"], cheaper["display_amount"], cheaper["priced_copies"],
            cheaper["total_copies"])


def summary(line):
    return (line["named"]["edition_id"], line["cheaper"]["edition_id"], line["copies"], line["saving"],
            line["display_saving"])


def deck_cost(owner, deck_id, cheaper=True, **options):
    """Deck cost as the deck builder asks for it, with cheaper versions."""
    path = path_of(deck_id)
    response = client.get(path + ("?cheaper=true" if cheaper else ""),
                          headers=headers_for(b"", method="GET", path=path, user=owner, **options))
    return body_of(response)


def want_list_cost(owner, scope=None, cheaper=True):
    query = "&".join([*([f"deck={scope}"] if scope else []), *(["cheaper=true"] if cheaper else [])])
    response = client.get(WANT_LIST_COST + (f"?{query}" if query else ""),
                          headers=headers_for(b"", method="GET", path=WANT_LIST_COST, user=owner))
    return body_of(response)


def format_results(owner, deck_id):
    """The Deck's result in every Format today: its status and each issue's code, reason and effect."""
    results = []
    for name in FORMATS:
        response = call("GET", f"/api/decks/{deck_id}/format-checks?format={name}", owner)
        assert response.status_code == 200, response.text
        [result] = response.json()["results"]
        results.append((name, result["status"],
                        sorted((issue["code"], issue["reason"], issue["effect"]) for issue in result["issues"])))
    return results


def a_deck(owner, lines, name="Furret Deck", created=0):
    deck_id = deck(owner, name, created)
    set_lines(owner, deck_id, lines)
    return deck_id


# ------------------------------------------------------------------ the selection rule


def test_the_cheapest_priced_version_in_the_reprint_group_across_finishes_is_chosen_and_switching_keeps_the_results(
        store):
    editions = furrets()
    priced(store, editions, {(1, "reverse-holofoil"): "5", (1, "normal"): "0.25", (2, "normal"): "0.1",
                             (2, "reverse-holofoil"): "2"})
    edition = ids(editions)
    owner, _ = new_owner()
    deck_id = a_deck(owner, {edition[(1, "reverse-holofoil")]: 3})
    before = detail(owner, deck_id)
    result = deck_cost(owner, deck_id)
    cheaper = result["cheaper_versions"]
    # Furret 2 Normal is in Furret 1's Reprint Group, in another finish, and the cheapest: 3 x ($5 - $0.10).
    assert saving(cheaper) == ("priced", "14.7", "$14.70", "3", "3")
    [line] = cheaper["lines"]
    assert summary(line) == (edition[(1, "reverse-holofoil")], edition[(2, "normal")], "3", "14.7", "$14.70")
    assert (line["named"]["price_each"], line["named"]["listed"]) == ("$5.00", "3")
    assert (line["cheaper"]["price_each"], line["cheaper"]["listed"]) == ("$0.10", "0")
    assert line["named"]["descriptor"] != line["cheaper"]["descriptor"]
    assert (line["named"]["name"], line["cheaper"]["name"]) == ("Furret", "Furret")
    assert {(item["edition_id"], item["cheapest_edition_id"]) for item in result["cheapest_versions"]} == {
        (edition[(1, "reverse-holofoil")], edition[(2, "normal")])}

    set_lines(owner, deck_id, switches(cheaper))
    after = detail(owner, deck_id)
    assert deck_list(owner, deck_id) == {edition[(2, "normal")]: 3}
    # A playable version keeps the Deck's format result and its copy-limit result.
    assert outcome(after) == outcome(before)
    assert [(item["identity_id"], item["quantity"], item["status"]) for item in after["deck_list_checks"]["identities"]] \
        == [(item["identity_id"], item["quantity"], item["status"]) for item in before["deck_list_checks"]["identities"]]
    assert after["deck_list_checks"]["total"] == before["deck_list_checks"]["total"]
    switched = deck_cost(owner, deck_id)
    assert saving(switched["cheaper_versions"]) == ("priced", "0", "$0.00", "3", "3")
    assert switched["cheaper_versions"]["lines"] == []
    assert switched["cost_to_complete"]["amount"] == "0.3"


def test_only_the_reprint_group_is_playable(store):
    editions = furrets(grouped=False)
    priced(store, editions, {(1, "reverse-holofoil"): "5", (1, "normal"): "0.25", (2, "normal"): "0.1"})
    edition = ids(editions)
    owner, _ = new_owner()
    deck_id = a_deck(owner, {edition[(1, "reverse-holofoil")]: 2})
    [line] = deck_cost(owner, deck_id)["cheaper_versions"]["lines"]
    # Furret 2 is cheaper, but in another Reprint Group: the cheapest playable version is Furret 1 Normal.
    assert summary(line) == (edition[(1, "reverse-holofoil")], edition[(1, "normal")], "2", "9.5", "$9.50")


def test_a_named_edition_that_is_already_the_cheapest_keeps_a_tie(store):
    editions = furrets()
    priced(store, editions, {(1, "reverse-holofoil"): "0.5", (1, "normal"): "0.5", (2, "normal"): "0.5"})
    edition = ids(editions)
    owner, _ = new_owner()
    deck_id = a_deck(owner, {edition[(1, "reverse-holofoil")]: 2})
    result = deck_cost(owner, deck_id)
    assert saving(result["cheaper_versions"]) == ("priced", "0", "$0.00", "2", "2")
    assert result["cheaper_versions"]["lines"] == []
    assert [(item["edition_id"], item["cheapest_edition_id"]) for item in result["cheapest_versions"]] == [
        (edition[(1, "reverse-holofoil")], edition[(1, "reverse-holofoil")])]


# ------------------------------------------------------------------ Format Standing

# Furret 1 is in Scarlet & Violet with regulation mark H, legal in Standard. Its Reprint Group partner is in Darkness
# Ablaze, out of Standard; another in Paldea Evolved with mark H stands as Furret 1 does in every Format.
SCARLET_VIOLET_H = {"set": {"id": "sv01", "name": "Scarlet & Violet"}, "regulationMark": "H"}
DARKNESS_ABLAZE_D = {"set": {"id": "swsh3", "name": "Darkness Ablaze"}, "regulationMark": "D"}
PALDEA_EVOLVED_H = {"set": {"id": "sv02", "name": "Paldea Evolved"}, "regulationMark": "H"}


def test_a_cheaper_reprint_out_of_a_format_the_named_edition_is_in_is_never_offered(store):
    editions = furrets(records={1: SCARLET_VIOLET_H, 2: DARKNESS_ABLAZE_D})
    priced(store, editions, {(1, "reverse-holofoil"): "5", (1, "normal"): "3", (2, "normal"): "0.1"})
    edition = ids(editions)
    owner, _ = new_owner()
    deck_id = a_deck(owner, {edition[(1, "reverse-holofoil")]: 3})
    before = format_results(owner, deck_id)
    result = deck_cost(owner, deck_id)
    # A Pokémon printing keeps its own standing: the Darkness Ablaze Furret is not Standard legal, so the cheapest
    # playable version is Furret 1's own Normal, 3 x ($5 - $3).
    [line] = result["cheaper_versions"]["lines"]
    assert summary(line) == (edition[(1, "reverse-holofoil")], edition[(1, "normal")], "3", "6", "$6.00")
    assert [(item["edition_id"], item["cheapest_edition_id"]) for item in result["cheapest_versions"]] == [
        (edition[(1, "reverse-holofoil")], edition[(1, "normal")])]
    assert edition[(2, "normal")] not in str(want_list_cost(owner))

    set_lines(owner, deck_id, switches(result["cheaper_versions"]))
    assert deck_list(owner, deck_id) == {edition[(1, "normal")]: 3}
    assert format_results(owner, deck_id) == before


def test_a_cheaper_reprint_that_stands_as_well_in_every_format_is_offered(store):
    editions = furrets(records={1: SCARLET_VIOLET_H, 2: PALDEA_EVOLVED_H})
    priced(store, editions, {(1, "reverse-holofoil"): "5", (1, "normal"): "3", (2, "normal"): "0.1"})
    edition = ids(editions)
    owner, _ = new_owner()
    deck_id = a_deck(owner, {edition[(1, "reverse-holofoil")]: 3})
    before = format_results(owner, deck_id)
    cheaper = deck_cost(owner, deck_id)["cheaper_versions"]
    [line] = cheaper["lines"]
    assert summary(line) == (edition[(1, "reverse-holofoil")], edition[(2, "normal")], "3", "14.7", "$14.70")

    set_lines(owner, deck_id, switches(cheaper))
    assert deck_list(owner, deck_id) == {edition[(2, "normal")]: 3}
    assert format_results(owner, deck_id) == before


def test_while_the_stored_standings_are_stale_only_the_named_printing_is_offered(store):
    editions = furrets(records={1: SCARLET_VIOLET_H, 2: PALDEA_EVOLVED_H})
    priced(store, editions, {(1, "reverse-holofoil"): "5", (1, "normal"): "3", (2, "normal"): "0.1"})
    edition = ids(editions)
    owner, _ = new_owner()
    deck_id = a_deck(owner, {edition[(1, "reverse-holofoil")]: 3})
    with connect() as conn:
        conn.execute("UPDATE catalog_attribute_state SET revision=revision+1 WHERE singleton")
    [line] = deck_cost(owner, deck_id)["cheaper_versions"]["lines"]
    # The Paldea Evolved Furret's standing can't be confirmed, so only Furret 1's own Normal is offered.
    assert summary(line) == (edition[(1, "reverse-holofoil")], edition[(1, "normal")], "3", "6", "$6.00")


# ------------------------------------------------------------------ asked for only, on its own share of the budget


def test_without_cheaper_neither_route_reads_versions(store, monkeypatch):
    editions = furrets()
    priced(store, editions, {(1, "reverse-holofoil"): "5", (1, "normal"): "0.25"})
    edition = ids(editions)
    owner, _ = new_owner()
    deck_id = a_deck(owner, {edition[(1, "reverse-holofoil")]: 2})
    monkeypatch.setattr(cheaper_versions, "_read", lambda *a, **k: pytest.fail("versions read without cheaper"))
    result = deck_cost(owner, deck_id, cheaper=False)
    assert (result["cheaper_versions"], result["cheapest_versions"]) == (None, [])
    assert (result["cost_to_complete"]["status"], result["cost_to_complete"]["amount"]) == ("priced", "10")
    body = want_list_cost(owner, cheaper=False)
    assert body["cheaper_total"] is None
    assert [section["cheaper_versions"] for section in body["sections"]] == [None]
    assert body["total"]["amount"] == "10"


def test_a_slow_catalog_read_leaves_the_cost_figures_whole(store, monkeypatch):
    editions = furrets()
    priced(store, editions, {(1, "reverse-holofoil"): "5", (1, "normal"): "0.25"})
    edition = ids(editions)
    owner, _ = new_owner()
    deck_id = a_deck(owner, {edition[(1, "reverse-holofoil")]: 2})

    def slow(*args, **kwargs):
        time.sleep(0.95)
        return Playable()
    monkeypatch.setattr(cheaper_versions, "_read", slow)
    result = deck_cost(owner, deck_id)
    # The catalog read may spend a third of the wait budget left (at most 2.5 s of the 3 s): it is abandoned, and the
    # price read still has the rest.
    assert (result["cheaper_versions"]["status"], result["cheaper_versions"]["reason"]) == ("incomplete", "deadline")
    assert (result["cost_to_complete"]["status"], result["cost_to_complete"]["amount"]) == ("priced", "10")
    assert (result["deck_list_cost"]["status"], result["deck_list_cost"]["amount"]) == ("priced", "10")
    body = want_list_cost(owner)
    assert (body["cheaper_total"]["status"], body["cheaper_total"]["reason"]) == ("incomplete", "deadline")
    assert (body["total"]["status"], body["total"]["amount"]) == ("priced", "10")


# ------------------------------------------------------------------ unpriced Editions and coverage


def test_an_unpriced_version_is_never_chosen_and_an_unpriced_line_is_never_switched(store):
    editions = furrets()
    # Furret 2's Editions have no price at all: never $0 and never the cheapest.
    priced(store, editions, {(1, "reverse-holofoil"): "3", (1, "normal"): "0.5"})
    edition = ids(editions)
    owner, _ = new_owner()
    deck_id = a_deck(owner, {edition[(1, "reverse-holofoil")]: 1, edition[(2, "reverse-holofoil")]: 2})
    result = deck_cost(owner, deck_id)
    cheaper = result["cheaper_versions"]
    # Furret 2 Reverse Holo has no price, so it has no saving to show and stays as named; the saving is partial: 1 of
    # the 3 copies still needed is priced, as the cost to complete counts it.
    assert saving(cheaper) == ("priced", "2.5", "$2.50", "1", "3")
    assert (result["cost_to_complete"]["priced_copies"], result["cost_to_complete"]["total_copies"]) == ("1", "3")
    assert [summary(line) for line in cheaper["lines"]] == [
        (edition[(1, "reverse-holofoil")], edition[(1, "normal")], "1", "2.5", "$2.50")]
    assert {(item["edition_id"], item["cheapest_edition_id"]) for item in result["cheapest_versions"]} == {
        (edition[(1, "reverse-holofoil")], edition[(1, "normal")]),
        (edition[(2, "reverse-holofoil")], edition[(1, "normal")])}


def test_a_price_read_that_fails_makes_the_saving_incomplete_with_no_figures(store, monkeypatch):
    editions = furrets()
    priced(store, editions, {(1, "reverse-holofoil"): "3", (1, "normal"): "0.5"})
    edition = ids(editions)
    owner, _ = new_owner()
    deck_id = a_deck(owner, {edition[(1, "reverse-holofoil")]: 1})

    def down(*args, **kwargs):
        raise psycopg.OperationalError("down")
    monkeypatch.setattr(prices, "_read_rows", down)
    result = deck_cost(owner, deck_id)
    assert result["cheaper_versions"] == {"status": "incomplete", "reason": "validation_unavailable",
                                          "total_copies": None, "priced_copies": None, "amount": None,
                                          "display_amount": None, "lines": []}
    assert result["cheapest_versions"] == []


def test_a_catalog_read_that_fails_makes_only_the_saving_incomplete(store, monkeypatch):
    editions = furrets()
    priced(store, editions, {(1, "reverse-holofoil"): "3", (1, "normal"): "0.5"})
    edition = ids(editions)
    owner, _ = new_owner()
    deck_id = a_deck(owner, {edition[(1, "reverse-holofoil")]: 1})

    def down(*args, **kwargs):
        raise psycopg.OperationalError("down")
    monkeypatch.setattr(cheaper_versions, "_read", down)
    result = deck_cost(owner, deck_id)
    assert (result["cheaper_versions"]["status"], result["cheaper_versions"]["reason"]) == (
        "incomplete", "store_unavailable")
    assert (result["cost_to_complete"]["status"], result["cost_to_complete"]["amount"]) == ("priced", "3")


# ------------------------------------------------------------------ owned copies


def test_owned_copies_never_count_or_switch_and_a_partly_owned_line_splits(store):
    editions = furrets()
    priced(store, editions, {(1, "reverse-holofoil"): "5", (1, "normal"): "0.25"})
    edition = ids(editions)
    named, cheap = edition[(1, "reverse-holofoil")], edition[(1, "normal")]
    owner, unsorted = new_owner()
    deck_id = deck(owner, "Partly owned", 0)
    hold(owner, deck_id, named, 1)        # moving a copy in lists it (migration 031)
    hold(owner, unsorted, named, 1)       # a Spare Copy, counted for the line under Every Deck built at once
    set_lines(owner, deck_id, {named: 4})
    cheaper = deck_cost(owner, deck_id)["cheaper_versions"]
    # 4 listed, 1 in the Deck and 1 spare: only the 2 still needed switch.
    assert saving(cheaper) == ("priced", "9.5", "$9.50", "2", "2")
    [line] = cheaper["lines"]
    assert summary(line) == (named, cheap, "2", "9.5", "$9.50")
    set_lines(owner, deck_id, switches(cheaper))
    assert deck_list(owner, deck_id) == {named: 2, cheap: 2}
    after = deck_cost(owner, deck_id)
    assert after["cheaper_versions"]["lines"] == []
    assert after["cost_to_complete"]["amount"] == "0.5"

    # A line the collector owns in full needs nothing, so it has nothing to switch, but the copy sheet's swap list
    # still marks its cheapest version.
    set_lines(owner, deck_id, {named: 1, cheap: 0})
    owned = deck_cost(owner, deck_id)
    assert saving(owned["cheaper_versions"]) == ("priced", "0", "$0.00", "0", "0")
    assert owned["cheaper_versions"]["lines"] == []
    assert [(item["edition_id"], item["cheapest_edition_id"]) for item in owned["cheapest_versions"]] == [
        (named, cheap)]


def test_a_switch_merges_into_a_line_that_already_names_the_cheaper_version(store):
    editions = furrets()
    priced(store, editions, {(1, "reverse-holofoil"): "5", (1, "normal"): "0.25"})
    edition = ids(editions)
    named, cheap = edition[(1, "reverse-holofoil")], edition[(1, "normal")]
    owner, _ = new_owner()
    deck_id = a_deck(owner, {named: 2, cheap: 1})
    cheaper = deck_cost(owner, deck_id)["cheaper_versions"]
    [line] = cheaper["lines"]
    assert (line["named"]["listed"], line["cheaper"]["listed"], line["copies"]) == ("2", "1", "2")
    set_lines(owner, deck_id, switches(cheaper))
    assert deck_list(owner, deck_id) == {cheap: 3}


# ------------------------------------------------------------------ the Want List


def test_the_want_list_shows_each_sections_switches_and_the_combined_saving(store):
    editions = furrets()
    priced(store, editions, {(1, "reverse-holofoil"): "5", (1, "normal"): "0.25"})
    edition = ids(editions)
    named, cheap = edition[(1, "reverse-holofoil")], edition[(1, "normal")]
    owner, unsorted = new_owner()
    older = a_deck(owner, {named: 3}, "Older", 0)
    newer = a_deck(owner, {named: 2, cheap: 1}, "Newer", 1)
    hold(owner, unsorted, named, 1)       # the older Deck counts the Spare Copy
    body = want_list_cost(owner)
    sections = {section["deck_id"]: section["cheaper_versions"] for section in body["sections"]}
    assert saving(sections[older]) == ("priced", "9.5", "$9.50", "2", "2")
    assert saving(sections[newer]) == ("priced", "9.5", "$9.50", "3", "3")
    [first] = sections[older]["lines"]
    [second] = sections[newer]["lines"]
    assert (first["named"]["listed"], first["cheaper"]["listed"], first["copies"]) == ("3", "0", "2")
    assert (second["named"]["listed"], second["cheaper"]["listed"], second["copies"]) == ("2", "1", "2")
    # The combined total: 4 copies of the Reverse Holo still needed, each $4.75 cheaper as Normal; the Normal's own
    # copy has no cheaper version but counts toward the coverage.
    assert body["cheaper_total"] == {"status": "priced", "reason": None, "total_copies": "5", "priced_copies": "5",
                                     "amount": "19", "display_amount": "$19.00"}

    # One Deck at a time: the combined row is the largest need, and so is its saving.
    counting(owner, "one_at_a_time")
    body = want_list_cost(owner)
    assert (body["cheaper_total"]["amount"], body["cheaper_total"]["total_copies"]) == ("9.5", "3")

    scoped = want_list_cost(owner, newer)
    [section] = scoped["sections"]
    assert section["cheaper_versions"] == next(
        entry["cheaper_versions"] for entry in body["sections"] if entry["deck_id"] == newer)

    # One Deck at a time, the newer Deck counts the Spare Copy too, so only 1 of its 2 copies switches.
    set_lines(owner, newer, switches(section["cheaper_versions"]))
    assert deck_list(owner, newer) == {named: 1, cheap: 2}
    assert want_list_cost(owner, newer)["sections"][0]["cheaper_versions"]["lines"] == []


def test_a_want_list_with_nothing_to_get_saves_nothing(store, monkeypatch):
    editions = furrets()
    priced(store, editions, {(1, "normal"): "0.25"})
    owner, _ = new_owner()
    deck(owner, "Empty", 0)
    monkeypatch.setattr(prices, "_read_rows", lambda *a, **k: pytest.fail("a complete Want List read a price"))
    body = want_list_cost(owner)
    assert body["cheaper_total"] == {"status": "priced", "reason": None, "total_copies": "0", "priced_copies": "0",
                                     "amount": "0", "display_amount": "$0.00"}
    assert [section["cheaper_versions"]["lines"] for section in body["sections"]] == [[]]
