"""The Catalog browse route (app redesign #173, spec "Catalog browse route"; data contracts section 1).

``GET /api/catalog/editions`` lists the active catalog one row per Card Edition, for Catalog's gallery and the deck
builder's library (``deck_id``). Signed in only, never public. Each row carries the Edition's display data, its effective
card kind, Trainer Type and evolves from (the one source of card type, migration 041), its Card Printing's stored Format
Standing in all three Formats (migration 042, ``format_standing``) and the caller's copies. With ``deck_id`` a row also
carries the copies in that Deck and the copies free elsewhere (owned and not in that Deck). Only active Editions of
Printings the active generation holds and has not withdrawn are listed.

``reprints_of`` takes a source Edition (including an inactive one) and lists active Editions of its own Printing
and its effective Reprint Group, or matching Basic Energy type using the import allocator's eligibility. Unknown
source Editions list nothing. ``identity_id`` remains available for older clients.

Search. ``q`` is the smart search. A first word that is a printed set code (``set_codes``, any case: "PAL 185") or else
a TCGdex set ID in the active generation ("sv02 185"), followed by a collector number, lists that set and number; zeros
after a number's letters don't count, so "MEG 1" finds "001" and "SHF SV1" finds "SV001". A printed code wins over a
TCGdex set ID that reads the same ("G1" is Gym Heroes, not Generations, whose code is GEN), and a code that a main set
shares with its subsets searches all of them. Anything else is a name search: the Editions whose name contains q,
comparing letters and digits only (migration 048's ``catalog_search_words`` normalizes both, dropping accents,
apostrophes, periods and spaces), so "juniper" finds "Professor's Research (Professor Juniper)", "pokemon" "Pokémon",
"farfetchd" "Farfetch’d", "mr mime" "Mr. Mime" and "porygonz" "Porygon-Z"; a possessive 's may be left out ("boss
orders"). When no listed Edition of the active catalog has such a name, whatever the other filters (a spelling is right
or wrong whatever the collector owns or filters), and q has at least five letters and digits, the route lists the names
spelled close to q instead (``name_search``: "charzard" finds Charizard) as mode ``fuzzy``, but only when one of them
passes the filters; otherwise it reads as a name search that lists nothing. "char" is part of "Charizard", so it never
reaches "Chatot". An empty ``q`` lists everything. The response says which mode ran (``search``), so the page's hint
reports the server's reading. Filters: ``kind`` (Pokémon, Supporter, Item, Tool, Stadium, Energy; a Trainer whose
Trainer Type is unknown matches no Trainer Type), ``format`` (hides ``not_legal`` only, so ``unknown`` stays),
``set_id`` and ``owned``. ``printing_id`` (#174) lists one Card Printing's active Editions, so the CardPopup reads every
Edition's copies, the regulation mark and the Format Standing in one call, whether it opened from a tile or from the
inspector's report link. ``identity_id`` (#177) retains the older filter for every active Edition of one Card Identity.

Order (the owner's decision on #173). Newest set first: by the set's release date, latest first, then within a set by
collector number in natural order (2 before 10, a letter suffix after its number, numbers with a letter prefix such as
TG01 after the plain ones), then Variant (descriptor key) and Edition id. A name or close-spelling search keeps this
order. With a set filter or a set and number search, collector number order within the set(s) instead. A set's release
date is the one the last catalog import stored (``catalog_generation_set``, migration 044, from TCGdex), else its date
in the format rules files; a set with neither sorts after every dated set, by TCGdex set ID.

Paging is keyset, 60 rows a page, with a signed cursor (``collection.encode_cursor``). The cursor binds the query, the
owner revision and, together, the catalog revision, the Format Standing token (``format_standing.standing_token`` over
all three Formats), the set code table and the search mode. A moved owner revision answers 409 ``INVENTORY_CHANGED``; a
moved catalog revision, standing key or code table, or a search that now reads otherwise (a close-spelling search whose
words a name now contains, or the reverse), answers 409 ``CATALOG_CHANGED``, so a walk never changes mode midway. The
token covers every Format, so a rule date or rules deploy in one Format restarts every walk, whatever its ``format``
filter: rows carry all three standings. Any other cursor problem is 400 ``INVALID_CURSOR``.

Format Standing. ``format_standing.ensure_current`` runs before the read snapshot (it may rebuild, or wait up to
``format_standing.LOCK_WAIT`` for another rebuild, so this route is a sync ``def`` on the threadpool). Inside the snapshot
``current_keys`` confirms the standings are still current; if a commit made them stale in between, the route makes them
current once more, but only while the request is younger than ``RETRY_WITHIN_S``, so that the answer is 503
``FORMAT_STANDING_BUSY`` and never the proxy's 504 (nginx waits 60 s). ``StandingBusy`` is also 503.
"""
import re
import threading
import time
import unicodedata
from collections import OrderedDict
from datetime import date, datetime
from typing import Literal, NamedTuple
from uuid import UUID

from fastapi import APIRouter, Depends, Query
from pydantic import BaseModel

from ..formats import format_evaluator as evaluator
from . import set_codes
from ..formats import format_standing
from app.core.catalog import name_search
from app.core.connection_reuse import keep_plan
from app.core.inventory.cursors import anchor_json, anchor_value, cursor_key, encode_cursor
from app.games.pokemon.runtime import POKEMON
from app.core.inventory.holdings import fail
from app.core.art.urls import route_address
from app.games.pokemon.art.urls import art_url
from app.core.inventory.borrowed_copies import borrowed_in
from app.db import connect
from app.identity import verified_user
from app.core.social import counts

router = APIRouter(prefix="/api/catalog", tags=["catalog"])

PAGE_SIZE = 60
# A second ensure_current only starts while the request is younger than this. One ensure_current waits at most
# LOCK_WAIT (30 s) for another rebuild plus a rebuild (about 2 s at catalog size, budget 6 s), so 20 + 30 + 6 stays
# under nginx's 60 s proxy_read_timeout (deploy/docker/nginx.conf).
RETRY_WITHIN_S = 20.0

Kind = Literal["pokemon", "supporter", "item", "tool", "stadium", "energy"]
FormatName = Literal["standard", "expanded", "glc"]
Status = Literal["legal", "not_legal", "unknown"]
# kind -> (column of catalog_card_attribute, value). Trainer Types match the Trainer Type alone: the view shows one only
# while the effective card kind is 'trainer'.
KIND_FILTERS = {"pokemon": ("card_kind", "pokemon"), "energy": ("card_kind", "energy"),
                "supporter": ("trainer_type", "supporter"), "item": ("trainer_type", "item"),
                "tool": ("trainer_type", "tool"), "stadium": ("trainer_type", "stadium")}
SET_AND_NUMBER = re.compile(r"^(\S+)\s+#?(\S+)$")
# A collector number with the zeros after its letters dropped: "001" -> "1", "sv001" -> "sv1", "tg01" -> "tg1".
NUMBER_KEY = "regexp_replace(lower({}),'^([a-z]*)0*([0-9])','\\1\\2')"

# Sort keys, all ascending and NOT NULL, so a row comparison finds the rows after the cursor's anchor.
# release_rank is days before 9999-12-31, so ascending is latest first; undated sets have release_missing true and go last.
NAME_ORDER = ("release_missing", "release_rank", "set_id", "number_missing", "number_value", "number_key",
              "descriptor_key", "edition_id")
NUMBER_ORDER = ("set_id", "number_missing", "number_value", "number_key", "search_name", "descriptor_key", "edition_id")

# The parts of both orders that belong to the set, so whole sets can be put in order before any row is sorted.
SET_COLUMNS = ("release_missing", "release_rank", "set_id")

# Listed Editions are read in three steps, so a page sorts a few sets and not the whole generation (#932): count the
# matches of each set (``_matching_sets``), sort the sets that hold the page (``_page_ids``), then read the display data
# of its rows (``DISPLAY``). The joins below only filter; the wide ones, the art view above all, wait for the last step.
LISTED = """FROM catalog_generation_edition ge
  JOIN catalog_generation_printing gp ON gp.generation_id=ge.generation_id AND gp.printing_id=ge.printing_id"""
# Every import writes an Edition's own Printing into its generation row (no constraint checks it), so comparing the two
# changes no row. It lets a page go from a set's Printings to their Editions by index; catalog_generation_edition has none
# by Printing.
EDITION = " JOIN catalog_edition e ON e.id=ge.edition_id AND e.printing_id=ge.printing_id"
RELEASE = """coalesce(gs.release_date,rd.released) IS NULL AS release_missing,
    coalesce(date '9999-12-31'-coalesce(gs.release_date,rd.released),0) AS release_rank"""
# Three parameters: the generation, then _rules_release_dates().
RELEASE_JOINS = """LEFT JOIN catalog_generation_set gs ON gs.generation_id=%s AND gs.set_id=found.set_id
  LEFT JOIN unnest(%s::text[],%s::date[]) AS rd(set_id,released) ON rd.set_id=found.set_id"""
DISPLAY = f"""SELECT ge.edition_id,gp.printing_id,gp.display_name AS name,gp.set_id,gp.set_name,gp.collector_number,
    e.descriptor,art.low_image_url AS art_source,art.stored_upgrade_url AS art_upgrade,art.reference_only AS art_reference,
    gp.image_url AS tcgdex_image_url,ca.card_kind,ca.trainer_type,ca.evolves_from,ca.regulation_mark
  {LISTED}{EDITION}
  LEFT JOIN catalog_edition_art art ON art.edition_id=e.id
  LEFT JOIN catalog_card_attribute ca ON ca.printing_id=ge.printing_id
  WHERE ge.generation_id=%s AND ge.edition_id=ANY(%s)"""


class FormatStandingView(BaseModel):
    status: Status
    # The reasons behind a not_legal or unknown standing, in the evaluator's words; empty when legal.
    reasons: list[str]


class EditionStandings(BaseModel):
    standard: FormatStandingView
    expanded: FormatStandingView
    glc: FormatStandingView


class BrowseEdition(BaseModel):
    edition_id: UUID
    printing_id: UUID
    name: str
    set_id: str
    set_name: str
    # The printed set code ("PAL"), or the TCGdex set ID when the set has none (set_codes).
    set_code: str
    collector_number: str
    descriptor: dict
    # The small artwork as an art-route URL, or null when the card has none.
    image_url: str | None
    # The small picture from the art route for the scanner, which shows TCGdex art only (its page cannot load other hosts), or null.
    art_url: str | None
    card_kind: Literal["pokemon", "trainer", "energy"] | None
    trainer_type: Literal["supporter", "item", "tool", "stadium"] | None
    evolves_from: str | None
    # The effective regulation mark (migration 041), or null when the card has none or it is unknown.
    regulation_mark: str | None
    standing: EditionStandings
    # Copies the caller owns in every Location, and those lent to Friends (social network #254): still theirs.
    # Borrowed Copies are never owned.
    owned: int
    # With deck_id only: copies in that Deck, Borrowed Copies included (#254), and the owned copies in other Locations,
    # which could be moved there. Otherwise null.
    in_deck: int | None
    free: int | None


class BrowseSearch(BaseModel):
    # all: q was empty; name: Editions whose name contains q, letters and digits only (migration 048); fuzzy: no
    # listed Edition's name contains q, so names spelled close to it (name_search); set_number: a known set ID and a
    # collector number.
    mode: Literal["all", "name", "fuzzy", "set_number"]
    # q as searched: trimmed, spaces collapsed, case folded.
    text: str
    set_id: str | None
    set_name: str | None
    # The set's printed code, or its TCGdex set ID when it has none.
    set_code: str | None
    number: str | None


class BrowsePage(BaseModel):
    available: bool
    catalog_revision: int
    owner_revision: int
    last_success: datetime | None
    search: BrowseSearch
    editions: list[BrowseEdition]
    next_cursor: str | None
    # First page only (null with a cursor): the active catalog's Printings, and the Editions this query matches.
    printings: int | None
    matches: int | None


class CatalogSet(BaseModel):
    set_id: str
    set_name: str
    set_code: str
    printings: int
    # The set's era as TCGdex names its series, and its release date, from the last import (``catalog_generation_set``,
    # migrations 044 and 155); null for a set that import gave none, and for every set until the next import.
    series_id: str | None
    series_name: str | None
    release_date: date | None


class CatalogSetList(BaseModel):
    available: bool
    catalog_revision: int
    sets: list[CatalogSet]


class Reading(NamedTuple):
    """What ``q`` asks for (``_search``)."""
    search: BrowseSearch
    # set_number: the TCGdex sets to look in, main set first.
    sets: list[str]
    # name: q's letters and digits (catalog_search_words without its spaces); empty when q has none ("!!!").
    key: str
    # fuzzy: the names (catalog_generation_printing.search_words) spelled close to q.
    close: list[str]


def _text(value: str) -> str:
    return " ".join(unicodedata.normalize("NFC", value).split()).casefold()


def _search(conn, generation, text: str) -> Reading:
    """What ``q`` asks for. A first word that is a printed set code with a set in the active generation, or else a
    TCGdex set ID there, then one more word, is a set and collector number search. Anything else is a name search,
    or a close-spelling search when no listed Edition's name contains q and some name is spelled close to it."""
    if not text:
        return Reading(BrowseSearch(mode="all", text="", set_id=None, set_name=None, set_code=None, number=None),
                       [], "", [])
    match = SET_AND_NUMBER.fullmatch(text)
    if match and generation:
        word, number = match.groups()
        for wanted in (set_codes.sets_for_code(word), None):
            rows = conn.execute("""SELECT set_id,min(set_name) AS set_name FROM catalog_generation_printing
              WHERE generation_id=%s AND NOT tombstoned AND """ + ("set_id=ANY(%s)" if wanted else "lower(set_id)=%s")
                                + " GROUP BY set_id", (generation, wanted or word)).fetchall()
            if rows:
                order = wanted or [row["set_id"] for row in rows]
                found = sorted(rows, key=lambda row: order.index(row["set_id"]))
                # "Mew ex" or "Pal Pad" is a name, not a set and number: the number must match a listed Edition.
                if not conn.execute(
                        "SELECT 1 FROM catalog_generation_edition ge JOIN catalog_generation_printing gp"
                        " ON gp.generation_id=ge.generation_id AND gp.printing_id=ge.printing_id"
                        " WHERE ge.generation_id=%s AND ge.active AND NOT gp.tombstoned AND gp.set_id=ANY(%s)"
                        f" AND {NUMBER_KEY.format('gp.collector_number')}={NUMBER_KEY.format('%s')} LIMIT 1",
                        (generation, [row["set_id"] for row in found], number)).fetchone():
                    continue
                main = found[0]
                return Reading(BrowseSearch(mode="set_number", text=text, set_id=main["set_id"],
                                            set_name=main["set_name"], set_code=set_codes.code_for(main["set_id"]),
                                            number=number), [row["set_id"] for row in found], "", [])
    key, close = name_search.read_query(conn, generation, text)
    return Reading(BrowseSearch(mode="fuzzy" if close else "name", text=text, set_id=None, set_name=None, set_code=None,
                                number=None), [], key, close)


def _standing(found) -> FormatStandingView:
    if found is None:  # Not expected while the keys are current; unknown is the honest answer.
        return FormatStandingView(status="unknown", reasons=[])
    return FormatStandingView(status=found.status, reasons=[finding["reason"] for finding in found.findings])


def _rules_release_dates() -> tuple[list[str], list]:
    """The release date the format rules files give each set they list (TCGdex releaseDate), as two arrays: the fallback
    for a set the last import stored no date for."""
    found = {}
    for name in evaluator.FORMATS:
        for set_id, rule in evaluator.format_rules(name).sets.items():
            found.setdefault(set_id, rule.released)
    return list(found), list(found.values())


def _anchor(column: str, raw):
    """One carried sort value, typed as the listing compares it. Raises on a wrong shape."""
    if column == "release_missing":
        if not isinstance(raw, bool):
            raise ValueError
        return raw
    if column == "release_rank":
        if not isinstance(raw, str) or not raw.isdecimal():
            raise ValueError
        return int(raw)
    return anchor_value(column, raw)


def _make_current():
    try:
        format_standing.ensure_current()
    except format_standing.StandingBusy:
        fail(503, "FORMAT_STANDING_BUSY")


@router.get("/editions", response_model=BrowsePage)
def browse_editions(q: str = Query(default="", max_length=120),
                    kind: Kind | None = None,
                    format_name: FormatName | None = Query(default=None, alias="format"),
                    set_id: str = Query(default="", max_length=80),
                    owned: bool = False,
                    deck_id: UUID | None = None,
                    printing_id: UUID | None = None,
                    identity_id: UUID | None = None,
                    reprints_of: UUID | None = None,
                    cursor: str | None = Query(default=None, max_length=4096),
                    user_id: str = Depends(verified_user)):
    started = time.monotonic()
    for attempt in (1, 2):
        if attempt == 2 and time.monotonic() - started >= RETRY_WITHIN_S:
            break
        _make_current()
        with connect() as conn, conn.transaction():
            # One snapshot binds the rows, their standings, the counts and every revision in the cursor.
            conn.execute("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY")
            # A parallel worker costs these short reads more CPU than it saves, and shared memory the server can run out of.
            conn.execute("SET LOCAL max_parallel_workers_per_gather=0")
            keys = format_standing.current_keys(conn)
            if keys is not None:
                return _page(conn, user_id, keys, _text(q), kind, format_name, set_id.strip(), owned, deck_id,
                             printing_id, identity_id, reprints_of, cursor)
    fail(503, "FORMAT_STANDING_BUSY")


def _listed(reading: Reading, generation, kind, format_name, set_id, owned, printing_id, identity_id, reprints_of,
            user_id) -> tuple[str, str, list]:
    """The joins and conditions that find every Edition this search and these filters match, and their parameters."""
    joins, conditions, params = "", "", []
    if format_name:
        joins = " LEFT JOIN catalog_format_standing fs ON fs.printing_id=ge.printing_id AND fs.format=%s"
        params.append(format_name)
        conditions += " AND coalesce(fs.standing,'unknown')<>'not_legal'"
    params.append(generation)
    mode = reading.search.mode
    if mode == "name" and reading.key:
        conditions += " AND " + name_search.name_match()
        pattern = name_search.containing(reading.key)
        params.extend([pattern, pattern])
    elif mode == "name":  # q has no letters or digits ("!!!", "♀"): no name contains it.
        conditions += " AND false"
    elif mode == "fuzzy":
        conditions += " AND gp.search_words=ANY(%s)"
        params.append(reading.close)
    elif mode == "set_number":
        conditions += f" AND gp.set_id=ANY(%s) AND {NUMBER_KEY.format('gp.collector_number')}={NUMBER_KEY.format('%s')}"
        params.extend([reading.sets, reading.search.number])
    if set_id:
        conditions += " AND gp.set_id=%s"
        params.append(set_id)
    if printing_id:
        conditions += " AND ge.printing_id=%s"
        params.append(printing_id)
    if identity_id:
        conditions += " AND ge.printing_id IN (SELECT id FROM catalog_printing WHERE identity_id=%s)"
        params.append(identity_id)
    if reprints_of is not None:
        conditions += " AND ge.printing_id=ANY(%s)"
        params.append(reprints_of)
    if kind:
        joins += " LEFT JOIN catalog_card_attribute ca ON ca.printing_id=ge.printing_id"
        column, value = KIND_FILTERS[kind]
        # A plain comparison with the view's computed column is planned as if almost no card had the kind, which picks a
        # join that costs twice as much; inside coalesce it is planned as half of them.
        conditions += f" AND coalesce(ca.{column}=%s,false)"
        params.append(value)
    if owned:
        # Lent copies are still the caller's (#254): a pick handed over to an open Loan.
        conditions += f""" AND ge.edition_id IN (SELECT h.edition_id FROM holding h WHERE h.owner_id=%s
          UNION ALL SELECT p.edition_id FROM loan_pick p JOIN loan o ON o.id=p.loan_id
            WHERE p.owner_id=%s AND o.lender_id=%s AND p.state='lent' AND {counts.LENDING})"""
        params.extend([user_id, user_id, user_id])
    return joins, f" WHERE ge.generation_id=%s AND ge.active AND NOT gp.tombstoned{conditions}", params


def _matching_sets(conn, generation, listed, order) -> list[dict]:
    """Each set with a matching Edition and how many it has (``n``), in the order the listing shows them."""
    joins, where, params = listed
    return conn.execute(f"""SELECT found.set_id,found.n,{RELEASE}
      FROM (SELECT gp.set_id,count(*) AS n {LISTED}{joins}{where} GROUP BY gp.set_id) found
      {RELEASE_JOINS} ORDER BY {",".join(column for column in order if column in SET_COLUMNS)}""",
                        [*params, generation, *_rules_release_dates()]).fetchall()


# How many Editions each set lists under a kind and a Format, kept in this process: counting them reads the whole
# generation, and they are the same for every collector. Nothing a collector owns or searched for is ever kept here.
#
# A kept count is never out of date. Its key holds ``format_standing.standing_token`` of the request's own snapshot, which
# moves with everything a count reads: the catalog revision and active generation (listed cards, sets and their stored
# release dates), the attribute revision (card kinds and Trainer Types, corrections included), and each Format's rules
# file, next rule date and code (standings, and the release dates the rules files give). The counts come from that same
# snapshot, so one that spans a change is kept under the versions it read, never the new ones. A write that changes what
# is listed must therefore move the catalog or the attribute revision in its own transaction.
KEPT_COUNTS = 64
_kept_counts: OrderedDict[tuple, list[dict]] = OrderedDict()
_kept_counts_lock = threading.Lock()


def _kept_matching_sets(conn, generation, listed, token, kind, format_name) -> list[dict]:
    """``_matching_sets`` in ``NAME_ORDER`` of a listing narrowed by ``kind`` and ``format_name`` only. Callers share the
    rows, so they must not change them."""
    key = (token, kind, format_name)
    with _kept_counts_lock:
        if key in _kept_counts:
            _kept_counts.move_to_end(key)
            return _kept_counts[key]
    sets = _matching_sets(conn, generation, listed, NAME_ORDER)
    with _kept_counts_lock:
        _kept_counts[key] = sets
        while len(_kept_counts) > KEPT_COUNTS:
            _kept_counts.popitem(last=False)
    return sets


def _page_ids(conn, generation, listed, order, sets, anchor) -> list[dict]:
    """The sort values and Edition ids of the first PAGE_SIZE + 1 matches after ``anchor``, in order. ``sets`` is
    ``_matching_sets``: only the sets that can hold those rows are read."""
    wanted = [row["set_id"] for row in sets]
    reached = anchor[order.index("set_id")] if anchor else None
    # An anchor whose set no longer matches gives no place to start, so every set is read.
    if reached is None or reached in wanted:
        start = 0 if reached is None else wanted.index(reached)  # a set ID can be blank
        end, rows = start, 0
        while end < len(sets) and rows <= PAGE_SIZE:
            # The anchor's set may have no rows left, so it doesn't count towards the page.
            rows += 0 if wanted[end] == reached else sets[end]["n"]
            end += 1
        wanted = wanted[start:end]
    if not wanted:
        return []
    joins, where, params = listed
    columns = ",".join(order)
    after = f" WHERE ({columns})>({','.join(['%s'] * len(order))})" if anchor else ""
    return conn.execute(f"""SELECT {columns} FROM (SELECT found.*,{RELEASE}
        FROM (SELECT ge.edition_id,gp.set_id,gp.search_name,e.descriptor_key,
            substring(gp.collector_number from '^[0-9]+') IS NULL AS number_missing,
            coalesce(substring(gp.collector_number from '^[0-9]+')::numeric,0) AS number_value,
            lower(gp.collector_number) AS number_key
          {LISTED}{EDITION}{joins}{where} AND gp.set_id=ANY(%s)) found
        {RELEASE_JOINS}) listed{after} ORDER BY {columns} LIMIT %s""",
                        [*params, wanted, generation, *_rules_release_dates(), *(anchor or []),
                         PAGE_SIZE + 1]).fetchall()


def _page(conn, user_id, keys, text, kind, format_name, set_id, owned, deck_id, printing_id, identity_id, reprints_of,
          cursor) -> BrowsePage:
    state = conn.execute("SELECT active_generation,revision,last_success FROM catalog_state WHERE singleton").fetchone()
    owner = conn.execute("SELECT revision FROM inventory_owner WHERE user_id=%s", (user_id,)).fetchone()
    revision = owner["revision"] if owner else 1
    if deck_id:
        deck = conn.execute("SELECT kind FROM location WHERE owner_id=%s AND id=%s", (user_id, deck_id)).fetchone()
        if not deck or deck["kind"] != "deck":
            fail(404, "DECK_NOT_FOUND")
    generation = state["active_generation"]
    reading = _search(conn, generation, text)
    # Import lazily: import matching reads this module's shared ordering helpers.
    from ..imports.import_owned import groups as equivalent_printings

    alternatives = None
    if reprints_of is not None:
        source = conn.execute("SELECT printing_id FROM catalog_edition WHERE id=%s", (reprints_of,)).fetchone()
        alternatives = []
        if source:
            printing = source["printing_id"]
            alternatives = [printing, *equivalent_printings(conn, generation, [printing]).get(printing, ())]
    listed = _listed(reading, generation, kind, format_name, set_id, owned, printing_id, identity_id, alternatives, user_id)
    order = NUMBER_ORDER if set_id or reading.search.mode == "set_number" else NAME_ORDER
    token = format_standing.standing_token(keys)
    if text or set_id or owned or printing_id or identity_id or reprints_of is not None:
        sets = _matching_sets(conn, generation, listed, order)
    else:
        sets = _kept_matching_sets(conn, generation, listed, token, kind, format_name)
    if reading.search.mode == "fuzzy" and not sets:
        # Close spellings, but none passes these filters: the search reads as a name search, which lists nothing too.
        reading = reading._replace(search=reading.search.model_copy(update={"mode": "name"}))
    search = reading.search
    # The last slot answers 409 CATALOG_CHANGED: the catalog revision, the Format Standing key, the set code table
    # (a deploy that changes it can change what q means) and the search mode, so a walk never changes mode midway.
    context = ["catalog-editions", user_id, text, kind, format_name, set_id, owned,
               str(deck_id) if deck_id else None, str(printing_id) if printing_id else None,
               str(identity_id) if identity_id else None, str(reprints_of) if reprints_of else None, revision,
               [state["revision"], token, set_codes.DIGEST, search.mode]]
    anchor = None
    if cursor:
        carried = cursor_key(cursor, context, secret=POKEMON.cursor_secret)
        try:
            if not isinstance(carried, list) or len(carried) != len(order):
                raise ValueError
            anchor = [_anchor(column, raw) for column, raw in zip(order, carried)]
        except (ValueError, TypeError, ArithmeticError):
            fail(400, "INVALID_CURSOR")
    if not generation:
        return BrowsePage(available=False, catalog_revision=state["revision"], owner_revision=revision,
                          last_success=state["last_success"], search=search, editions=[], next_cursor=None,
                          printings=0, matches=0)

    rows = _page_ids(conn, generation, listed, order, sets, anchor)
    page = rows[:PAGE_SIZE]

    ids = [row["edition_id"] for row in page]
    display = {row["edition_id"]: row for row in conn.execute(DISPLAY, (generation, ids), prepare=keep_plan(ids)).fetchall()} if ids else {}
    copies = {row["edition_id"]: row for row in conn.execute(
        """SELECT edition_id,sum(quantity) AS owned,coalesce(sum(quantity) FILTER (WHERE location_id=%s),0) AS in_deck
          FROM holding WHERE owner_id=%s AND edition_id=ANY(%s) GROUP BY edition_id""",
        (deck_id, user_id, ids)).fetchall()} if ids else {}
    lent = counts.lent_counts(conn, user_id, ids) if ids else {}
    borrowed = borrowed_in(conn, user_id, [deck_id], ids) if deck_id and ids else {}
    standings = format_standing.read_standings(conn, ids) if ids else {}
    editions = []
    for row in (display[edition_id] for edition_id in ids):
        held = copies.get(row["edition_id"])
        total, here = (int(held["owned"]), int(held["in_deck"])) if held else (0, 0)
        free = total - here
        total += lent.get(row["edition_id"], 0)
        in_deck = here + borrowed.get((deck_id, row["edition_id"]), 0)
        found = standings.get(row["edition_id"], {})
        editions.append(BrowseEdition(
            edition_id=row["edition_id"], printing_id=row["printing_id"], name=row["name"], set_id=row["set_id"],
            set_name=row["set_name"], set_code=set_codes.code_for(row["set_id"]),
            collector_number=row["collector_number"], descriptor=row["descriptor"],
            image_url=route_address(row["printing_id"], row["art_source"], upgrade=row["art_upgrade"], reference_only=row["art_reference"]),
            art_url=art_url(row["printing_id"], row["tcgdex_image_url"], "small"), card_kind=row["card_kind"],
            trainer_type=row["trainer_type"], evolves_from=row["evolves_from"], regulation_mark=row["regulation_mark"],
            standing=EditionStandings(**{name: _standing(found.get(name)) for name in ("standard", "expanded", "glc")}),
            owned=total, in_deck=in_deck if deck_id else None, free=free if deck_id else None))
    printings = matches = None
    if not cursor:
        printings = conn.execute("""SELECT count(*) AS n FROM catalog_generation_printing
          WHERE generation_id=%s AND NOT tombstoned""", (generation,)).fetchone()["n"]
        matches = sum(row["n"] for row in sets)
    next_cursor = (encode_cursor(context, [anchor_json(page[-1][column]) for column in order], secret=POKEMON.cursor_secret)
                   if len(rows) > PAGE_SIZE else None)
    return BrowsePage(available=True, catalog_revision=state["revision"], owner_revision=revision,
                      last_success=state["last_success"], search=search, editions=editions, next_cursor=next_cursor,
                      printings=printings, matches=matches)


@router.get("/sets", response_model=CatalogSetList)
def catalog_sets(user_id: str = Depends(verified_user)):
    """Every set in the active catalog, once each, for Catalog's set picker: A–Z by name, each with the era and release
    date the last import stored (the picker groups by them)."""
    with connect() as conn, conn.transaction():
        conn.execute("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY")
        state = conn.execute("SELECT active_generation,revision FROM catalog_state WHERE singleton").fetchone()
        if not state["active_generation"]:
            return CatalogSetList(available=False, catalog_revision=state["revision"], sets=[])
        # The release date is the one the import stored, else the rules files' (as the gallery orders), else null.
        rows = conn.execute("""SELECT gp.set_id,min(gp.set_name) AS set_name,count(*) AS printings,
            min(gs.series_id) AS series_id,min(gs.series_name) AS series_name,
            coalesce(min(gs.release_date),min(rd.released)) AS release_date
          FROM catalog_generation_printing gp
          LEFT JOIN catalog_generation_set gs ON gs.generation_id=gp.generation_id AND gs.set_id=gp.set_id
          LEFT JOIN unnest(%s::text[],%s::date[]) AS rd(set_id,released) ON rd.set_id=gp.set_id
          WHERE gp.generation_id=%s AND NOT gp.tombstoned
          GROUP BY gp.set_id ORDER BY lower(min(gp.set_name)),gp.set_id""",
                            [*_rules_release_dates(), state["active_generation"]]).fetchall()
        return CatalogSetList(available=True, catalog_revision=state["revision"],
                              sets=[CatalogSet(**row, set_code=set_codes.code_for(row["set_id"])) for row in rows])
