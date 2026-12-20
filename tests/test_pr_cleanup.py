"""Unit tests for scripts/pr_cleanup.py."""
from __future__ import annotations

import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from scripts import pr_cleanup as pc  # noqa: E402


class BranchSkipTests(unittest.TestCase):
    def test_protected_branches_are_skipped(self) -> None:
        for branch in ("main", "master", "release/1.4.6", "spike/rewrite", "", "/bad"):
            self.assertTrue(pc.should_skip_branch(branch), branch)

    def test_temporary_branches_are_deleted(self) -> None:
        for branch in ("feat/ui", "fix/login", "agent-2/path-rule", "ci/agent-lanes"):
            self.assertFalse(pc.should_skip_branch(branch), branch)


if __name__ == "__main__":
    unittest.main()
