"""scripts/check_commit_msg.py, the commit-msg hook's subject and attribution checks."""
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / 'scripts'))
import check_commit_msg  # noqa: E402


class CommitSubjectTest(unittest.TestCase):
    def test_accepts_each_type_with_and_without_a_scope(self):
        for kind in check_commit_msg.TYPES:
            for subject in (f'{kind}: Show the price', f'{kind}(scanner): Show the price'):
                with self.subTest(subject=subject):
                    self.assertIsNone(check_commit_msg.problem(subject))

    def test_accepts_subjects_git_writes(self):
        for subject in ('fixup! feat: Show the price', 'squash! anything', 'amend! fix: x',
                        'Revert "feat: Show the price"'):
            with self.subTest(subject=subject):
                self.assertIsNone(check_commit_msg.problem(subject))

    def test_rejects_a_missing_or_unknown_or_malformed_prefix(self):
        for subject in ('Show the price', 'feature: Show the price', 'Feat: Show the price', 'feat:Show the price',
                        'feat : Show the price', 'feat(): Show the price', 'feat(Scanner): Show the price',
                        'feat: ', 'Merge branch dev'):
            with self.subTest(subject=subject):
                self.assertIn('needs a type prefix', check_commit_msg.problem(subject))

    def test_subject_skips_comments_and_leading_blank_lines(self):
        message = '# Please enter the commit message\n\nfix: Keep the scroll\n\nBody line\n'
        self.assertEqual(check_commit_msg.subject_of(message), 'fix: Keep the scroll')

    def test_comment_only_message_is_its_own_subject(self):
        # `git commit -m '# x'` keeps the line, so it is the subject and is rejected.
        self.assertEqual(check_commit_msg.subject_of('# Missing the prefix\n'), '# Missing the prefix')
        self.assertIn('needs a type prefix', check_commit_msg.problem('# Missing the prefix'))

    def test_subject_uses_the_configured_comment_string(self):
        message = '; comment\n\nfix: Keep the scroll\n# not a comment here\n'
        self.assertEqual(check_commit_msg.subject_of(message, ';'), 'fix: Keep the scroll')
        self.assertEqual(check_commit_msg.subject_of('# Keep the scroll\n', ';'), '# Keep the scroll')

    def test_empty_message_is_rejected(self):
        self.assertEqual(check_commit_msg.problem(check_commit_msg.subject_of('\n\n')), 'Commit message is empty.')

    def test_hook_exit_codes(self):
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp) / 'COMMIT_EDITMSG'
            for message, code in (('docs: Add the flow\n', 0), ('Add the flow\n', 1), ('# Add the flow\n', 1)):
                with self.subTest(message=message):
                    path.write_text(message, encoding='utf-8')
                    result = subprocess.run([sys.executable, str(ROOT / 'scripts/check_commit_msg.py'), str(path)],
                                            capture_output=True, text=True, timeout=30)
                    self.assertEqual(result.returncode, code, result.stderr)


class ClaudeAttributionTest(unittest.TestCase):
    def run_hook(self, message, email='collector@example.com'):
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp) / 'COMMIT_EDITMSG'
            path.write_text(message, encoding='utf-8')
            env = dict(os.environ, GIT_AUTHOR_NAME='Author', GIT_AUTHOR_EMAIL=email)
            return subprocess.run([sys.executable, str(ROOT / 'scripts/check_commit_msg.py'), str(path)],
                                  capture_output=True, text=True, timeout=30, env=env)

    def test_rejects_each_form_of_attribution_and_names_the_line(self):
        for line in ('Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>',
                     'co-authored-by: Claude <claude@example.com>',
                     'CO-AUTHORED-BY: Anthropic <bot@example.com>',
                     'Signed-off-by: Someone <noreply@anthropic.com>',
                     'Write to noreply@anthropic.com.',
                     '\U0001F916 Generated with [Claude Code](https://claude.com/claude-code)',
                     'Generated with Claude Code',
                     'Claude-Session: https://example.com/abc',
                     'See https://claude.ai/code/session_0123abc'):
            with self.subTest(line=line):
                reason = check_commit_msg.attribution_problem(f'fix: Keep the scroll\n\n{line}\n')
                self.assertIn('Claude attribution is not allowed (see CLAUDE.md)', reason)
                self.assertIn(repr(line), reason)

    def test_accepts_human_co_authors_and_prose_about_claude(self):
        for message in ('docs: explain how Claude Code agents use pstack\n',
                        'fix: Keep the scroll\n\nCo-authored-by: Ryan Cen <25044324+ry-cen@users.noreply.github.com>\n',
                        'fix: Reject the Generated with Claude Code line\n\nClaude wrote the old one.\n',
                        'docs: Link https://claude.com/claude-code\n\nMail help@anthropic.company.example\n'):
            with self.subTest(message=message):
                result = self.run_hook(message)
                self.assertEqual(result.returncode, 0, result.stderr)

    def test_ignores_comment_lines_and_the_verbose_diff(self):
        trailer = 'Co-Authored-By: Claude <noreply@anthropic.com>'
        self.assertIsNone(check_commit_msg.attribution_problem(f'fix: x\n# {trailer}\n'))
        self.assertIsNone(check_commit_msg.attribution_problem(f'fix: x\n; {trailer}\n', ';'))
        diff = f'# ------------------------ >8 ------------------------\ndiff --git a/x b/x\n+{trailer}\n'
        self.assertIsNone(check_commit_msg.attribution_problem(f'fix: x\n{diff}'))

    def test_hook_rejects_a_trailer_under_a_subject_git_writes(self):
        for subject in ('fixup! feat: Show the price', 'squash! anything', 'amend! fix: x', 'Revert "feat: x"'):
            with self.subTest(subject=subject):
                result = self.run_hook(f'{subject}\n\nCo-Authored-By: Claude <noreply@anthropic.com>\n')
                self.assertEqual(result.returncode, 1)
                self.assertIn('Claude attribution is not allowed', result.stderr)

    def test_rejects_a_claude_author(self):
        reason = check_commit_msg.author_problem('Claude <noreply@anthropic.com> 1765000000 +0000')
        self.assertIn("'Claude <noreply@anthropic.com>'", reason)
        self.assertIsNone(check_commit_msg.author_problem('Claude Monet <claude@example.com> 1765000000 +0000'))
        self.assertIsNone(check_commit_msg.author_problem(''))
        result = self.run_hook('fix: Keep the scroll\n', email='noreply@anthropic.com')
        self.assertEqual(result.returncode, 1)
        self.assertIn('Claude attribution is not allowed', result.stderr)


class PullRequestTitleWorkflowTest(unittest.TestCase):
    def test_title_reaches_the_check_through_the_environment(self):
        workflow = (ROOT / '.github/workflows/pr-title.yml').read_text()
        self.assertIn('TITLE: ${{ github.event.pull_request.title }}', workflow)
        self.assertIn('python3 scripts/check_commit_msg.py "$RUNNER_TEMP/title"', workflow)
        run = workflow.split('run: |', 1)[1]
        self.assertNotIn('${{', run)


if __name__ == '__main__':
    unittest.main()
