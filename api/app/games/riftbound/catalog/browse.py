"""Riftbound Catalog read routes: sets, a paged Edition list and one Edition.

Internal app paths only. The gateway serves them at /api/riftbound/catalog/... when RIFTBOUND_API_ORIGIN is set (off by
default; ADR 0023, 2026-11-16 amendment) and signs the collector's user id with Riftbound's own key (amendment 3).
Grounding for every relation and column is in docs/planning/riftbound-backend/catalog-read-api.md.

An Edition is visible only when the active accepted generation (``catalog_state.active_generation``) lists it with
``catalog_generation_edition.active`` and its Printing is not ``catalog_generation_printing.tombstoned``: the rule the
shared ``AVAILABLE`` reader uses. Held, failed and unapproved pulls never become the active generation, so they never show.
``art`` is the card picture's address on Riftbound's own route (app.games.riftbound.art), or null. Nothing here returns
prices, facets, source ids or provenance.

``owned`` narrows the Edition list to Editions the caller has a Holding of, in this database only: another owner's
copies never count, and a Pokémon Holding with the same Edition id is in another database. Riftbound has no Loans, so a
Holding is every copy the caller owns.
"""
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel

from app.core.catalog.card_facts import number_order
from app.games.riftbound.db import connect
from app.games.riftbound.identity import verified_user

PAGE_SIZE = 24
# Input bounds mirror Pokémon's Catalog browse (games/pokemon/catalog/catalog_browse.py: q max 120, set max 80).
# A NUL byte is rejected with a 422: PostgreSQL text cannot hold one, and psycopg would raise a 500 otherwise.
NO_NUL = r"^[^\x00]*$"
MAX_PAGE = 100000

router = APIRouter(prefix="/api/catalog", dependencies=[Depends(verified_user)])
# The Edition list needs the collector's id, so it declares the sign-in check itself. On `router` it would be declared twice.
editions_router = APIRouter(prefix="/api/catalog")


class CatalogSet(BaseModel):
    id: str
    name: str
    code: str


class CatalogEdition(BaseModel):
    id: UUID
    printing_id: UUID
    name: str
    set: CatalogSet
    number: str
    finish: str
    art: str | None = None


class CatalogEditionPage(BaseModel):
    editions: list[CatalogEdition]
    total: int
    pages: int
    catalog_empty: bool


VISIBLE = """
  FROM catalog_state s
  JOIN catalog_generation_edition ge ON ge.generation_id = s.active_generation AND ge.active
  JOIN catalog_generation_printing gp ON gp.generation_id = ge.generation_id AND gp.printing_id = ge.printing_id
       AND NOT gp.tombstoned
  JOIN catalog_edition e ON e.id = ge.edition_id AND e.printing_id = ge.printing_id
  JOIN catalog_edition_art art ON art.edition_id = e.id
  LEFT JOIN catalog_set_code sc ON sc.set_id = gp.set_id
  WHERE s.singleton"""

EDITIONS = f"""SELECT e.id, e.printing_id, gp.display_name AS name, gp.set_id, gp.set_name, coalesce(sc.code, '') AS code,
  gp.collector_number AS number, e.descriptor, art.small_art_url AS art {VISIBLE}
  AND (%(set)s = '' OR gp.set_id = %(set)s)
  AND (%(q)s = '' OR position(lower(%(q)s) in lower(gp.display_name)) > 0
       OR position(lower(%(q)s) in lower(gp.collector_number)) > 0)
  AND (NOT %(owned)s OR EXISTS (SELECT 1 FROM holding h WHERE h.owner_id = %(user)s AND h.edition_id = e.id))"""

ONE = f"""SELECT e.id, e.printing_id, gp.display_name AS name, gp.set_id, gp.set_name, coalesce(sc.code, '') AS code,
  gp.collector_number AS number, e.descriptor, art.small_art_url AS art {VISIBLE} AND e.id = %s"""

SETS = f"""SELECT gp.set_id AS id, gp.set_name AS name, coalesce(min(sc.code), '') AS code {VISIBLE}
  GROUP BY gp.set_id, gp.set_name ORDER BY gp.set_name, gp.set_id"""

SNAPSHOT = "SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY"

ANY_EDITION = f"SELECT EXISTS (SELECT 1 {VISIBLE}) AS present"


def finish(descriptor) -> str:
    """The Edition's finish key from its descriptor ('normal', 'foil'), or 'unspecified'."""
    value = descriptor.get("finish") if isinstance(descriptor, dict) else None
    return value if isinstance(value, str) and value else "unspecified"


def edition(row) -> CatalogEdition:
    return CatalogEdition(id=row["id"], printing_id=row["printing_id"], name=row["name"],
                          set=CatalogSet(id=row["set_id"], name=row["set_name"], code=row["code"]),
                          number=row["number"], finish=finish(row["descriptor"]), art=row["art"])


def order(row):
    """Card order as the shared Card.order reads (name, set, natural collector number), then finish, then the Edition id."""
    return row["name"].casefold(), row["set_name"], number_order(row["number"]), finish(row["descriptor"]), row["id"]


@router.get("/sets", response_model=list[CatalogSet])
def sets():
    with connect() as conn:
        conn.execute(SNAPSHOT)
        return [CatalogSet(**row) for row in conn.execute(SETS).fetchall()]


@editions_router.get("/editions", response_model=CatalogEditionPage)
def editions(q: str = Query("", max_length=120, pattern=NO_NUL),
             set_id: str = Query("", alias="set", max_length=80, pattern=NO_NUL),
             page: int = Query(1, ge=1, le=MAX_PAGE),
             owned: bool = False,
             user_id: str = Depends(verified_user)):
    with connect() as conn:
        conn.execute(SNAPSHOT)  # the list and the emptiness check read one snapshot, so total and catalog_empty agree
        params = {"q": q.strip(), "set": set_id, "owned": owned, "user": user_id}
        rows = sorted(conn.execute(EDITIONS, params).fetchall(), key=order)
        present = conn.execute(ANY_EDITION).fetchone()["present"]
    start = (page - 1) * PAGE_SIZE
    return CatalogEditionPage(editions=[edition(row) for row in rows[start:start + PAGE_SIZE]], total=len(rows),
                              pages=max(1, -(-len(rows) // PAGE_SIZE)), catalog_empty=not present)


@router.get("/editions/{edition_id}", response_model=CatalogEdition)
def edition_detail(edition_id: str):
    try:
        found = UUID(edition_id)
    except ValueError:
        raise HTTPException(404, "Edition not found") from None
    with connect() as conn:
        conn.execute(SNAPSHOT)
        row = conn.execute(ONE, (found,)).fetchone()
    if row is None:
        raise HTTPException(404, "Edition not found")
    return edition(row)
