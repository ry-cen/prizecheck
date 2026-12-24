import json
from collections.abc import Callable, Mapping, Sequence, Set
from typing import Literal
from uuid import UUID, uuid4
from pydantic import BaseModel, Field
from app.core.game_runtime import RootUnsorted
from app.core.inventory.inventory_core import quantity as parse_quantity
from app.core.inventory.location_tree import EditLocation, check_name, cleaned_name, error, owner_and_rows, replay, store_result
from app.core.inventory.borrowed_copies import borrowed_at, physical
from app.core.decks.copy_allocation import held_for_line
from app.core.decks.ownership import held_in


class CreateDeck(BaseModel):
    name: str
    idempotency_key: UUID


class EditDeck(EditLocation):
    """Rename a Deck, move it to another parent, or both. The fields and rules are the Location edit's."""


class AddDeckListLine(BaseModel):
    edition_id: UUID
    quantity: str
    revision: int = Field(ge=1)
    idempotency_key: UUID


class ChangeDeckListLine(BaseModel):
    quantity: str
    revision: int = Field(ge=1)
    idempotency_key: UUID


class RemoveDeckListLine(BaseModel):
    revision: int = Field(ge=1)
    idempotency_key: UUID


class SetDeckCover(BaseModel):
    edition_id: UUID | None           # None clears the pick.
    expected_edition_id: UUID | None  # The pick the client last read; a different current pick is STALE_DECK_COVER.
    idempotency_key: UUID


class DeckCoverResult(BaseModel):
    deck_id: UUID
    cover_edition_id: UUID | None


# The most lines one batch Deck List change sets (app redesign #177): far more than one add, remove, swap or a burst of
# taps the builder merges into one batch.
MAX_DECK_LIST_CHANGES = 200


class DeckListChange(BaseModel):
    edition_id: UUID
    # The line's new total. "0" removes the line; a 0 for an Edition the Deck List doesn't have changes nothing.
    quantity: str


class DeckListMove(BaseModel):
    """Put one line just before or just after another line of the same Deck List (#880)."""
    edition_id: UUID
    side: Literal['before', 'after']
    anchor_edition_id: UUID


class ChangeDeckList(BaseModel):
    revision: int = Field(ge=1)
    idempotency_key: UUID
    changes: list[DeckListChange] = Field(max_length=MAX_DECK_LIST_CHANGES)
    # Applied in order, after every change, so a move may name a line the same batch adds. A line the batch removes may
    # still be a move's anchor: the moved line takes its place, so a swap keeps the line's place (#880).
    moves: list[DeckListMove] = Field(default_factory=list, max_length=MAX_DECK_LIST_CHANGES)


class DeckListLineBase(BaseModel):
    edition_id: UUID
    quantity: str
    in_deck: str


def require_deck(rows, deck_id: UUID):
    deck = rows.get(deck_id)
    if not deck or deck['kind'] != 'deck':
        error(404, 'DECK_NOT_FOUND')
    return deck


def read_cover(conn, user_id: str, deck_id: UUID) -> UUID | None:
    row = conn.execute('SELECT edition_id FROM deck_cover WHERE owner_id=%s AND deck_id=%s', (user_id, deck_id)).fetchone()
    return row['edition_id'] if row else None


def change_cover(deck_id: UUID, command: SetDeckCover, user_id: str, *, connect, root_unsorted: RootUnsorted) -> dict:
    """``PUT /api/decks/{id}/cover`` for every game: set or clear the Deck's cover card (#291). Idempotent and checked
    against the pick the client last read, not the Deck List revision, so Deck List edits and Rename are never made stale by
    it, and nothing is re-evaluated."""
    payload = {'action': 'set_deck_cover', 'deck_id': str(deck_id),
               'edition_id': str(command.edition_id) if command.edition_id else None,
               'expected_edition_id': str(command.expected_edition_id) if command.expected_edition_id else None}
    with connect() as conn, conn.transaction():
        _, rows = owner_and_rows(conn, user_id, root_unsorted)
        digest, previous = replay(conn, user_id, command.idempotency_key, payload)
        if previous:
            return previous
        require_deck(rows, deck_id)
        if read_cover(conn, user_id, deck_id) != command.expected_edition_id:
            error(409, 'STALE_DECK_COVER')
        if command.edition_id is None:
            conn.execute('DELETE FROM deck_cover WHERE owner_id=%s AND deck_id=%s', (user_id, deck_id))
        else:
            if not line_exists(conn, user_id, deck_id, command.edition_id):
                error(409, 'COVER_NOT_ON_DECK_LIST')
            conn.execute("""INSERT INTO deck_cover(owner_id,deck_id,edition_id) VALUES (%s,%s,%s)
              ON CONFLICT (owner_id,deck_id) DO UPDATE SET edition_id=EXCLUDED.edition_id""",
                         (user_id, deck_id, command.edition_id))
        return keep_response(conn, user_id, command.idempotency_key, digest,
                             DeckCoverResult(deck_id=deck_id, cover_edition_id=command.edition_id))


def check_revision(conn, user_id: str, deck_id: UUID, expected: int):
    current = conn.execute('SELECT revision FROM deck_list WHERE owner_id=%s AND deck_id=%s',
                           (user_id, deck_id)).fetchone()
    if current is None:
        raise RuntimeError('Deck has no Deck List')
    if current['revision'] != expected:
        error(409, 'STALE_DECK_LIST')


def line_exists(conn, user_id: str, deck_id: UUID, edition_id: UUID) -> bool:
    return bool(conn.execute('SELECT 1 FROM deck_list_line WHERE owner_id=%s AND deck_id=%s AND edition_id=%s',
                             (user_id, deck_id, edition_id)).fetchone())


def new_positions(conn, count: int) -> list[int]:
    """``count`` Deck List positions, ascending, each after every position already given (migration core/004)."""
    if not count:
        return []
    return sorted(row['position'] for row in conn.execute(
        "SELECT nextval('deck_list_line_position_seq') AS position FROM generate_series(1, %s)", (count,)))


def write_deck_list(conn, user_id: str, deck_id: UUID, totals: Mapping[UUID, int]) -> None:
    """The Deck List changes batch's write part (Trading #279): each Edition's new line total, 0 removing the line. A
    new line goes to the end of the Deck List, new lines in the order of ``totals``; a line already there keeps its place
    (#880). It runs no lock, replay, revision or availability check; the caller holds the owner lock and has done the
    checks it needs. It touches no Holding, the inventory revision or the inventory Undo records, and advances no
    revision (``advance_deck_list`` does)."""
    removed = [edition for edition, quantity in totals.items() if quantity == 0]
    if removed:
        conn.execute('DELETE FROM deck_list_line WHERE owner_id=%s AND deck_id=%s AND edition_id=ANY(%s)',
                     (user_id, deck_id, removed))
    kept = [(edition, quantity) for edition, quantity in totals.items() if quantity > 0]
    if kept:
        # Every kept line is offered a new position, which only an inserted line takes.
        conn.execute("""INSERT INTO deck_list_line(owner_id,deck_id,edition_id,quantity,position)
          SELECT %s,%s,edition_id,quantity,position
          FROM unnest(%s::uuid[],%s::bigint[],%s::bigint[]) AS change(edition_id,quantity,position)
          ON CONFLICT (owner_id,deck_id,edition_id) DO UPDATE SET quantity=EXCLUDED.quantity""",
                     (user_id, deck_id, [edition for edition, _ in kept], [quantity for _, quantity in kept],
                      new_positions(conn, len(kept))))


def read_line_order(conn, user_id: str, deck_id: UUID) -> list[UUID]:
    """The Deck List's Editions in its order."""
    return [row['edition_id'] for row in conn.execute(
        'SELECT edition_id FROM deck_list_line WHERE owner_id=%s AND deck_id=%s ORDER BY position', (user_id, deck_id))]


def moved_order(order: Sequence[UUID], moves: Sequence[DeckListMove], gone: Set[UUID] = frozenset()) -> list[UUID]:
    """``order`` after each move in turn, then without ``gone``: lines that stay in ``order`` only to anchor a move, which
    then takes their place. 422 MOVE_ONTO_ITSELF for a line moved next to itself, and 422 LINE_NOT_ON_DECK_LIST for a
    move whose line or anchor the list doesn't have when the move applies, or whose line is gone."""
    result = list(order)
    for move in moves:
        if move.edition_id == move.anchor_edition_id:
            error(422, 'MOVE_ONTO_ITSELF')
        if move.edition_id not in result or move.edition_id in gone or move.anchor_edition_id not in result:
            error(422, 'LINE_NOT_ON_DECK_LIST')
        result.remove(move.edition_id)
        result.insert(result.index(move.anchor_edition_id) + (move.side == 'after'), move.edition_id)
    return [edition for edition in result if edition not in gone]


def move_lines(conn, user_id: str, deck_id: UUID, moves: Sequence[DeckListMove], earlier: Sequence[UUID]) -> None:
    """Apply ``moves`` (``moved_order``) to the Deck List as the batch's changes left it. ``earlier`` is its order before
    those changes: a line they removed keeps its old place while the moves apply, so a move anchored on it puts the
    moved line where it was (a swap keeps its place, #880). The lines from the first one whose place changed to the end
    get new positions in their new order; the lines before it keep theirs."""
    if not moves:
        return
    before = read_line_order(conn, user_id, deck_id)
    listed, known = set(before), set(earlier)
    after = moved_order([*earlier, *(edition for edition in before if edition not in known)], moves,
                        {edition for edition in earlier if edition not in listed})
    first = next((index for index, (was, now) in enumerate(zip(before, after)) if was != now), len(after))
    renumbered = after[first:]
    if renumbered:
        conn.execute("""UPDATE deck_list_line l SET position=placed.position
          FROM unnest(%s::uuid[],%s::bigint[]) AS placed(edition_id,position)
          WHERE l.owner_id=%s AND l.deck_id=%s AND l.edition_id=placed.edition_id""",
                     (renumbered, new_positions(conn, len(renumbered)), user_id, deck_id))


def keep_response(conn, user_id: str, key: UUID, digest: str, result: BaseModel) -> dict:
    """Store a Deck List command's response for replay and return it."""
    response = result.model_dump(mode='json')
    conn.execute('INSERT INTO location_command(owner_id,request_key,request_digest,response) VALUES (%s,%s,%s,%s)',
                 (user_id, key, digest, json.dumps(response)))
    return response


def read_deck_list_revision(conn, user_id: str, deck_id: UUID) -> int:
    header = conn.execute('SELECT revision FROM deck_list WHERE owner_id=%s AND deck_id=%s',
                          (user_id, deck_id)).fetchone()
    if header is None:
        # Migration 029 and its location trigger give every Deck a Deck List.
        raise RuntimeError('Deck has no Deck List')
    return header['revision']


def read_deck_list(conn, user_id: str, deck_id: UUID, *, display, line) -> tuple[int, list]:
    revision = read_deck_list_revision(conn, user_id, deck_id)
    # Two primary-key range reads paired here, never a join (see deck_ownership.read_ownership).
    lines = conn.execute('SELECT edition_id,quantity FROM deck_list_line WHERE owner_id=%s AND deck_id=%s '
                         'ORDER BY position', (user_id, deck_id)).fetchall()
    # The Deck's physical copies: its Holdings and its Borrowed Copies (#254).
    held = physical(held_in(conn, user_id, deck_id), borrowed_at(conn, user_id, deck_id))
    display = display(conn, [row['edition_id'] for row in lines])
    return (revision, [
        line(edition_id=row['edition_id'], quantity=str(row['quantity']),
                     in_deck=str(held_for_line(row['quantity'], held.get(row['edition_id'], 0))),
                     **display[row['edition_id']])
        for row in lines])


def advance_deck_list_revision(conn, user_id: str, deck_id: UUID) -> None:
    conn.execute('UPDATE deck_list SET revision=revision+1 WHERE owner_id=%s AND deck_id=%s', (user_id, deck_id))


def new_deck(command: CreateDeck, user_id: str, *, connect, root_unsorted: RootUnsorted) -> dict:
    """``POST /api/decks`` for every game: an empty Deck at the root, named as a root Location must be, with one owner
    revision. Idempotent. The database gives the Deck its Deck List (migration 029)."""
    name = cleaned_name(command.name)
    with connect() as conn, conn.transaction():
        _, rows = owner_and_rows(conn, user_id, root_unsorted)
        digest, previous = replay(conn, user_id, command.idempotency_key,
                                 {'action': 'create_deck', **command.model_dump(mode='json')})
        if previous:
            return previous
        check_name(name, None, rows)
        row = conn.execute("""INSERT INTO location(id,owner_id,name,kind)
          VALUES (%s,%s,%s,'deck') RETURNING id,name,kind,parent_id,version""",
          (uuid4(), user_id, name)).fetchone()
        rows[row['id']] = row
        return store_result(conn, user_id, command.idempotency_key, digest, row, rows)


def change_quantity(raw: str) -> int:
    """A batch change's new line total: 0 removes the line; anything else is an ordinary quantity (``parse_quantity``)."""
    if raw and raw.isascii() and raw.isdecimal() and len(raw) <= 19 and int(raw) == 0:
        return 0
    return parse_quantity(raw)


def apply_deck_list_changes(deck_id: UUID, command: ChangeDeckList, user_id: str, *, connect,
                            root_unsorted: RootUnsorted, replayed: Callable[..., dict], answer: Callable[..., dict]) -> dict:
    """``POST /api/decks/{id}/deck-list/changes`` for every game: set several lines and then move lines (#880), in one
    transaction, all or none, with one Deck List revision. Only a new line needs an available Edition. The game shapes the
    answer: ``answer(conn, user_id, deck_id, key, digest)`` advances the revision and keeps the response for replay, and
    ``replayed(conn, stored)`` returns a kept response. No Holding, inventory revision or inventory Undo record changes."""
    if not command.changes and not command.moves:
        error(422, 'NO_CHANGES')
    totals: dict[UUID, int] = {}
    for change in command.changes:
        if change.edition_id in totals:
            error(422, 'DUPLICATE_EDITION')
        totals[change.edition_id] = change_quantity(change.quantity)
    # The stored request sorts the changes, so the same batch in another order replays: their order only orders the new
    # lines among themselves. The moves' order matters. A batch without moves stores what it stored before them.
    payload = {'action': 'change_deck_list', 'deck_id': str(deck_id), 'revision': command.revision,
               'changes': sorted([str(edition), str(quantity)] for edition, quantity in totals.items())}
    if command.moves:
        payload['moves'] = [[str(move.edition_id), move.side, str(move.anchor_edition_id)] for move in command.moves]
    with connect() as conn, conn.transaction():
        _, rows = owner_and_rows(conn, user_id, root_unsorted)
        digest, previous = replay(conn, user_id, command.idempotency_key, payload)
        if previous:
            return replayed(conn, previous)
        require_deck(rows, deck_id)
        check_revision(conn, user_id, deck_id, command.revision)
        listed = {row['edition_id'] for row in conn.execute(
            'SELECT edition_id FROM deck_list_line WHERE owner_id=%s AND deck_id=%s AND edition_id=ANY(%s)',
            (user_id, deck_id, list(totals)))}
        new = [edition for edition, quantity in totals.items() if quantity and edition not in listed]
        if new:
            state = conn.execute('SELECT active_generation FROM catalog_state WHERE singleton FOR SHARE').fetchone()
            available = conn.execute("""SELECT count(*) AS n FROM catalog_generation_edition ge
              JOIN catalog_generation_printing gp ON gp.generation_id=ge.generation_id AND gp.printing_id=ge.printing_id
              WHERE ge.generation_id=%s AND ge.edition_id=ANY(%s) AND ge.active AND NOT gp.tombstoned""",
                                     (state['active_generation'], new)).fetchone()['n']
            if available != len(new):
                error(422, 'EDITION_UNAVAILABLE')
        earlier = read_line_order(conn, user_id, deck_id) if command.moves else []
        write_deck_list(conn, user_id, deck_id, totals)
        move_lines(conn, user_id, deck_id, command.moves, earlier)
        return answer(conn, user_id, deck_id, command.idempotency_key, digest)
