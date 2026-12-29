"""Run contracts in an empty workspace without external connections."""

import os
import sys
import tempfile
import unittest
from pathlib import Path

root = Path(__file__).resolve().parent


def offline(event, args):
    if event in ("socket.connect", "socket.getaddrinfo"):
        raise RuntimeError("Network disabled in offline tests")


with tempfile.TemporaryDirectory() as sandbox:
    os.environ.clear()
    os.environ.update(HOME=sandbox, OPENAI_AGENTS_DISABLE_TRACING="1")
    os.chdir(sandbox)
    sys.addaudithook(offline)
    suite = unittest.defaultTestLoader.discover(str(root / "tests"))
    result = unittest.TextTestRunner().run(suite)
    os.chdir(root)
    sys.exit(int(not result.wasSuccessful() or bool(result.skipped)))
