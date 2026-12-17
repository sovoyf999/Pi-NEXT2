"""Unit tests for scripts/refresh_open_prs.py."""
from __future__ import annotations

import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from scripts import refresh_open_prs as rop  # noqa: E402


class FakeRefreshAPI:
    repo = "sovoyf999/pi-desktop"

    def __init__(self):
        self.updated: list[tuple[int, str]] = []
        self.details = {
            1: {
                "number": 1,
                "mergeable_state": "behind",
                "head": {"ref": "feat/a", "sha": "abc", "repo": {"full_name": self.repo}},
            },
            2: {
                "number": 2,
                "mergeable_state": "clean",
                "head": {"ref": "fix/b", "sha": "def", "repo": {"full_name": self.repo}},
            },
            3: {
                "number": 3,
                "mergeable_state": "behind",
                "head": {"ref": "feat/c", "sha": "ghi", "repo": {"full_name": "fork/repo"}},
            },
        }

    def list_open_pulls(self, base: str) -> list[dict]:
        del base
        return [detail for detail in self.details.values()]

    def get_pull(self, number: int) -> dict:
        return self.details[number]

    def update_branch(self, number: int, expected_head_sha: str) -> dict:
        self.updated.append((number, expected_head_sha))
        return {"message": "Updating pull request branch."}


class RefreshTests(unittest.TestCase):
    def test_only_behind_same_repo_prs_are_refreshed(self) -> None:
        api = FakeRefreshAPI()
        results = rop.refresh_stale_prs(api)
        by_number = {item["number"]: item for item in results}
        self.assertEqual(api.updated, [(1, "abc")])
        self.assertEqual(by_number[1]["status"], "refreshed")
        self.assertEqual(by_number[2]["status"], "up-to-date")
        self.assertEqual(by_number[3]["status"], "skipped-fork")


if __name__ == "__main__":
    unittest.main()
