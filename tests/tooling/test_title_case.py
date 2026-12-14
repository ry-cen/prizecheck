"""The Title Case rule of DESIGN.md as scripts/title_case_labels.mjs applies it, and that its report never fails."""
import json
from pathlib import Path
import subprocess
import unittest

ROOT = Path(__file__).resolve().parents[2]
SCRIPT = ROOT / 'scripts/title_case_labels.mjs'


class TitleCaseLabelsTest(unittest.TestCase):
    def test_small_words_and_verb_particles(self):
        labels = ['Sign in', 'Turn on', 'Log out', 'Set up locations', 'Buy from friends', 'Add to a location',
                  'Put cards in', 'Cards to gather']
        program = (f'import {{ titleCase }} from {json.dumps(SCRIPT.as_uri())};'
                   f'console.log(JSON.stringify({json.dumps(labels)}.map(titleCase)))')
        output = subprocess.run(['node', '--input-type=module', '-e', program], cwd=ROOT, capture_output=True,
                                text=True, check=True).stdout
        self.assertEqual(json.loads(output), [
            'Sign In', 'Turn On', 'Log Out', 'Set Up Locations', 'Buy from Friends', 'Add to a Location',
            'Put Cards In', 'Cards to Gather'])

    def test_report_succeeds(self):
        output = subprocess.run(['node', str(SCRIPT)], cwd=ROOT, capture_output=True, text=True, check=True).stdout
        self.assertIn('Title Case (report only):', output)


if __name__ == '__main__':
    unittest.main()
