#!/usr/bin/env python3
"""Check a fixture without printing matching private text."""
import getpass
import os
from pathlib import Path
import shutil
import socket
import subprocess
import sys

fixture = Path(sys.argv[1]).resolve()
text = fixture.read_text(encoding='utf-8').casefold()
words = {'cofactr', getpass.getuser(), socket.gethostname(), socket.gethostname().split('.')[0]}
# Additional account/device names can be supplied locally, one per line.
if os.environ.get('MAST_FIXTURE_DENYLIST'):
    words.update(Path(os.environ['MAST_FIXTURE_DENYLIST']).read_text().splitlines())
if any(len(word.strip()) >= 3 and word.strip().casefold() in text for word in words):
    raise SystemExit('fixture denylist failed')
if shutil.which('gitleaks'):
    result = subprocess.run(['gitleaks', 'detect', '--no-git', '--source', str(fixture.parent), '--redact', '--exit-code', '1'], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    if result.returncode:
        raise SystemExit('gitleaks scan failed')
print('fixture scrub checks passed')
