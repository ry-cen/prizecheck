"""Deck List order (#880): every line keeps the place it was added in, and a reorder edit moves one line before or after
another, through the batch Deck List change command (``moves``). Exercised over signed HTTP, plus the migrations that
give existing Deck Lists the order their deck builder showed.

A new line goes to the end; a quantity change keeps its place; a line removed and added again goes to the end. The Deck
detail, every Deck List command answer, Import and the exports list lines in that order.
"""
import os
from pathlib import Path
from uuid import uuid4

import psycopg
from psycopg.rows import dict_row

from test_catalog_references import migrate
from test_deck_list_changes import change, changes_path
from test_deck_list_moves import move
from test_deck_lists import add_line, change_line, code, detail, remove_line
from test_decks import create
from test_holdings import add, call, fixture
from test_moves import edition_like
from test_trade_migrations import scratch  # noqa: F401  (a fixture)

ROOT = Path(__file__).resolve().parents[2]


def order(deck_list):
    return [line['edition_id'] for line in deck_list['lines']]


def listed(owner, deck):
    return order(detail(owner, deck)['deck_list'])


def editions(count):
    """An owner, its Unsorted, and ``count`` available Editions."""
    owner, _, unsorted, _, first, generation = fixture()
    return owner, unsorted, [first, *(edition_like(first, generation) for _ in range(count - 1))]


def moved(owner, deck, moves, revision, changes=(), key=None):
    return call('POST', changes_path(deck), owner, {
        'revision': revision, 'idempotency_key': str(key or uuid4()),
        'changes': [{'edition_id': edition, 'quantity': quantity} for edition, quantity in changes],
        'moves': [{'edition_id': line, 'side': side, 'anchor_edition_id': anchor} for line, side, anchor in moves]})


def test_a_new_line_goes_to_the_end_a_quantity_change_keeps_its_place_and_a_line_added_again_goes_to_the_end():
    owner, _, (a, b, c, d) = editions(4)
    deck = create(owner).json()['location']['id']
    # Through the per-line route and the batch, which adds its new lines in the order it names them.
    assert add_line(owner, deck, c, '1', 1).status_code == 200
    batch = change(owner, deck, [(a, '2'), (b, '1')], 2)
    assert batch.status_code == 200, batch.text
    assert order(batch.json()['deck_list']) == listed(owner, deck) == [c, a, b]

    # A quantity change, by either route, keeps the line where it is.
    assert change_line(owner, deck, c, '4', 3).status_code == 200
    assert change(owner, deck, [(a, '1'), (d, '3')], 4).status_code == 200
    assert listed(owner, deck) == [c, a, b, d]

    # Removed and added again, by either route, it goes to the end.
    assert remove_line(owner, deck, c, 5).status_code == 200
    assert add_line(owner, deck, c, '1', 6).status_code == 200
    assert change(owner, deck, [(a, '0')], 7).status_code == 200
    assert change(owner, deck, [(a, '2')], 8).status_code == 200
    assert listed(owner, deck) == [b, d, c, a]


def test_copies_moved_into_a_deck_add_their_line_at_the_end():
    owner, unsorted, (a, b, c) = editions(3)
    deck = create(owner).json()['location']['id']
    assert change(owner, deck, [(b, '1'), (a, '1')], 1).status_code == 200
    assert add(owner, unsorted, c, '2').status_code == 200
    move(owner, unsorted, deck, [(c, '2')])
    assert listed(owner, deck) == [b, a, c]


def test_a_move_puts_one_line_before_or_after_another_and_answers_the_new_order():
    owner, _, (a, b, c, d, e) = editions(5)
    deck = create(owner).json()['location']['id']
    assert change(owner, deck, [(a, '1'), (b, '1'), (c, '1'), (d, '1')], 1).status_code == 200

    before = moved(owner, deck, [(d, 'before', b)], 2)
    assert before.status_code == 200, before.text
    body = before.json()
    assert body['deck_list']['revision'] == 3
    assert order(body['deck_list']) == listed(owner, deck) == [a, d, b, c]

    after = moved(owner, deck, [(a, 'after', c)], 3)
    assert after.status_code == 200, after.text
    assert listed(owner, deck) == [d, b, c, a]

    # Moves apply in turn, after the batch's changes: a move may place a line the same batch adds, and a quantity it
    # changes keeps the line's place until a move says otherwise.
    batch = moved(owner, deck, [(e, 'before', d), (b, 'after', a)], 4, changes=[(e, '2'), (c, '3')])
    assert batch.status_code == 200, batch.text
    assert listed(owner, deck) == [e, d, c, a, b]
    assert {line['edition_id']: line['quantity'] for line in batch.json()['deck_list']['lines']}[c] == '3'

    # A move to where the line already is changes nothing but the revision.
    same = moved(owner, deck, [(d, 'after', e)], 5)
    assert same.status_code == 200 and same.json()['deck_list']['revision'] == 6
    assert listed(owner, deck) == [e, d, c, a, b]


def test_a_reorder_against_a_stale_revision_is_refused_and_a_retry_with_the_same_key_replays():
    owner, _, (a, b, c) = editions(3)
    deck = create(owner).json()['location']['id']
    assert change(owner, deck, [(a, '1'), (b, '1'), (c, '1')], 1).status_code == 200
    # The list moved on (revision 3) before this reorder, built on revision 2, was sent.
    assert change(owner, deck, [(a, '2')], 2).status_code == 200
    stale = moved(owner, deck, [(c, 'before', a)], 2)
    assert (stale.status_code, code(stale)) == (409, 'STALE_DECK_LIST')
    assert listed(owner, deck) == [a, b, c]

    key = uuid4()
    first = moved(owner, deck, [(c, 'before', a)], 3, key=key)
    assert first.status_code == 200, first.text
    again = moved(owner, deck, [(c, 'before', a)], 3, key=key)
    assert again.status_code == 200 and again.json() == first.json()
    assert detail(owner, deck)['deck_list']['revision'] == 4
    # The key names those moves: other moves under it are refused.
    other = moved(owner, deck, [(b, 'before', a)], 3, key=key)
    assert other.status_code == 409


def test_undo_of_a_reorder_is_the_inverse_move_at_the_revision_the_reorder_answered():
    owner, _, (a, b, c, d) = editions(4)
    deck = create(owner).json()['location']['id']
    assert change(owner, deck, [(a, '1'), (b, '1'), (c, '1'), (d, '1')], 1).status_code == 200
    # Move b to the end; its Undo puts it back before the line that followed it.
    reorder = moved(owner, deck, [(b, 'after', d)], 2)
    assert reorder.status_code == 200
    assert listed(owner, deck) == [a, c, d, b]
    undo = moved(owner, deck, [(b, 'before', c)], reorder.json()['deck_list']['revision'])
    assert undo.status_code == 200, undo.text
    assert listed(owner, deck) == [a, b, c, d]

    # An Undo of a removal adds the line again and moves it back to its place, in one batch.
    removal = change(owner, deck, [(c, '0')], 4)
    assert removal.status_code == 200
    restore = moved(owner, deck, [(c, 'after', b)], removal.json()['deck_list']['revision'], changes=[(c, '1')])
    assert restore.status_code == 200, restore.text
    assert listed(owner, deck) == [a, b, c, d]


def test_a_bad_move_rejects_the_whole_batch():
    owner, _, (a, b, c) = editions(3)
    deck = create(owner).json()['location']['id']
    assert change(owner, deck, [(a, '1'), (b, '1')], 1).status_code == 200
    before = detail(owner, deck)['deck_list']
    refusals = [
        (moved(owner, deck, [(a, 'after', a)], 2), 422, 'MOVE_ONTO_ITSELF'),
        # A line or an anchor the list doesn't have, even with a change in the same batch.
        (moved(owner, deck, [(c, 'before', a)], 2, changes=[(b, '3')]), 422, 'LINE_NOT_ON_DECK_LIST'),
        (moved(owner, deck, [(a, 'before', c)], 2), 422, 'LINE_NOT_ON_DECK_LIST'),
        # A line the same batch removes.
        (moved(owner, deck, [(b, 'before', a)], 2, changes=[(b, '0')]), 422, 'LINE_NOT_ON_DECK_LIST'),
        # Nothing to change and nothing to move.
        (moved(owner, deck, [], 2), 422, 'NO_CHANGES'),
    ]
    for response, status, error in refusals:
        assert (response.status_code, code(response)) == (status, error), response.text
    bad_side = call('POST', changes_path(deck), owner, {'revision': 2, 'idempotency_key': str(uuid4()), 'changes': [],
                                                        'moves': [{'edition_id': a, 'side': 'above', 'anchor_edition_id': b}]})
    assert bad_side.status_code == 422
    assert detail(owner, deck)['deck_list'] == before


def test_a_move_anchored_on_a_line_the_batch_removes_takes_its_place():
    owner, _, (a, b, c, d, e) = editions(5)
    deck = create(owner).json()['location']['id']
    assert change(owner, deck, [(a, '1'), (b, '2'), (c, '1')], 1).status_code == 200
    # A swap of every copy: b leaves, d is added, and d takes b's place instead of going to the end.
    swap = moved(owner, deck, [(d, 'after', b)], 2, changes=[(b, '0'), (d, '2')])
    assert swap.status_code == 200, swap.text
    assert order(swap.json()['deck_list']) == listed(owner, deck) == [a, d, c]
    # Its Undo is the same the other way round: b comes back in d's place, which was b's.
    undo = moved(owner, deck, [(b, 'before', d)], 3, changes=[(b, '2'), (d, '0')])
    assert undo.status_code == 200, undo.text
    assert listed(owner, deck) == [a, b, c]
    # A swap of one copy keeps the line, and the new line goes just after it.
    assert moved(owner, deck, [(e, 'after', b)], 4, changes=[(b, '1'), (e, '1')]).status_code == 200
    assert listed(owner, deck) == [a, b, e, c]
    # The first line's place, by an anchor on either side.
    assert moved(owner, deck, [(d, 'before', a)], 5, changes=[(a, '0'), (d, '1')]).status_code == 200
    assert listed(owner, deck) == [d, b, e, c]


def test_a_line_already_listed_may_take_the_place_of_a_line_the_batch_removes_and_a_moved_removed_line_is_refused():
    owner, _, (a, b, c, d) = editions(4)
    deck = create(owner).json()['location']['id']
    assert change(owner, deck, [(a, '1'), (b, '1'), (c, '1'), (d, '1')], 1).status_code == 200
    # d was listed before the batch: it still goes where b, which the batch removes, was.
    took = moved(owner, deck, [(d, 'after', b)], 2, changes=[(b, '0')])
    assert took.status_code == 200, took.text
    assert order(took.json()['deck_list']) == listed(owner, deck) == [a, d, c]
    # A line the batch removes can anchor a move but not be moved: nothing in the batch applies.
    gone = moved(owner, deck, [(a, 'after', c)], 3, changes=[(a, '0')])
    assert (gone.status_code, code(gone)) == (422, 'LINE_NOT_ON_DECK_LIST')
    assert listed(owner, deck) == [a, d, c]


def test_a_keep_place_swap_retried_with_its_key_replays_the_same_order():
    owner, _, (a, b, c, d) = editions(4)
    deck = create(owner).json()['location']['id']
    assert change(owner, deck, [(a, '1'), (b, '2'), (c, '1')], 1).status_code == 200
    key = uuid4()
    first = moved(owner, deck, [(d, 'after', b)], 2, changes=[(b, '0'), (d, '2')], key=key)
    assert first.status_code == 200, first.text
    again = moved(owner, deck, [(d, 'after', b)], 2, changes=[(b, '0'), (d, '2')], key=key)
    assert again.status_code == 200 and again.json() == first.json()
    assert listed(owner, deck) == [a, d, c]
    assert detail(owner, deck)['deck_list']['revision'] == 3


def test_import_keeps_the_order_of_its_lines():
    owner, _, (a, b, c) = editions(3)
    response = call('POST', '/api/decks/import', owner, {
        'name': 'Ordered', 'target_format': 'standard', 'idempotency_key': str(uuid4()),
        'lines': [{'edition_id': edition, 'quantity': quantity} for edition, quantity in ((c, '1'), (a, '3'), (b, '2'))]})
    assert response.status_code == 201, response.text
    assert order(response.json()['deck_list']) == [c, a, b]
    assert listed(owner, response.json()['location']['id']) == [c, a, b]


# --- the migrations ------------------------------------------------------------------------------------------------

def run(url, name):
    """One migration file, as the runner applies it: in one transaction."""
    with psycopg.connect(url) as conn, conn.transaction():
        conn.execute((ROOT / 'migrations' / name).read_text())


def card(conn, name, set_name, number):
    """An Edition whose Printing shows ``name``, ``set_name`` and ``number``, with the fewest catalog rows its keys need."""
    identity = conn.execute('INSERT INTO catalog_identity(identity_key, display_name) VALUES (%s, %s) RETURNING id',
                            (str(uuid4()), name)).fetchone()['id']
    printing = conn.execute("INSERT INTO catalog_printing(source, identity_id) VALUES ('manual', %s) RETURNING id",
                            (identity,)).fetchone()['id']
    conn.execute("""INSERT INTO catalog_printing_display(printing_id, display_name, set_id, set_name, collector_number)
      VALUES (%s, %s, 'set', %s, %s)""", (printing, name, set_name, number))
    return conn.execute("""INSERT INTO catalog_edition(printing_id, descriptor_key, descriptor)
      VALUES (%s, 'normal', '{}') RETURNING id""", (printing,)).fetchone()['id']


def stored(conn, deck):
    return [row['edition_id'] for row in conn.execute(
        'SELECT edition_id FROM deck_list_line WHERE deck_id=%s ORDER BY position', (deck,))]


def test_the_migrations_store_the_order_each_game_showed(scratch):  # noqa: F811
    migrate(scratch)
    # Back to the schema before them: the column goes, and its constraint and sequence with it.
    with psycopg.connect(scratch, autocommit=True) as conn:
        conn.execute('ALTER TABLE deck_list_line DROP COLUMN position')
        assert conn.execute("SELECT to_regclass('deck_list_line_position_seq')").fetchone()[0] is None

    owner = 'collector-' + uuid4().hex
    rows = [('Iono', 'Paldea Evolved', '185', 4), ('Iono', 'Paldea Evolved', '80', 4), ('arven', 'Scarlet & Violet', '166', 4),
            ('Éclair', 'Base', '1', 4), ('Eevee', 'Base', '2', 4), ('Zapdos', 'Base', '3', 2), ('Nest Ball', 'Base', '4', 1)]
    with psycopg.connect(scratch, row_factory=dict_row) as conn:
        conn.execute('INSERT INTO inventory_owner(user_id) VALUES (%s)', (owner,))
        deck, other = uuid4(), uuid4()
        for id_, name in ((deck, 'Deck'), (other, 'Other')):
            conn.execute("INSERT INTO location(id, owner_id, name, kind) VALUES (%s, %s, %s, 'deck')", (id_, owner, name))
        made = {(name, number): card(conn, name, set_name, number) for name, set_name, number, _ in rows}
        for (name, _, number, quantity) in rows:
            conn.execute('INSERT INTO deck_list_line(owner_id, deck_id, edition_id, quantity) VALUES (%s, %s, %s, %s)',
                         (owner, deck, made[(name, number)], quantity))
        conn.execute('INSERT INTO deck_list_line(owner_id, deck_id, edition_id, quantity) VALUES (%s, %s, %s, 1)',
                     (owner, other, made[('Zapdos', '3')]))

    # Core 004: the order Deck detail returned, by Edition id, which Riftbound's builder shows as it comes.
    run(scratch, 'core/004_deck_list_line_position.sql')
    with psycopg.connect(scratch, row_factory=dict_row) as conn:
        assert stored(conn, deck) == sorted(made.values())
        assert stored(conn, other) == [made[('Zapdos', '3')]]

    # Pokémon's 170: the order its builder sorted them in. Most copies first, then by name in English collation (case
    # and accents count only after the letters), set name and collector number by value.
    run(scratch, '170_deck_list_display_order.sql')
    with psycopg.connect(scratch, row_factory=dict_row) as conn:
        assert stored(conn, deck) == [made[key] for key in (('arven', '166'), ('Éclair', '1'), ('Eevee', '2'), ('Iono', '80'),
                                                            ('Iono', '185'), ('Zapdos', '3'), ('Nest Ball', '4'))]
        assert stored(conn, other) == [made[('Zapdos', '3')]]
        # A writer that names no position, as the previous release and the Move triggers write, appends.
        late = card(conn, 'Aaron', 'Base', '5')
        conn.execute('INSERT INTO deck_list_line(owner_id, deck_id, edition_id, quantity) VALUES (%s, %s, %s, 9)',
                     (owner, deck, late))
        assert stored(conn, deck)[-1] == late
        # The temporary collations went with the migration.
        assert conn.execute("SELECT count(*) AS n FROM pg_collation WHERE collname LIKE 'deck_list_%'").fetchone()['n'] == 0


def test_the_snapshot_freezes_each_rows_place_in_the_deck_list():
    """The Published Deck freezes each row's place (``position``), counted from 0; test_deck_live_export.py and
    test_deck_mass_entry.py cover the exports' order."""
    from app.games.pokemon.publications.publications import snapshot
    owner, _, (a, b, c) = editions(3)
    deck = create(owner).json()['location']['id']
    assert change(owner, deck, [(b, '1'), (c, '2'), (a, '3')], 1).status_code == 200
    assert moved(owner, deck, [(a, 'before', b)], 2).status_code == 200
    with psycopg.connect(os.environ['DATABASE_URL'], row_factory=dict_row) as conn:
        frozen = snapshot(conn, owner, deck, 'Title', 1, 'standard')
    rows = sorted(((edition.position, edition.quantity) for identity in frozen.identities for edition in identity.editions))
    assert rows == [(0, '3'), (1, '1'), (2, '2')]
