"""A GET that takes the owner lock waits behind every save for that collector (#916). Read with ``owner_snapshot``
instead. The scan reads source only, and sees direct calls only; it doesn't follow calls through other helpers."""
import ast
from pathlib import Path
import unittest

APP = Path(__file__).resolve().parents[2] / 'api' / 'app'
LOCKING = {'owner_and_rows', 'lock_tree_owner', 'lock_owner', 'lock_owners', 'ensure_owner',
           'capture_deck_contents', 'capture_deck_list', 'capture_want_list'}
# GET handlers that still take the lock, each to be converted or justified.
ALLOWED = {
    ('core/decks/deck_pick_list.py', 'pick_list'),
    ('core/decks/decklist_import.py', 'export_decklist'),
    ('core/decks/routes.py', 'deck_detail'),
    ('core/loans/loan_inventory.py', 'loan_side'),
    ('core/social/profile.py', 'get_profile'),
    ('core/social/trade_matches.py', 'own_trade_needs'),
    ('games/pokemon/decks/routes.py', 'deck_contents'),
    ('games/pokemon/decks/routes.py', 'deck_detail'),
    ('games/pokemon/decks/want_list.py', 'want_list'),
    ('games/riftbound/decks/want_list.py', 'want_list'),
}


def called(node):
    func = node.func
    return func.id if isinstance(func, ast.Name) else func.attr if isinstance(func, ast.Attribute) else None


def is_get(function):
    return any(isinstance(d, ast.Call) and isinstance(d.func, ast.Attribute) and d.func.attr == 'get'
               for d in function.decorator_list)


def locking_gets(source):
    """The names of the GET handlers in ``source`` that call an owner lock."""
    return {function.name for function in ast.walk(ast.parse(source))
            if isinstance(function, (ast.FunctionDef, ast.AsyncFunctionDef)) and is_get(function)
            and any(isinstance(node, ast.Call) and called(node) in LOCKING
                    for statement in function.body for node in ast.walk(statement))}


class OwnerLockReadsTest(unittest.TestCase):
    def test_only_the_listed_gets_take_the_owner_lock(self):
        found = {(path.relative_to(APP).as_posix(), name) for path in APP.rglob('*.py')
                 for name in locking_gets(path.read_text())}
        self.assertEqual(found, ALLOWED,
                         'A GET that takes the owner lock waits behind a save: read with owner_snapshot, '
                         'or add the handler to ALLOWED with a reason')

    def test_a_planted_handler_is_caught(self):
        source = ('@router.get("")\ndef plain(conn):\n    return conn\n\n'
                  '@router.get("/x")\ndef planted(conn):\n    with conn:\n        tree.lock_tree_owner(conn, "u", None)\n\n'
                  '@router.put("")\ndef writer(conn):\n    owner_and_rows(conn, "u")\n')
        self.assertEqual(locking_gets(source), {'planted'})


if __name__ == '__main__':
    unittest.main()
