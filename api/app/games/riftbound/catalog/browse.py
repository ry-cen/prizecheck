"""Riftbound Catalog read routes: sets, the filter facets, a paged Edition list and one Edition with its card's details.

Internal app paths only. The gateway serves them at /api/riftbound/catalog/... when RIFTBOUND_API_ORIGIN is set (off by
default; ADR 0023, 2026-11-16 amendment) and signs the collector's user id with Riftbound's own key (amendment 3).
Grounding for every relation and column is in docs/planning/riftbound-backend/catalog-read-api.md.

An Edition is visible only when the active accepted generation (``catalog_state.active_generation``) lists it with
``catalog_generation_edition.active`` and its Printing is not ``catalog_generation_printing.tombstoned``: the rule the
shared ``AVAILABLE`` reader uses. Held, failed and unapproved pulls never become the active generation, so they never show.
``art`` is the card picture's address on Riftbound's own route (app.games.riftbound.art), or null. Nothing here returns
prices, source ids or provenance.

Card Type, Domain, both costs, Might, rarity and rules text come from ``riftbound_card_facts``, one row per Printing. A
visible card without a row still lists, with no values and no costs. A cost bound keeps only cards that have that cost.
``type`` takes in a broad type's subtypes (``model.SUBTYPES``); the types returned are the stored, exact ones.

``q`` finds a card by name as Pokémon's Catalog does (``app.core.catalog.name_search``), or by a collector number that
contains the text as typed. When no visible Edition matches either way, whatever the other filters, the names spelled close
to it are listed instead, and the filters narrow those.

``owned`` narrows the Edition list to Editions the caller has a Holding of, in this database only: another owner's
copies never count, and a Pokémon Holding with the same Edition id is in another database. Riftbound has no Loans, so a
Holding is every copy the caller owns. One Edition's read counts copies the same way.

``standing`` and ``legal_in`` come from the Deck check's own card rules for today in UTC (``formats/standings.py``, #959), so a
card can't read one way here and another in a Deck. ``legal_in`` keeps only cards that are legal: an unknown one is left out.
"""
from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel

from app.core.catalog import name_search
from app.core.catalog.card_facts import number_order
from app.games.riftbound.catalog.model import types_within
from app.games.riftbound.catalog.rules_text import paragraphs
from app.games.riftbound.db import connect
from app.games.riftbound.formats.deck_format_checks import check_date
from app.games.riftbound.formats.standings import read_standings
from app.games.riftbound.identity import verified_user

PAGE_SIZE = 24
# Input bounds mirror Pokémon's Catalog browse (games/pokemon/catalog/catalog_browse.py: q max 120, set max 80).
# A NUL byte is rejected with a 422: PostgreSQL text cannot hold one, and psycopg would raise a 500 otherwise.
NO_NUL = r"^[^\x00]*$"
MAX_PAGE = 100000
CostBound = Annotated[int | None, Query(ge=0, le=99)]  # a stored cost has at most two digits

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
    card_types: list[str]
    domains: list[str]
    energy_cost: int | None
    power_cost: int | None


class FormatStandingView(BaseModel):
    status: Literal["legal", "not_legal", "unknown"]
    reasons: list[str]  # why it isn't legal, to show the collector; empty for the other two


class CardStandings(BaseModel):
    standard: FormatStandingView


class CatalogCardEdition(CatalogEdition):
    """An Edition in its card's list: with its rarity, the copies the caller owns, exact at any size like every count here,
    and its Format Standing today."""
    rarity: str | None
    owned: str
    standing: CardStandings


class CatalogEditionDetail(CatalogCardEdition):
    """One Edition as the card popup shows it. `editions` is every visible Edition of its Card Identity, itself included."""
    might: int | None
    rules_text: list[str]
    editions: list[CatalogCardEdition]


class CatalogEditionPage(BaseModel):
    editions: list[CatalogEdition]
    total: int
    pages: int
    catalog_empty: bool


class CostLimits(BaseModel):
    min: int
    max: int


class CatalogFacets(BaseModel):
    card_types: list[str]
    domains: list[str]
    energy_cost: CostLimits | None
    power_cost: CostLimits | None


VISIBLE = """
  FROM catalog_state s
  JOIN catalog_generation_edition ge ON ge.generation_id = s.active_generation AND ge.active
  JOIN catalog_generation_printing gp ON gp.generation_id = ge.generation_id AND gp.printing_id = ge.printing_id
       AND NOT gp.tombstoned
  JOIN catalog_edition e ON e.id = ge.edition_id AND e.printing_id = ge.printing_id
  JOIN catalog_edition_art art ON art.edition_id = e.id
  LEFT JOIN catalog_set_code sc ON sc.set_id = gp.set_id
  LEFT JOIN riftbound_card_facts f ON f.printing_id = gp.printing_id
  WHERE s.singleton"""

COLUMNS = """e.id, e.printing_id, gp.display_name AS name, gp.set_id, gp.set_name, coalesce(sc.code, '') AS code,
  gp.collector_number AS number, e.descriptor, art.small_art_url AS art, coalesce(f.card_types, '{}') AS card_types,
  coalesce(f.domains, '{}') AS domains, f.energy_cost, f.power_cost"""

NUMBER_MATCH = "position(lower(%(q)s) in lower(gp.collector_number)) > 0"
NUMBER_LISTED = f"SELECT 1 {VISIBLE} AND {NUMBER_MATCH} LIMIT 1"

# What puts one Edition before another (``order``): all the list needs of the Editions that aren't on the page asked for.
ORDER_COLUMNS = """e.id, e.printing_id, gp.display_name AS name, gp.set_name, gp.collector_number AS number,
  CASE WHEN jsonb_typeof(e.descriptor->'finish') = 'string' THEN e.descriptor->>'finish' END AS finish"""

# An empty key is in every name, so a q with no letters or digits can only match a number.
EDITIONS = f"""SELECT {ORDER_COLUMNS} {VISIBLE}
  AND (%(set)s = '' OR gp.set_id = %(set)s)
  AND (%(q)s = '' OR (%(key)s <> '' AND {name_search.name_match("%(pattern)s")}) OR {NUMBER_MATCH}
       OR gp.search_words = ANY(%(close)s::text[]))
  AND (%(type)s = '' OR f.card_types && %(types)s::text[])
  AND (%(domain)s = '' OR %(domain)s = ANY(f.domains))
  AND (%(energy_min)s::int IS NULL OR f.energy_cost >= %(energy_min)s)
  AND (%(energy_max)s::int IS NULL OR f.energy_cost <= %(energy_max)s)
  AND (%(power_min)s::int IS NULL OR f.power_cost >= %(power_min)s)
  AND (%(power_max)s::int IS NULL OR f.power_cost <= %(power_max)s)
  AND (NOT %(owned)s OR EXISTS (SELECT 1 FROM holding h WHERE h.owner_id = %(user)s AND h.edition_id = e.id))"""

PAGE = f"SELECT {COLUMNS} {VISIBLE} AND e.id = ANY(%s)"

# Every visible Edition of the card that the Edition asked for belongs to; none when that Edition itself isn't visible.
CARD = f"""WITH card AS (SELECT {COLUMNS}, f.might, f.rarity, f.rules_source,
    coalesce((SELECT sum(h.quantity) FROM holding h WHERE h.owner_id = %(user)s AND h.edition_id = e.id), 0) AS owned
    {VISIBLE} AND e.printing_id IN (SELECT version.id FROM catalog_edition asked
      JOIN catalog_printing printing ON printing.id = asked.printing_id
      JOIN catalog_printing version ON version.identity_id = printing.identity_id WHERE asked.id = %(edition)s))
  SELECT * FROM card WHERE EXISTS (SELECT 1 FROM card WHERE id = %(edition)s)"""

FACETS = f"""WITH visible AS (SELECT f.card_types, f.domains, f.energy_cost, f.power_cost {VISIBLE})
  SELECT ARRAY(SELECT DISTINCT v COLLATE "C" FROM visible, unnest(card_types) v ORDER BY 1) AS card_types,
    ARRAY(SELECT DISTINCT v COLLATE "C" FROM visible, unnest(domains) v ORDER BY 1) AS domains,
    min(energy_cost) AS energy_min, max(energy_cost) AS energy_max,
    min(power_cost) AS power_min, max(power_cost) AS power_max
  FROM visible"""

SETS = f"""SELECT gp.set_id AS id, gp.set_name AS name, coalesce(min(sc.code), '') AS code {VISIBLE}
  GROUP BY gp.set_id, gp.set_name ORDER BY gp.set_name, gp.set_id"""

SNAPSHOT = "SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY"

ANY_EDITION = f"SELECT EXISTS (SELECT 1 {VISIBLE}) AS present"


def finish(descriptor) -> str:
    """The Edition's finish key from its descriptor ('normal', 'foil', 'metal'), or 'unspecified'."""
    value = descriptor.get("finish") if isinstance(descriptor, dict) else None
    return value if isinstance(value, str) and value else "unspecified"


def edition_fields(row) -> dict:
    return dict(id=row["id"], printing_id=row["printing_id"], name=row["name"],
                set=CatalogSet(id=row["set_id"], name=row["set_name"], code=row["code"]),
                number=row["number"], finish=finish(row["descriptor"]), art=row["art"],
                card_types=row["card_types"], domains=row["domains"],
                energy_cost=row["energy_cost"], power_cost=row["power_cost"])


def card_edition_fields(row, standings) -> dict:
    standard = standings[row["printing_id"]]
    return dict(edition_fields(row), rarity=row["rarity"], owned=str(row["owned"]),
                standing=CardStandings(standard=FormatStandingView(status=standard.status, reasons=list(standard.reasons))))


def read_name(conn, q: str) -> dict:
    """What EDITIONS needs to find ``q``."""
    key, close = "", []
    if q:
        state = conn.execute("SELECT active_generation FROM catalog_state WHERE singleton").fetchone()
        key, close = name_search.read_query(conn, state["active_generation"], q)
        if close and conn.execute(NUMBER_LISTED, {"q": q}).fetchone():
            close = []
    return {"q": q, "key": key, "pattern": name_search.containing(key), "close": close}


def limits(low, high) -> CostLimits | None:
    return None if low is None else CostLimits(min=low, max=high)


def order(row, finish_key):
    """Card order as the shared Card.order reads (name, set, natural collector number), then finish, then the Edition id."""
    return row["name"].casefold(), row["set_name"], number_order(row["number"]), finish_key, row["id"]


def list_order(row):
    """``order`` of a row of EDITIONS, whose finish PostgreSQL has read as ``finish`` does."""
    return order(row, row["finish"] or "unspecified")


def card_order(row):
    return order(row, finish(row["descriptor"]))


# The sets and the facets, kept in this process: the same for every collector, with nothing about any collector in them.
#
# A kept answer is never out of date: every request reads VERSION from the database and uses the answer only if it was
# worked out under that version, in that version's own snapshot. A load that only corrects a card's facts leaves the
# revision and generation alone, but every load moves ``last_success`` in the transaction that writes
# (``writer.apply_run``). Set codes come from migrations, so they are in the version themselves. Anything else that
# changes what SETS or FACETS return must move ``catalog_state`` too.
VERSION = """SELECT s.active_generation, s.revision, s.last_success,
    ARRAY(SELECT set_id || ' ' || code FROM catalog_set_code ORDER BY set_id) AS codes
  FROM catalog_state s WHERE s.singleton"""

_kept: dict[str, tuple] = {}  # an answer's name to (the version it was worked out under, the answer): only the latest


def _kept_answer(name: str, work_out):
    """``work_out(conn)``, or what it gave last time if the Catalog is still at that version. Callers share the answer, so
    they must not change it."""
    with connect() as conn:
        conn.execute(SNAPSHOT)
        version = conn.execute(VERSION).fetchone()
        kept = _kept.get(name)
        if kept is None or kept[0] != version:
            kept = _kept[name] = (version, work_out(conn))
    return kept[1]


def _read_sets(conn) -> list[CatalogSet]:
    return [CatalogSet(**row) for row in conn.execute(SETS).fetchall()]


def _read_facets(conn) -> CatalogFacets:
    row = conn.execute(FACETS).fetchone()
    return CatalogFacets(card_types=row["card_types"], domains=row["domains"],
                         energy_cost=limits(row["energy_min"], row["energy_max"]),
                         power_cost=limits(row["power_min"], row["power_max"]))


@router.get("/sets", response_model=list[CatalogSet])
def sets():
    return _kept_answer("sets", _read_sets)


@router.get("/facets", response_model=CatalogFacets)
def facets():
    return _kept_answer("facets", _read_facets)


@editions_router.get("/editions", response_model=CatalogEditionPage)
def editions(q: str = Query("", max_length=120, pattern=NO_NUL),
             set_id: str = Query("", alias="set", max_length=80, pattern=NO_NUL),
             page: int = Query(1, ge=1, le=MAX_PAGE),
             owned: bool = False,
             card_type: str = Query("", alias="type", max_length=80, pattern=NO_NUL),
             domain: str = Query("", max_length=80, pattern=NO_NUL),
             energy_min: CostBound = None, energy_max: CostBound = None,
             power_min: CostBound = None, power_max: CostBound = None,
             legal_in: Literal["standard"] | None = None,
             user_id: str = Depends(verified_user)):
    with connect() as conn:
        conn.execute(SNAPSHOT)  # the list and the emptiness check read one snapshot, so total and catalog_empty agree
        params = {**read_name(conn, q.strip()), "set": set_id, "owned": owned, "user": user_id,
                  "type": card_type, "types": list(types_within(card_type)), "domain": domain, "energy_min": energy_min, "energy_max": energy_max,
                  "power_min": power_min, "power_max": power_max}
        rows = sorted(conn.execute(EDITIONS, params).fetchall(), key=list_order)
        if legal_in:
            standings = read_standings(conn, {row["printing_id"] for row in rows}, check_date(None))
            rows = [row for row in rows if standings[row["printing_id"]].status == "legal"]
        start = (page - 1) * PAGE_SIZE
        shown = [row["id"] for row in rows[start:start + PAGE_SIZE]]
        found = {row["id"]: row for row in conn.execute(PAGE, (shown,)).fetchall()} if shown else {}
        present = bool(rows) or conn.execute(ANY_EDITION).fetchone()["present"]
    return CatalogEditionPage(editions=[CatalogEdition(**edition_fields(found[id_])) for id_ in shown], total=len(rows),
                              pages=max(1, -(-len(rows) // PAGE_SIZE)), catalog_empty=not present)


@editions_router.get("/editions/{edition_id}", response_model=CatalogEditionDetail)
def edition_detail(edition_id: str, user_id: str = Depends(verified_user)):
    try:
        found = UUID(edition_id)
    except ValueError:
        raise HTTPException(404, "Edition not found") from None
    with connect() as conn:
        conn.execute(SNAPSHOT)
        rows = sorted(conn.execute(CARD, {"edition": found, "user": user_id}).fetchall(), key=card_order)
        row = next((row for row in rows if row["id"] == found), None)
        if row is None:
            raise HTTPException(404, "Edition not found")
        standings = read_standings(conn, {row["printing_id"] for row in rows}, check_date(None))
    return CatalogEditionDetail(**card_edition_fields(row, standings), might=row["might"], rules_text=paragraphs(row["rules_source"]),
                                editions=[CatalogCardEdition(**card_edition_fields(version, standings)) for version in rows])
