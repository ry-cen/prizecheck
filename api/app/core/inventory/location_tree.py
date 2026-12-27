"""Owner-scoped Location tree commands and read model."""
import hashlib
import json
from collections.abc import Iterator
from contextlib import contextmanager
from typing import Any
from uuid import UUID, uuid4

import psycopg
from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field

from app.core.ops.api_errors import api_error
from app.core.game_runtime import GameRuntime, RootUnsorted, game_runtime, verified_user
from ..social import counts
from ..social.hidden_locations import hidden_by, own_hidden

router = APIRouter(prefix="/api/location-tree", tags=["locations"])


class TreeNode(BaseModel):
    id: UUID
    name: str
    kind: str
    parent_id: UUID | None
    version: int
    depth: int


class TreeLocation(TreeNode):
    """A tree row with the copies stored directly in it: the sum of its Holdings' quantities as a
    decimal string, "0" for Organizational Locations and empty leaves. ``hidden``: the collector hid it
    from Friends; ``hidden_by``: the nearest Location above it the collector hid, which hides it too
    (social network #249). ``for_trade``: its cards are offered for trade, because the collector marked it
    or a Location above it (Trading #267); unlike ``hidden`` it is the effective answer, not only the
    collector's own mark. ``own_for_trade``: the collector's own mark. ``for_trade_by``: the nearest marked Location above it, or None. A Deck is never
    For trade, even inside a marked Location: False and None. Only the tree read carries these; stored
    command answers keep ``TreeNode``."""
    copy_count: str
    hidden: bool
    hidden_by: UUID | None
    own_for_trade: bool
    for_trade: bool
    for_trade_by: UUID | None


class TreeResponse(BaseModel):
    locations: list[TreeLocation]
    owner_revision: int
    # Copies the collector lent to Friends (social network #253): in no Location, still theirs; the tree's Lent out
    # entry shows them (``GET /api/loans/lent-out``).
    lent_copies: str
    # Borrowed Copies the collector holds (social network #254): in their Locations, never theirs, so in no count
    # above; the tree's Borrowed entry lists them (``GET /api/loans/borrowed``).
    borrowed_copies: str


class LocationCommandResult(BaseModel):
    location: TreeNode
    owner_revision: int


class CreateLocation(BaseModel):
    name: str
    parent_id: UUID | None = None
    parent_version: int | None = Field(default=None, ge=1)
    conversion: str | None = None
    idempotency_key: UUID


class EditLocation(BaseModel):
    name: str | None = None
    parent_id: UUID | None = None
    parent_version: int | None = Field(default=None, ge=1)
    conversion: str | None = None
    version: int = Field(ge=1)
    idempotency_key: UUID


class DeleteLocation(BaseModel):
    name: str
    version: int = Field(ge=1)
    idempotency_key: UUID


class DeleteLocationResult(BaseModel):
    deleted_id: UUID
    owner_revision: int


class SetLocationHidden(BaseModel):
    hidden: bool
    version: int = Field(ge=1)
    idempotency_key: UUID


class LocationHiddenResult(BaseModel):
    location: TreeNode
    hidden: bool
    hidden_by: UUID | None


class SetLocationForTrade(BaseModel):
    for_trade: bool
    version: int = Field(ge=1)
    idempotency_key: UUID


class LocationForTradeResult(BaseModel):
    """``for_trade`` and ``for_trade_by`` as the tree read now reports them for this Location."""
    location: TreeNode
    for_trade: bool
    for_trade_by: UUID | None


class NewLocation(BaseModel):
    """One Location of a batch. ``key`` names it within the batch. Its parent is an existing Location (``parent_id``
    with its ``parent_version``), a Location earlier in the batch (``parent_key``), or neither for a top-level one."""
    key: str = Field(min_length=1, max_length=64)
    name: str
    parent_id: UUID | None = None
    parent_key: str | None = None
    parent_version: int | None = Field(default=None, ge=1)
    for_trade: bool = False


class CreateLocations(BaseModel):
    locations: list[NewLocation] = Field(min_length=1, max_length=100)
    idempotency_key: UUID


class BatchLocation(BaseModel):
    """The Location a batch entry's ``key`` stands for, as it is after the batch. ``existed``: a sibling with the same
    name, ignoring case, was used instead of a new one, and its For trade mark was left as it was. Only a
    ``storage_leaf`` can hold cards: an existing Organizational Location is used as a parent only. ``for_trade`` as the
    tree read reports it, marked or inside a marked Location."""
    key: str
    location: TreeNode
    existed: bool
    for_trade: bool


class CreateLocationsResult(BaseModel):
    locations: list[BatchLocation]
    owner_revision: int


error = api_error  # other modules import location_tree.error


def refuse(status: int, code: str, **detail):
    """Like ``error``, but every detail field is sent as a string, ``None`` included, for a refusal that tells the client more."""
    raise HTTPException(status, {"code": code, **{key: str(value) for key, value in detail.items()}})


def cleaned_name(name: str) -> str:
    value = name.strip()
    if not value or len(value) > 120 or any(ord(c) < 32 for c in value):
        error(422, "INVALID_LOCATION_NAME")
    return value


def is_root_unsorted(row) -> bool:
    """Whether ``row`` is the collector's root Unsorted: the top-level Location named Unsorted, one per owner
    (``one_unsorted_root_per_owner``)."""
    return row["parent_id"] is None and row["name"] == "Unsorted"


# True for an owner who never had a Location: none now and no recorded command. An Unsorted the collector deleted, moved
# or renamed left its command behind, so theirs is never made again (#956).
NEVER_HAD_A_LOCATION = """(NOT EXISTS (SELECT 1 FROM location l WHERE l.owner_id=o.user_id)
  AND NOT EXISTS (SELECT 1 FROM location_command c WHERE c.owner_id=o.user_id))"""


def lock_tree_owner(conn, user_id: str, root_unsorted: RootUnsorted) -> int:
    """Takes the owner lock, making the owner row on a first call and the root Unsorted of an owner who never had one, and
    returns the owner's revision. A game whose root Unsorted is fixed makes a missing one on every call."""
    conn.execute("INSERT INTO inventory_owner (user_id) VALUES (%s) ON CONFLICT DO NOTHING", (user_id,))
    owner = conn.execute(f"SELECT o.revision, {NEVER_HAD_A_LOCATION} AS unplaced FROM inventory_owner o WHERE o.user_id=%s FOR UPDATE",
                         (user_id,)).fetchone()
    fixed = root_unsorted is RootUnsorted.FIXED
    if owner["unplaced"] or fixed:
        # Asked again under the lock: another call may have made one, and its collector changed it, during the wait.
        conn.execute(f"""INSERT INTO location(id,owner_id,parent_id,name,kind)
          SELECT %s,o.user_id,NULL,'Unsorted','storage_leaf' FROM inventory_owner o WHERE o.user_id=%s AND (%s OR {NEVER_HAD_A_LOCATION})
          ON CONFLICT (owner_id,name) WHERE parent_id IS NULL AND name='Unsorted' DO NOTHING""", (uuid4(), user_id, fixed))
    return owner["revision"]


def owner_and_rows(conn, user_id: str, root_unsorted: RootUnsorted = RootUnsorted.MANAGEABLE):
    """``lock_tree_owner``, then the owner's revision and Locations by id."""
    revision = lock_tree_owner(conn, user_id, root_unsorted)
    return revision, location_rows(conn, user_id)


@contextmanager
def owner_snapshot(connect, user_id: str, root_unsorted: RootUnsorted) -> Iterator[tuple[Any, int]]:
    """For reads only: yields a connection and the owner's revision, so the revision and everything read on the
    connection come from one snapshot. It takes no lock, so a read never waits behind a save. A first call, or a
    root Unsorted ``lock_tree_owner`` would make, is created in its own transaction first. A write uses ``owner_and_rows``."""
    with connect() as conn:
        for _ in range(2):
            with conn.transaction():
                conn.execute("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY")
                owner = conn.execute(f"""SELECT o.revision, {NEVER_HAD_A_LOCATION} AS unplaced, EXISTS (SELECT 1 FROM location l
                    WHERE l.owner_id=o.user_id AND l.parent_id IS NULL AND l.name='Unsorted') AS rooted
                  FROM inventory_owner o WHERE o.user_id=%s""", (user_id,)).fetchone()
                if owner and (owner["rooted"] or (root_unsorted is RootUnsorted.MANAGEABLE and not owner["unplaced"])):
                    yield conn, owner["revision"]
                    return
            with conn.transaction():
                lock_tree_owner(conn, user_id, root_unsorted)
    raise RuntimeError("the owner row is still missing after a first call")


def location_rows(conn, user_id: str) -> dict:
    """The owner's Locations by id."""
    rows = conn.execute("SELECT id,name,kind,parent_id,version FROM location WHERE owner_id=%s", (user_id,)).fetchall()
    return {row["id"]: row for row in rows}


def depth_of(node_id, rows):
    depth, seen = 0, set()
    while node_id is not None:
        if node_id in seen or node_id not in rows:
            error(409, "INVALID_LOCATION_TREE")
        seen.add(node_id)
        depth += 1
        node_id = rows[node_id]["parent_id"]
    return depth


def descendants(node_id, rows):
    result = {node_id}
    while True:
        next_result = result | {row["id"] for row in rows.values() if row["parent_id"] in result}
        if next_result == result:
            return result
        result = next_result


def node_model(row, rows):
    return TreeNode(**row, depth=depth_of(row["id"], rows))


def check_unfixed(row, root_unsorted: RootUnsorted):
    """Refuses (409 UNSORTED_FIXED) a command that would rename, move, delete or give children to ``row`` when it is the
    root Unsorted of a game that keeps it fixed."""
    if root_unsorted is RootUnsorted.FIXED and is_root_unsorted(row):
        error(409, "UNSORTED_FIXED")


def check_parent(parent_id, parent_version, rows, *, root_unsorted: RootUnsorted):
    if parent_id is None:
        return None
    parent = rows.get(parent_id)
    if parent is None:
        error(404, "LOCATION_NOT_FOUND")
    if parent["kind"] == "deck":
        error(409, "DECK_CANNOT_HAVE_CHILDREN")
    check_unfixed(parent, root_unsorted)
    if parent_version is None or parent["version"] != parent_version:
        error(409, "STALE_LOCATION")
    return parent


def check_name(name, parent_id, rows, exclude=None):
    if any(row["id"] != exclude and row["parent_id"] == parent_id and row["name"].casefold() == name.casefold() for row in rows.values()):
        error(409, "LOCATION_NAME_CONFLICT")


# Both name the owner although a Location's copies are always its owner's: no Holding index starts with the Location, so
# without the owner PostgreSQL searches every collector's Holdings (#1079).
HOLDS_COPIES = """SELECT 1 FROM holding WHERE owner_id=%(owner)s AND location_id=%(location)s
  UNION ALL SELECT 1 FROM borrowed_holding WHERE borrower_id=%(owner)s AND location_id=%(location)s LIMIT 1"""


def has_holdings(conn, owner_id, node_id):
    """Whether the owner's Location holds copies: Holdings, or Borrowed Copies (social network #253), which a Location keeps
    as it keeps Holdings."""
    return bool(conn.execute(HOLDS_COPIES, {"owner": owner_id, "location": node_id}).fetchone())


def move_holdings(conn, owner_id, source_id, target_id, next_revision):
    conn.execute("""UPDATE holding SET location_id=%s,version=%s
      WHERE owner_id=%s AND location_id=%s""", (target_id, next_revision, owner_id, source_id))
    # Loan picks follow the copies they take (social network #252), and Borrowed Copies move with the owned ones (#253).
    counts.move_picks(conn, owner_id, source_id, target_id)
    conn.execute("UPDATE borrowed_holding SET location_id=%s WHERE borrower_id=%s AND location_id=%s",
                 (target_id, owner_id, source_id))


def unsorted_child(conn, owner_id, parent_id, rows):
    check_name("Unsorted", parent_id, rows)
    row = conn.execute("""INSERT INTO location(id,owner_id,parent_id,name,kind)
      VALUES (%s,%s,%s,'Unsorted','storage_leaf') RETURNING id,name,kind,parent_id,version""",
                       (uuid4(), owner_id, parent_id)).fetchone()
    rows[row["id"]] = row
    return row


def own_for_trade(conn, owner_id: str) -> set[UUID]:
    """The Locations the owner marked For trade themselves (migration 140). Never a Deck: the
    location_deck_not_for_trade constraint refuses one. The tree read and the setter work out what is inside them with
    ``hidden_by`` over the tree already in memory; the SQL rule of migration 140 is for the Trade List's reads."""
    return {row["id"] for row in conn.execute("SELECT id FROM location WHERE owner_id=%s AND for_trade", (owner_id,))}


def for_trade_fields(row, marked: set[UUID], above: dict[UUID, UUID | None]) -> dict:
    """``for_trade`` and ``for_trade_by`` of one tree row: For trade when the collector marked it (``marked``) or a
    Location above it, ``above`` naming the nearest marked one. A Deck never is, even inside a marked Location."""
    if row["kind"] == "deck":
        return {"for_trade": False, "for_trade_by": None}
    by = above[row["id"]]
    return {"for_trade": row["id"] in marked or by is not None, "for_trade_by": by}


VOID_DIGEST = 'void:v1'


def replay_with_presence(conn, user_id, key, payload) -> tuple[str, bool, object]:
    digest = hashlib.sha256(json.dumps(payload, sort_keys=True, default=str).encode()).hexdigest()
    row = conn.execute("SELECT request_digest,response FROM location_command WHERE owner_id=%s AND request_key=%s", (user_id, key)).fetchone()
    if row is not None:
        if row["request_digest"] == VOID_DIGEST:
            error(409, "IDEMPOTENCY_KEY_VOID")
        if row["request_digest"] != digest:
            error(409, "IDEMPOTENCY_KEY_REUSED")
        return digest, True, row["response"]
    return digest, False, None



def replay(conn, user_id, key, payload):
    digest, _found, stored = replay_with_presence(conn, user_id, key, payload)
    return digest, stored

def record_response(conn, user_id, key, digest, stored) -> None:
    """Records ``stored`` (a JSON-ready dict) as the response of the command ``replay`` answers for this key."""
    conn.execute("INSERT INTO location_command(owner_id,request_key,request_digest,response) VALUES (%s,%s,%s,%s)",
                 (user_id, key, digest, json.dumps(stored)))


def store_result(conn, user_id, key, digest, row, rows):
    revision = conn.execute("UPDATE inventory_owner SET revision=revision+1 WHERE user_id=%s RETURNING revision", (user_id,)).fetchone()["revision"]
    result = LocationCommandResult(location=node_model(row, rows), owner_revision=revision).model_dump(mode="json")
    conn.execute("INSERT INTO location_command(owner_id,request_key,request_digest,response) VALUES (%s,%s,%s,%s)",
                 (user_id, key, digest, json.dumps(result)))
    return result


@router.get("", response_model=TreeResponse)
def tree(user_id: str = Depends(verified_user), game: GameRuntime = Depends(game_runtime)):
    with owner_snapshot(game.connect, user_id, game.root_unsorted) as (conn, revision):
        rows = location_rows(conn, user_id)
        copies = {row["location_id"]: row["copies"] for row in conn.execute(
            "SELECT location_id,sum(quantity)::text AS copies FROM holding WHERE owner_id=%s GROUP BY location_id", (user_id,)).fetchall()}
        parents = {row_id: row["parent_id"] for row_id, row in rows.items()}
        hidden = own_hidden(conn, user_id)
        above = hidden_by(parents, hidden)
        marked = own_for_trade(conn, user_id)
        trade_above = hidden_by(parents, marked)
        return TreeResponse(locations=[TreeLocation(**row, depth=depth_of(row["id"], rows), copy_count=copies.get(row["id"], "0"),
                                                    hidden=row["id"] in hidden, hidden_by=above[row["id"]],
                                                    own_for_trade=row["id"] in marked and row["kind"] != "deck",
                                                    **for_trade_fields(row, marked, trade_above))
                                       for row in sorted(rows.values(), key=lambda r: (depth_of(r["id"], rows), r["name"].casefold(), str(r["id"])))],
                            owner_revision=revision, lent_copies=str(sum(counts.lent_counts(conn, user_id, None).values())),
                            borrowed_copies=str(conn.execute(
                                'SELECT coalesce(sum(quantity), 0) AS copies FROM borrowed_holding WHERE borrower_id=%s',
                                (user_id,)).fetchone()['copies']))


@router.post("", response_model=LocationCommandResult, status_code=201)
def create_location(command: CreateLocation, user_id: str = Depends(verified_user), game: GameRuntime = Depends(game_runtime)):
    name = cleaned_name(command.name)
    with game.connect() as conn, conn.transaction():
        revision, rows = owner_and_rows(conn, user_id, game.root_unsorted)
        digest, previous = replay(conn, user_id, command.idempotency_key, command.model_dump(mode="json"))
        if previous:
            return previous
        parent = check_parent(command.parent_id, command.parent_version, rows, root_unsorted=game.root_unsorted)
        if parent and depth_of(parent["id"], rows) >= 12:
            error(409, "LOCATION_DEPTH_LIMIT")
        check_name(name, command.parent_id, rows)
        stocked = bool(parent and parent["kind"] == "storage_leaf" and has_holdings(conn, user_id, parent["id"]))
        if stocked and command.conversion not in ("move_holdings_to_child", "create_unsorted_child"):
            error(409, "STOCKED_LOCATION_REQUIRES_CONVERSION")
        if command.conversion and not stocked:
            error(409, "INVALID_LOCATION_CONVERSION")
        if parent:
            conn.execute("UPDATE location SET kind='organization',version=version+1 WHERE id=%s", (parent["id"],))
        new_id = uuid4()
        row = conn.execute("INSERT INTO location(id,owner_id,parent_id,name,kind) VALUES (%s,%s,%s,%s,'storage_leaf') RETURNING id,name,kind,parent_id,version",
                           (new_id, user_id, command.parent_id, name)).fetchone()
        rows[row["id"]] = row
        if stocked:
            target = row if command.conversion == "move_holdings_to_child" else unsorted_child(conn, user_id, parent["id"], rows)
            move_holdings(conn, user_id, parent["id"], target["id"], revision + 1)
        return store_result(conn, user_id, command.idempotency_key, digest, row, rows)


def batch_names(command: CreateLocations) -> list[str]:
    """The cleaned name of each entry, after checking the batch's shape: unique keys, and a parent that is an existing
    Location or an earlier entry, never both."""
    keys: set[str] = set()
    names = []
    for entry in command.locations:
        names.append(cleaned_name(entry.name))
        by_key = entry.parent_key is not None
        if entry.key in keys or (by_key and (entry.parent_key not in keys or entry.parent_id is not None or entry.parent_version is not None)):
            error(422, "INVALID_LOCATION_BATCH")
        keys.add(entry.key)
    return names


@router.post("/batch", response_model=CreateLocationsResult, status_code=201)
def create_locations(command: CreateLocations, user_id: str = Depends(verified_user), game: GameRuntime = Depends(game_runtime)):
    """Create up to 100 Locations in one transaction, for the places a sort sends cards (Scan sorting, Writes, Stage 1).
    A name that matches an existing sibling, ignoring case, uses that Location: a Storage Leaf as it is, an
    Organizational Location as a parent. A Deck refuses the batch (LOCATION_NAME_CONFLICT), and so does a Storage Leaf
    holding cards that would get a child (STOCKED_LOCATION_REQUIRES_CONVERSION with its ``location_id``), and so do two
    entries with the same name, ignoring case, under the same parent (INVALID_LOCATION_BATCH). A refusal creates
    nothing. Advances the owner revision once, and only when it creates a Location, so a batch that only reuses
    Locations changes nothing. Idempotent."""
    names = batch_names(command)
    with game.connect() as conn, conn.transaction():
        revision, rows = owner_and_rows(conn, user_id, game.root_unsorted)
        digest, previous = replay(conn, user_id, command.idempotency_key, {"action": "create_batch", **command.model_dump(mode="json")})
        if previous:
            return previous
        # Parent versions are checked before any entry changes them.
        for entry in command.locations:
            check_parent(entry.parent_id, entry.parent_version, rows, root_unsorted=game.root_unsorted)
        ids: dict[str, UUID] = {}
        created: set[UUID] = set()
        named: set[tuple[UUID | None, str]] = set()
        for entry, name in zip(command.locations, names):
            parent_id = ids[entry.parent_key] if entry.parent_key is not None else entry.parent_id
            if (parent_id, name.casefold()) in named:
                error(422, "INVALID_LOCATION_BATCH")
            named.add((parent_id, name.casefold()))
            sibling = next((row for row in rows.values()
                            if row["parent_id"] == parent_id and row["name"].casefold() == name.casefold()), None)
            if sibling is not None:
                if sibling["kind"] == "deck":
                    error(409, "LOCATION_NAME_CONFLICT")
                ids[entry.key] = sibling["id"]
                continue
            if parent_id is not None:
                parent = rows[parent_id]
                check_unfixed(parent, game.root_unsorted)
                if depth_of(parent_id, rows) >= 12:
                    error(409, "LOCATION_DEPTH_LIMIT")
                if parent["kind"] == "storage_leaf" and has_holdings(conn, user_id, parent_id):
                    error(409, "STOCKED_LOCATION_REQUIRES_CONVERSION", location_id=parent_id)
                rows[parent_id] = conn.execute("""UPDATE location SET kind='organization',version=version+1 WHERE id=%s
                  RETURNING id,name,kind,parent_id,version""", (parent_id,)).fetchone()
            row = conn.execute("""INSERT INTO location(id,owner_id,parent_id,name,kind,for_trade)
              VALUES (%s,%s,%s,%s,'storage_leaf',%s) RETURNING id,name,kind,parent_id,version""",
                               (uuid4(), user_id, parent_id, name, entry.for_trade)).fetchone()
            rows[row["id"]] = row
            ids[entry.key] = row["id"]
            created.add(row["id"])
        if created:
            revision = conn.execute("UPDATE inventory_owner SET revision=revision+1 WHERE user_id=%s RETURNING revision", (user_id,)).fetchone()["revision"]
        marked = own_for_trade(conn, user_id)
        above = hidden_by({row_id: row["parent_id"] for row_id, row in rows.items()}, marked)
        result = CreateLocationsResult(
            locations=[BatchLocation(key=entry.key, location=node_model(rows[ids[entry.key]], rows), existed=ids[entry.key] not in created,
                                     for_trade=for_trade_fields(rows[ids[entry.key]], marked, above)["for_trade"])
                       for entry in command.locations],
            owner_revision=revision).model_dump(mode="json")
        record_response(conn, user_id, command.idempotency_key, digest, result)
        return result


@router.patch("/{location_id}", response_model=LocationCommandResult)
def edit_location(location_id: UUID, command: EditLocation, user_id: str = Depends(verified_user), game: GameRuntime = Depends(game_runtime)):
    return apply_edit(location_id, command, user_id, deck=False, connect=game.connect, root_unsorted=game.root_unsorted)


def apply_edit(location_id: UUID, command: EditLocation, user_id: str, *, deck: bool, connect,
               root_unsorted: RootUnsorted):
    """Rename and/or reparent one Location in one transaction.

    The Location command (deck=False) and the Deck command (deck=True, ``PATCH /api/decks/{id}``)
    share every rule here: stale versions, sibling names, depth, cycles, stocked-leaf conversion,
    the game's root Unsorted rule and idempotent replay. Each command accepts only its own kind. A Deck
    never gains children, because ``check_parent`` refuses a Deck as the new parent."""
    name = cleaned_name(command.name) if command.name is not None else None
    with connect() as conn, conn.transaction():
        revision, rows = owner_and_rows(conn, user_id, root_unsorted)
        fields = command.model_dump(mode="json", exclude_unset=True)
        # The Location digest payload is unchanged so stored Location commands keep replaying.
        # The Deck payload is tagged, so one key can't replay across the two commands.
        request = ({"action": "edit_deck", "deck_id": str(location_id), **fields} if deck
                   else {"location_id": str(location_id), **fields})
        digest, previous = replay(conn, user_id, command.idempotency_key, request)
        if previous:
            return previous
        current = rows.get(location_id)
        if deck:
            if current is None or current["kind"] != "deck":
                error(404, "DECK_NOT_FOUND")
        else:
            if current is None:
                error(404, "LOCATION_NOT_FOUND")
            if current["kind"] == "deck":
                error(409, "DECK_REQUIRES_DECK_COMMAND")
            check_unfixed(current, root_unsorted)
        if current["version"] != command.version:
            error(409, "STALE_LOCATION")
        if command.name is None and "parent_id" not in command.model_fields_set:
            error(400, "EMPTY_LOCATION_EDIT")
        destination = command.parent_id if "parent_id" in command.model_fields_set else current["parent_id"]
        moving = destination != current["parent_id"]
        if command.conversion and not moving:
            error(409, "INVALID_LOCATION_CONVERSION")
        if not deck and is_root_unsorted(current) and (moving or (name is not None and name != current["name"])):
            if has_holdings(conn, user_id, location_id) or any(row["parent_id"] == location_id for row in rows.values()):
                error(409, "LOCATION_NOT_EMPTY")
        if moving:
            parent = check_parent(destination, command.parent_version, rows, root_unsorted=root_unsorted)
            branch = descendants(location_id, rows)
            if destination in branch:
                error(409, "LOCATION_CYCLE")
            max_relative = max(depth_of(node_id, rows) - depth_of(location_id, rows) for node_id in branch)
            if (depth_of(destination, rows) if destination else 0) + 1 + max_relative > 12:
                error(409, "LOCATION_DEPTH_LIMIT")
            if parent:
                stocked = parent["kind"] == "storage_leaf" and has_holdings(conn, user_id, parent["id"])
                if stocked and command.conversion != "create_unsorted_child":
                    error(409, "STOCKED_LOCATION_REQUIRES_CONVERSION")
                if command.conversion and not stocked:
                    error(409, "INVALID_LOCATION_CONVERSION")
                conn.execute("UPDATE location SET kind='organization',version=version+1 WHERE id=%s", (parent["id"],))
                if stocked:
                    unsorted = unsorted_child(conn, user_id, parent["id"], rows)
                    move_holdings(conn, user_id, parent["id"], unsorted["id"], revision + 1)
            elif command.conversion:
                error(409, "INVALID_LOCATION_CONVERSION")
            old_parent_id = current["parent_id"]
            if old_parent_id is not None:
                last_child = not any(r["parent_id"] == old_parent_id and r["id"] != location_id for r in rows.values())
                conn.execute("UPDATE location SET kind=%s,version=version+1 WHERE id=%s", ('storage_leaf' if last_child else 'organization', old_parent_id))
        check_name(name or current["name"], destination, rows, exclude=location_id)
        row = conn.execute("UPDATE location SET name=%s,parent_id=%s,version=version+1 WHERE id=%s RETURNING id,name,kind,parent_id,version",
                           (name or current["name"], destination, location_id)).fetchone()
        rows[row["id"]] = row
        return store_result(conn, user_id, command.idempotency_key, digest, row, rows)


@router.delete("/{location_id}", response_model=DeleteLocationResult)
def delete_location(location_id: UUID, command: DeleteLocation, user_id: str = Depends(verified_user), game: GameRuntime = Depends(game_runtime)):
    name = cleaned_name(command.name)
    with game.connect() as conn, conn.transaction():
        revision, rows = owner_and_rows(conn, user_id, game.root_unsorted)
        digest, previous = replay(conn, user_id, command.idempotency_key,
                                  {"action": "delete", "location_id": str(location_id), **command.model_dump(mode="json")})
        if previous:
            return previous
        current = rows.get(location_id)
        if current is None:
            error(404, "LOCATION_NOT_FOUND")
        if current["kind"] == "deck":
            error(409, "DECK_REQUIRES_DECK_COMMAND")
        check_unfixed(current, game.root_unsorted)
        if current["version"] != command.version:
            error(409, "STALE_LOCATION")
        if current["name"] != name:
            error(409, "LOCATION_NAME_CONFIRMATION_MISMATCH")
        if has_holdings(conn, user_id, location_id) or any(row["parent_id"] == location_id for row in rows.values()):
            error(409, "LOCATION_NOT_EMPTY")
        conn.execute("DELETE FROM location WHERE owner_id=%s AND id=%s", (user_id, location_id))
        parent_id = current["parent_id"]
        if parent_id is not None:
            last_child = not any(row["parent_id"] == parent_id and row["id"] != location_id for row in rows.values())
            conn.execute("UPDATE location SET kind=%s,version=version+1 WHERE owner_id=%s AND id=%s",
                         ("storage_leaf" if last_child else "organization", user_id, parent_id))
        result = DeleteLocationResult(deleted_id=location_id, owner_revision=revision + 1).model_dump(mode="json")
        conn.execute("UPDATE inventory_owner SET revision=revision+1 WHERE user_id=%s", (user_id,))
        conn.execute("INSERT INTO location_command(owner_id,request_key,request_digest,response) VALUES (%s,%s,%s,%s)",
                     (user_id, command.idempotency_key, digest, json.dumps(result)))
        return result


@router.put("/{location_id}/hidden", response_model=LocationHiddenResult)
def set_location_hidden(location_id: UUID, command: SetLocationHidden, user_id: str = Depends(verified_user), game: GameRuntime = Depends(game_runtime)):
    """Hide a Location from Friends, or show it again (social network #249). Any kind: an Organizational Location, a
    Storage Leaf, a Deck or Unsorted. Showing a Location inside a hidden one is refused (409 LOCATION_HIDDEN_BY_PARENT
    with ``hidden_by``, the nearest hidden Location above it); hiding one there is allowed, and it stays hidden when
    that Location is shown. Bumps the Location's version and never the inventory revision: nothing the collector counts
    changes. Idempotent."""
    with game.connect() as conn, conn.transaction():
        _, rows = owner_and_rows(conn, user_id, game.root_unsorted)
        digest, previous = replay(conn, user_id, command.idempotency_key,
                                  {"action": "set_hidden", "location_id": str(location_id), **command.model_dump(mode="json")})
        if previous:
            return previous
        current = rows.get(location_id)
        if current is None:
            error(404, "LOCATION_NOT_FOUND")
        if current["version"] != command.version:
            error(409, "STALE_LOCATION")
        above = hidden_by({row_id: row["parent_id"] for row_id, row in rows.items()}, own_hidden(conn, user_id))[location_id]
        if not command.hidden and above is not None:
            raise HTTPException(409, {"code": "LOCATION_HIDDEN_BY_PARENT", "hidden_by": str(above)})
        row = conn.execute("""UPDATE location SET hidden=%s,version=version+1 WHERE owner_id=%s AND id=%s
          RETURNING id,name,kind,parent_id,version""", (command.hidden, user_id, location_id)).fetchone()
        rows[row["id"]] = row
        result = LocationHiddenResult(location=node_model(row, rows), hidden=command.hidden,
                                      hidden_by=above).model_dump(mode="json")
        conn.execute("INSERT INTO location_command(owner_id,request_key,request_digest,response) VALUES (%s,%s,%s,%s)",
                     (user_id, command.idempotency_key, digest, json.dumps(result)))
        return result


@router.put("/{location_id}/for-trade", response_model=LocationForTradeResult)
def set_location_for_trade(location_id: UUID, command: SetLocationForTrade, user_id: str = Depends(verified_user), game: GameRuntime = Depends(game_runtime)):
    """Mark a Location For trade, or not (Trading #267). Any kind but a Deck: a Deck is refused either way (409
    DECK_NOT_FOR_TRADE), and one inside a marked Location stays off the Trade List. Un-marking a Location inside a
    marked one is refused (409 LOCATION_FOR_TRADE_BY_PARENT with ``for_trade_by``, the nearest marked Location above
    it); marking one there is allowed, and it stays For trade when that Location is un-marked. Independent of hiding.
    Bumps the Location's version and never the inventory revision, and reserves nothing: nothing the collector counts
    changes. Idempotent."""
    with game.connect() as conn, conn.transaction():
        _, rows = owner_and_rows(conn, user_id, game.root_unsorted)
        digest, previous = replay(conn, user_id, command.idempotency_key,
                                  {"action": "set_for_trade", "location_id": str(location_id), **command.model_dump(mode="json")})
        if previous:
            return previous
        current = rows.get(location_id)
        if current is None:
            error(404, "LOCATION_NOT_FOUND")
        if current["version"] != command.version:
            error(409, "STALE_LOCATION")
        if current["kind"] == "deck":
            error(409, "DECK_NOT_FOR_TRADE")
        above = hidden_by({row_id: row["parent_id"] for row_id, row in rows.items()}, own_for_trade(conn, user_id))[location_id]
        if not command.for_trade and above is not None:
            raise HTTPException(409, {"code": "LOCATION_FOR_TRADE_BY_PARENT", "for_trade_by": str(above)})
        row = conn.execute("""UPDATE location SET for_trade=%s,version=version+1 WHERE owner_id=%s AND id=%s
          RETURNING id,name,kind,parent_id,version""", (command.for_trade, user_id, location_id)).fetchone()
        rows[row["id"]] = row
        result = LocationForTradeResult(location=node_model(row, rows), for_trade=command.for_trade or above is not None,
                                        for_trade_by=above).model_dump(mode="json")
        conn.execute("INSERT INTO location_command(owner_id,request_key,request_digest,response) VALUES (%s,%s,%s,%s)",
                     (user_id, command.idempotency_key, digest, json.dumps(result)))
        return result
