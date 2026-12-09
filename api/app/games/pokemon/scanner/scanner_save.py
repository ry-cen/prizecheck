"""Scanner save (#311; plumbing D11, D12): ``POST /api/scanner/save`` adds a confirmed Scan Tray to the Collection in
one step, one Holding increment per Card Edition and Storage Leaf.

The save's ``location_id`` is the Storage Leaf of every item that names none. With a Sorting Setup (scan sorting #806,
ADR 0028) each item may name its Pile's Storage Leaf, so one save adds to several; one Card Edition may then appear
once per Storage Leaf, and the 200-item cap counts Card Edition and Storage Leaf pairs. A save whose items name no
Storage Leaf is fingerprinted and refused exactly as before.

It is import-shaped but separate: it needs no server draft, never creates or replaces a Collection Import draft, and
starts no catalog pull or price work. It follows batch add's transaction (``holdings.add_holdings``) and differs in
four places: the destination must be a Storage Leaf with no children (a Deck is refused), every unavailable Edition is
named at once, the receipt lives 30 days, and there is no Inventory Undo record. It touches only ``holding``,
``inventory_owner``, ``mutation_request`` and ``move_response``.
"""
import hashlib
import json
from uuid import UUID

import psycopg
from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field

from app.core.imports.collection_draft import storage_leaf
from app.core.ops.api_errors import api_error
from app.core.inventory.holdings import MAX_BATCH_EDITIONS
from app.db import connect
from app.identity import verified_user
from app.core.inventory.idempotency import expire
from app.core.inventory.inventory_core import MAX_QUANTITY, REPLAY, lock_owner

router = APIRouter(prefix="/api/scanner")
MAX_SCAN_SAVE_PAIRS = MAX_BATCH_EDITIONS


class ScanSaveItem(BaseModel):
    edition_id: UUID
    quantity: str = Field(pattern=r"^[1-9][0-9]{0,3}$")
    location_id: UUID | None = None  # This item's Storage Leaf; the save's location_id when null.


class ScanSave(BaseModel):
    location_id: UUID  # The Storage Leaf of every item that names none.
    idempotency_key: UUID
    # One item per Card Edition and Storage Leaf pair.
    items: list[ScanSaveItem] = Field(min_length=1, max_length=MAX_SCAN_SAVE_PAIRS)


class ScanSaveResult(BaseModel):
    location_id: UUID
    edition_count: int  # Card Editions added, each counted once however many Storage Leaves it went to.
    copy_count: str
    owner_revision: int


@router.post("/save", response_model=ScanSaveResult)
def save(command: ScanSave, user_id: str = Depends(verified_user)):
    """Adds every item's copies to its Storage Leaf, all or nothing, under the owner lock: one owner revision. The same
    key and items (in any order) replay the result; other items or another route under that key answer
    IDEMPOTENCY_KEY_REUSED. Before any Edition is looked at, a destination that is gone or not a childless Storage Leaf
    answers DESTINATION_CHANGED: with ``location_id`` when no item names a Storage Leaf, else with ``location_ids``,
    every failed destination in id order. EDITIONS_CHANGED lists every Edition that is no longer active."""
    per_item = any(item.location_id is not None for item in command.items)
    # (Edition, Storage Leaf, copies), one per pair, in Edition then Storage Leaf id order.
    items = sorted(((item.edition_id, item.location_id or command.location_id, int(item.quantity))
                    for item in command.items), key=lambda item: (str(item[0]), str(item[1])))
    if len({(edition, location) for edition, location, _ in items}) != len(items):
        api_error(422, "DUPLICATE_ADD_ITEM")
    fingerprint = {"action": "scan_save", "location_id": str(command.location_id), "items": [
        [str(edition), str(location), str(amount)] if per_item else [str(edition), str(amount)]
        for edition, location, amount in items]}
    request_digest = hashlib.sha256(json.dumps(fingerprint, sort_keys=True, separators=(",", ":")).encode()).hexdigest()
    work = json.dumps([{"edition_id": str(edition), "location_id": str(location), "quantity": amount}
                       for edition, location, amount in items])
    destinations = sorted({location for _, location, _ in items}, key=str)
    edition_count = len({edition for edition, _, _ in items})
    copies = sum(amount for _, _, amount in items)
    try:
        with connect() as conn, conn.transaction():
            revision = lock_owner(conn, user_id)
            expire(conn, user_id)
            previous = conn.execute(REPLAY, (user_id, command.idempotency_key)).fetchone()
            if previous:
                if previous["command_digest"] != request_digest:
                    api_error(409, "IDEMPOTENCY_KEY_REUSED")
                if previous["edition_count"] is None:
                    api_error(409, "REPLAY_OUTCOME_UNAVAILABLE")
                return ScanSaveResult(location_id=command.location_id, edition_count=previous["edition_count"],
                                      copy_count=str(previous["copy_count"]), owner_revision=previous["result_revision"])
            failed = [location for location in destinations if not storage_leaf(conn, user_id, location)]
            if failed and not per_item:
                api_error(409, "DESTINATION_CHANGED", location_id=command.location_id)
            if failed:
                raise HTTPException(409, {"code": "DESTINATION_CHANGED",
                                          "location_ids": [str(location) for location in failed]})
            # Hold the promoted generation stable until this save commits.
            catalog = conn.execute("SELECT active_generation FROM catalog_state WHERE singleton FOR SHARE").fetchone()
            # An Edition the catalog never had has no Printing to name: its printing_id is null.
            unavailable = conn.execute("""SELECT DISTINCT w.edition_id, ce.printing_id FROM jsonb_to_recordset(%s::jsonb)
                AS w(edition_id uuid,quantity bigint)
              LEFT JOIN catalog_edition ce ON ce.id=w.edition_id
              WHERE NOT EXISTS (SELECT 1 FROM catalog_generation_edition ge
                JOIN catalog_generation_printing gp ON gp.generation_id=ge.generation_id AND gp.printing_id=ge.printing_id
                WHERE ge.generation_id=%s AND ge.edition_id=w.edition_id AND ge.active AND NOT gp.tombstoned)
              ORDER BY w.edition_id""", (work, catalog["active_generation"])).fetchall()
            if unavailable:
                raise HTTPException(409, {"code": "EDITIONS_CHANGED", "editions": [
                    {"edition_id": str(row["edition_id"]),
                     "printing_id": None if row["printing_id"] is None else str(row["printing_id"])}
                    for row in unavailable]})
            over = conn.execute("""SELECT w.edition_id FROM jsonb_to_recordset(%s::jsonb)
                AS w(edition_id uuid,location_id uuid,quantity bigint)
              JOIN holding h ON h.owner_id=%s AND h.location_id=w.location_id AND h.edition_id=w.edition_id
              WHERE h.quantity>%s-w.quantity ORDER BY w.edition_id, w.location_id LIMIT 1""",
                                (work, user_id, MAX_QUANTITY)).fetchone()
            if over:
                api_error(422, "QUANTITY_OVERFLOW", edition_id=over["edition_id"])
            new_revision = revision + 1
            conn.execute("""INSERT INTO holding(owner_id,location_id,edition_id,quantity,version)
              SELECT %s,location_id,edition_id,quantity,%s
              FROM jsonb_to_recordset(%s::jsonb) AS w(edition_id uuid,location_id uuid,quantity bigint)
              WHERE true
              ON CONFLICT (owner_id,location_id,edition_id) DO UPDATE
                SET quantity=holding.quantity+EXCLUDED.quantity,version=EXCLUDED.version""",
                         (user_id, new_revision, work))
            conn.execute("UPDATE inventory_owner SET revision=%s WHERE user_id=%s", (new_revision, user_id))
            # The receipt outlives the 24-hour default: the tray may retry a pending save for up to 29 days.
            conn.execute("""INSERT INTO mutation_request(owner_id,request_key,command_digest,result_revision,expires_at)
              VALUES (%s,%s,%s,%s,now()+interval '30 days')""",
                         (user_id, command.idempotency_key, request_digest, new_revision))
            conn.execute("""INSERT INTO move_response(owner_id,request_key,edition_count,copy_count,source_count,
                already_at_destination_count) VALUES (%s,%s,%s,%s,0,0)""",
                         (user_id, command.idempotency_key, edition_count, copies))
            return ScanSaveResult(location_id=command.location_id, edition_count=edition_count, copy_count=str(copies),
                                  owner_revision=new_revision)
    except psycopg.Error:
        api_error(503, "INVENTORY_TEMPORARILY_UNAVAILABLE")
