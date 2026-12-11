import os
from pathlib import Path
import subprocess
import tempfile
import unittest

DIRECTORY = Path(__file__).resolve().parent


class FixtureSafetyTest(unittest.TestCase):
    def test_generator_refuses_protected_source_and_output(self):
        with tempfile.TemporaryDirectory() as directory:
            output = Path(directory) / 'fixture.json'
            for protected in ('.zeron', '.claude', '.codex'):
                source = Path.home() / protected / 'source'
                result = subprocess.run(['python3', str(DIRECTORY / 'generate.py'), str(source), str(output)], capture_output=True)
                self.assertNotEqual(result.returncode, 0)
                self.assertFalse(output.exists())
                result = subprocess.run(['python3', str(DIRECTORY / 'generate.py'), str(output), str(source)], capture_output=True)
                self.assertNotEqual(result.returncode, 0)

    def test_scrub_gate_rejects_private_denylist_entry(self):
        with tempfile.TemporaryDirectory() as directory:
            fixture = Path(directory) / 'fixture.json'
            denylist = Path(directory) / 'denylist'
            fixture.write_text('{"value":"private-example-value"}')
            denylist.write_text('private-example-value\n')
            environment = dict(os.environ, MAST_FIXTURE_DENYLIST=str(denylist))
            result = subprocess.run(['python3', str(DIRECTORY / 'check.py'), str(fixture)], env=environment, capture_output=True)
            self.assertNotEqual(result.returncode, 0)
            self.assertNotIn(b'private-example-value', result.stdout + result.stderr)


if __name__ == '__main__':
    unittest.main()
