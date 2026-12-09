import importlib.util
from pathlib import Path
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location('check_web_boundaries', ROOT / 'scripts/check_web_boundaries.py')
boundaries = importlib.util.module_from_spec(spec)
spec.loader.exec_module(boundaries)

GAME = {'web/src/games/pokemon/formats.ts': 'export const F = 1;\n',
        'web/src/games/pokemon/index.ts': 'export const I = 1;\n',
        'web/src/games/riftbound/domains.ts': 'export const D = 1;\n',
        'web/src/ui/Pill.tsx': 'export const Pill = 1;\n'}
TO_FORMATS = 'web/src/catalog/a.ts -> web/src/games/pokemon/formats.ts'
DECLARED = {'react', 'react-dom', '@scope/kit'}


def run(source, path='web/src/catalog/a.ts', allow='', owners=''):
    return boundaries.check({**GAME, path: source}, allow, DECLARED, owners)


# Pokémon's files outside web/src/games, as scripts/web_module_owners.txt lists them: a file and a folder.
LISTED = {'web/src/PokemonPage.tsx': 'export const Cost = 1;\n', 'web/src/decks/model.ts': 'export const M = 1;\n',
          'web/src/decks/inner/list.ts': 'export const L = 1;\n'}
OWNERS = '# Pokémon\'s\nweb/src/PokemonPage.tsx\nweb/src/decks/\n'


def run_listed(source, path, allow=''):
    return boundaries.check({**GAME, **LISTED, path: source}, allow, DECLARED, OWNERS)


def shared_to_formats(line=1):
    return [f'forbidden import {TO_FORMATS} (shared to game pokemon, line {line})']


class WebBoundariesTest(unittest.TestCase):
    def test_a_clean_tree_passes(self):
        self.assertEqual(run('import { Pill } from "../ui/Pill";\nimport { useState } from "react";\n'), [])

    def test_a_shared_import_of_a_game_fails(self):
        self.assertEqual(run('import { F } from "../games/pokemon/formats";\n'), shared_to_formats())

    def test_type_imports_and_re_exports_count(self):
        for source in ('import type { F } from "../games/pokemon/formats";\n',
                       'export { F } from "../games/pokemon/formats";\n',
                       'export * from "../games/pokemon/formats";\n',
                       'export * as formats from "../games/pokemon/formats";\n',
                       'export type { F } from "../games/pokemon/formats.ts";\n',
                       "import { F } from '../games/pokemon/formats';\n"):
            with self.subTest(source=source):
                self.assertEqual(run(source), shared_to_formats())

    def test_a_multi_line_import_names_the_specifier_line(self):
        source = 'import {\n  A,\n  B,\n} from "../games/pokemon/formats";\n'
        self.assertEqual(run(source), shared_to_formats(4))

    def test_side_effect_and_dynamic_imports_count(self):
        for source in ('import "../games/pokemon/formats";\n',
                       'const m = await import("../games/pokemon/formats");\n',
                       'const m = lazy(() => import(\n  "../games/pokemon/formats"\n));\n',
                       'const m = import(`../games/pokemon/formats`);\n',
                       'type M = typeof import("../games/pokemon/formats");\n',
                       'import W from "../games/pokemon/formats?worker";\n'):
            with self.subTest(source=source):
                self.assertEqual(len(run(source)), 1)

    def test_a_folder_import_resolves_to_its_index(self):
        self.assertEqual(run('import { I } from "../games/pokemon";\n'),
                         ['forbidden import web/src/catalog/a.ts -> web/src/games/pokemon/index.ts '
                          '(shared to game pokemon, line 1)'])

    def test_comments_are_not_imports(self):
        source = ('// import { F } from "../games/pokemon/formats";\n'
                  '/* export * from "../games/pokemon/formats";\n   import("../games/pokemon/formats") */\n'
                  'const url = "https://example.test//x"; // import("../games/pokemon/formats")\n')
        self.assertEqual(run(source), [])

    def test_a_dynamic_import_inside_a_template_interpolation_counts(self):
        for source in ('const s = `${await import("../games/pokemon/formats")}`;\n',
                       'const s = `a ${`b ${(await import("../games/pokemon/formats")).F}`}`;\n'):
            with self.subTest(source=source):
                self.assertEqual(run(source), shared_to_formats())

    def test_a_quote_in_a_regular_expression_does_not_hide_a_later_import(self):
        for source in ('const r = /["\']/g; import { F } from "../games/pokemon/formats";\n',
                       'const r = /`/; const m = import("../games/pokemon/formats");\n',
                       'const r = /\\/\\//; import "../games/pokemon/formats";\n'):
            with self.subTest(source=source):
                self.assertEqual(run(source), shared_to_formats())

    def test_require_and_import_meta_url_references_count(self):
        for source in ('const m = require("../games/pokemon/formats");\n',
                       'import m = require("../games/pokemon/formats");\n',
                       'const w = new Worker(new URL("../games/pokemon/formats.ts", import.meta.url));\n'):
            with self.subTest(source=source):
                self.assertEqual(len(run(source)), 1)

    def test_vitest_module_calls_count_in_a_game_test(self):
        for source in ('vi.mock("../pokemon/formats", () => ({}));\n',
                       'const f = await vi.importActual("../pokemon/formats");\n',
                       'vi.doMock("../pokemon/formats");\n'):
            with self.subTest(source=source):
                self.assertEqual(len(run(source, 'web/src/games/riftbound/x.test.ts')), 1)
        self.assertEqual(run('vi.mock(import("../../ui/Pill"));\n', 'web/src/games/riftbound/x.test.ts'), [])

    def test_a_reference_that_is_not_a_literal_fails_closed(self):
        for source, kind in (('const m = import(`../games/${name}/formats`);\n', 'dynamic'),
                             ('const m = import(name);\n', 'dynamic'),
                             ('const m = require(name);\n', 'require'),
                             ('const all = import.meta.glob("../games/*/formats.ts");\n', 'glob'),
                             ('const u = new URL(name, import.meta.url);\n', 'url')):
            with self.subTest(source=source):
                self.assertEqual(run(source),
                                 [f'web/src/catalog/a.ts line 1: a {kind} reference whose module is not a string literal'])

    def test_quoted_keys_and_property_calls_are_not_imports(self):
        source = ('const o = { "import": "../games/pokemon/formats", from: "../games/pokemon/formats" };\n'
                  'const p = { import: () => "../games/pokemon/formats" };\n'
                  'type T = { "import"(x: "../games/pokemon/formats"): void };\n')
        self.assertEqual(run(source), [])

    def test_a_comment_marker_inside_a_string_does_not_hide_the_next_import(self):
        source = 'const url = "https://example.test/";\nimport { F } from "../games/pokemon/formats";\n'
        self.assertEqual(run(source), shared_to_formats(2))

    def test_a_second_statement_on_the_same_line_counts(self):
        for source in ('import { P } from "../ui/Pill"; import { F } from "../games/pokemon/formats";\n',
                       'const a = 1; export * from "../games/pokemon/formats";\n',
                       'if (a) { b(); } import "../games/pokemon/formats";\n',
                       'const a = 1;import type { F } from "../games/pokemon/formats";\n'):
            with self.subTest(source=source):
                self.assertEqual(run(source), shared_to_formats())

    def test_import_text_inside_a_string_is_not_an_import(self):
        source = ('const a = \'import("../games/pokemon/formats")\';\n'
                  'const b = "x; import { F } from \'../games/pokemon/formats\'";\n'
                  'const c = `\nimport "../games/pokemon/formats";\nexport * from "../games/pokemon/formats";\n`;\n'
                  'const d = "a \\" import(\'../games/pokemon/formats\')";\n'
                  'const e = loader.import("../games/pokemon/formats");\n')
        self.assertEqual(run(source), [])

    def test_an_import_after_a_string_with_import_text_still_counts(self):
        source = 'const a = "import x from \'y\'"; import { F } from "../games/pokemon/formats";\n'
        self.assertEqual(run(source), shared_to_formats())

    def test_declared_packages_and_node_builtins_pass(self):
        source = ('import { useState } from "react";\nimport { createRoot } from "react-dom/client";\n'
                  'import { k } from "@scope/kit/x";\nimport fs from "node:fs";\n')
        self.assertEqual(run(source), [])

    def test_a_non_relative_specifier_that_is_no_declared_package_fails_closed(self):
        for specifier in ('games/pokemon/formats', '/src/games/pokemon/formats', '@/games/pokemon/formats',
                          '~/games/pokemon/formats', '@scope/other'):
            with self.subTest(specifier=specifier):
                self.assertEqual(run(f'import x from "{specifier}";\n'),
                                 [f'web/src/catalog/a.ts line 1: {specifier} is neither relative nor a declared package'])

    def test_a_game_may_import_shared_code_and_itself(self):
        source = 'import { Pill } from "../../ui/Pill";\nimport { I } from "./index";\n'
        self.assertEqual(run(source, 'web/src/games/pokemon/deckGroups.ts'), [])

    def test_a_game_to_another_game_fails(self):
        self.assertEqual(run('import { F } from "../pokemon/formats";\n', 'web/src/games/riftbound/x.ts'),
                         ['forbidden import web/src/games/riftbound/x.ts -> web/src/games/pokemon/formats.ts '
                          '(game riftbound to game pokemon, line 1)'])

    def test_a_shared_test_may_import_a_game_but_a_game_test_may_not_import_another(self):
        self.assertEqual(run('import { F } from "../games/pokemon/formats";\n', 'web/src/catalog/a.test.ts'), [])
        self.assertEqual(len(run('import { F } from "../pokemon/formats";\n', 'web/src/games/riftbound/x.test.tsx')), 1)

    def test_a_file_directly_under_games_fails(self):
        self.assertEqual(run('export const x = 1;\n', 'web/src/games/shared.ts'),
                         ['web/src/games/shared.ts is directly under web/src/games: put it in a game'])

    def test_an_allow_listed_composition_point_passes(self):
        self.assertEqual(run('import { F } from "../games/pokemon/formats";\n', allow=f'# why\n{TO_FORMATS}\n'), [])

    def test_a_stale_or_malformed_allow_list_line_fails(self):
        self.assertEqual(run('import { Pill } from "../ui/Pill";\n', allow=f'{TO_FORMATS}\nnot an edge\n'),
                         ['allow-list line 2 is not `<importer> -> <imported>`: not an edge',
                          f'stale allow-list edge {TO_FORMATS}: no such forbidden import'])

    def test_a_shared_import_of_a_listed_file_fails_as_an_import_of_the_game_does(self):
        for target, specifier in (('web/src/PokemonPage.tsx', '../PokemonPage'), ('web/src/decks/model.ts', '../decks/model'),
                                  ('web/src/decks/inner/list.ts', '../decks/inner/list')):
            with self.subTest(target=target):
                self.assertEqual(run_listed(f'import {{ X }} from "{specifier}";\n', 'web/src/catalog/a.ts'),
                                 [f'forbidden import web/src/catalog/a.ts -> {target} '
                                  '(shared to game pokemon, line 1)'])
        self.assertEqual(run_listed('import { M } from "../decks/model";\n', 'web/src/catalog/a.test.ts'), [])

    def test_a_riftbound_import_of_a_listed_file_fails(self):
        self.assertEqual(run_listed('import { M } from "../../decks/model";\n', 'web/src/games/riftbound/x.ts'),
                         ['forbidden import web/src/games/riftbound/x.ts -> web/src/decks/model.ts '
                          '(game riftbound to game pokemon, line 1)'])

    def test_a_listed_file_may_import_shared_code_and_pokemon_but_not_riftbound(self):
        source = ('import { Pill } from "../../ui/Pill";\nimport { F } from "../../games/pokemon/formats";\n'
                  'import { C } from "../../PokemonPage";\n')
        self.assertEqual(run_listed(source, 'web/src/decks/inner/list.ts'), [])
        self.assertEqual(run_listed('import { D } from "../games/riftbound/domains";\n', 'web/src/decks/model.ts'),
                         ['forbidden import web/src/decks/model.ts -> web/src/games/riftbound/domains.ts '
                          '(game pokemon to game riftbound, line 1)'])

    def test_an_allow_listed_import_of_a_listed_file_passes_and_goes_stale_with_the_import(self):
        allow = 'web/src/catalog/a.ts -> web/src/decks/model.ts\n'
        self.assertEqual(run_listed('import { M } from "../decks/model";\n', 'web/src/catalog/a.ts', allow), [])
        self.assertEqual(run_listed('import { P } from "../ui/Pill";\n', 'web/src/catalog/a.ts', allow),
                         ['stale allow-list edge web/src/catalog/a.ts -> web/src/decks/model.ts: '
                          'no such forbidden import'])

    def test_an_allow_list_line_whose_importer_is_listed_is_stale(self):
        allow = 'web/src/decks/model.ts -> web/src/games/pokemon/formats.ts\n'
        self.assertEqual(run_listed('import { F } from "../games/pokemon/formats";\n', 'web/src/decks/model.ts', allow),
                         ['stale allow-list edge web/src/decks/model.ts -> web/src/games/pokemon/formats.ts: '
                          'no such forbidden import'])

    def test_an_owners_line_that_names_no_file_or_is_not_a_top_level_path_fails(self):
        owners = ('web/src/Gone.tsx\nweb/src/gone/\nweb/src/deck\nweb/src/games/pokemon/formats.ts\n'
                  'api/app/x.py\nweb/src/a.ts web/src/b.ts\n')
        self.assertEqual(run('import { Pill } from "../ui/Pill";\n', owners=owners),
                         ['owners line names no file: web/src/Gone.tsx',
                          'owners line names no file: web/src/gone/',
                          'owners line names no file: web/src/deck',
                          'owners line 4 is not a path under web/src outside web/src/games: '
                          'web/src/games/pokemon/formats.ts',
                          'owners line 5 is not a path under web/src outside web/src/games: api/app/x.py',
                          'owners line 6 is not a path under web/src outside web/src/games: web/src/a.ts web/src/b.ts'])

    def test_sources_reads_ts_and_tsx_under_web_src_only(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            for relative in ('web/src/a.ts', 'web/src/b/c.tsx', 'web/src/d.css', 'web/tests/e.ts'):
                (root / relative).parent.mkdir(parents=True, exist_ok=True)
                (root / relative).write_text('')
            self.assertEqual(sorted(boundaries.sources(root)), ['web/src/a.ts', 'web/src/b/c.tsx'])

    def test_the_tree_matches_its_allow_list(self):
        declared = boundaries.packages(boundaries.PACKAGE.read_text(encoding='utf-8'))
        self.assertEqual(boundaries.check(boundaries.sources(ROOT), boundaries.ALLOWLIST.read_text(encoding='utf-8'),
                                          declared, boundaries.OWNERS.read_text(encoding='utf-8')), [])


if __name__ == '__main__':
    unittest.main()
