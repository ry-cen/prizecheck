"""Sort (#805, ADR 0028) at the signed HTTP seam: POST /api/moves/sort moves copies from one source Storage Leaf to
several destinations in one transaction with one owner revision, replays by key, and writes one Inventory Undo record of
the `sort` kind that one Undo restores. The newest-only rule is unchanged. The previous release reads a `sort` record's
items with no source and answers UNDO_INCOMPATIBLE instead of misapplying it."""
import os
from concurrent.futures import ThreadPoolExecutor
from uuid import uuid4

import psycopg
import pytest

from test_batch_add import held, move_one, ok, revision, undo, undo_records
from test_decks import create
from test_holdings import add, call, fixture
from test_location_tree import make, tree
from test_moves import edition_like, leaf

MAX = 2**63 - 1

# The previous release's Undo, copied from api/app/core/inventory/moves.py as it was at d6513de8 (before #805), never
# imported, so a later change to the app can't make this test check itself. It sends every record kind but `add` down
# its Move path, reads each item's source as the item's source_id or else the record's, and answers 409
# UNDO_INCOMPATIBLE when any source reads NULL, before it changes anything.
PREVIOUS_UNDO_ENTRY = """SELECT action,destination_id,returns_as_surplus,expires_at<=clock_timestamp() AS expired
              FROM inventory_undo WHERE owner_id=%s AND id=%s"""
PREVIOUS_UNDO_WORK = """CREATE TEMP TABLE undo_work ON COMMIT DROP AS
              SELECT coalesce(p.source_id,u.source_id) AS source_id,p.edition_id,p.quantity
              FROM inventory_undo u
              CROSS JOIN LATERAL jsonb_to_recordset(u.payload) AS p(source_id uuid,edition_id uuid,quantity bigint)
              WHERE u.owner_id=%s AND u.id=%s"""
PREVIOUS_UNDO_INDEX = "CREATE UNIQUE INDEX ON undo_work(source_id,edition_id)"
PREVIOUS_UNDO_SOURCES = "SELECT DISTINCT source_id FROM undo_work"


def every_holding(owner):
    """Every Holding the owner has, with its version, read from the database: a Location that gained children has no
    Holdings route to read it through."""
    with psycopg.connect(os.environ["DATABASE_URL"]) as conn:
        return conn.execute("""SELECT location_id,edition_id,quantity,version FROM holding WHERE owner_id=%s
          ORDER BY location_id,edition_id""", (owner,)).fetchall()


def previous_release_refusal(owner, undo_id):
    """What the previous release's Undo of this record answers before it writes anything: UNDO_INCOMPATIBLE, or None when
    it would go on to move copies. Runs in a transaction that is rolled back."""
    with psycopg.connect(os.environ["DATABASE_URL"]) as conn:
        try:
            if conn.execute(PREVIOUS_UNDO_ENTRY, (owner, undo_id)).fetchone()[0] == "add":
                return "ADD_PATH"
            conn.execute(PREVIOUS_UNDO_WORK, (owner, undo_id))
            conn.execute(PREVIOUS_UNDO_INDEX)
            sources = [row[0] for row in conn.execute(PREVIOUS_UNDO_SOURCES)]
            return "UNDO_INCOMPATIBLE" if not sources or None in sources else None
        finally:
            conn.rollback()


def item(edition, copies, version, destination):
    return {"edition_id": edition, "quantity": str(copies), "expected_version": version, "destination_id": destination}


def sort(owner, source, items, key=None):
    return call("POST", "/api/moves/sort", owner,
                {"source_id": source, "items": items, "idempotency_key": str(key or uuid4())})


def versions(owner, location):
    """Each Holding's version in a Location, as {edition_id: version}."""
    return {holding["edition_id"]: holding["version"]
            for holding in ok(call("GET", f"/api/holdings/{location}", owner))["holdings"]}


def box():
    """An owner whose Unsorted holds 5 copies of one Card Edition and 2 of another, with two empty Storage Leaves."""
    owner, other, unsorted, other_leaf, first, generation = fixture()
    second = edition_like(first, generation)
    ok(add(owner, unsorted, first, "5"))
    ok(add(owner, unsorted, second, "2"))
    return owner, unsorted, other_leaf, first, second, leaf(owner, "Binder"), leaf(owner, "Trade binder")


def outcome(result):
    return {name: value for name, value in result.items() if name != "undo_id"}


def test_a_sort_splits_one_edition_across_two_destinations_in_one_revision_and_replays_by_key():
    owner, unsorted, _, first, second, binder, trade = box()
    version = versions(owner, unsorted)
    before = revision(owner)
    key = uuid4()
    items = [item(first, 3, version[first], binder), item(first, 2, version[first], trade),
             item(second, 1, version[second], trade)]
    result = ok(sort(owner, unsorted, items, key))
    assert outcome(result) == {"edition_count": 2, "copy_count": "6", "owner_revision": before + 1, "source_count": 1,
                               "already_at_destination_count": "0"}
    assert (held(owner, unsorted), held(owner, binder), held(owner, trade)) == (
        {second: "1"}, {first: "3"}, {first: "2", second: "1"})
    assert revision(owner) == before + 1
    # One Undo record for the whole sort; it names no single source or destination.
    newest = undo_records(owner)[0]
    assert {name: newest[name] for name in ("id", "action", "source_id", "destination_id", "source_count")} == {
        "id": result["undo_id"], "action": "sort", "source_id": None, "destination_id": None, "source_count": 1}
    # The same key and body, items in another order, replay the result and change nothing.
    assert ok(sort(owner, unsorted, items[::-1], key)) == result
    assert revision(owner) == before + 1 and held(owner, binder) == {first: "3"}
    reused = sort(owner, unsorted, [item(first, 3, version[first], trade)], key)
    assert reused.status_code == 409 and reused.json()["detail"]["code"] == "IDEMPOTENCY_KEY_REUSED"
    # Two identical requests at once apply once and answer alike.
    version = versions(owner, unsorted)
    again = uuid4()
    with ThreadPoolExecutor(max_workers=2) as pool:
        answers = list(pool.map(lambda _: sort(owner, unsorted, [item(second, 1, version[second], binder)], again),
                                range(2)))
    assert [answer.status_code for answer in answers] == [200, 200]
    assert answers[0].json() == answers[1].json()
    assert (held(owner, unsorted), held(owner, binder)) == ({}, {first: "3", second: "1"})
    assert revision(owner) == before + 2


def test_one_undo_restores_every_item_of_a_sort_and_keeps_what_a_destination_already_held():
    owner, unsorted, _, first, second, binder, trade = box()
    ok(add(owner, binder, first, "1"))
    earlier = move_one(owner, unsorted, second, binder)
    version = versions(owner, unsorted)
    result = ok(sort(owner, unsorted, [item(first, 4, version[first], binder), item(first, 1, version[first], trade),
                                       item(second, 1, version[second], trade)]))
    assert (held(owner, unsorted), held(owner, binder), held(owner, trade)) == (
        {}, {first: "5", second: "1"}, {first: "1", second: "1"})
    # The sort's record is the newest: the Move before it can't be undone first.
    not_newest = undo(owner, earlier["undo_id"])
    assert not_newest.status_code == 409 and not_newest.json()["detail"]["code"] == "UNDO_NOT_NEWEST"
    sorted_revision = revision(owner)
    restored = ok(undo(owner, result["undo_id"]))
    assert outcome(restored) == {"edition_count": 2, "copy_count": "6", "owner_revision": sorted_revision + 1,
                                 "source_count": 1, "already_at_destination_count": "0"}
    assert (held(owner, unsorted), held(owner, binder), held(owner, trade)) == (
        {first: "5", second: "1"}, {first: "1", second: "1"}, {})
    assert revision(owner) == sorted_revision + 1
    assert result["undo_id"] not in [record["id"] for record in undo_records(owner)]
    # The Move before the sort is the newest record again.
    ok(undo(owner, earlier["undo_id"]))
    assert (held(owner, unsorted), held(owner, binder)) == ({first: "5", second: "2"}, {first: "1"})


def test_undoing_a_sort_changes_nothing_once_a_destination_lost_copies_or_gained_children():
    owner, unsorted, _, first, second, binder, trade = box()
    version = versions(owner, unsorted)
    result = ok(sort(owner, unsorted, [item(first, 3, version[first], binder), item(first, 2, version[first], trade),
                                       item(second, 2, version[second], trade)]))
    moved = move_one(owner, trade, first, binder)
    assert call("DELETE", f"/api/moves/undo/{moved['undo_id']}", owner).status_code == 204
    before = (revision(owner), held(owner, unsorted), held(owner, binder), held(owner, trade))
    short = undo(owner, result["undo_id"])
    assert short.status_code == 409, short.text
    assert short.json()["detail"] == {"code": "UNDO_INCOMPATIBLE", "source_id": unsorted, "edition_id": first}
    assert (revision(owner), held(owner, unsorted), held(owner, binder), held(owner, trade)) == before
    # Put back, the copy makes the record whole again; then the Binder gains a child Location and holds no cards itself.
    back = move_one(owner, binder, first, trade)
    assert call("DELETE", f"/api/moves/undo/{back['undo_id']}", owner).status_code == 204
    node = next(node for node in tree(owner) if node["id"] == binder)
    converted = call("POST", "/api/location-tree", owner, {
        "name": "Pages", "parent_id": binder, "parent_version": node["version"], "conversion": "move_holdings_to_child",
        "idempotency_key": str(uuid4())})
    assert converted.status_code == 201, converted.text
    before = (revision(owner), held(owner, unsorted), held(owner, trade))
    gone = undo(owner, result["undo_id"])
    assert gone.status_code == 409, gone.text
    assert gone.json()["detail"] == {"code": "UNDO_INCOMPATIBLE", "destination_id": binder}
    assert (revision(owner), held(owner, unsorted), held(owner, trade)) == before


def stale(owner, unsorted, first, second, binder, trade, other_leaf):
    version = versions(owner, unsorted)
    return ([item(first, 1, version[first], binder), item(second, 1, version[second] + 1, trade)],
            409, {"code": "STALE_HOLDING", "source_id": unsorted, "edition_id": second})


def insufficient(owner, unsorted, first, second, binder, trade, other_leaf):
    version = versions(owner, unsorted)
    return ([item(first, 3, version[first], binder), item(first, 3, version[first], trade)],
            409, {"code": "INSUFFICIENT_QUANTITY", "source_id": unsorted, "edition_id": first})


def overflow(owner, unsorted, first, second, binder, trade, other_leaf):
    ok(add(owner, trade, first, str(MAX - 2)))
    version = versions(owner, unsorted)
    return ([item(first, 2, version[first], binder), item(first, 3, version[first], trade)],
            409, {"code": "QUANTITY_OVERFLOW", "source_id": unsorted, "edition_id": first, "destination_id": trade})


def gained_children(owner, unsorted, first, second, binder, trade, other_leaf):
    node = next(node for node in tree(owner) if node["id"] == trade)
    assert make(owner, "Pages", parent=node).status_code == 201
    version = versions(owner, unsorted)
    return ([item(first, 1, version[first], binder), item(second, 1, version[second], trade)],
            404, {"code": "LOCATION_NOT_FOUND", "destination_id": trade})


def deck(owner, unsorted, first, second, binder, trade, other_leaf):
    found = create(owner).json()["location"]["id"]
    version = versions(owner, unsorted)
    return ([item(first, 1, version[first], binder), item(second, 1, version[second], found)],
            422, {"code": "DESTINATION_IS_DECK", "destination_id": found})


def the_source(owner, unsorted, first, second, binder, trade, other_leaf):
    version = versions(owner, unsorted)
    return ([item(first, 1, version[first], binder), item(second, 1, version[second], unsorted)],
            409, {"code": "SAME_LOCATION", "destination_id": unsorted})


def twice_to_one_destination(owner, unsorted, first, second, binder, trade, other_leaf):
    version = versions(owner, unsorted)
    return ([item(first, 1, version[first], binder), item(first, 2, version[first], binder)],
            422, {"code": "DUPLICATE_MOVE_ITEM"})


def another_owners_destination(owner, unsorted, first, second, binder, trade, other_leaf):
    version = versions(owner, unsorted)
    return ([item(first, 1, version[first], binder), item(second, 1, version[second], other_leaf)],
            404, {"code": "LOCATION_NOT_FOUND", "destination_id": other_leaf})


@pytest.mark.parametrize("refusal", [stale, insufficient, overflow, gained_children, deck, the_source,
                                     twice_to_one_destination, another_owners_destination], ids=lambda f: f.__name__)
def test_a_refused_sort_changes_nothing_and_names_what_to_check(refusal):
    owner, unsorted, other_leaf, first, second, binder, trade = box()
    items, status, detail = refusal(owner, unsorted, first, second, binder, trade, other_leaf)
    before = (revision(owner), every_holding(owner), undo_records(owner))
    refused = sort(owner, unsorted, items)
    assert refused.status_code == status, refused.text
    assert refused.json()["detail"] == detail
    assert (revision(owner), every_holding(owner), undo_records(owner)) == before


def test_another_owners_source_is_not_found():
    owner, unsorted, other_leaf, first, _, binder, _ = box()
    refused = sort(owner, other_leaf, [item(first, 1, 1, binder)])
    assert refused.status_code == 404 and refused.json()["detail"] == {"code": "LOCATION_NOT_FOUND", "source_id": other_leaf}


def test_a_deck_is_never_a_sort_source():
    """The Sort Unsorted dialog sorts Storage Leaves that aren't Decks; a Deck's copies leave it through the Pick List or a
    Move."""
    owner, unsorted, _, first, _, binder, _ = box()
    found = create(owner).json()["location"]["id"]
    move_one(owner, unsorted, first, found)
    version = versions(owner, found)
    before = (revision(owner), every_holding(owner), undo_records(owner))
    refused = sort(owner, found, [item(first, 1, version[first], binder)])
    assert refused.status_code == 422, refused.text
    assert refused.json()["detail"] == {"code": "SOURCE_IS_DECK", "source_id": found}
    assert (revision(owner), every_holding(owner), undo_records(owner)) == before


def test_a_sort_takes_at_most_300_items():
    """300 items fit the gateway's 64 KiB for this route with every number at its largest; a 301st is refused."""
    owner, unsorted, _, first, _, binder, _ = box()
    destinations = [str(uuid4()) for _ in range(301)]
    refused = sort(owner, unsorted, [item(first, 1, MAX, destination) for destination in destinations])
    assert refused.status_code == 422, refused.text
    assert refused.json()["detail"][0]["type"] == "too_long"
    # 300 get past validation to the first check that reads the owner's Locations.
    held_back = sort(owner, unsorted, [item(first, 1, MAX, destination) for destination in destinations[:300]])
    assert held_back.status_code == 404 and held_back.json()["detail"]["code"] == "LOCATION_NOT_FOUND"


def test_the_previous_release_refuses_a_sort_record_and_still_undoes_a_move():
    owner, unsorted, _, first, second, binder, trade = box()
    moved = move_one(owner, unsorted, second, trade)
    # The previous release goes on to undo an ordinary Move...
    assert previous_release_refusal(owner, moved["undo_id"]) is None
    version = versions(owner, unsorted)
    result = ok(sort(owner, unsorted, [item(first, 3, version[first], binder), item(first, 2, version[first], trade),
                                       item(second, 1, version[second], binder)]))
    # ...and answers UNDO_INCOMPATIBLE for a sort, whose items it reads with no source, one Edition twice included.
    assert previous_release_refusal(owner, result["undo_id"]) == "UNDO_INCOMPATIBLE"
    # The database keeps every sort record in that shape: no source or destination on the record, and one source.
    with psycopg.connect(os.environ["DATABASE_URL"]) as conn:
        for source_id, destination_id, source_count in ((unsorted, None, 1), (None, binder, 1), (None, None, 2)):
            with pytest.raises(psycopg.errors.CheckViolation), conn.transaction():
                conn.execute("""INSERT INTO inventory_undo(id,owner_id,action,source_id,destination_id,source_count,payload)
                  VALUES (%s,%s,'sort',%s,%s,%s,'[]')""", (uuid4(), owner, source_id, destination_id, source_count))
