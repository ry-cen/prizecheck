"""Creating several Locations in one command (scan sorting, Writes, Stage 1) through signed HTTP against real PostgreSQL."""
import os
from uuid import uuid4

import psycopg

from test_location_conversion import holdings, stocked_owner
from test_location_tree import call, make, tree


def batch(owner, *locations, key=None):
    return call("POST", "/api/location-tree/batch", owner, {"locations": list(locations), "idempotency_key": str(key or uuid4())})


def revision(owner):
    response = call("GET", "/api/location-tree", owner)
    return response.json()["owner_revision"]


def refused(response, status, code, **detail):
    assert response.status_code == status, response.text
    assert response.json()["detail"] == {"code": code, **detail}


def by_key(response):
    assert response.status_code == 201, response.text
    return {entry["key"]: entry for entry in response.json()["locations"]}


def test_a_nested_tree_some_for_trade_is_created_in_one_step():
    owner = str(uuid4())
    shelf = make(owner, "Shelf").json()["location"]
    before, count = revision(owner), len(tree(owner))
    answer = by_key(batch(owner,
                          {"key": "box", "name": " Trade box ", "for_trade": True},
                          {"key": "a", "name": "Row A", "parent_key": "box"},
                          {"key": "a1", "name": "Pile 1", "parent_key": "a"},
                          {"key": "keep", "name": "Keepers", "parent_id": shelf["id"], "parent_version": shelf["version"]}))
    assert revision(owner) == before + 1
    nodes = {node["id"]: node for node in tree(owner)}
    assert len(nodes) == count + 4
    assert not any(entry["existed"] for entry in answer.values())
    assert answer["box"]["location"]["name"] == "Trade box" and answer["box"]["location"]["kind"] == "organization"
    assert answer["a"]["location"]["parent_id"] == answer["box"]["location"]["id"]
    assert answer["a1"]["location"]["depth"] == 3 and answer["a1"]["location"]["kind"] == "storage_leaf"
    assert answer["keep"]["location"]["parent_id"] == shelf["id"]
    assert nodes[shelf["id"]]["kind"] == "organization"
    assert [answer[key]["for_trade"] for key in ("box", "a", "a1", "keep")] == [True, True, True, False]
    assert nodes[answer["box"]["location"]["id"]]["own_for_trade"] and not nodes[answer["a1"]["location"]["id"]]["own_for_trade"]
    assert nodes[answer["a1"]["location"]["id"]]["for_trade"]
    for entry in answer.values():
        assert nodes[entry["location"]["id"]]["version"] == entry["location"]["version"]


def test_an_existing_storage_leaf_or_organizational_location_is_used_by_name():
    owner = str(uuid4())
    binder = make(owner, "Binder").json()["location"]
    shelf = make(owner, "Shelf").json()["location"]
    make(owner, "Old", next(node for node in tree(owner) if node["id"] == shelf["id"]))
    count = len(tree(owner))
    answer = by_key(batch(owner,
                          {"key": "binder", "name": "BINDER", "for_trade": True},
                          {"key": "shelf", "name": "shelf"},
                          {"key": "new", "name": "New", "parent_key": "shelf"}))
    assert answer["binder"]["existed"] and answer["binder"]["location"]["id"] == binder["id"]
    assert answer["binder"]["location"]["name"] == "Binder" and answer["binder"]["location"]["kind"] == "storage_leaf"
    assert not answer["binder"]["for_trade"]
    assert answer["shelf"]["existed"] and answer["shelf"]["location"]["kind"] == "organization"
    assert not answer["new"]["existed"] and answer["new"]["location"]["parent_id"] == shelf["id"]
    nodes = tree(owner)
    assert len(nodes) == count + 1
    assert not next(node for node in nodes if node["id"] == binder["id"])["own_for_trade"]


def test_a_deck_name_or_a_stocked_parent_refuses_the_whole_batch():
    owner, root, _ = stocked_owner()
    with psycopg.connect(os.environ["DATABASE_URL"]) as conn:
        conn.execute("INSERT INTO location(id,owner_id,name,kind) VALUES (%s,%s,'Test Deck','deck')", (uuid4(), owner))
    before, count = revision(owner), len(tree(owner))
    refused(batch(owner, {"key": "new", "name": "New"}, {"key": "deck", "name": "test deck"}), 409, "LOCATION_NAME_CONFLICT", key="deck")
    refused(batch(owner, {"key": "new", "name": "New"}, {"key": "inbox", "name": "unsorted"},
                  {"key": "pile", "name": "Pile", "parent_key": "inbox"}),
            409, "STOCKED_LOCATION_REQUIRES_CONVERSION", key="pile", location_id=root["id"])
    refused(batch(owner, {"key": "new", "name": "New"}, {"key": "pile", "name": "Pile", "parent_id": root["id"], "parent_version": root["version"]}),
            409, "STOCKED_LOCATION_REQUIRES_CONVERSION", key="pile", location_id=root["id"])
    assert revision(owner) == before and len(tree(owner)) == count
    assert holdings(owner)[0]["location_id"] == root["id"]


def test_parents_names_size_and_depth_are_checked():
    owner = str(uuid4())
    shelf = make(owner, "Shelf").json()["location"]
    make(owner, "Old", shelf)
    count = len(tree(owner))
    refused(batch(owner, {"key": "a", "name": "A", "parent_id": shelf["id"], "parent_version": shelf["version"]}), 409, "STALE_LOCATION", key="a")
    refused(batch(owner, {"key": "a", "name": "A", "parent_key": "b"}, {"key": "b", "name": "B"}), 422, "INVALID_LOCATION_BATCH", key="a")
    refused(batch(owner, {"key": "a", "name": "A"}, {"key": "a", "name": "B"}), 422, "INVALID_LOCATION_BATCH", key="a")
    refused(batch(owner, {"key": "a", "name": "A"}, {"key": "b", "name": "B", "parent_key": "a", "parent_id": shelf["id"]}),
            422, "INVALID_LOCATION_BATCH", key="b")
    refused(batch(owner, {"key": "a", "name": " "}), 422, "INVALID_LOCATION_NAME", key="a")
    refused(batch(owner, {"key": "a", "name": "x" * 121}), 422, "INVALID_LOCATION_NAME", key="a")
    assert batch(owner, *({"key": str(n), "name": f"Box {n}"} for n in range(101))).status_code == 422
    chain = [{"key": "0", "name": "Level 1"}, *({"key": str(n), "name": f"Level {n + 1}", "parent_key": str(n - 1)} for n in range(1, 13))]
    refused(batch(owner, *chain), 409, "LOCATION_DEPTH_LIMIT", key="12")
    assert len(tree(owner)) == count
    answer = by_key(batch(owner, *chain[:12]))
    assert answer["11"]["location"]["depth"] == 12
    assert len(by_key(batch(owner, *({"key": str(n), "name": f"Box {n}"} for n in range(100))))) == 100


def test_a_retry_returns_the_first_answer_and_another_body_is_refused():
    owner = str(uuid4())
    key = uuid4()
    first = batch(owner, {"key": "box", "name": "Box"}, {"key": "pile", "name": "Pile", "parent_key": "box"}, key=key)
    assert first.status_code == 201, first.text
    before, count = revision(owner), len(tree(owner))
    again = batch(owner, {"key": "box", "name": "Box"}, {"key": "pile", "name": "Pile", "parent_key": "box"}, key=key)
    assert again.status_code == 201 and again.json() == first.json()
    assert revision(owner) == before and len(tree(owner)) == count
    refused(batch(owner, {"key": "box", "name": "Other"}, key=key), 409, "IDEMPOTENCY_KEY_REUSED")
    fresh = by_key(batch(owner, {"key": "box", "name": "Box"}, {"key": "pile", "name": "Pile", "parent_key": "box"}))
    assert fresh["box"]["existed"] and fresh["pile"]["existed"]
    assert fresh["pile"]["location"]["id"] == first.json()["locations"][1]["location"]["id"]


def test_two_entries_with_one_name_under_one_parent_refuse_the_batch():
    owner = str(uuid4())
    shelf = make(owner, "Shelf").json()["location"]
    under_shelf = {"parent_id": shelf["id"], "parent_version": shelf["version"]}
    before, count = revision(owner), len(tree(owner))
    refused(batch(owner, {"key": "a", "name": "Box"}, {"key": "b", "name": " box ", "for_trade": True}),
            422, "INVALID_LOCATION_BATCH", key="b")
    refused(batch(owner, {"key": "box", "name": "Box"}, {"key": "a", "name": "Pile", "parent_key": "box"},
                  {"key": "b", "name": "PILE", "parent_key": "box"}), 422, "INVALID_LOCATION_BATCH", key="b")
    refused(batch(owner, {"key": "a", "name": "Pile", **under_shelf}, {"key": "b", "name": "pile", **under_shelf}),
            422, "INVALID_LOCATION_BATCH", key="b")
    refused(batch(owner, {"key": "shelf", "name": "Shelf"}, {"key": "a", "name": "Pile", **under_shelf},
                  {"key": "b", "name": "Pile", "parent_key": "shelf"}), 422, "INVALID_LOCATION_BATCH", key="b")
    assert revision(owner) == before and len(tree(owner)) == count


def test_a_batch_that_only_reuses_locations_changes_nothing():
    owner = str(uuid4())
    key = uuid4()
    starter = ({"key": "box", "name": "Box"}, {"key": "pile", "name": "Pile", "parent_key": "box"})
    assert batch(owner, *starter).status_code == 201
    before, count = revision(owner), len(tree(owner))
    again = batch(owner, *starter, key=key)
    assert all(entry["existed"] for entry in by_key(again).values())
    assert again.json()["owner_revision"] == before and again.json()["parents"] == []
    assert revision(owner) == before and len(tree(owner)) == count
    replayed = batch(owner, *starter, key=key)
    assert replayed.status_code == 201 and replayed.json() == again.json()
    assert revision(owner) == before


def test_the_answer_gives_each_existing_parent_its_new_version_for_the_next_batch():
    owner = str(uuid4())
    shelf = make(owner, "Shelf").json()["location"]
    first = batch(owner, {"key": "a", "name": "A", "parent_id": shelf["id"], "parent_version": shelf["version"]},
                  {"key": "b", "name": "B", "parent_id": shelf["id"], "parent_version": shelf["version"]},
                  {"key": "c", "name": "C", "parent_key": "b"})
    assert first.status_code == 201, first.text
    current = next(node for node in tree(owner) if node["id"] == shelf["id"])
    assert first.json()["parents"] == [{"id": shelf["id"], "version": current["version"]}]
    (parent,) = first.json()["parents"]
    second = by_key(batch(owner, {"key": "d", "name": "D", "parent_id": parent["id"], "parent_version": parent["version"]}))
    assert second["d"]["location"]["parent_id"] == shelf["id"] and not second["d"]["existed"]
