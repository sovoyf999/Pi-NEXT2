"""Unit tests for scripts/refresh_open_prs.py."""
from __future__ import annotations

import sys
import unittest
from datetime import UTC, datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from scripts import refresh_open_prs as rop


class FakeRefreshAPI:
    repo = "sovoyf999/Pi-NEXT2"

    def __init__(self, details: dict[int, dict] | None = None):
        self.updated: list[tuple[int, str]] = []
        self.details = details or {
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

    def test_aging_and_docs_priority_with_batch_cap(self) -> None:
        now = datetime(2026, 12, 21, 16, 0, 0, tzinfo=UTC)
        api = FakeRefreshAPI(
            {
                10: {
                    "number": 10,
                    "title": "feat(ui): recent feature",
                    "created_at": "2026-12-21T15:00:00Z",
                    "labels": [],
                    "mergeable_state": "behind",
                    "head": {"ref": "feat/recent", "sha": "s10", "repo": {"full_name": FakeRefreshAPI.repo}},
                },
                11: {
                    "number": 11,
                    "title": "docs(readme): quick docs update",
                    "created_at": "2026-12-21T15:30:00Z",
                    "labels": [{"name": "track:docs-tests"}],
                    "mergeable_state": "behind",
                    "head": {"ref": "docs/quick", "sha": "s11", "repo": {"full_name": FakeRefreshAPI.repo}},
                },
                12: {
                    "number": 12,
                    "title": "feat(core): old feature waiting 30h",
                    "created_at": "2026-12-20T10:00:00Z",
                    "labels": [],
                    "mergeable_state": "behind",
                    "head": {"ref": "feat/aged", "sha": "s12", "repo": {"full_name": FakeRefreshAPI.repo}},
                },
            }
        )
        results = rop.refresh_stale_prs(api, max_refreshes=2, aging_hours=24, now=now)
        self.assertEqual(api.updated, [(12, "s12"), (11, "s11")])
        by_number = {item["number"]: item for item in results}
        self.assertEqual(by_number[12]["status"], "refreshed")
        self.assertEqual(by_number[11]["status"], "refreshed")
        self.assertEqual(by_number[10]["status"], "deferred-batch-cap")


if __name__ == "__main__":
    unittest.main()
