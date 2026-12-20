"""Unit tests for scripts/sync_issue_checklist.py."""
from __future__ import annotations

import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from scripts import sync_issue_checklist as sic  # noqa: E402


class FakeChecklistAPI:
    def __init__(self, bodies: dict[int, str]):
        self.issues = {number: {"body": body} for number, body in bodies.items()}
        self.updated: list[tuple[int, str]] = []

    def get_issue(self, number: int) -> dict:
        return {"body": self.issues[number]["body"]}

    def update_issue_body(self, number: int, body: str) -> None:
        self.updated.append((number, body))
        self.issues[number]["body"] = body


class ChecklistTests(unittest.TestCase):
    def test_parse_check_done_checklist_directives(self) -> None:
        body = (
            "Check: #1 first item\n"
            "Done: #2 second item\n"
            "checklist: #3 third item\n"
        )
        self.assertEqual(
            sic.parse_directives(body),
            [(1, "first item"), (2, "second item"), (3, "third item")],
        )

    def test_toggles_first_matching_unchecked_line_only(self) -> None:
        issue_body = (
            "## Tasks\n"
            "- [x] done item\n"
            "- [ ] add tests\n"
            "- [ ] add tests again\n"
        )
        index = sic.find_unchecked_line(issue_body, "add tests")
        self.assertEqual(index, 2)
        new_body, changed = sic.toggle_task_line(issue_body, index)
        self.assertTrue(changed)
        self.assertIn("- [x] add tests\n- [ ] add tests again", new_body)

    def test_skips_html_comment_metadata_blocks(self) -> None:
        issue_body = (
            "<!-- pi-governance-meta\n"
            "- [ ] hidden checklist item\n"
            "-->\n"
            "- [ ] visible checklist item\n"
        )
        self.assertEqual(sic.find_unchecked_line(issue_body, "hidden"), -1)
        self.assertEqual(sic.find_unchecked_line(issue_body, "visible"), 3)

    def test_apply_updates_reports_matches_and_no_match(self) -> None:
        api = FakeChecklistAPI({1: "- [ ] add tests\n- [ ] docs\n"})
        results = sic.apply_updates(
            api, "Check: #1 add tests\nChecklist: #1 missing keyword\n"
        )
        self.assertEqual(results[0]["status"], "updated")
        self.assertEqual(results[1]["status"], "no-match")
        self.assertEqual(api.updated[0][0], 1)
        self.assertIn("- [x] add tests", api.issues[1]["body"])


if __name__ == "__main__":
    unittest.main()
