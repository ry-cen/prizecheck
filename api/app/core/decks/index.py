import base64
import hashlib
import hmac
import json
from collections.abc import Callable
from dataclasses import dataclass
from uuid import UUID
from pydantic import BaseModel
from app.core.decks.deck_rules import DeckRules
from app.core.inventory.collection import edition_display
from app.core.inventory.location_tree import TreeNode, error
from app.core.inventory.borrowed_copies import borrowed_in
from app.core.decks.copy_allocation import held_for_line

# Decks on one index page.
PAGE_SIZE = 30


def deck_cursor_encode(user_id, revision, row, *, secret: Callable[[], bytes]):
    payload = json.dumps({'v': 1, 'u': user_id, 'r': revision,
                          'k': [row['sort_name'], str(row['id'])]}, separators=(',', ':')).encode()
    mac = hmac.new(secret(), payload, hashlib.sha256).digest()
    return base64.urlsafe_b64encode(payload + mac).decode().rstrip('=')


def deck_cursor_decode(token, user_id, revision, *, secret: Callable[[], bytes]):
    try:
        if len(token) > 2048:
            raise ValueError()
        raw = base64.urlsafe_b64decode(token + '=' * (-len(token) % 4))
        payload, mac = raw[:-32], raw[-32:]
        expected = hmac.new(secret(), payload, hashlib.sha256).digest()
        if not hmac.compare_digest(mac, expected):
            raise ValueError()
        data = json.loads(payload)
        if data['v'] != 1 or data['u'] != user_id or not isinstance(data['r'], int):
            raise ValueError()
        if data['r'] != revision:
            error(409, 'INVENTORY_CHANGED')
        if len(data['k']) != 2 or not isinstance(data['k'][0], str):
            raise ValueError()
        return data['k'][0], UUID(data['k'][1])
    except (ValueError, KeyError, TypeError):
        error(400, 'INVALID_CURSOR')


def cover_candidates(lines: list[tuple[UUID, int]], picked: UUID | None) -> list[UUID]:
    """The Editions that can lead a Deck's tile: none for an empty Deck List, the collector's pick when there is one
    (the database keeps it on the list), else every Edition tied for the most copies."""
    if not lines:
        return []
    if picked is not None:
        return [picked]
    most = max(quantity for _, quantity in lines)
    return [edition for edition, quantity in lines if quantity == most]


@dataclass(frozen=True)
class IndexCounts:
    deck_list_total: int
    in_deck: int
    lines: list[tuple[UUID, int]]
    pick: UUID | None


def index_counts(conn, user_id: str, deck_ids: list[UUID]) -> dict[UUID, IndexCounts]:
    if not deck_ids:
        return {}
    held = {(row['location_id'], row['edition_id']): row['quantity'] for row in conn.execute(
        'SELECT location_id,edition_id,quantity FROM holding WHERE owner_id=%s AND location_id=ANY(%s)',
        (user_id, deck_ids))}
    # A Deck's Borrowed Copies are in it too (#254).
    for key, copies in borrowed_in(conn, user_id, deck_ids).items():
        held[key] = held.get(key, 0) + copies
    picks = {row['deck_id']: row['edition_id'] for row in conn.execute(
        'SELECT deck_id,edition_id FROM deck_cover WHERE owner_id=%s AND deck_id=ANY(%s)', (user_id, deck_ids))}
    totals = {deck_id: [0, 0] for deck_id in deck_ids}
    lines = {deck_id: [] for deck_id in deck_ids}
    for row in conn.execute('SELECT deck_id,edition_id,quantity FROM deck_list_line WHERE owner_id=%s AND deck_id=ANY(%s)',
                            (user_id, deck_ids)):
        lines[row['deck_id']].append((row['edition_id'], row['quantity']))
        total = totals[row['deck_id']]
        total[0] += row['quantity']
        total[1] += held_for_line(row['quantity'], held.get((row['deck_id'], row['edition_id']), 0))
    return {deck_id: IndexCounts(totals[deck_id][0], totals[deck_id][1], lines[deck_id], picks.get(deck_id))
            for deck_id in deck_ids}


class DeckCover(BaseModel):
    """The card a Deck's tile is led by: the collector's pick, or else the one ``deck_covers`` chooses."""
    edition_id: UUID
    name: str
    image_url: str | None


def deck_covers(conn, counted: dict[UUID, IndexCounts], rules: DeckRules) -> dict[UUID, DeckCover | None]:
    """Each Deck's cover, for one index page: the collector's pick, or else a line of the game's ``cover_type`` when the
    Deck List has one, or else any line. Of several, the one with the most copies leads (``cover_candidates``), then the
    first name, then the lowest Edition id. A picture plays no part, so a cover doesn't change when one is missing.

    The whole automatic rule is here. The page's Card Types and its covers' display data are one read each, however many
    Decks it has."""
    unpicked = {edition for count in counted.values() if count.pick is None for edition, _ in count.lines}
    types = rules.card_types(conn, unpicked) if rules.cover_type and unpicked else {}

    def candidates(count: IndexCounts) -> list[UUID]:
        leading = [line for line in count.lines if rules.cover_type in types.get(line[0], ())]
        return cover_candidates(leading or count.lines, count.pick)

    found = {deck_id: candidates(count) for deck_id, count in counted.items()}
    display = edition_display(conn, {edition for editions in found.values() for edition in editions})
    covers = {deck_id: min(editions, key=lambda edition: (display[edition]['printing_name'].casefold(), str(edition)),
                           default=None) for deck_id, editions in found.items()}
    return {deck_id: edition and DeckCover(edition_id=edition, name=display[edition]['printing_name'],
                                           image_url=display[edition]['image_url'])
            for deck_id, edition in covers.items()}


class DeckIndexRow(TreeNode):
    """One Deck on the Decks index: its place in the Location tree, the copies on its Deck List (``deck_list_total``)
    and how many of those it holds (``in_deck``: per line, the lesser of the line and the Deck's copies)."""
    deck_list_total: str
    in_deck: str


@dataclass(frozen=True)
class DeckPage:
    """One page of the owner's Decks by name. ``counts`` has the lines and cover pick behind each Deck's counts, for a
    game that draws more on a row."""
    revision: int
    decks: list[DeckIndexRow]
    counts: dict[UUID, IndexCounts]
    next_cursor: str | None


def deck_page(conn, user_id: str, revision: int, cursor: str | None, *,
              cursor_secret: Callable[[], bytes]) -> DeckPage:
    """Read one page of the Decks index in the caller's ``owner_snapshot``, which gives ``revision``. The cursor binds
    the owner and revision: a page read after a change answers 409 INVENTORY_CHANGED."""
    key = deck_cursor_decode(cursor, user_id, revision, secret=cursor_secret) if cursor else None
    after = 'AND (lower(name),id) > (%s,%s)' if key else ''
    page = conn.execute(f"""SELECT id,name,kind,parent_id,version,lower(name) AS sort_name
      FROM location WHERE owner_id=%s AND kind='deck' {after}
      ORDER BY lower(name),id LIMIT {PAGE_SIZE + 1}""", (user_id, *key) if key else (user_id,)).fetchall()
    shown = page[:PAGE_SIZE]
    ids = [row['id'] for row in shown]
    # Read ancestors for only the bounded page, preserving nested Deck depth.
    depths = {row['id']: row['depth'] for row in conn.execute("""WITH RECURSIVE ancestors AS (
      SELECT id AS deck_id,id,parent_id,1 AS depth FROM location WHERE owner_id=%s AND id=ANY(%s)
      UNION ALL SELECT a.deck_id,l.id,l.parent_id,a.depth+1 FROM location l JOIN ancestors a ON l.id=a.parent_id
      WHERE l.owner_id=%s AND a.depth<12)
      SELECT deck_id AS id,max(depth) AS depth FROM ancestors GROUP BY deck_id""", (user_id, ids, user_id)).fetchall()}
    counted = index_counts(conn, user_id, ids)
    return DeckPage(
        revision=revision,
        decks=[DeckIndexRow(**row, depth=depths[row['id']], deck_list_total=str(counted[row['id']].deck_list_total),
                            in_deck=str(counted[row['id']].in_deck)) for row in shown],
        counts=counted,
        next_cursor=deck_cursor_encode(user_id, revision, shown[-1], secret=cursor_secret) if len(page) > PAGE_SIZE else None)
