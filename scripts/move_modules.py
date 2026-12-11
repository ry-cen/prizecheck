"""Move web and API modules and rewrite every reference to them, for the waves of #801 (ADR 0023).

    .venv/bin/python scripts/move_modules.py [--check] <wave>.moves
    .venv/bin/python scripts/move_modules.py [--check] <source> <destination> [--shim <reason>]

A wave is a manifest with one `<source> -> <destination>` line per move. A line that starts with `#` is a comment. A
source is a file or folder under web/src, or a module or package under api/app, by path or by dotted name. Name the
manifest `*.moves`: no run rewrites a `.moves` file, so a committed wave keeps its old paths and reruns as written.

    web/src/DeckCost.tsx -> web/src/games/pokemon/DeckCost.tsx
    web/src/decks -> web/src/games/pokemon/decks
    app.card_accepts -> app.core.trading.card_accepts
    api/app/social -> api/app/core/social
    app.public_prices -> app.games.pokemon.prices.public_prices shim: the host's cron runs python -m app.public_prices
    keep: api/tests/trade_send_fixtures/legacy.json  records a file's path at an old commit

A `keep: <repository path> <reason>` line names a file that records old paths and must go on naming them. The run
leaves it alone and lists what it names. Files under migrations/ are always left so: the release gate
(scripts/release.py) refuses any change to a shipped migration, its comments included.

It reads and rewrites the files git tracks, so `git add` a new file before a wave names it. It rewrites:
- Files. Each file moves, and a folder moves every file under it. The index records each move as `git mv` would. A web
  file takes its sibling tests along: `X.test.ts(x)` and `X.<word>.test.ts(x)` next to `X.tsx`, unless `X.<word>` is
  a file itself.
- Web references. Every relative module reference that scripts/web_imports.mjs reads, in every TypeScript and
  JavaScript file: import, export from, import(), typeof import(), require(), import x = require(),
  new URL(x, import.meta.url), and vi.mock and the other Vitest calls that name a module. A reference to a moved file
  follows it, and a moved file's own references start from its new folder. The quotes, a `?query` and the extension
  style stay: `./x`, `./x.ts`, or `./x` for `./x/index.ts`.
- Python references. `import app.x`, `import app.x as y`, `from app.x import y`, `from app import x` and relative
  imports in every Python file, and the `app.x.y` attribute chains that a plain `import app.x` binds. An import that
  names moved and unmoved modules becomes one statement per module. A moved module's relative imports start from its
  new package.
- Text. Repository paths (`web/src/x.ts`, `api/app/x.py`, and folders as prefixes) in every file, the same paths
  written from web/ or api/ (`src/x.ts`, `app/x.py`), Vite's served paths (`/src/x.ts`) in files under web/, and dotted
  names (`app.x`, `app.x.attr`, `app.x:attr`) in every file, also right after an escape such as `\\n`. Those cover
  patch targets, import_module literals, the boundary allow-lists, the architecture rules, generator output paths,
  configs and docs. A folder whose files all move to one new folder, which holds nothing else, follows as a folder
  move does, even when the manifest names the files one by one. `from app import x` and the other `from` imports
  written as text (Python run with `python -c` or written to a file, in a Python string or a spec's template) follow
  as a Python import does, a mixed one split by `; ` or onto lines of its own. In a Python file, only strings and
  comments change this way. In scripts/python_architecture_rules.py the pair `('app', 'x')`, which spells
  `from app import x`, follows too.
- Joined paths. In Python, TypeScript and JavaScript files, a path written as quoted segments, with `/`
  (`ROOT / "web" / "src" / "scanner"`) or as arguments of join, joinpath, resolve or Path
  (`os.path.join(web, "src", "scanner")`), follows when the move only adds folders to it and its start is sure: `"web"`
  or `"api"` at the start of the path, right after `ROOT`, `REPO`, `repo_root`, `self.root`, `root()` or
  `Path(__file__).resolve().parents[n]` (taken for the repository root whatever `n` is), or after a name and `".."`;
  `"src"` right after `web` or `webRoot`, and `"app"` right after `api` or `api_root`, or either right after `root` in a
  file under its own web/ or api/. Any other that could still be the old path, such as one after a root it does not
  know, is listed.
- scripts/python_module_owners.txt. A moved module's line is renamed, or dropped when the module lands under app.core or
  app.games.<game>, where the checker needs no line. A move that contradicts the line fails: `mixed` into either place,
  `core` into a game, or `pokemon` into app.core.
- scripts/web_module_owners.txt. A line whose files all move into web/src/games/pokemon is dropped, where the checker
  needs no line; a line whose file or folder moves elsewhere is rewritten. A move that would take a listed file to
  another game, or out of its line to a shared place, fails.
- Shims. `shim: <reason>` on a module's line leaves a root alias at the old name, as api/app/public_catalog.py does,
  with the reason in its docstring, and marks the old name `root`. `python -m <old name>` runs the new module as
  __main__. ADR 0023 allows a shim only for an evidenced caller that cannot change.

Each run reads the tree as it is. A move whose destination exists and whose source is gone is done. When both exist, a
stopped run left them, and the move completes if the destination holds what this run would write. Otherwise the
destination exists and the run fails. A finished wave reruns as a no-op and exits 0. `--check` prints the planned moves
and edits as a diff, and exits 1 when there are any.

The run exits 2 before it changes anything when it finds:
- a missing source, an existing destination (for a folder, one holding a file the source does not have), or a
  malformed or conflicting line
- a `keep:` line with no reason, for a file kept twice, or whose file git does not track, moves in this wave, is a
  migration or, until the wave is finished, holds no old path or module name that the run would otherwise rewrite
- a relative reference in a moved file that resolves to nothing, or one elsewhere that resolves to nothing where a
  moved file was
- an import that it would have to split around a comment
- an old module name left in Python code
- a dynamic import that it cannot see through: a file with a reference whose module is not a literal (`import(path)`,
  `import_module(name)`), and a string that still names a moved file's old stem or folder as a path piece

After a run it prints the touched files, the mentions of each old name for a person to check, and the follow-up
commands. A mention is
- an old path or module name in a migration or a kept file
- a path written from somewhere it cannot tell, such as `APP / 'social/x.py'` or `APP / 'social' / 'x.py'`, or a bare
  file name; a moved folder's name only with a folder before it or one of its files after it (`pokemon/owner`,
  `owner/Queue.tsx`, not `owner/key` or `./owner`). In a file that the wave moves, only one joined from segments
- a joined path that did not follow, also with a `{...}`, `${...}`, `%s`, glob or space in a segment, a closing
  bracket, comment or `\\` line end around the `/` or comma, or `.joinpath(`, `.glob(` or `.rglob(` between segments.
  Not found, so search for these by hand: a path with an unquoted piece inside it (`"web" / SRC / "scanner"`), put
  together with `+` or another call (`.concat("/scanner")`), or joined from a list or tuple
  (`["web", "src", "scanner"].join("/")`, `Path(*["web", "src"])`); one whose moved name is itself a `{...}`, or whose
  start is filled in (`"{}/scanner".format(src)`); one given to `glob` or `rglob` by keyword (`pattern="scanner/*"`);
  and one with a `.` or `..` after its start (`"src" / "./scanner"`), a segment in brackets of its own
  (`/ ("scanner")`) or in triple quotes, or a backslash in a segment
- a `from app import` written as text that it cannot read whole, such as names split across string pieces
- a folder that some files leave, that its files leave for more than one place, or whose new place holds other files
  or the folder itself, written whole (`'src/public'` in a test's mkdir)
- a relative specifier in a string that is no import, such as a test's fixture source, that a move breaks: read from
  the folder of the web file it is in, or of a web file that its line names (`'src/x/Y.tsx'`).
It runs no checks itself. It never rewrites itself or tests/tooling/test_move_modules.py, nor specifiers inside
generator templates (scripts/generate_*.py, which `npm run check:client` catches) or relative references in CSS and
HTML.
"""
import argparse
import ast
from dataclasses import dataclass
import difflib
import io
import json
import os
from pathlib import Path
import posixpath
import re
import shutil
import subprocess
import sys
import tempfile
import tokenize

ROOT = Path(__file__).resolve().parents[1]
READER = Path(__file__).resolve().parent / 'web_imports.mjs'
WEB, API = 'web/src', 'api/app'
SCRIPTS = ('.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs')
RESOLVE = ('.ts', '.tsx', '.d.ts', '.js', '.jsx', '.mjs', '.cjs')
SIBLING_TEST = r'(\.[^/.]+)?\.test\.tsx?'
OWNERS = 'scripts/python_module_owners.txt'
WEB_OWNERS = 'scripts/web_module_owners.txt'
RULES = 'scripts/python_architecture_rules.py'
MANIFEST = '.moves'
ROOTS = ('/src/', 'web/src/', 'app.')  # a string piece shorter than these could start any path
LINE = re.compile(r'(\S+) -> (\S+)(?: shim: (.+))?')
KEEP = re.compile(r'keep: (\S+)\s+(\S.*)')
FROZEN = 'migrations/'  # compatible() in scripts/release.py refuses a release that changes a shipped migration
DOTTED = re.compile(r'app(?:\.\w+)+')
DYNAMIC = ('import_module', '__import__')
LEFTOVER_LIMIT = 300
SELF = ('scripts/move_modules.py', 'tests/tooling/test_move_modules.py')  # their examples name real modules
SPECIFIER = re.compile(r'(?<![\w./-])\.\.?/[\w@$.-]+(?:/[\w@$.-]+)*')  # `./x`, `../x/y` in any text
FORMS = (*RESOLVE, *(f'/index{ext}' for ext in RESOLVE))  # what a specifier may leave out
# A web file's path from the repository, from web/ or served (`web/src/x/Y.tsx`, `src/x/Y.tsx`, `/src/x/Y.tsx`).
WEB_FILE = re.compile(r'(?:(?<![\w./-])(?:web/)?src|(?<![\w.-])/src)((?:/[\w@$.-]+)+\.[A-Za-z]+)(?![\w-])')
TAIL = re.compile(r'(?:/[\w.-]*[\w-])+')  # a folder's files and folders after its name: `/Queue`, `/a/B.tsx`


def starts_after(chars):
    """Where a name can start: after none of `chars`, or right after an escape such as `\\n` in source text."""
    return rf'(?:(?<![{chars}])|(?<=(?<!\\)\\[abfnrtv]))'


IMPORT_FROM = re.compile(rf'{starts_after(r"\w.")}from[ \t]+(app(?:\.\w+)*)[ \t]+import\b')
ALIAS = r'(?:\w+(?:[ \t]+as[ \t]+\w+)?|\*)'
ALIASES = re.compile(rf'[ \t]*(?:\(([^()]*)\)|({ALIAS}(?:[ \t]*,[ \t]*{ALIAS})*))')


def written_imports(text):
    """(match, end, [(name, bound)]) for each `from app... import ...` written in text, as Python source in a string
    (`'from app import x; ...'`, `\\nfrom app import (a, x)`) or as prose. The names are None, and end the match's,
    when the statement cannot be read whole: names split across string pieces, a comment or `${...}` among them."""
    for match in IMPORT_FROM.finditer(text):
        names, end = None, match.end()
        found = ALIASES.match(text, match.end())
        if found and found[1] is not None:
            inner = ' '.join(re.sub(r'\\[nrt]', ' ', found[1]).split()).removesuffix(',').strip()
            if re.fullmatch(rf'{ALIAS}(?: ?, ?{ALIAS})*', inner):
                names, end = inner, found.end()
        elif found and found[2] and not re.match(r'[ \t]*(?:[,(]|\\(?![nrt]))', text[found.end():]):
            names, end = found[2], found.end()
        if names is not None:
            names = [(alias[0], alias[-1]) for alias in (a.split() for a in re.split(r'[ \t]*,[ \t]*', names))]
        yield match, end, names


# A path written as quoted segments, also inside a string (`\"src\"`). The plain form can be rewritten. The loose form
# is only listed: it also reads `{...}`, globs, `%s` and spaces in a segment, and closing brackets, comments and `\`
# line ends around the `/`, the comma or the `.joinpath(` or `.glob(` between two.
JOINERS = ('join', 'joinpath', 'resolve', 'Path', 'PurePath', 'PurePosixPath')
GAP = r'(?:\s|\\\n|#.*\n|//.*\n|/\*[^*]*\*/)*'


def segment(chars, prefix='rRfFuU'):
    return re.compile(rf'[{prefix}]{{0,2}}(?P<quote>\\?["\'`])(?P<value>(?:{chars})+)(?P=quote)')


PLAIN = segment(r'[\w@$./-]'), re.compile(r'\s*(?P<mark>[/,])\s*')
LOOSE = (segment(r'[^"\'`\\\n{]|\{[^{}\n]*\}|\{(?![^{}\n]*\})', 'rRfFuUbB'),
         re.compile(rf'{GAP}(?:(?:(?:,{GAP})?\){GAP})*(?P<mark>[/,])|(?:,{GAP})?\){GAP}\.(?:joinpath|r?glob)\(){GAP}'))
# What a join may hang off for `"web"` or `"api"` to be the repository's, nothing aside: `ROOT / "web"`,
# `join(repoRoot, "web")`, and any plain name before `".."`. Off anything else it is only listed.
REPO_ROOT = re.compile(r'(?:(?:self|this)\.)?(?:(?:repo_?)?root|repo)(?:\(\))?'
                       r'|Path\(__file__\)\.resolve\(\)\.parents\[\d\]', re.I)
PLAIN_NAME = re.compile(r'[\w$][\w$.]*')
# The same for `"src"` to be web/'s and `"app"` api/'s: `web / "src"`, `join(webRoot, "src")`. In a file under that
# folder, `root` is too.
SIDE_ROOT = {side: re.compile(rf'{side}(?:_?root)?(?:\(\))?', re.I) for side in ('web', 'api')}
OWN_ROOT = re.compile(r'root(?:\(\))?', re.I)


def opener(text, at):
    """The index of the bracket that holds the index `at`, or -1 when none does within 2000 characters."""
    depth = 0
    for index in range(at - 1, max(-1, at - 2000), -1):
        if text[index] in ')]}':
            depth += 1
        elif text[index] in '([{':
            if not depth:
                return index
            depth -= 1
    return -1


def called(text, at):
    """The name of the function whose arguments hold the index `at`, or '' when none does."""
    index = opener(text, at)
    return re.search(r'\w*$', text[max(0, index - 40):index])[0] if index >= 0 and text[index] == '(' else ''


def expression(text, end):
    """The start of the names, dots and bracketed groups that end at `end`: of `Path(x).parents[1]`."""
    start, depth = end, 0
    while start and (depth or re.match(r'[\w$.)\]]', text[start - 1])):
        start -= 1
        depth += (text[start] in ')]') - (text[start] in '([')
    return start


def joined_root(text, at):
    """What the join whose first segment is at `at` hangs off: `ROOT` in `ROOT / "web"`, `join(ROOT, "web")` and
    `ROOT.joinpath("web")`, '' for nothing. None when that follows a path piece or cannot be read, as in
    `ROOT / kind / "web"`."""
    before, call = text[:at].rstrip(), called(text, at)
    if before.endswith('/'):
        end = len(before[:-1].rstrip())
        line = before[before.rfind('\n', 0, end) + 1:end]
        if '\n' in before[end:] and ('#' in line or '//' in line):
            return None  # what ends there may be a comment
        start = expression(text, end)
        root = text[start:end] or None
    elif call not in JOINERS:
        return ''
    elif before.endswith('('):
        start = expression(text, len(before) - 1)
        root = text[start:len(before) - 1].removesuffix('.joinpath') if call == 'joinpath' else ''
    elif before.endswith(',') and call != 'joinpath':
        opening = opener(text, at)
        start, root = expression(text, opening), before[opening + 1:-1].strip()
    else:
        return None
    return None if text[:start].rstrip().endswith('/') else root


@dataclass(frozen=True)
class Joined:
    """A path written as quoted segments: the path they spell, and for each segment its start in that path, its span
    in the text (quotes and prefix included) and the start of its value there."""
    path: str
    segments: list

    def holding(self, index):
        """The number of the segment that holds an index of `path`."""
        return max(n for n, (offset, *_) in enumerate(self.segments) if offset <= index)

    def line(self, text, index):
        return line_of(text, self.segments[self.holding(index)][1])

    def spans(self, start, end):
        """Whether path[start:end] crosses segments, so that no one string of the text holds it."""
        return self.holding(start) != self.holding(end - 1)


def joined_paths(text, path, form=PLAIN):
    """Each Joined path in the code and strings of a Python, TypeScript or JavaScript file. A comma joins two segments
    only among the arguments of one of JOINERS."""
    segment, link = form
    at = 0
    while path.endswith(('.py', *SCRIPTS)) and (first := segment.search(text, at)):
        run, at, joins, comma = [first], first.start() + 1, False, False
        while (between := link.match(text, run[-1].end())) and (piece := segment.match(text, between.end())):
            if between['mark'] != ',':
                joins = True
            elif not comma or ')' in between[0]:
                joins = called(text, between.start('mark')) in JOINERS
            comma = between['mark'] == ','
            if not joins:
                yield from joined_run(run)
                run = []
            run.append(piece)
            at = piece.end()
        yield from joined_run(run)


def joined_run(run):
    if len(run) > 1:
        values, segments, offset = [], [], 0
        for piece in run:
            segments.append((offset, *piece.span(), piece.start('value')))
            values.append(piece['value'].rstrip('/'))
            offset += len(values[-1]) + 1
        yield Joined('/'.join(values), segments)


class Failed(Exception):
    def __init__(self, messages):
        super().__init__('\n'.join(messages))
        self.messages = list(messages)


@dataclass(frozen=True)
class Move:
    """One manifest line by repository path: a web file or folder under web/src, or a Python module (.py) or package
    folder under api/app. `shim` is the reason for a root alias at the old module name."""
    src: str
    dst: str
    folder: bool
    shim: str | None
    where: str

    @property
    def python(self):
        return self.src.startswith(API + '/')


def spell(side, folder):
    if DOTTED.fullmatch(side):
        return 'api/' + side.replace('.', '/') + ('' if folder else '.py')
    return side.strip('/')


def locate(src, dst, shim, where, root):
    """The Move for a line's two sides; a folder when either side is one on disk."""
    for folder in (False, True):
        s, d = spell(src, folder), spell(dst, folder)
        found = Path.is_dir if folder else Path.is_file
        if found(root / s) or found(root / d):
            return Move(s, d, folder, shim, where)
    return Move(spell(src, False), spell(dst, False), False, shim, where)


def read_manifest(text, root):
    """(moves, {kept path: (where, reason)}, errors)"""
    moves, keeps, errors = [], {}, []
    for number, raw in enumerate(text.splitlines(), 1):
        line = raw.strip()
        if not line or line.startswith('#'):
            continue
        if line.startswith('keep:'):
            match = KEEP.fullmatch(line)
            if not match:
                errors.append(f'line {number} is not `keep: <path> <reason>`: {line}')
            elif match[1] in keeps:
                errors.append(f'line {number}: {keeps[match[1]][0]} already keeps {match[1]}')
            else:
                keeps[match[1]] = f'line {number}', match[2]
            continue
        match = LINE.fullmatch(line)
        if not match:
            errors.append(f'line {number} is not `<source> -> <destination>` or `... shim: <reason>`: {line}')
        else:
            moves.append(locate(match[1], match[2], match[3], f'line {number}', root))
    return moves, keeps, errors


def check_moves(moves):
    errors = []
    for move in moves:
        def fail(reason):
            errors.append(f'{move.where} ({move.src} -> {move.dst}): {reason}')
        web = all(side.startswith(WEB + '/') for side in (move.src, move.dst))
        api = all(side.startswith(API + '/') for side in (move.src, move.dst))
        if not (web or api):
            fail(f'both sides must be under {WEB} or both under {API}')
        elif move.src == move.dst or move.dst.startswith(move.src + '/') or move.src.startswith(move.dst + '/'):
            fail('a move must name two separate places')
        elif not move.folder and posixpath.splitext(move.src)[1] != posixpath.splitext(move.dst)[1]:
            fail('a file keeps its extension')
        elif api and not move.folder and not move.src.endswith('.py'):
            fail('an API source is a .py module or a package folder')
        elif move.shim and (web or move.folder):
            fail('a shim is for a Python module, not a web file or a package')
    return errors


def module_of(path):
    """`app.x.y` for api/app/x/y.py, `app.x` for api/app/x/__init__.py or the folder api/app/x; None outside api/app."""
    if path != API and not path.startswith(API + '/'):
        return None
    parts = path[len('api/'):].removesuffix('.py').split('/')
    return '.'.join(parts[:-1] if parts[-1] == '__init__' else parts)


def shim_text(new, reason):
    """An alias for an import; for `python -m <old>`, a run of the new module as __main__."""
    parent, _, leaf = new.rpartition('.')
    return (f'"""Compatibility shim: the module lives in {new}. {reason}"""\nimport runpy\nimport sys\n\n'
            f'if __name__ == "__main__":\n    runpy.run_module("{new}", run_name="__main__", alter_sys=True)\n'
            f'else:\n    from {parent} import {leaf}\n\n    sys.modules[__name__] = {leaf}\n')


def stem(name):
    return name.rpartition('.')[0] or name


def expand(moves, present):
    """{old path: new path} for every file the moves carry, done or not, and the errors of two lines that disagree."""
    files, errors = {}, []

    def put(old, new, where):
        if files.setdefault(old, new) != new:
            errors.append(f'{where}: {old} would move to both {files[old]} and {new}')

    for move in moves:
        if move.folder:
            under = {side: {p[len(side):] for p in present if p.startswith(side + '/')}
                     for side in (move.src, move.dst)}
            if under[move.src] and (foreign := sorted(under[move.dst] - under[move.src])):
                errors.append(f'{move.where}: {move.dst} already holds {move.dst}{foreign[0]}, which {move.src} does '
                              'not have; a folder moves to a new place')
            for path in present:
                if path.startswith(move.src + '/'):
                    put(path, move.dst + path[len(move.src):], move.where)
                elif path.startswith(move.dst + '/'):
                    put(move.src + path[len(move.dst):], path, move.where)
            continue
        put(move.src, move.dst, move.where)
        if move.python:
            continue
        (sdir, sname), (ddir, dname) = posixpath.split(move.src), posixpath.split(move.dst)
        src_base, dst_base = f'{sdir}/{stem(sname)}', f'{ddir}/{stem(dname)}'

        def sibling(base, path):
            """The test's suffix when it tests base: `X.test.ts`, or `X.<word>.test.ts` unless X.<word> is a file."""
            match = re.fullmatch(re.escape(base) + f'({SIBLING_TEST})', path)
            if match and not (match[2] and any(base + match[2] + ext in present for ext in SCRIPTS)):
                return match[1]
            return None

        for path in present:
            if suffix := sibling(src_base, path):
                put(path, dst_base + suffix, move.where)
            elif suffix := sibling(dst_base, path):
                put(src_base + suffix, path, move.where)
    olds, news = set(files), list(files.values())
    for new in sorted({n for n in news if news.count(n) > 1}):
        errors.append(f'two files would move to {new}')
    for path in sorted(olds & set(news)):
        errors.append(f'{path} is both moved and a destination; split the manifest into two waves')
    return files, errors


def folder_fates(files, before):
    """{folder: its new folder, or None} for each folder under web/src or api/app that a move takes a file out of: the
    new folder when every file under it moves there, none moves in, and nothing else ends up there (as a folder line
    requires), None when some stay, part ways or arrive, or the new folder holds other files or the folder itself.
    before: every file as it was before the moves."""
    fates = {}
    for folder in {d for old in files for d in ancestors(old)}:
        if not folder.startswith((WEB + '/', API + '/')):
            continue
        ends = {None} if any(new.startswith(folder + '/') for new in files.values()) else set()
        for path in before:
            if path.startswith(folder + '/'):
                new, rest = files.get(path), path[len(folder):]
                ends.add(new[:-len(rest)] if new and new.endswith(rest) else None)
        end = ends.pop() if len(ends) == 1 else None
        if end and (folder.startswith(end + '/') or any(
                not path.startswith(folder + '/') and files.get(path, path).startswith(end + '/') for path in before)):
            end = None
        fates[folder] = end
    return fates


def guarded(keys, before=r'\w.-'):
    """A regular expression matching any of the keys as a whole path or path prefix (longest first), after none of
    the characters in `before`."""
    alternation = '|'.join(re.escape(key) for key in sorted(keys, key=len, reverse=True))
    return re.compile(rf'{starts_after(before)}(?:{alternation})(?![\w-]|\.\w)') if keys else None


class Names:
    """The moved paths and module names, old to new, and the text rewrite they make. folders: the folders whose files
    all move to one new folder."""

    def __init__(self, moves, files, folders):
        self.files = files
        self.paths = {**{m.src: m.dst for m in moves}, **folders, **files}
        self.modules = {module_of(m.src): module_of(m.dst) for m in moves if m.python}
        self.served = {key[len('web'):]: value[len('web'):] for key, value in self.paths.items()
                       if key.startswith(WEB + '/')}
        self.path_keys = sorted(self.paths, key=len, reverse=True)
        # Paths written from web/ (`src/x.ts`) or api/ (`app/x.py`), not when a `/` puts something else before them.
        self.anchored = {key.partition('/')[2]: value.partition('/')[2] for key, value in self.paths.items()}
        self.path_re = guarded(self.paths)
        self.served_re = guarded(self.served)
        self.anchored_re = guarded(self.anchored, r'\w./-')
        keys = self.module_keys = sorted(self.modules, key=len, reverse=True)
        self.module_re = (re.compile(rf'{starts_after(r"\w.")}(?:{"|".join(map(re.escape, keys))})(?!\w)')
                          if keys else None)

    def path(self, path):
        """Where a repository path ends up: a moved file's destination, a path under a moved folder by prefix."""
        for old in self.path_keys:
            if path == old or path.startswith(old + '/'):
                return self.paths[old] + path[len(old):]
        return path

    def module(self, name):
        for old in self.module_keys:
            if name == old or name.startswith(old + '.'):
                return self.modules[old] + name[len(old):]
        return name

    def edits(self, text, path, base=0):
        """(start, end, new) for every old path, served path and module name in text."""
        found = []
        for pattern, table in ((self.path_re, self.paths), (self.module_re, None), (self.anchored_re, self.anchored),
                               (self.served_re if path.startswith('web/') else None, self.served)):
            for match in pattern.finditer(text) if pattern else ():
                new = table[match[0]] if table else self.module(match[0])
                found.append((base + match.start(), base + match.end(), new))
        found += [(base + start, base + end, new) for start, end, new in self.import_edits(text)]
        kept, end = [], -1
        for edit in sorted(found, key=lambda e: (e[0], -e[1])):
            if edit[0] >= end:
                kept.append(edit)
                end = edit[1]
        return kept

    def import_edits(self, text):
        """The edits for each `from app... import ...` written in text that names a moved module, as import_from
        makes them for code: the module part alone, or one statement per new module, on its own line when the
        statement starts one and after `; ` when it does not."""
        edits = []
        for match, end, names in written_imports(text) if self.modules else ():
            if names is None:
                continue
            groups, renamed = {}, False
            for name, bound in names:
                new_from, _, new_name = self.module(f'{match[1]}.{name}').rpartition('.')
                renamed |= new_name != name
                groups.setdefault(new_from, []).append(new_name if bound == new_name else f'{new_name} as {bound}')
            if len(groups) == 1 and not renamed:
                (new_from,) = groups
                if new_from != match[1]:
                    edits.append((match.start(1), match.end(1), new_from))
                continue
            indent = text[text.rfind('\n', 0, match.start()) + 1:match.start()]
            joined = ('\n' + indent if not indent.strip() else '; ').join(
                f'from {f} import {", ".join(items)}' for f, items in groups.items())
            edits.append((match.start(), end, joined))
        return edits

    def unread_imports(self, text):
        """(index, text) of each `from app... import` that could import a moved module but cannot be read whole."""
        for match, _, names in written_imports(text) if self.modules else ():
            if names is None and any(old.startswith(match[1] + '.') for old in self.modules):
                yield match.start(), match[0]

    def join_edits(self, text, path):
        """(start, end, new) for each joined path that a move only adds folders to: the added folders, as segments of
        their own where a segment starts and inside one where it does not."""
        edits = []
        for joined in joined_paths(text, path):
            for start, end, new in self.edits(joined.path, path):
                added = added_folders(joined.path[start:end], new) if joined.spans(start, end) else None
                if not added or not self.rooted(joined, start, text, path):
                    continue
                at, folders = start + added[0], added[1]
                number = joined.holding(at)
                offset, opening, _, value = joined.segments[number]
                if at == offset and number:
                    between = text[joined.segments[number - 1][2]:opening]
                    if '\n' in between:
                        between = ' / ' if '/' in between else ', '
                    quote = text[opening:value].lstrip('rRfFuU')
                    edits.append((opening, opening, ''.join(f'{quote}{f}{quote}{between}' for f in folders)))
                else:
                    edits.append((value + at - offset, value + at - offset, '/'.join(folders) + '/'))
        return edits

    @staticmethod
    def rooted(joined, start, text, path):
        """Whether the old path at `start` of a join is surely this repository's: only `..` segments come before it,
        and the join hangs off a root known to hold it."""
        root, before = joined_root(text, joined.segments[0][1]), joined.path[:start]
        if root is None or not re.fullmatch(r'(?:\.{1,2}/)*', before):
            return False
        if joined.path.startswith(('web/', 'api/'), start):
            return bool(not root or REPO_ROOT.fullmatch(root) or ('..' in before and PLAIN_NAME.fullmatch(root)))
        side = 'api' if joined.path.startswith('app/', start) else 'web'
        return bool(SIDE_ROOT[side].fullmatch(root) or (path.startswith(side + '/') and OWN_ROOT.fullmatch(root)))

    def rewrite(self, text, path):
        text = splice(text, self.edits(text, path))
        return splice(text, self.join_edits(text, path))

    def mentions(self, text, path):
        """[(line, old)] for every old path and module name that a rewrite of text would change."""
        return [*((line_of(text, start), text[start:end]) for start, end, _ in self.edits(text, path)),
                *self.joined_mentions(text, path)]

    def joined_mentions(self, text, path, others=lambda joined: ()):
        """(line, old) for every old path that a joined path in text holds across its segments, and for each
        (start, end, old) that `others` finds in it."""
        for form in (PLAIN, LOOSE):
            for joined in joined_paths(text, path, form):
                for start, end, *_ in [*self.edits(joined.path, path), *others(joined.path)]:
                    if joined.spans(start, end):
                        yield joined.line(text, start), joined.path[start:end]


def added_folders(old, new):
    """(index in old, folders) when new is old with folders added at one place, else None."""
    was, now = old.split('/'), new.split('/')
    same = next((n for n, (a, b) in enumerate(zip(was, now)) if a != b), min(len(was), len(now)))
    rest = len(was) - same
    if not rest or len(now) <= len(was) or now[-rest:] != was[same:]:
        return None
    return len('/'.join(was[:same])) + bool(same), now[same:-rest]


def splice(text, edits):
    out, at = [], 0
    for start, end, new in sorted(edits):
        if start < at:
            raise AssertionError(f'overlapping edits at {start}')
        out += [text[at:start], new]
        at = end
    return ''.join(out) + text[at:]


def line_of(text, index):
    return text.count('\n', 0, index) + 1


# --- Web -----------------------------------------------------------------------------------------------------------

def resolve(importer, specifier, files, folders, root):
    """(path, form) a relative specifier names from importer: form is '' for an exact path or a folder, the extension
    it left out, or '/index<ext>' for a folder's index. A path git does not track (node_modules, an ignored folder)
    counts when it is on disk. None when nothing is there."""
    base = posixpath.normpath(posixpath.join(posixpath.dirname(importer), specifier))
    if base in files:
        return base, ''
    for form in FORMS:
        if base + form in files:
            return base + form, form
    if base in folders or (root / base).exists():
        return base, ''
    return None


def ancestors(path):
    while '/' in path:
        path = path.rpartition('/')[0]
        yield path


def render(importer, target, form):
    """The relative specifier for target from importer, in the original form."""
    rel = posixpath.relpath(target, posixpath.dirname(importer))
    if form.startswith('/index') and posixpath.basename(target) == form[1:]:
        rel = posixpath.dirname(rel) or '.'
    elif form and target.endswith(form.removeprefix('/index')):
        rel = rel[:-len(form.removeprefix('/index'))]
    return rel if rel in ('.', '..') or rel.startswith('../') else f'./{rel}'


def utf16_index(text):
    """A function from a UTF-16 offset in text, as TypeScript counts, to a str index."""
    if not text or max(text) < '\U00010000':
        return lambda offset: offset
    table = []
    for index, char in enumerate(text):
        table += [index, index] if char >= '\U00010000' else [index]
    table.append(len(text))
    return table.__getitem__


def read_scripts(texts):
    node = shutil.which('node')
    if not node:
        raise Failed(['node is not on PATH; web references are read with TypeScript'])
    result = subprocess.run([node, str(READER), '--spans'], input=json.dumps(texts), capture_output=True, text=True,
                            cwd=READER.parent)
    if result.returncode:
        raise Failed([f'{READER.name} exited {result.returncode}: {result.stderr.strip()}'])
    return json.loads(result.stdout)


def opaque_errors(path, lines, pieces, olds, names, moved=False):
    """Errors for the string pieces of a file whose dynamic import (on `lines`) the rewrite cannot follow: a piece
    whose trailing path, once rewritten, could start an old path or module name in `olds` (`/src/` before a `${x}`,
    `"app." + name`), and in a moved web file any relative piece. pieces: (line, text) for each string or template
    piece."""
    errors = []
    for line, piece in pieces:
        tail = re.search(r'[\w./@:-]*$', names.rewrite(piece, path))[0]
        if path.startswith('web/') and tail.startswith(('./', '../')):
            if moved:
                old = 'its old folder'
            else:
                tail = posixpath.normpath(posixpath.join(posixpath.dirname(path), tail)) + '/' * tail.endswith('/')
        else:
            old = None
        old = old or next((o for o in olds if o != tail and o.startswith(tail) and tail.startswith(ROOTS)), None)
        if old:
            errors.append(f'{path} line {line}: {piece!r} may start a path to {old}, and the dynamic import on line '
                          f'{lines[0]} cannot be followed; spell the whole path out where it is used')
    return errors


class Tree:
    """The repository's files, the moves over them and every rewrite they need."""

    def __init__(self, root, moves, skip, keeps):
        self.keeps = keeps
        self.root = root
        self.moves = moves
        self.tracked = git_index(root)
        # The index, not the disk: a run stopped mid-move leaves old paths there and new ones untracked.
        files, errors = expand(moves, sorted(self.tracked))
        self.present = {p for p in self.tracked | set(files) | set(files.values()) if (root / p).is_file()}
        self.files = files
        self.skip = skip
        self.shims = {m.src: shim_text(module_of(m.dst), m.shim) for m in moves if m.shim}
        self.olds = {new: old for old, new in files.items()}
        self.folders = folder_fates(files, {self.olds.get(p, p) for p in self.present} | set(files))
        self.names = Names(moves, files, {old: new for old, new in self.folders.items() if new})
        self.strings = {}  # {final path: [(line, piece)]}: the strings of a web file that are no reference
        self.state, more = self.states()
        if errors or more:
            raise Failed(errors + more)
        self.interrupted = {new for old, new in files.items() if self.state[old] == 'both'}
        self.known = self.present | set(files) | set(files.values())
        self.final_paths = {self.final(p) for p in self.present} | set(files.values())
        self.modules = set()
        for path in self.known:
            name = module_of(path) if path.endswith('.py') else None
            while name:
                self.modules.add(name)
                name = name.rpartition('.')[0]
        self.ghosts = set()
        for old in files:
            if not old.endswith('.py'):
                for form in FORMS:
                    if old.endswith(form):
                        self.ghosts.add(old[:-len(form)])
        self.dirs = {d for p in self.known for d in ancestors(p)}
        self.final_dirs = {d for p in self.final_paths for d in ancestors(p)}
        self.broken = {}
        olds = [old for old in files if old.startswith(WEB + '/')]
        self.web_olds = olds + [old[len('web'):] for old in olds]
        self.module_olds = list(self.names.modules)

    def states(self):
        state, errors = {}, []
        for old, new in self.files.items():
            has_old, has_new = (self.root / old).is_file(), (self.root / new).is_file()
            if has_old and has_new and self.shims.get(old) == read_text(self.root / old):
                state[old] = 'done'
            elif has_old:
                state[old] = 'both' if has_new else 'pending'
            elif has_new:
                state[old] = 'done'
            else:
                errors.append(f'{old} is missing, and so is its destination {new}')
        return state, errors

    def final(self, path):
        return self.files.get(path, path)

    def moved(self, path):
        return path in self.files or path in self.olds

    def plan(self):
        """{final path: new text} for every file whose text changes, and the errors."""
        texts, errors = {}, self.keep_errors()
        sources = {}
        for path in sorted(self.present):
            if path in self.skip or path.endswith(MANIFEST) or path in self.interrupted:
                continue
            text = read_text(self.root / path)
            if text is not None and text != self.shims.get(path):
                sources[path] = text
        scripts = read_scripts({p: t for p, t in sources.items() if p.endswith(SCRIPTS)})
        for path, text in sources.items():
            if path in self.keeps or path.startswith(FROZEN):
                continue
            if path == OWNERS:
                new, more = self.owners(text)
            elif path == WEB_OWNERS:
                new, more = self.web_owners(text)
            elif path.endswith('.py'):
                new, more = self.python(path, text)
            elif path in scripts:
                new, more = self.script(path, text, scripts[path])
            else:
                new, more = self.names.rewrite(text, path), []
            errors += more
            if new != text:
                texts[self.final(path)] = new
        return texts, sources, errors

    def keep_errors(self):
        errors = []
        # On a rerun the tree has moved on since the wave, and so may what the kept files name.
        finished = all(state == 'done' for state in self.state.values())
        for path, (where, _) in self.keeps.items():
            if path not in self.tracked or path not in self.present:
                errors.append(f'{where}: {path} is not a file git tracks')
            elif self.moved(path):
                errors.append(f'{where}: {path} is a file this wave moves')
            elif path.startswith(FROZEN) or not (
                    finished or self.names.mentions(read_text(self.root / path) or '', path)):
                errors.append(f'{where}: {path} holds no old path or module name this wave would rewrite; drop the '
                              'line')
        return errors

    def script(self, path, text, found):
        final, index, edits, errors, dynamic = self.final(path), utf16_index(text), [], [], []
        refs = {start for *_, start, _ in found['refs']}
        self.strings[final] = [(line_of(text, index(start)), piece) for start, _, piece in found['strings']
                               if start not in refs and SPECIFIER.search(piece)]
        for line, kind, specifier, start, end in found['refs']:
            if specifier is None:
                dynamic.append(line)
                continue
            bare, mark, query = specifier.partition('?')
            if not (bare.startswith(('./', '../')) or bare in ('.', '..')):
                continue
            # A moved file reads from where it is; one moved by hand or by an older run may read from its old place.
            hit = (resolve(path, bare, self.known, self.dirs, self.root)
                   or (path in self.olds and resolve(self.olds[path], bare, self.known, self.dirs, self.root)))
            if not hit:
                # Nothing there. A URL may name a path that a build or a run creates, so it follows its path alone; a
                # module reference that resolves to nothing in a moved file, or looks like a moved file, fails.
                base = posixpath.normpath(posixpath.join(posixpath.dirname(path), bare))
                unchanged = posixpath.normpath(posixpath.join(posixpath.dirname(final), bare)) == self.names.path(base)
                if {base, posixpath.splitext(base)[0]} & self.ghosts or (self.moved(path) and not unchanged
                                                                         and kind != 'url'):
                    errors.append(f'{path} line {line}: cannot resolve the {kind} reference {specifier!r}')
                if unchanged or not self.moved(path) or kind != 'url':
                    continue
                hit = base, ''
            target = self.names.path(hit[0])
            again = resolve(final, bare, self.final_paths, self.final_dirs, self.root)
            if again and again[0] == target:
                continue
            new = render(final, target, hit[1]) + '/' * bare.endswith('/')
            edits.append((index(start) + 1, index(end) - 1, new + mark + query))
        if dynamic:
            literal = {start for _, _, specifier, start, _ in found['refs'] if specifier is not None}
            pieces = [(line_of(text, index(start)), piece) for start, _, piece in found['strings']
                      if start not in literal]
            errors += opaque_errors(path, dynamic, pieces, self.web_olds, self.names, self.moved(path))
        text = splice(text, edits)
        return self.names.rewrite(text, path), errors

    # --- Python ----------------------------------------------------------------------------------------------------

    def python(self, path, text):
        try:
            tree = ast.parse(text, path)
        except SyntaxError as error:
            mentions = self.names.edits(text, path)
            return text, [f'{path} does not parse ({error.msg}, line {error.lineno}) and names a moved module'] \
                if mentions else []
        name = module_of(path)
        final = module_of(self.final(path)) if name else None
        old = module_of(self.olds[path]) if path in self.olds else None
        packages, final_package = [package_of(name, path), package_of(old, path)], package_of(final, path)
        lines = io.StringIO(text).readlines()
        starts = [0]
        for line in lines:
            starts.append(starts[-1] + len(line))

        def at(lineno, col):
            return starts[lineno - 1] + len(lines[lineno - 1].encode()[:col].decode())

        edits, errors, dynamic, binds_app = [], [], [], False
        for node in ast.walk(tree):
            if isinstance(node, ast.Import):
                for alias in node.names:
                    binds_app |= alias.asname is None and (alias.name == 'app' or alias.name.startswith('app.'))
                    new = self.names.module(alias.name)
                    if new != alias.name:
                        start = at(alias.lineno, alias.col_offset)
                        if text[start:start + len(alias.name)] != alias.name:
                            errors.append(f'{path} line {node.lineno}: cannot rewrite `import {alias.name}`')
                        edits.append((start, start + len(alias.name), new))
            elif isinstance(node, ast.ImportFrom):
                edit = self.import_from(path, node, packages, final_package, text, at)
                if isinstance(edit, str):
                    errors.append(edit)
                elif edit:
                    edits.append(edit)
            elif isinstance(node, ast.Call) and getattr(node.func, 'id', getattr(node.func, 'attr', None)) in DYNAMIC \
                    and node.args and not isinstance(getattr(node.args[0], 'value', None), str):
                dynamic.append(node.lineno)
            elif path == RULES and isinstance(node, ast.Tuple) and len(node.elts) == 2 and all(
                    isinstance(e, ast.Constant) and isinstance(e.value, str) for e in node.elts):
                full = '.'.join(e.value for e in node.elts)
                new = self.names.module(full)
                if new != full and full in self.modules:
                    for element, value in zip(node.elts, new.rpartition('.')[::2]):
                        start, end = at(element.lineno, element.col_offset), at(element.end_lineno,
                                                                                 element.end_col_offset)
                        quote = text[start]
                        if quote not in '\'"' or text[start:end] != f'{quote}{element.value}{quote}':
                            errors.append(f'{path} line {node.lineno}: cannot rewrite the pair {full!r}')
                            continue
                        edits.append((start, end, f'{quote}{value}{quote}'))
        if binds_app:
            for node in ast.walk(tree):
                if isinstance(node, ast.Attribute) and dotted(node) in self.names.modules:
                    start, end = at(node.lineno, node.col_offset), at(node.end_lineno, node.end_col_offset)
                    edits.append((start, end, self.names.modules[dotted(node)]))
        text = splice(text, edits)
        strings, code = python_strings(text), []
        edits, at_ = [], 0
        for start, end in strings:
            code.append(text[at_:start])
            at_ = end
            edits += self.names.edits(text[start:end], path, start)
        code.append(text[at_:])
        if self.names.edits(' '.join(code), path):
            errors.append(f'{path}: code still names a moved module the import rewrite did not reach')
        if dynamic:
            pieces = [(node.lineno, node.value) for node in ast.walk(tree)
                      if isinstance(node, ast.Constant) and isinstance(node.value, str)]
            errors += opaque_errors(path, dynamic, pieces, self.module_olds, self.names)
        text = splice(text, edits)
        return splice(text, self.names.join_edits(text, path)), errors

    def import_from(self, path, node, packages, final_package, text, at):
        """The edit for one `from ... import ...`, None when it needs none, or an error message. packages: the
        file's package where it is, then the old one of a file moved by hand (read when the first names nothing)."""
        if node.level:
            if packages[0] is None:
                return None
            bases = [relative_base(package, node.level, node.module) for package in packages if package]
            base = next((b for b in bases if b in self.modules), None)
            if base is None:
                if self.moved(path):
                    return f'{path} line {node.lineno}: cannot resolve the relative import of {node.module or "."}'
                return None
        elif node.module == 'app' or (node.module or '').startswith('app.'):
            base = node.module
        else:
            return None
        groups, renamed = {}, False
        for alias in node.names:
            full = f'{base}.{alias.name}'
            if alias.name != '*' and full in self.modules:
                new_from, _, new_name = self.names.module(full).rpartition('.')
            else:
                new_from, new_name = self.names.module(base), alias.name
            renamed |= new_name != alias.name
            bound = alias.asname or alias.name
            groups.setdefault(new_from, []).append(new_name if bound == new_name else f'{new_name} as {bound}')

        def spelled(target):
            return (relative_spelling(final_package, target) if node.level else None) or target

        start, end = at(node.lineno, node.col_offset), at(node.end_lineno, node.end_col_offset)
        if len(groups) == 1 and not renamed:
            (new_from,) = groups
            now = relative_base(final_package, node.level, node.module) if node.level else node.module
            if now == new_from:
                return None
            match = re.match(r'from[\s\\]+(.+?)[\s\\]+import\b', text[start:end], re.S)
            return start + match.start(1), start + match.end(1), spelled(new_from)
        statement = text[start:end]
        indent = text[text.rfind('\n', 0, start) + 1:start]
        if '#' in statement or indent.strip():
            return (f'{path} line {node.lineno}: this import names moved and unmoved modules together; split it by '
                    'hand (it has a comment, or shares its line)')
        joined = ('\n' + indent).join(f'from {spelled(f)} import {", ".join(items)}' for f, items in groups.items())
        return start, end, joined

    # --- Owners ----------------------------------------------------------------------------------------------------

    def owners(self, text):
        out, errors = [], []
        named = {line.split()[0] for line in text.splitlines() if len(line.split()) == 2}
        shims = {module_of(old) for old in self.shims}
        for raw in text.splitlines(keepends=True):
            fields = raw.split()
            if len(fields) != 2 or raw.lstrip().startswith('#'):
                out.append(raw)
                continue
            name, kind = fields
            new = self.names.module(name)
            if new == name:
                out.append(raw)
                continue
            if name in shims:
                out.append(f'{name} root\n')
            game = re.match(r'app\.games\.(\w+)(?:\.|$)', new)
            core = new == 'app.core' or new.startswith('app.core.')
            if core or game:
                home = 'core' if core else game[1]
                if kind not in (home, 'root'):
                    errors.append(f'{OWNERS}: {name} is `{kind}`, and {new} would make it {home}; split it or '
                                  'correct its line first')
            elif new not in named:
                out.append(f'{new} {kind}\n')
        return ''.join(out), errors

    def web_owners(self, text):
        out, errors = [], []
        for raw in text.splitlines(keepends=True):
            line = raw.strip()
            path = line.removesuffix('/')
            moved = [] if line.startswith('#') else [old for old in self.files
                                                     if old == path or old.startswith(path + '/')]
            if not moved:
                out.append(raw)
                continue
            new = self.names.path(path)
            for old in moved:
                dst = self.files[old]
                game = re.match(rf'{WEB}/games/([^/]+)/', dst)
                if game and game[1] != 'pokemon':
                    errors.append(f"{WEB_OWNERS}: {old} is Pokémon's, and {dst} would make it {game[1]}'s")
                elif not game and dst != new and not dst.startswith(new + '/'):
                    errors.append(f"{WEB_OWNERS}: {old} is Pokémon's ({line}), and {dst} would make it shared; move "
                                  f'it into {WEB}/games/pokemon or correct the line first')
            if not new.startswith(f'{WEB}/games/') and any(p == new or p.startswith(new + '/')
                                                           for p in self.final_paths):
                out.append(raw.replace(path, new, 1))
        return ''.join(out), errors

    # --- Leftovers -------------------------------------------------------------------------------------------------

    def home(self, path):
        """(folder before, folder after) of a file by its path after the moves."""
        return posixpath.dirname(self.olds.get(path, path)), posixpath.dirname(path)

    def breaks(self, specifier, homes):
        """Whether the moves break a relative specifier in fixture text: read from any of `homes`, (folder before,
        folder after) pairs, it no longer reaches what it did."""
        if (specifier, homes) not in self.broken:
            self.broken[specifier, homes] = False
            for before, after in homes:
                hit = resolve(before + '/', specifier, self.known, self.dirs, self.root)
                again = hit and resolve(after + '/', specifier, self.final_paths, self.final_dirs, self.root)
                if hit and not (again and again[0] == self.names.path(hit[0])):
                    self.broken[specifier, homes] = True
                    break
        return self.broken[specifier, homes]

    def fixture_specifiers(self, path, text):
        """(line, specifier) for each relative specifier in a string that is no import (a Python file's strings and
        comments, a web file's strings that are no reference) that the moves break, read from the web file it is
        written in or from a web file whose path its line names (`'src/x/Y.tsx'`, the fixture's own place)."""
        own = {self.home(path)} if path.startswith(WEB + '/') else set()
        if path.endswith('.py'):
            spans = literal_spans(text, path) if SPECIFIER.search(text) else []
            pieces = [(line_of(text, start), text[start:end]) for start, end in spans
                      if SPECIFIER.search(text[start:end])]
        else:
            pieces = self.strings.get(path, [])
        lines = text.splitlines()
        for first, piece in pieces:
            for match in SPECIFIER.finditer(piece):
                line = first + piece.count('\n', 0, match.start())
                named = ' '.join(lines[n - 1] for n in {first, line} if n <= len(lines))
                homes = frozenset(own | {self.home(WEB + m[1]) for m in WEB_FILE.finditer(named)})
                if self.breaks(match[0], homes):
                    yield line, match[0]

    def leftovers(self, finals):
        """[(path, line, mention)]: a moved file's or folder's name, with the path written before it, wherever that
        path could still be the old one (`Price.tsx`, `../src/Price.tsx`, `APP / 'social/x.py'`), its `stem` in a
        doc, and a `from app import` written as text that could name a moved module but cannot be read whole. A path
        that ends the new path and not the old one is current; one that ends neither is another file."""
        checks = []
        # The outermost folder whose files all move to one place is listed as a folder move is, unless one covers it.
        covered = [m.src for m in self.moves if m.folder]
        derived = [Move(d, new, True, None, '') for d, new in self.folders.items()
                   if new and not self.folders.get(posixpath.dirname(d))
                   and not any(d == c or d.startswith(c + '/') for c in covered)]
        for move in [*self.moves, *derived]:
            leaf = re.escape(posixpath.basename(move.src))
            name = re.escape(posixpath.basename(move.src) if move.folder else stem(posixpath.basename(move.src)))
            start = starts_after(r'\\\w./-')
            # A folder's name is a common word (`owner/key`, `./owner`), so it counts only written as a path: with a
            # folder before it (`src/owner`, `pokemon/owner`) or one of its files or folders after it
            # (`owner/Queue.tsx`, `loans/BorrowDrafts`), never alone or in backticks.
            mention = (rf'{start}(?:(?:[\w.-]*/)+{leaf}(?![\w-]|\.\w)|(?P<under>{leaf}{TAIL.pattern}))'
                       if move.folder else rf'{start}(?:[\w.-]*/)*{leaf}(?![\w-])')
            checks.append((move, re.compile(mention), re.compile(mention if move.folder else rf'{mention}|`{name}`')))
        found = []
        moved = set(self.files.values()) | set(self.shims)
        # A folder written whole, with or without a trailing `/` (`src/public`, not `src/public/x.ts`).
        gone = [d for d, new in self.folders.items() if new is None]
        folders = path_pattern(gone, r'/?(?![\w-]|\.\w|/[\w.-])')
        for path, text in sorted(finals.items()):
            if path.endswith(MANIFEST) or path in self.skip:
                continue
            if path in self.keeps:
                whole = [(line_of(text, start), old) for start, _, old in self.old_names(text, path, (), folders)]
                found += [(path, line, f'{old} (kept: {self.keeps[path][1]})')
                          for line, old in [*self.names.mentions(text, path), *whole]]
                continue
            if path.startswith(FROZEN):
                found += [(path, line, old) for line, old in self.names.mentions(text, path)]
            here = () if path in moved else checks
            named = folders and any(d.partition('/')[2] in text for d in gone)
            found += [(path, line_of(text, start), old)
                      for start, _, old in self.old_names(text, path, here, folders if named else None)]
            found += [(path, line, old) for line, old in self.names.joined_mentions(
                text, path, lambda joined: self.old_names(joined, path, checks, folders))]
            found += [(path, line, specifier) for line, specifier in self.fixture_specifiers(path, text)]
            if path in moved:
                continue
            for start, end in literal_spans(text, path):
                for at, needle in self.names.unread_imports(text[start:end]):
                    found.append((path, line_of(text, start + at), needle))
        return sorted(set(found))

    def old_names(self, text, path, checks, folders):
        """(start, end, mention) for each name in text that `folders` or one of `checks` (leftovers) matches."""
        for match in folders.finditer(text) if folders else ():
            yield match.start(), match.end(), match[0]
        for move, plain, doc in checks:
            for match in (doc if path.endswith('.md') else plain).finditer(text):
                # A path from / is a served path (`/src/x.ts`) or a route (`/trades`); `./` and `../` start anywhere.
                written = match[0].rstrip('/')
                written = 'web' + written if written.startswith('/') else re.sub(r'^(?:\.{1,2}/)+', '', written)
                mention, under = match[0], move.folder and match['under']
                # `../owner/Queue` outside web/ (a web file's relative paths are read from its own place): the
                # first branch stops at the folder, so read its file or folder after it.
                tail = (move.folder and not under and '/' not in written and not path.startswith('web/')
                        and TAIL.match(text, match.end()))
                if tail:
                    mention, under = mention + tail[0], written + tail[0]
                if under:
                    under = f'{posixpath.dirname(move.src)}/{under}'
                    if under in self.dirs or any(under + form in self.known for form in ('', '.py', *FORMS)):
                        yield match.start(), match.start() + len(mention), mention
                    continue
                if move.folder and '/' not in written:
                    continue
                if match[0].startswith('`') or move.src == written or move.src.endswith('/' + written):
                    yield match.start(), match.end(), match[0]


def path_pattern(paths, end):
    """A regular expression matching any of the paths written from the repository, from web/ or api/, or as a served
    path (`web/src/x`, `src/x`, `/src/x`), then `end`."""
    paths = sorted(paths, key=len, reverse=True)
    rooted = [*paths, *(p[len('web'):] for p in paths if p.startswith(WEB + '/'))]
    anchored = [p.partition('/')[2] for p in paths]
    alternation = '|'.join([*(f'{starts_after(r"\w.-")}{re.escape(p)}' for p in rooted),
                            *(f'{starts_after(r"\w./-")}{re.escape(p)}' for p in anchored)])
    return re.compile(rf'(?:{alternation}){end}') if paths else None


def dotted(node):
    parts = []
    while isinstance(node, ast.Attribute):
        parts.append(node.attr)
        node = node.value
    return '.'.join([node.id, *reversed(parts)]) if isinstance(node, ast.Name) else None


def package_of(name, path):
    """The package a module's relative imports start from: itself for an __init__.py, else its parent."""
    return name if name is None or path.endswith('__init__.py') else name.rpartition('.')[0]


def relative_base(package, level, module):
    parts = package.split('.')
    if level > len(parts):
        return None
    return '.'.join(parts[:len(parts) - level + 1] + ([module] if module else []))


def relative_spelling(package, target):
    if package is None:
        return None
    p, t = package.split('.'), target.split('.')
    common = 0
    while common < min(len(p), len(t)) and p[common] == t[common]:
        common += 1
    return '.' * (len(p) - common + 1) + '.'.join(t[common:]) if common else None


def literal_spans(text, path):
    """The spans that hold no Python code: a Python file's strings and comments, or the whole of any other file."""
    if not path.endswith('.py'):
        return [(0, len(text))]
    try:
        return python_strings(text)
    except (tokenize.TokenError, SyntaxError):
        return [(0, len(text))]


def python_strings(text):
    """(start, end) of every string literal, f-strings whole, and comment in Python source."""
    starts = [0]
    for line in io.StringIO(text).readlines():
        starts.append(starts[-1] + len(line))
    spans, depth, opened = [], 0, None
    for token in tokenize.generate_tokens(io.StringIO(text).readline):
        start, end = starts[token.start[0] - 1] + token.start[1], starts[token.end[0] - 1] + token.end[1]
        if token.type == tokenize.FSTRING_START:
            opened = start if depth == 0 else opened
            depth += 1
        elif token.type == tokenize.FSTRING_END:
            depth -= 1
            if depth == 0:
                spans.append((opened, end))
        elif depth == 0 and token.type in (tokenize.STRING, tokenize.COMMENT):
            spans.append((start, end))
    return spans


# --- Files and git ---------------------------------------------------------------------------------------------------

GIT_CONFIG_SOURCES = ('GIT_CONFIG_GLOBAL', 'GIT_CONFIG_SYSTEM', 'GIT_CONFIG_NOSYSTEM')


def git_environment():
    """os.environ without the GIT_* variables a git hook exports (GIT_DIR, GIT_INDEX_FILE, ...), so git works on the
    repository at the root it is given. Inherited, they point git at the hook's repository (#281). The config-source
    variables stay: they choose which config files git reads, never which repository."""
    return {key: value for key, value in os.environ.items()
            if not key.startswith('GIT_') or key in GIT_CONFIG_SOURCES}


def git_index(root):
    """Every path in git's index. Untracked files are left alone: a shared checkout holds other sessions' scratch."""
    result = subprocess.run(['git', '-C', str(root), 'ls-files', '-z', '--cached'], capture_output=True, check=True,
                            env=git_environment())
    return {path for path in result.stdout.decode().split('\0') if path}


def read_text(path):
    try:
        data = path.read_bytes()
        return None if b'\0' in data else data.decode('utf-8')
    except (UnicodeDecodeError, FileNotFoundError):
        return None


def write_atomic(path, data, mode):
    path.parent.mkdir(parents=True, exist_ok=True)
    handle, temporary = tempfile.mkstemp(dir=path.parent, prefix=f'.{path.name}.')
    with os.fdopen(handle, 'wb') as out:
        out.write(data)
    os.chmod(temporary, mode)
    os.replace(temporary, path)


@dataclass
class Plan:
    tree: Tree
    texts: dict
    sources: dict
    moving: list
    finishing: list
    shims: dict
    restage: list

    @property
    def empty(self):
        return not (self.texts or self.moving or self.finishing or self.shims or self.restage)


def make_plan(root, moves, skip, keeps):
    tree = Tree(root, moves, skip, keeps)
    texts, sources, errors = tree.plan()
    moving = [(old, new) for old, new in tree.files.items() if tree.state[old] == 'pending']
    finishing = []
    for old, new in tree.files.items():
        if tree.state[old] != 'both':
            continue
        planned = texts.get(new)
        planned = planned.encode() if planned is not None else (root / old).read_bytes()
        if planned != (root / new).read_bytes():
            errors.append(f'{new} exists; move or delete it first (it is not what moving {old} would write)')
        finishing.append((old, new))
    shims = {old: text for old, text in tree.shims.items() if read_text(root / old) != text}
    # A move done on disk that the index does not show (a run stopped before staging) is staged again: the old path
    # still tracked, or for a shim, which keeps its old path, the new one untracked.
    restage = [(old, new) for old, new in tree.files.items() if tree.state[old] == 'done' and old in tree.tracked
               and (old not in tree.shims or new not in tree.tracked)]
    if errors:
        raise Failed(errors)
    return Plan(tree, texts, sources, moving, finishing, shims, restage)


def apply(plan):
    root, tree = plan.tree.root, plan.tree
    for old, new in plan.moving:
        source = root / old
        mode = source.stat().st_mode
        (root / new).parent.mkdir(parents=True, exist_ok=True)
        if new in plan.texts:
            write_atomic(root / new, plan.texts[new].encode(), mode)
            if old not in plan.shims:
                source.unlink()
        else:
            os.replace(source, root / new)
    for old, _ in plan.finishing:
        if old not in plan.shims:
            (root / old).unlink()
    for old, text in plan.shims.items():
        write_atomic(root / old, text.encode(), 0o644)
    moved = [*plan.moving, *plan.finishing]
    stage = sorted({p for old, new in [*moved, *plan.restage] if old in tree.tracked for p in (old, new)}
                   | set(plan.shims))
    if stage:
        subprocess.run(['git', '-C', str(root), 'add', '-A', '--pathspec-from-file=-', '--pathspec-file-nul'],
                       input='\0'.join(stage).encode(), check=True, env=git_environment())
    written = {new for _, new in moved}
    for path, text in plan.texts.items():
        if path not in written:
            write_atomic(root / path, text.encode(), (root / path).stat().st_mode)
    left = []
    for old, _ in moved:
        folder = (root / old).parent
        while folder.relative_to(root).as_posix() not in (WEB, API) and folder.is_dir():
            if any(entry.name != '__pycache__' for entry in folder.iterdir()):
                break
            shutil.rmtree(folder / '__pycache__', ignore_errors=True)
            folder.rmdir()
            folder = folder.parent
    for move in tree.moves:
        if move.folder and (root / move.src).is_dir():
            left += [p.relative_to(root).as_posix() for p in (root / move.src).rglob('*') if p.is_file()]
    return left


def report_plan(plan):
    tree = plan.tree
    for old, new in plan.moving + plan.finishing:
        print(f'move {old} -> {new}')
    for old in plan.shims:
        print(f'shim {old}')
    for old, new in plan.restage:
        print(f'stage {old} -> {new}')
    for path, text in sorted(plan.texts.items()):
        before = next(p for p in (tree.olds.get(path), path) if p in plan.sources)
        diff = difflib.unified_diff(plan.sources[before].splitlines(keepends=True), text.splitlines(keepends=True),
                                    f'a/{before}', f'b/{path}', n=0)
        sys.stdout.writelines(line if line.endswith('\n') else line + '\n' for line in diff)


def report_leftovers(plan):
    finals = {plan.tree.final(p): t for p, t in plan.sources.items()} | plan.texts
    found = plan.tree.leftovers(finals)
    if not found:
        return
    print(f'\nMentions left for a person to check ({len(found)}):')
    for path, line, needle in found[:LEFTOVER_LIMIT]:
        print(f'  {path}:{line}: {needle}')
    if len(found) > LEFTOVER_LIMIT:
        print(f'  ... and {len(found) - LEFTOVER_LIMIT} more')


def report_next(plan):
    tree = plan.tree
    touched = sorted(set(plan.texts) | {new for _, new in plan.moving + plan.finishing} | set(plan.shims))
    web_tests = [p for p in touched if p.startswith(WEB + '/') and re.search(r'\.test\.tsx?$', p)]
    api_tests = [p for p in touched if p.startswith('api/tests/') and posixpath.basename(p).startswith('test_')]
    moved = {new for _, new in plan.moving + plan.finishing}
    print(f'\nMoved {len(moved)} files and edited {len(set(plan.texts) - moved)} more. Touched:')
    for path in touched:
        print(f'  {path}')
    print('\nNext:')
    print('  npx prettier --ignore-unknown --write <the touched files>   # lint-staged runs it on commit too')
    print('  npm run check')
    print('  npm run guardrails')
    if web_tests:
        print(f'  npx vitest run {" ".join(web_tests)}')
    if api_tests:
        print(f'  PYTHONPATH=api .venv/bin/pytest {" ".join(api_tests)}   # needs a test database '
              '(docs/agents/local-testing.md)')


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__.split('\n\n')[0])
    parser.add_argument('--check', action='store_true', help='print the planned moves and edits; exit 1 if any')
    parser.add_argument('--root', type=Path, default=ROOT, help=argparse.SUPPRESS)
    parser.add_argument('--shim', help='with <source> <destination>: leave a root alias at the old module name')
    parser.add_argument('moves', nargs='+', metavar='<wave>.moves | <source> <destination>')
    args = parser.parse_args(argv)
    root = args.root.resolve()
    try:
        skip = set(SELF)
        if len(args.moves) == 1:
            manifest = Path(args.moves[0]).resolve()
            moves, keeps, errors = read_manifest(manifest.read_text(encoding='utf-8'), root)
            if manifest.is_relative_to(root):
                skip.add(manifest.relative_to(root).as_posix())
        elif len(args.moves) == 2:
            moves, keeps, errors = [locate(*args.moves, args.shim, 'arguments', root)], {}, []
        else:
            parser.error('give a manifest, or one source and one destination')
        errors += check_moves(moves)
        if errors:
            raise Failed(errors)
        plan = make_plan(root, moves, skip, keeps)
    except Failed as failure:
        for message in failure.messages:
            print(f'FAILED: {message}', file=sys.stderr)
        return 2
    if args.check:
        report_plan(plan)
        report_leftovers(plan)
        print('\nNothing to do.' if plan.empty else '\nThese moves and edits are pending.')
        return int(not plan.empty)
    if plan.empty:
        print('Nothing to do: every move in the manifest is done.')
        report_leftovers(plan)
        return 0
    left = apply(plan)
    report_leftovers(plan)
    for path in left:
        print(f'Left behind (untracked, ignored): {path}')
    report_next(plan)
    return 0


if __name__ == '__main__':
    sys.exit(main())
