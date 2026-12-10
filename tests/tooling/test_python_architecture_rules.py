import contextlib
import importlib.util
import io
from pathlib import Path
import tempfile
import types
import unittest

ROOT = Path(__file__).resolve().parents[2]
ALLOWED = {'app.social': set(), 'app.social.a': {('app.social', 'b'), ('app.util', 'helper')}, 'app.social.b': set()}


spec = importlib.util.spec_from_file_location('check_python_boundaries', ROOT / 'scripts/check_python_boundaries.py')
boundaries = importlib.util.module_from_spec(spec)
spec.loader.exec_module(boundaries)
REAL = boundaries.load_rules()

def rules(**data):
    """A rules object holding only the configured rules, with the real patterns and social packages."""
    return types.SimpleNamespace(RULES=data, SOCIAL_PACKAGES=['app.social'], INVENTORY_TABLE=REAL.INVENTORY_TABLE,
                                 HIDDEN_CALL=REAL.HIDDEN_CALL, SEVERAL_OWNERS_TABLE=REAL.SEVERAL_OWNERS_TABLE,
                                 SEVERAL_OWNERS_FILTER=REAL.SEVERAL_OWNERS_FILTER)


def run(rule, files, **data):
    """The failures of one rule on a fixture checkout from {repository path: source}."""
    with tempfile.TemporaryDirectory() as directory:
        for relative, source in {'api/app/__init__.py': '', **files}.items():
            if source is None:
                continue
            path = Path(directory) / relative
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(source)
        return boundaries.run_rule(boundaries.Tree(directory), rule, rules(**{rule: data}))[1]


def social(extra=None):
    """A clean social area: a package, a (reading) choke point and a quiet module."""
    return {'api/app/social/__init__.py': '', 'api/app/social/a.py': 'from . import b\nfrom ..util import helper',
            'api/app/social/b.py': '', 'api/app/util.py': 'def helper(): pass', **(extra or {})}


class ImportersTest(unittest.TestCase):
    DATA = {'imported': 'app.set_codes', 'importers': {'app.display', 'app.social.reads'}}
    CLEAN = {'api/app/set_codes.py': '', 'api/app/display.py': 'from . import set_codes', 'api/app/social/__init__.py': '',
             'api/app/social/reads.py': 'from .. import set_codes', 'api/app/other.py': 'from . import display'}

    def test_clean_tree_passes_and_the_recursive_scan_sees_a_nested_importer(self):
        self.assertEqual(run('set-codes-importers', self.CLEAN, **self.DATA), [])

    def test_an_extra_import_in_an_export_module_fails(self):
        files = {**self.CLEAN, 'api/app/export.py': 'from . import set_codes'}
        self.assertEqual(run('set-codes-importers', files, **self.DATA),
                         ['set-codes-importers: unexpected app.export'])

    def test_every_spelling_and_a_function_level_import_counts(self):
        for source in ('from app import set_codes', 'import app.set_codes', 'from .set_codes import CODES',
                       'def f():\n    from . import set_codes'):
            files = {**self.CLEAN, 'api/app/export.py': source}
            self.assertEqual(run('set-codes-importers', files, **self.DATA),
                             ['set-codes-importers: unexpected app.export'], source)

    def test_an_import_of_a_submodule_counts_once_the_target_is_a_package(self):
        files = {**self.CLEAN, 'api/app/set_codes.py': None, 'api/app/set_codes/__init__.py': 'from . import table',
                 'api/app/set_codes/table.py': '', 'api/app/export.py': 'from .set_codes import table'}
        self.assertEqual(run('set-codes-importers', files, **self.DATA), ['set-codes-importers: unexpected app.export'])

    def test_a_missing_importer_fails_because_the_list_is_exact(self):
        files = {**self.CLEAN, 'api/app/display.py': ''}
        self.assertEqual(run('set-codes-importers', files, **self.DATA), ['set-codes-importers: missing app.display'])

    def test_import_aliases_importers_is_the_same_exact_scan(self):
        data = {'imported': 'app.import_aliases', 'importers': {'app.deck_import'}}
        files = {'api/app/import_aliases.py': '', 'api/app/deck_import.py': 'from . import import_aliases'}
        self.assertEqual(run('import-aliases-importers', files, **data), [])
        files['api/app/games/__init__.py'] = ''
        files['api/app/games/x.py'] = 'from .. import import_aliases'
        self.assertEqual(run('import-aliases-importers', files, **data), ['import-aliases-importers: unexpected app.games.x'])


class FormatRulesTest(unittest.TestCase):
    DATA = {'module': 'app.format_evaluator', 'file': 'format_rules/imported_sets.txt'}

    def test_the_file_beside_the_module_passes(self):
        files = {'api/app/format_evaluator.py': '', 'api/app/format_rules/imported_sets.txt': ''}
        self.assertEqual(run('format-rules-beside-evaluator', files, **self.DATA), [])

    def test_a_package_evaluator_holds_the_file_in_its_own_directory(self):
        files = {'api/app/format_evaluator/__init__.py': '', 'api/app/format_evaluator/format_rules/imported_sets.txt': ''}
        self.assertEqual(run('format-rules-beside-evaluator', files, **self.DATA), [])

    def test_the_file_left_behind_after_the_module_moves_fails(self):
        files = {'api/app/core/__init__.py': '', 'api/app/core/format_evaluator.py': '',
                 'api/app/format_rules/imported_sets.txt': ''}
        data = {'module': 'app.core.format_evaluator', 'file': self.DATA['file']}
        self.assertEqual(run('format-rules-beside-evaluator', files, **data),
                         ['format-rules-beside-evaluator: format_rules/imported_sets.txt is not beside app.core.format_evaluator'])

    def test_a_missing_module_fails(self):
        self.assertEqual(run('format-rules-beside-evaluator', {}, **self.DATA),
                         ['format-rules-beside-evaluator: no module app.format_evaluator'])


class TsvReadersTest(unittest.TestCase):
    DATA = {'pattern': REAL.RULES['import-aliases-tsv-readers']['pattern'], 'readers': {'api/app/import_aliases.py'}}

    def test_one_reader_passes(self):
        self.assertEqual(run('import-aliases-tsv-readers',
                             {'api/app/import_aliases.py': 'PATH = "import_aliases.tsv"', 'scripts/x.py': 'import_aliases'},
                             **self.DATA), [])

    def test_a_script_or_a_nested_module_that_names_the_file_fails(self):
        base = {'api/app/import_aliases.py': "PATH = 'import_aliases.tsv'"}
        self.assertEqual(run('import-aliases-tsv-readers', {**base, 'scripts/x.py': 'open("import_aliases.tsv")'}, **self.DATA),
                         ['import-aliases-tsv-readers: unexpected scripts/x.py'])
        self.assertEqual(run('import-aliases-tsv-readers', {**base, 'api/app/core/y.py': 'F = "import_aliases.tsv"'}, **self.DATA),
                         ['import-aliases-tsv-readers: unexpected api/app/core/y.py'])

    def test_the_reader_moving_away_fails_until_its_entry_is_renamed(self):
        files = {'api/app/games/import_aliases.py': 'PATH = "import_aliases.tsv"'}
        self.assertEqual(run('import-aliases-tsv-readers', files, **self.DATA),
                         ['import-aliases-tsv-readers: unexpected api/app/games/import_aliases.py; '
                          'missing api/app/import_aliases.py'])


class HostTest(unittest.TestCase):
    DATA = {'host': 'tcgcsv.com', 'allowed': {'app.price_import'}}

    def test_the_price_import_alone_passes_and_so_does_an_empty_tree(self):
        self.assertEqual(run('tcgcsv-host', {'api/app/price_import.py': 'U = "https://TCGCSV.com/x"'}, **self.DATA), [])
        self.assertEqual(run('tcgcsv-host', {'api/app/price_import.py': ''}, **self.DATA), [])

    def test_another_module_naming_the_host_fails_in_any_case(self):
        self.assertEqual(run('tcgcsv-host', {'api/app/other.py': '# see TcgCsv.com'}, **self.DATA),
                         ['tcgcsv-host: unexpected app.other'])

    def test_a_nested_module_fails_where_the_old_top_level_glob_would_miss_it(self):
        files = {'api/app/games/__init__.py': '', 'api/app/games/pokemon/__init__.py': '',
                 'api/app/games/pokemon/x.py': 'URL = "https://tcgcsv.com/tcgplayer"'}
        self.assertEqual(run('tcgcsv-host', files, **self.DATA), ['tcgcsv-host: unexpected app.games.pokemon.x'])


class SocialInventoryTest(unittest.TestCase):
    DATA = {'readers': {'app.social.a'}}

    def files(self, a='SQL = "SELECT 1 FROM holding h"', extra=None):
        return social({'api/app/social/a.py': a, **(extra or {})})

    def test_the_choke_point_alone_passes(self):
        self.assertEqual(run('social-inventory-readers', self.files(), **self.DATA), [])

    def test_another_social_module_reading_inventory_fails(self):
        files = self.files(extra={'api/app/social/b.py': 'SQL = "SELECT 1 FROM friend f JOIN deck_list_line l ON true"'})
        self.assertEqual(run('social-inventory-readers', files, **self.DATA), ['social-inventory-readers: unexpected app.social.b'])

    def test_a_call_of_a_hidden_rule_in_prose_counts(self):
        files = self.files(extra={'api/app/social/b.py': '# hidden_locations(conn)'})
        self.assertEqual(run('social-inventory-readers', files, **self.DATA), ['social-inventory-readers: unexpected app.social.b'])

    def test_a_docstring_is_not_a_read(self):
        files = self.files(extra={'api/app/social/b.py': '"""FROM holding"""'})
        self.assertEqual(run('social-inventory-readers', files, **self.DATA), [])

    def test_the_exact_list_fails_when_the_reader_stops_reading(self):
        self.assertEqual(run('social-inventory-readers', self.files(a=''), **self.DATA),
                         ['social-inventory-readers: missing app.social.a'])

    def test_a_module_outside_the_social_area_may_read(self):
        files = self.files(extra={'api/app/core/inventory/holdings.py': 'SQL = "SELECT 1 FROM holding"'})
        self.assertEqual(run('social-inventory-readers', files, **self.DATA), [])


class SocialImportsTest(unittest.TestCase):
    def test_a_clean_area_passes(self):
        self.assertEqual(run('social-allowed-imports', social(), allowed=ALLOWED), [])

    def test_a_new_import_fails_in_every_spelling(self):
        for source, found in (('from ..want_list import capture', 'app.want_list capture'),
                              ('from app.want_list import capture', 'app.want_list capture'),
                              ('import app.want_list', 'app.want_list *'),
                              ('import app.want_list as w', 'app.want_list *'),
                              ('from .. import want_list', 'app want_list'),
                              ('from . import c', 'app.social c'),
                              ('def f():\n    from .. import want_list', 'app want_list'),
                              ('import importlib\nimportlib.import_module("app.want_list")', 'app.want_list *')):
            files = social({'api/app/social/b.py': source})
            self.assertEqual(run('social-allowed-imports', files, allowed=ALLOWED),
                             [f'social-allowed-imports: app.social.b imports {found}, which its entry does not allow'], source)

    def test_an_import_of_another_name_from_an_allowed_module_fails(self):
        files = social({'api/app/social/a.py': 'from . import b, c\nfrom ..util import helper'})
        self.assertEqual(run('social-allowed-imports', files, allowed=ALLOWED),
                         ['social-allowed-imports: app.social.a imports app.social c, which its entry does not allow'])

    def test_outside_imports_are_ignored(self):
        files = social({'api/app/social/b.py': 'import json\nfrom pathlib import Path\nimport fastapi.routing'})
        self.assertEqual(run('social-allowed-imports', files, allowed=ALLOWED), [])

    def test_a_social_module_without_an_entry_fails(self):
        files = social({'api/app/social/new.py': ''})
        self.assertEqual(run('social-allowed-imports', files, allowed=ALLOWED),
                         ['social-allowed-imports: the social area and the map differ: unexpected app.social.new'])

    def test_an_entry_without_a_module_fails(self):
        files = social()
        del files['api/app/social/b.py']
        files['api/app/social/a.py'] = 'from ..util import helper'
        self.assertEqual(run('social-allowed-imports', files, allowed=ALLOWED),
                         ['social-allowed-imports: the social area and the map differ: missing app.social.b'])

    def test_a_nested_social_package_is_part_of_the_area(self):
        files = social({'api/app/social/deep/__init__.py': '', 'api/app/social/deep/c.py': ''})
        self.assertEqual(run('social-allowed-imports', files, allowed=ALLOWED),
                         ['social-allowed-imports: the social area and the map differ: '
                          'unexpected app.social.deep, app.social.deep.c'])


class FriendsOfTest(unittest.TestCase):
    DATA = {'pattern': REAL.RULES['friends-of-readers']['pattern'], 'readers': {'app.social.a'}}

    def test_the_named_reader_passes(self):
        self.assertEqual(run('friends-of-readers', social({'api/app/social/a.py': 'Q = "friends_of(x)"'}), **self.DATA), [])

    def test_any_other_module_naming_it_fails_even_outside_the_social_area(self):
        files = social({'api/app/social/a.py': 'friends_of', 'api/app/core/trading/trade_list.py': 'SQL = "friends_of(%s)"'})
        self.assertEqual(run('friends-of-readers', files, **self.DATA), ['friends-of-readers: unexpected app.core.trading.trade_list'])

    def test_a_longer_name_is_not_the_friends_rule(self):
        files = social({'api/app/social/a.py': 'friends_of', 'api/app/x.py': 'friends_of_friends = 1'})
        self.assertEqual(run('friends-of-readers', files, **self.DATA), [])


class SeveralOwnersTest(unittest.TestCase):
    DATA = {'readers': {'app.social.a'}}
    SQL = 'SQL = "SELECT 1 FROM holding h WHERE h.owner_id = ANY(%s)"'

    def test_the_choke_point_may_and_so_may_a_tree_without_one(self):
        self.assertEqual(run('several-owners-readers', social({'api/app/social/a.py': self.SQL}), **self.DATA), [])
        self.assertEqual(run('several-owners-readers', social(), **self.DATA), [])

    def test_another_module_reading_several_owners_fails(self):
        files = social({'api/app/core/inventory/holdings.py': self.SQL})
        self.assertEqual(run('several-owners-readers', files, **self.DATA), ['several-owners-readers: unexpected app.core.inventory.holdings'])

    def test_one_owner_and_a_docstring_do_not_count(self):
        files = social({'api/app/x.py': 'SQL = "SELECT 1 FROM holding h WHERE h.owner_id = %s"',
                        'api/app/y.py': 'def f():\n    """FROM holding WHERE owner_id = ANY(%s)"""\n    return 1\n'})
        self.assertEqual(run('several-owners-readers', files, **self.DATA), [])


class StringCallersTest(unittest.TestCase):
    # Expectations independent of the rule data: four exact sets and two subsets with one mandatory caller each.
    CASES = {
        'reserving-picks-callers': ('SELECT 1 FROM reserving_picks (ARRAY[%s]::text[], %s::uuid[])',
                                    {'app.core.social.counts', 'app.core.social.friend_copies'}, {'app.core.social.counts'}),
        'discovery-callers': ('SELECT 1 FROM discovery_setting', {'app.core.social.discovery'}, {'app.core.social.discovery'}),
        'reach-callers': ('SELECT 1 FROM trade_reach(%s)',
                          {'app.core.social.discovery', 'app.core.social.friend_copies'},
                          {'app.core.social.discovery', 'app.core.social.friend_copies'}),
        'message-callers': ('SELECT 1 FROM message',
                            {'app.core.social.conversations', 'app.core.social.reports'}, {'app.core.social.conversations'}),
        'listable-callers': ('SELECT 1 FROM trade_listable(%s)',
                             {'app.core.trading.trade_list', 'app.core.social.friend_copies'}, {'app.core.trading.trade_list', 'app.core.social.friend_copies'}),
        'for-trade-callers': ('SELECT 1 FROM for_trade_locations(ARRAY[%s]::text[])',
                              {'app.core.trading.trade_list'}, {'app.core.trading.trade_list'}),
    }

    @staticmethod
    def path(name):
        return 'api/' + name.replace('.', '/') + '.py'

    def files(self, rule):
        sql, callers, _ = self.CASES[rule]
        return {self.path(name): f'SQL = {sql!r}\n' for name in callers}

    def test_every_rules_current_callers_pass(self):
        for rule in self.CASES:
            with self.subTest(rule=rule):
                self.assertEqual(run(rule, self.files(rule), **REAL.RULES[rule]), [])

    def test_an_unlisted_caller_fails_including_nested_modules_and_package_initializers(self):
        for rule, (sql, _, _) in self.CASES.items():
            for path, name in (('api/app/other.py', 'app.other'), ('api/app/core/nested/other.py', 'app.core.nested.other'),
                               ('api/app/other/__init__.py', 'app.other')):
                with self.subTest(rule=rule, path=path):
                    files = {**self.files(rule), path: f'SQL = {sql!r}\n'}
                    self.assertEqual(run(rule, files, **REAL.RULES[rule]), [f'{rule}: unexpected {name}'])

    def test_each_mandatory_caller_must_exist_and_must_still_match(self):
        for rule, (_, _, required) in self.CASES.items():
            for name in required:
                for source in (None, '', 'NOTE = "no call here"'):
                    with self.subTest(rule=rule, name=name, source=source):
                        files = {**self.files(rule), self.path(name): source}
                        expected = [f'{rule}: missing {name}']
                        if name in REAL.RULES[rule].get('caller_patterns', {}):
                            expected.append(f'{rule}: caller pattern for {name} must name an allowed matching caller')
                        self.assertEqual(run(rule, files, **REAL.RULES[rule]), expected)

    def test_optional_callers_may_stop_matching_or_disappear(self):
        for rule, (_, callers, required) in self.CASES.items():
            for name in callers - required:
                for source in (None, ''):
                    with self.subTest(rule=rule, name=name, source=source):
                        files = {**self.files(rule), self.path(name): source}
                        self.assertEqual(run(rule, files, **REAL.RULES[rule]), [])

    def test_docstrings_comments_and_python_calls_are_not_string_constant_calls(self):
        for rule, (sql, _, _) in self.CASES.items():
            source = (f'"""{sql}"""\n# {sql}\n'
                      f'class C:\n    """{sql}"""\n'
                      f'def f():\n    """{sql}"""\n    return 1\n'
                      f'async def g():\n    """{sql}"""\n    return 1\n'
                      'reserving_picks(owners)\ntrade_listable(owners)\nfor_trade_locations(owners)\n'
                      'trade_reach(owners)\nnearby_collectors(owners)\n')
            with self.subTest(rule=rule):
                self.assertEqual(run(rule, {**self.files(rule), 'api/app/other.py': source}, **REAL.RULES[rule]), [])

    def test_plain_mentions_in_messages_pass(self):
        source = ('NOTE = "reserving_picks trade_listable for_trade_locations trade_reach nearby_collectors " '
                  '"discovery_setting zip_centroid open_discovery message conversation_member"\n'
                  'BODY = {"code": "X", "message": "y"}\n'
                  'FORMAT = "%(asctime)s %(name)s %(message)s"\n')
        for rule in self.CASES:
            with self.subTest(rule=rule):
                self.assertEqual(run(rule, {**self.files(rule), 'api/app/other.py': source}, **REAL.RULES[rule]), [])

    def test_matching_sql_in_a_message_still_fails(self):
        for rule, (sql, _, _) in self.CASES.items():
            with self.subTest(rule=rule):
                files = {**self.files(rule), 'api/app/other.py': f'raise ValueError({sql!r})\n'}
                self.assertEqual(run(rule, files, **REAL.RULES[rule]), [f'{rule}: unexpected app.other'])

    def test_f_string_pieces_adjacent_literals_and_nested_constants_count(self):
        for rule, (sql, _, _) in self.CASES.items():
            for source in (f'SQL = f{(sql + " {value}")!r}', f'SQL = {sql[:7]!r} {sql[7:]!r}',
                           f'def f():\n    return {sql!r}\n', f'class C:\n    SQL = {sql!r}\n'):
                with self.subTest(rule=rule, source=source):
                    files = {**self.files(rule), 'api/app/other.py': source}
                    self.assertEqual(run(rule, files, **REAL.RULES[rule]), [f'{rule}: unexpected app.other'])

    def test_table_sql_forms_cannot_evade_either_table_rule(self):
        for rule, tables in (('discovery-callers', ('discovery_setting', 'zip_centroid', 'open_discovery')),
                             ('message-callers', ('message', 'conversation_member'))):
            for table in tables:
                for sql in (f'SELECT 1 FROM {table} t', f'JOIN public.{table} t ON true',
                            f'UPDATE "{table}" SET enabled = false', f'INSERT INTO {table} (id)',
                            f'DELETE FROM public.{table}', f'SELECT 1 FROM holding h, {table} t',
                            f'DELETE FROM holding h USING {table} t', f'TRUNCATE {table}',
                            f'TRUNCATE TABLE {table}', f'SELECT 1 FROM ({table})', f'LATERAL {table}',
                            f'SELECT 1 FROM ONLY "public" . "{table}"', f'select 1 from {table.upper()}'):
                    with self.subTest(rule=rule, sql=sql):
                        files = {**self.files(rule), 'api/app/other.py': f'SQL = {sql!r}\n'}
                        self.assertEqual(run(rule, files, **REAL.RULES[rule]), [f'{rule}: unexpected app.other'])

    def test_call_forms_with_whitespace_and_both_reach_functions_count(self):
        for rule, calls in (('reserving-picks-callers', ('reserving_picks',)),
                            ('listable-callers', ('trade_listable',)), ('for-trade-callers', ('for_trade_locations',)),
                            ('reach-callers', ('trade_reach', 'nearby_collectors'))):
            for call in calls:
                for sql in (f'{call}(%s)', f'{call} \n (%s)', f'public.{call}(%s)'):
                    with self.subTest(rule=rule, sql=sql):
                        files = {**self.files(rule), 'api/app/other.py': f'SQL = {sql!r}\n'}
                        self.assertEqual(run(rule, files, **REAL.RULES[rule]), [f'{rule}: unexpected app.other'])
                # The existing function-call patterns are case sensitive and require a whole name and open paren.
                source = f'NOTE = "{call} {call.upper()}(%s) {call}_log(%s) x{call}(%s)"'
                self.assertEqual(run(rule, {**self.files(rule), 'api/app/other.py': source}, **REAL.RULES[rule]), [])

    def test_longer_table_names_and_logging_placeholders_do_not_count(self):
        source = ('SQL = "SELECT 1 FROM message_log JOIN conversation_members ON true " '
                  '"JOIN discovery_settings ON true JOIN zip_centroids ON true JOIN open_discovery_log ON true"\n'
                  'FORMAT = "%(message)s %(conversation_member)s"\n')
        for rule in ('discovery-callers', 'message-callers'):
            with self.subTest(rule=rule):
                self.assertEqual(run(rule, {**self.files(rule), 'api/app/other.py': source}, **REAL.RULES[rule]), [])

    def test_counts_requires_the_original_single_owner_form_in_each_matching_string(self):
        rule = 'reserving-picks-callers'
        for sql in ('FROM reserving_picks(%s)', 'FROM reserving_picks(ARRAY[%s, %s]::text[], NULL)',
                    'FROM reserving_picks(array[%s]::text[], NULL)', 'FROM reserving_picks(ARRAY[ %s]::text[], NULL)'):
            # A second matching string cannot hide behind the first, valid one in counts.
            files = {**self.files(rule)}
            files['api/app/core/social/counts.py'] += f'OTHER = {sql!r}\n'
            with self.subTest(sql=sql):
                self.assertEqual(run(rule, files, **REAL.RULES[rule]),
                                 [f'{rule}: app.core.social.counts must match '
                                  r'\breserving_picks\s*\(\s*ARRAY\[%s\] in every matching string constant'])
            # The optional choke point has no single-owner restriction.
            files = {**self.files(rule), 'api/app/core/social/friend_copies.py': f'SQL = {sql!r}\n'}
            self.assertEqual(run(rule, files, **REAL.RULES[rule]), [])

    def test_counts_keeps_the_old_per_string_search_semantics(self):
        rule = 'reserving-picks-callers'
        sql = 'FROM reserving_picks ( ARRAY[%s]::text[], NULL) JOIN reserving_picks(%s) ON true'
        files = {**self.files(rule), 'api/app/core/social/counts.py': f'SQL = {sql!r}\n'}
        self.assertEqual(run(rule, files, **REAL.RULES[rule]), [])

    def test_a_stale_caller_pattern_fails_after_the_caller_sets_move_even_with_an_old_shim(self):
        rule = 'reserving-picks-callers'
        data = {**REAL.RULES[rule], 'callers': {'app.core.moved.counts', 'app.core.social.friend_copies'},
                'required': {'app.core.moved.counts'}}
        # The caller sets moved, but caller_patterns still names app.core.social.counts. Neither removing the old module
        # nor leaving an import-only shim may silently discard its single-owner constraint.
        for old_source in (None, 'from app.core.moved.counts import SQL\n'):
            files = {**self.files(rule), 'api/app/core/social/counts.py': old_source,
                     'api/app/core/moved/counts.py': 'SQL = "FROM reserving_picks(%s)"\n'}
            with self.subTest(old_source=old_source):
                self.assertEqual(run(rule, files, **data),
                                 [f'{rule}: caller pattern for app.core.social.counts must name an allowed matching caller'])
        # A matching key must also be allowed; a matching old caller cannot keep a stale pattern pin valid.
        files['api/app/core/social/counts.py'] = self.files(rule)['api/app/core/social/counts.py']
        self.assertEqual(run(rule, files, **data),
                         [f'{rule}: unexpected app.core.social.counts',
                          f'{rule}: caller pattern for app.core.social.counts must name an allowed matching caller'])

    def test_a_relocated_caller_still_enforces_its_updated_pattern(self):
        rule = 'reserving-picks-callers'
        pattern = REAL.RULES[rule]['caller_patterns']['app.core.social.counts']
        data = {**REAL.RULES[rule], 'callers': {'app.core.moved.counts', 'app.core.social.friend_copies'},
                'required': {'app.core.moved.counts'}, 'caller_patterns': {'app.core.moved.counts': pattern}}
        files = {**self.files(rule), 'api/app/core/social/counts.py': 'from app.core.moved.counts import SQL\n',
                 'api/app/core/moved/counts.py': self.files(rule)['api/app/core/social/counts.py']
                 + 'OTHER = "FROM reserving_picks(%s)"\n'}
        self.assertEqual(run(rule, files, **data),
                         [f'{rule}: app.core.moved.counts must match '
                          r'\breserving_picks\s*\(\s*ARRAY\[%s\] in every matching string constant'])
        # Even an allowed pattern key must still match; an import-only module is not a constrained SQL caller.
        files['api/app/core/moved/counts.py'] = 'from app.core.social.friend_copies import SQL\n'
        self.assertEqual(run(rule, files, **data),
                         [f'{rule}: missing app.core.moved.counts',
                          f'{rule}: caller pattern for app.core.moved.counts must name an allowed matching caller'])

    def test_one_tree_extracts_each_modules_strings_once_across_rules_and_a_new_tree_sees_changes(self):
        def tree_of(directory, source):
            (Path(directory) / 'api/app').mkdir(parents=True, exist_ok=True)
            for name, text in {'__init__': '', 'a': source, 'b': 'X = 1\n'}.items():
                (Path(directory) / 'api/app' / f'{name}.py').write_text(text)
            return boundaries.Tree(directory)

        calls = []
        original = boundaries.string_constants
        boundaries.string_constants = lambda source: calls.append(source) or original(source)
        self.addCleanup(setattr, boundaries, 'string_constants', original)
        with tempfile.TemporaryDirectory() as directory:
            tree = tree_of(directory, 'SQL = "SELECT 1 FROM message"\n')
            self.assertEqual(calls, [])  # lazy: nothing is parsed until a caller rule asks
            data = rules(**{rule: REAL.RULES[rule] for rule in self.CASES})
            before = {rule: boundaries.run_rule(tree, rule, data) for rule in self.CASES}
            parsed = len(calls)
            self.assertEqual(parsed, len(tree.text))
            again = {rule: boundaries.run_rule(tree, rule, data) for rule in self.CASES}
            self.assertEqual(len(calls), parsed)
            self.assertEqual(before, again)
            self.assertIn('message-callers: unexpected app.a', before['message-callers'][1])
            # Replacing one module's text on the same warmed Tree is seen, and only that module is parsed again.
            tree.text['app.b'] = 'SQL = "SELECT 1 FROM message"\n'
            replaced = boundaries.run_rule(tree, 'message-callers', data)[1]
            self.assertIn('message-callers: unexpected app.a, app.b', replaced)
            self.assertEqual(len(calls), parsed + 1)
            self.assertEqual(calls[-1], tree.text['app.b'])
        with tempfile.TemporaryDirectory() as directory:
            changed = tree_of(directory, 'SQL = "SELECT 1"\n')
            self.assertNotIn('message-callers: unexpected app.a', boundaries.run_rule(changed, 'message-callers', data)[1])

    def test_a_later_move_updates_only_module_identities_in_rule_data(self):
        def moved(name):
            return name.replace('app.core.social.', 'app.core.moved.').replace('app.core.trading.trade_list', 'app.core.moved.trade_list')

        for rule, (sql, callers, _) in self.CASES.items():
            data = {**REAL.RULES[rule], 'callers': {moved(name) for name in callers}}
            if 'required' in data:
                data['required'] = {moved(name) for name in data['required']}
            if 'caller_patterns' in data:
                data['caller_patterns'] = {moved(name): pattern for name, pattern in data['caller_patterns'].items()}
            files = {self.path(moved(name)): f'SQL = {sql!r}\n' for name in callers}
            with self.subTest(rule=rule):
                self.assertEqual(run(rule, files, **data), [])
                files['api/app/unlisted.py'] = f'SQL = {sql!r}\n'
                self.assertEqual(run(rule, files, **data), [f'{rule}: unexpected app.unlisted'])


class FriendsCardsReachTest(unittest.TestCase):
    """Who can reach Friends' cards, with the real rule data on a small tree (#801 wave A8, #840)."""
    # Today's importers of each reader, written out here so that a new one in the rule data fails too.
    IMPORTERS = {
        'friend-copies-importers': ('app.core.social.friend_copies', {
            'app.core.loans.loan_inventory', 'app.core.social.friend_reads', 'app.core.social.trade_matches',
            'app.games.pokemon.trading.trade_inventory'}),
        'friend-reads-importers': ('app.core.social.friend_reads', {
            'app.core.social.trade_matches', 'app.games.pokemon.social.friend_reads'}),
        'trade-matches-importers': ('app.core.social.trade_matches', {'app.games.pokemon.app'}),
    }
    POKEMON = 'app.games.pokemon.social.friend_reads'

    @staticmethod
    def path(name):
        return 'api/' + name.replace('.', '/') + '.py'

    def files(self, rule):
        target, importers = self.IMPORTERS[rule]
        return {self.path(target): '', **{self.path(name): f'from {target} import read\n' for name in importers}}

    def test_todays_importers_pass_and_each_list_is_exact(self):
        for rule, (_, importers) in self.IMPORTERS.items():
            with self.subTest(rule=rule):
                self.assertEqual(run(rule, self.files(rule), **REAL.RULES[rule]), [])
            for name in importers:
                with self.subTest(rule=rule, missing=name):
                    files = {**self.files(rule), self.path(name): ''}
                    self.assertEqual(run(rule, files, **REAL.RULES[rule]), [f'{rule}: missing {name}'])

    def test_riftbound_and_any_other_module_are_refused_in_every_spelling(self):
        for rule, (target, _) in self.IMPORTERS.items():
            package, _, module = target.rpartition('.')
            for source in (f'from {target} import read', f'from {package} import {module}', f'import {target}',
                           f'import {target} as reader', f'def f():\n    from {target} import read',
                           f'import importlib\nimportlib.import_module("{target}")'):
                for name in ('app.games.riftbound.friends', 'app.games.riftbound.app', 'app.games.pokemon.decks.other',
                             'app.core.social.other'):
                    with self.subTest(rule=rule, name=name, source=source):
                        files = {**self.files(rule), self.path(name): source}
                        self.assertEqual(run(rule, files, **REAL.RULES[rule]), [f'{rule}: unexpected {name}'])

    def social_rule(self, rule, source):
        """The failures of a social-area rule on the real area with empty modules, the two that read inventory, and
        ``source`` as Pokémon's friend_reads."""
        files = {self.path(name): '' for name in REAL.ALLOWED_IMPORTS if name not in REAL.SOCIAL_PACKAGES}
        files['api/app/core/social/__init__.py'] = ''
        for name in ('app.core.social.friend_copies', 'app.core.social.hidden_locations'):
            files[self.path(name)] = 'SQL = "SELECT 1 FROM holding"\n'
        files[self.path(self.POKEMON)] = source
        with tempfile.TemporaryDirectory() as directory:
            for relative, text in files.items():
                path = Path(directory) / relative
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_text(text)
            return boundaries.run_rule(boundaries.Tree(directory), rule, REAL)[1]

    def test_pokemons_friend_reads_may_not_import_the_choke_point(self):
        rule = 'social-allowed-imports'
        self.assertEqual(self.social_rule(rule, 'from app.core.social.friend_reads import matches\n'), [])
        for source, found in (('from app.core.social.friend_copies import friend_copies', 'app.core.social.friend_copies friend_copies'),
                              ('from app.core.social import friend_copies', 'app.core.social friend_copies'),
                              ('import app.core.social.friend_copies', 'app.core.social.friend_copies *'),
                              ('from app.core.social.friend_reads import friend_copies', 'app.core.social.friend_reads friend_copies')):
            with self.subTest(source=source):
                self.assertEqual(self.social_rule(rule, source),
                                 [f'{rule}: {self.POKEMON} imports {found}, which its entry does not allow'])

    def test_pokemons_friend_reads_may_not_read_inventory(self):
        rule = 'social-inventory-readers'
        self.assertEqual(self.social_rule(rule, 'SQL = "SELECT 1 FROM catalog_reprint_group_member g"\n'), [])
        for source in ('SQL = "SELECT 1 FROM holding h WHERE h.owner_id = %s"\n',
                       'SQL = "SELECT 1 FROM catalog_edition e JOIN deck_list_line l ON true"\n',
                       'SQL = "SELECT 1 FROM hidden_locations(%s)"\n'):
            with self.subTest(source=source):
                self.assertEqual(self.social_rule(rule, source), [f'{rule}: unexpected {self.POKEMON}'])

    def test_pokemons_friend_reads_may_not_ask_which_friends_a_collector_has(self):
        rule = 'friends-of-readers'
        files = {self.path(name): 'SQL = "FROM friends_of(%s)"\n' for name in
                 ('app.core.social.friends', 'app.core.social.friend_copies', 'app.core.social.friend_reads')}
        self.assertEqual(run(rule, files, **REAL.RULES[rule]), [])
        files[self.path(self.POKEMON)] = 'SQL = "SELECT 1 FROM friends_of(ARRAY[%s]::text[])"\n'
        self.assertEqual(run(rule, files, **REAL.RULES[rule]), [f'{rule}: unexpected {self.POKEMON}'])


class NoFriendIdsTest(unittest.TestCase):
    DATA = {'module': 'app.trade_inventory', 'name': 'friend_ids'}

    def test_other_imports_pass(self):
        files = {'api/app/trade_inventory.py': 'from .core.social.friends import other\nfrom .core.social import friend_ids_x'}
        self.assertEqual(run('trade-steps-no-friend-ids', files, **self.DATA), [])

    def test_importing_the_friends_set_fails_however_it_is_spelled(self):
        for source in ('from .core.social.friends import friend_ids', 'from app.core.social.friends import friend_ids as f',
                       'def f():\n    from .core.social.friends import friend_ids'):
            self.assertEqual(run('trade-steps-no-friend-ids', {'api/app/trade_inventory.py': source}, **self.DATA),
                             ['trade-steps-no-friend-ids: app.trade_inventory imports the name friend_ids: '
                              'app.core.social.friends friend_ids'], source)

    def test_a_missing_module_fails(self):
        self.assertEqual(run('trade-steps-no-friend-ids', {}, **self.DATA),
                         ['trade-steps-no-friend-ids: no module app.trade_inventory'])


class SocialAreaCompleteTest(unittest.TestCase):
    DATA = {'directory': 'social'}

    def test_the_listed_package_passes(self):
        self.assertEqual(run('social-area-complete', social(), **self.DATA), [])

    def test_a_new_social_folder_fails(self):
        files = social({'api/app/core/social/x.py': ''})
        self.assertEqual(run('social-area-complete', files, **self.DATA),
                         ['social-area-complete: package app.core.social is not in SOCIAL_PACKAGES'])

    def test_a_folder_of_another_name_or_without_python_files_passes(self):
        files = social({'api/app/core/socials/x.py': '', 'api/app/core/social/notes.txt': ''})
        self.assertEqual(run('social-area-complete', files, **self.DATA), [])


class GuardHelpersTest(unittest.TestCase):
    """The inputs of api/tests/test_social_contract.py's guard self-tests, run against the checker's copies."""

    def test_the_inventory_guard_catches_every_way_to_read_an_inventory_table(self):
        def caught(sql):
            return boundaries.inventory_reads(f'READ = {sql!r}\n', REAL)

        for sql in ('SELECT 1 FROM holding h', 'SELECT 1 FROM public.holding h', 'SELECT 1 FROM "holding"',
                    'SELECT 1 FROM "public"."holding"', 'SELECT 1 FROM friend f, holding h', 'SELECT 1 FROM ONLY holding',
                    'SELECT 1 FROM friend f JOIN deck_list_line l ON true', 'select 1 from Location', 'FROM borrowed_holding',
                    'SELECT quantity FROM trade_want w', 'SELECT 1 FROM friend f JOIN trade_accept a ON true'):
            self.assertTrue(caught(sql), sql)
        reads = lambda source: boundaries.inventory_reads(source, REAL)
        self.assertTrue(reads("sql = f'SELECT 1 FROM friend f JOIN {schema}.x x ON true JOIN public.location l ON true'"))
        self.assertTrue(reads("sql = f'SELECT 1 FROM friend f, {extra} JOIN holding h ON true'"))
        self.assertTrue(reads("sql = 'SELECT 1 ' 'FROM holding'"))
        self.assertTrue(reads('rows = hidden_locations(conn, owners)') and reads('ids = hidden_location_ids(x)'))
        self.assertTrue(reads("SQL = 'SELECT 1 FROM for_trade_locations(ARRAY[%s]::text[]) f'\n"))
        self.assertTrue(reads('"""Calls trade_listable (owners)."""\n') and reads('# for_trade_locations(x)\n'))
        for sql in ('SELECT location_id FROM friends_of(ARRAY[%s]::text[]) f', 'SELECT 1 FROM collector_profile p',
                    'SELECT holding_id, deck_list_id FROM friendship', 'UPDATE x SET location = 1'):
            self.assertFalse(caught(sql), sql)
        self.assertFalse(reads('"""Reads from holding, location and deck_list."""\ndef f():\n    """FROM holding"""\n'))

    def test_the_import_guard_reads_every_way_to_import_inside_the_app(self):
        def found(source):
            return boundaries.app_imports('app.social.mod', source, False, 'app')

        self.assertEqual(found('from ..want_list import capture_want_list\nfrom . import counts\nfrom .x import y\nimport json'),
                         {('app.want_list', 'capture_want_list'), ('app.social', 'counts'), ('app.social.x', 'y')})
        self.assertEqual(found('from app.want_list import capture_want_list\nimport app.core.inventory.location_tree as lt\n'
                               'from app.core.social.friend_copies import READ\nfrom app.core.decks import copy_allocation\n'
                               'def f():\n    from ..hidden_locations import x'),
                         {('app.want_list', 'capture_want_list'), ('app.core.inventory.location_tree', '*'),
                          ('app.core.social.friend_copies', 'READ'), ('app.core.decks', 'copy_allocation'), ('app.hidden_locations', 'x')})

    def test_a_package_init_resolves_relative_imports_from_its_own_directory(self):
        self.assertEqual(boundaries.app_imports('app.social', 'from . import a\nfrom .. import b', True, 'app'),
                         {('app.social', 'a'), ('app', 'b')})

    def test_the_several_owners_guard_catches_a_filter_on_a_list_of_owners(self):
        def reads(source):
            return boundaries.several_owners_reads(source, REAL)

        for sql in ('SELECT 1 FROM holding h WHERE h.owner_id = ANY(%s)',
                    'SELECT 1 FROM public.location l WHERE owner_id=any (%s)',
                    'SELECT 1 FROM friend f JOIN deck_list_line l ON true WHERE l.owner_id = ANY(%s::text[])',
                    'SELECT 1 FROM borrowed_holding b WHERE b.borrower_id = ANY(%s)'):
            self.assertTrue(reads(f'SQL = {sql!r}\n'), sql)
        self.assertTrue(reads("sql = f'SELECT 1 FROM holding h WHERE h.owner_id = ANY({owners})'\n"))
        for sql in ('SELECT 1 FROM holding h WHERE h.owner_id = %s', 'SELECT 1 FROM holding h WHERE h.edition_id = ANY(%s)',
                    'SELECT 1 FROM reserved_copies(%s::text[], NULL) r WHERE r.owner_id = ANY(%s)'):
            self.assertFalse(reads(f'SQL = {sql!r}\n'), sql)
        self.assertFalse(reads('def f():\n    """FROM holding WHERE owner_id = ANY(%s)"""\n    return 1\n'))


class EngineTest(unittest.TestCase):
    def test_every_rule_in_the_checker_is_configured_in_the_data_and_the_reverse(self):
        self.assertEqual(set(REAL.RULES), set(boundaries.ARCHITECTURE_RULES))
        self.assertEqual(len(REAL.RULES), 20)

    def test_the_real_tree_passes_every_rule(self):
        self.assertEqual(boundaries.architecture(boundaries.ROOT, REAL)[1], [])

    def test_the_real_pins_hold_todays_values(self):
        pins = boundaries.architecture(boundaries.ROOT, REAL)[0]
        self.assertEqual(pins['set-codes-importers'], sorted(REAL.RULES['set-codes-importers']['importers']))
        self.assertEqual(pins['import-aliases-tsv-readers'], ['api/app/games/pokemon/imports/import_aliases.py'])
        self.assertEqual(pins['social-area-complete'], ['app.core.social', 'app.games.pokemon.social'])

    def test_every_module_the_rule_data_names_exists_and_every_social_package_holds_one(self):
        def named(value):
            if isinstance(value, dict):
                return named(list(value)) | named(list(value.values()))
            if isinstance(value, (set, list, tuple)):
                return {name for item in value for name in named(item)}
            return {value} if isinstance(value, str) and value.startswith('app.') else set()

        names = boundaries.Tree(boundaries.ROOT).names
        packages = {name.rpartition('.')[0] for name in names}
        self.assertEqual(set(REAL.SOCIAL_PACKAGES) - packages, set())
        self.assertEqual(named(REAL.RULES) - set(names) - packages, set())

    def test_a_rule_in_the_data_without_an_engine_fails_and_so_does_an_unconfigured_engine_rule(self):
        with tempfile.TemporaryDirectory() as directory:
            (Path(directory) / 'api/app').mkdir(parents=True)
            failures = boundaries.architecture(directory, rules(invented={}))[1]
        self.assertIn('invented: no such rule in the checker', failures)
        self.assertIn('set-codes-importers: the rule is not configured in python_architecture_rules.py', failures)

    def test_a_module_file_beside_a_package_of_the_same_name_fails(self):
        with tempfile.TemporaryDirectory() as directory:
            app = Path(directory) / 'api/app'
            (app / 'x').mkdir(parents=True)
            for path in ('__init__.py', 'x.py', 'x/__init__.py'):
                (app / path).write_text('')
            failures = boundaries.architecture(directory, rules())[1]
        self.assertIn('modules: two files name module app.x', failures)

    def test_main_prints_a_failure_as_failed_rule_detail(self):
        original = boundaries.architecture
        boundaries.architecture = lambda root, rules: ({}, ['set-codes-importers: unexpected app.export'])
        try:
            out = io.StringIO()
            with contextlib.redirect_stdout(out):
                code = boundaries.main([])
        finally:
            boundaries.architecture = original
        self.assertEqual(code, 1)
        self.assertIn('FAILED: set-codes-importers: unexpected app.export', out.getvalue().splitlines())

    def test_show_pins_prints_each_rules_found_set(self):
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            code = boundaries.main(['--show-pins'])
        self.assertEqual(code, 0)
        self.assertIn('set-codes-importers:', out.getvalue().splitlines())
        self.assertIn('  app.core.social.friend_reads', out.getvalue().splitlines())


if __name__ == '__main__':
    unittest.main()
