"""The commit-msg hook: a commit subject must read `<type>: <sentence>` or `<type>(<scope>): <sentence>`, and
neither the message nor the author may credit Claude or Anthropic.

Run as `.venv/bin/python scripts/check_commit_msg.py <message file>`; the types are those in CLAUDE.md."""
import re
import subprocess
import sys
from pathlib import Path

TYPES = ('feat', 'fix', 'perf', 'refactor', 'test', 'docs', 'ci', 'chore')
SUBJECT = re.compile(rf'^(?:{"|".join(TYPES)})(?:\([a-z0-9][a-z0-9-]*\))?: \S')
# Subjects git writes itself: `git commit --fixup/--squash` and `git revert`.
GENERATED = ('fixup! ', 'squash! ', 'amend! ', 'Revert "')
ANTHROPIC_ADDRESS = r'@anthropic\.com(?![\w-]|\.\w)'
# Trailers and the "Generated with" line count only at the start of a line, so prose may still name them.
ATTRIBUTION = re.compile(
    r'^\s*co-authored-by:.*\b(?:claude|anthropic)\b'
    r'|^\s*claude-session:'
    r'|^\W*generated with \[?claude code'
    r'|claude\.ai/code/session'
    rf'|{ANTHROPIC_ADDRESS}', re.IGNORECASE)
NOT_ALLOWED = 'Claude attribution is not allowed (see CLAUDE.md)'


def comment_prefix():
    """git's comment string: `core.commentString`, then `core.commentChar`, else `#` (also for `auto`)."""
    for key in ('core.commentString', 'core.commentChar'):
        value = subprocess.run(['git', 'config', '--get', key], capture_output=True, text=True).stdout.strip()
        if value and value != 'auto':
            return value
    return '#'


def subject_of(message, comment='#'):
    """The commit's subject: its first non-blank line, or, when that line is a comment, the first line after the
    comments that an editor commit's cleanup keeps. `git commit -m` keeps comment lines, so a comment-only message
    yields the comment, which no type prefix matches."""
    lines = [line.rstrip() for line in message.splitlines() if line.strip()]
    if not lines:
        return ''
    if not lines[0].startswith(comment):
        return lines[0]
    kept = [line for line in lines if not line.startswith(comment)]
    return kept[0] if kept else lines[0]


def problem(subject):
    """None when the subject is acceptable, otherwise the reason it is not."""
    if not subject:
        return 'Commit message is empty.'
    if subject.startswith(GENERATED) or SUBJECT.match(subject):
        return None
    return (f'Commit subject needs a type prefix: {subject!r}\n'
            f'Write it as `<type>: <sentence>` or `<type>(<scope>): <sentence>`, with <type> one of: '
            f'{", ".join(TYPES)}. See "Usual flow" in CLAUDE.md.')


def attribution_problem(message, comment='#'):
    """None when no line git keeps credits Claude, otherwise the reason naming the first that does."""
    for line in message.splitlines():
        # `git commit --verbose` puts the diff below this scissors line, and git drops all of it.
        if line == f'{comment} ------------------------ >8 ------------------------':
            break
        if not line.startswith(comment) and ATTRIBUTION.search(line):
            return f'{NOT_ALLOWED}. Remove this line: {line.strip()!r}'
    return None


def author_problem(ident):
    """None unless `ident`, as `git var GIT_AUTHOR_IDENT` prints it, has an Anthropic address."""
    email = re.search(r'<([^<>]*)>', ident)
    if email and re.search(ANTHROPIC_ADDRESS, email[1], re.IGNORECASE):
        return (f'{NOT_ALLOWED}. The commit author is {ident[:email.end()]!r}; '
                f'commit as yourself (check `--author`, GIT_AUTHOR_EMAIL and user.email).')
    return None


def author_ident():
    """The author git will record, or '' when git cannot say."""
    result = subprocess.run(['git', 'var', 'GIT_AUTHOR_IDENT'], capture_output=True, text=True)
    return result.stdout.strip() if result.returncode == 0 else ''


def main(argv):
    if len(argv) != 2:
        print('usage: check_commit_msg.py <commit message file>', file=sys.stderr)
        return 2
    message = Path(argv[1]).read_text(encoding='utf-8')
    comment = comment_prefix()
    reason = (attribution_problem(message, comment) or author_problem(author_ident())
              or problem(subject_of(message, comment)))
    if reason:
        print(reason, file=sys.stderr)
        return 1
    return 0


if __name__ == '__main__':
    sys.exit(main(sys.argv))
