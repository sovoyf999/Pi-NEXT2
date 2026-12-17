"""Unit tests for scripts/sync_agent_labels.py (Python standard library only)."""
from __future__ import annotations

import copy
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from scripts import sync_agent_labels as sal  # noqa: E402


class FakeAPI:
    """In-memory stand-in with the same surface as GitHubAPI."""

    def __init__(self, issues: dict[int, list[str]] | None = None):
        self.issues: dict[int, dict] = {}
        for number, labels in (issues or {}).items():
            self.issues[int(number)] = {
                "number": int(number),
                "state": "open",
                "labels": [{"name": name} for name in labels],
            }
        self.comments: dict[int, list[str]] = {}
        self.calls: list[tuple] = []

    def get_issue(self, number: int) -> dict:
        issue = self.issues.get(int(number))
        if issue is None:
            raise sal.GitHubAPIError(f"issue #{number} not found")
        return copy.deepcopy(issue)

    def get_pull(self, number: int) -> dict:
        return {"number": int(number), "title": "", "body": "", "head": {"ref": ""}}

    def list_comments(self, number: int, per_page: int = 30) -> list[dict]:
        del per_page
        return [{"body": body} for body in self.comments.get(int(number), [])]

    def add_labels(self, number: int, labels: list[str]) -> None:
        labels = list(labels)
        self.calls.append(("add", int(number), tuple(labels)))
        issue = self.issues[int(number)]
        existing = {item["name"] for item in issue["labels"]}
        for name in labels:
            if name not in existing:
                issue["labels"].append({"name": name})
                existing.add(name)

    def remove_label(self, number: int, label: str) -> None:
        self.calls.append(("remove", int(number), label))
        issue = self.issues[int(number)]
        issue["labels"] = [item for item in issue["labels"] if item["name"] != label]

    def create_comment(self, number: int, body: str) -> None:
        self.calls.append(("comment", int(number), body))
        self.comments.setdefault(int(number), []).append(body)

    def labels(self, number: int) -> set[str]:
        return {item["name"] for item in self.issues[int(number)]["labels"]}


def pr_event(action: str, body: str = "", title: str = "feat: test", branch: str = "feat/x") -> dict:
    return {
        "action": action,
        "number": 50,
        "repository": {"full_name": "sovoyf999/pi-desktop"},
        "sender": {"login": "alice"},
        "pull_request": {
            "number": 50,
            "title": title,
            "body": body,
            "labels": [],
            "user": {"login": "alice"},
            "head": {"ref": branch},
        },
    }


def comment_event(
    number: int,
    body: str,
    association: str = "OWNER",
    login: str = "alice",
    issue_labels: list[str] | None = None,
) -> dict:
    return {
        "action": "created",
        "issue": {
            "number": number,
            "labels": [{"name": name} for name in (issue_labels or [])],
        },
        "comment": {
            "body": body,
            "author_association": association,
            "user": {"login": login},
        },
    }


class WhitelistTests(unittest.TestCase):
    def test_protected_labels_are_never_modified(self) -> None:
        for protected in (
            "human:architecture",
            "agent:ready",
            "stage0-break-glass",
            "track:no-seed",
        ):
            with self.assertRaises(sal.ProtectedLabelError):
                sal.validate_label_changes(add=[protected])
            with self.assertRaises(sal.ProtectedLabelError):
                sal.validate_label_changes(remove=[protected])

        api = FakeAPI({1: ["agent:ready"]})
        controller = sal.LabelController(api)
        with self.assertRaises(sal.ProtectedLabelError):
            controller.change_labels(1, add=["human:architecture"])
        with self.assertRaises(sal.ProtectedLabelError):
            controller.change_labels(1, remove=["agent:ready"])
        self.assertEqual(api.calls, [])
        self.assertEqual(api.labels(1), {"agent:ready"})

    def test_whitelist_allows_only_status_and_lane_labels(self) -> None:
        expected = {
            "status:in-progress",
            "status:blocked",
            "lane:agent-1",
            "lane:agent-2",
            "lane:agent-3",
            "lane:agent-4",
        }
        self.assertEqual(set(sal.ALLOWED_LABELS), expected)
        sal.validate_label_changes(
            add=["lane:agent-4", "status:in-progress"],
            remove=["status:blocked"],
        )


class MutexTests(unittest.TestCase):
    def test_different_lane_cannot_steal_in_progress_issue(self) -> None:
        api = FakeAPI({7: ["lane:agent-1", "status:in-progress"]})
        controller = sal.LabelController(api)
        result = controller.claim(7, "lane:agent-2", diagnostic_target=70)
        self.assertFalse(result["ok"])
        self.assertEqual(result["reason"], "locked")
        self.assertEqual(api.labels(7), {"lane:agent-1", "status:in-progress"})
        self.assertEqual(len(api.comments.get(70, [])), 1)
        self.assertIn("lane:agent-1", api.comments[70][0])
        self.assertIn("拒绝覆盖", api.comments[70][0])

    def test_duplicate_conflict_comment_is_deduplicated(self) -> None:
        api = FakeAPI({7: ["lane:agent-1", "status:in-progress"]})
        controller = sal.LabelController(api)
        controller.claim(7, "lane:agent-2", diagnostic_target=70)
        controller.claim(7, "lane:agent-2", diagnostic_target=70)
        controller.claim(7, "lane:agent-2", diagnostic_target=70)
        self.assertEqual(len(api.comments.get(70, [])), 1)

    def test_same_lane_claim_is_idempotent(self) -> None:
        api = FakeAPI({8: ["lane:agent-2", "status:in-progress"]})
        controller = sal.LabelController(api)
        result = controller.claim(8, "lane:agent-2")
        self.assertTrue(result["ok"])
        self.assertEqual(result["added"], [])
        self.assertEqual(result["removed"], [])
        self.assertEqual(api.calls, [])


class ProtectionTests(unittest.TestCase):
    def test_human_architecture_without_agent_ready_is_refused(self) -> None:
        api = FakeAPI({9: ["human:architecture"]})
        controller = sal.LabelController(api)
        result = controller.claim(9, "lane:agent-2", diagnostic_target=90)
        self.assertFalse(result["ok"])
        self.assertEqual(result["reason"], "protected")
        self.assertEqual(api.labels(9), {"human:architecture"})
        self.assertEqual(len(api.comments.get(90, [])), 1)
        self.assertIn("agent:ready", api.comments[90][0])

    def test_human_architecture_with_agent_ready_can_be_claimed(self) -> None:
        api = FakeAPI({10: ["human:architecture", "agent:ready"]})
        controller = sal.LabelController(api)
        result = controller.claim(10, "lane:agent-3")
        self.assertTrue(result["ok"])
        self.assertEqual(
            api.labels(10),
            {"human:architecture", "agent:ready", "lane:agent-3", "status:in-progress"},
        )


class ReleaseTests(unittest.TestCase):
    def test_closed_pr_releases_status_and_lane(self) -> None:
        api = FakeAPI({15: ["lane:agent-2", "status:in-progress", "status:blocked"]})
        event = pr_event("closed", body="Closes #15\nLane: agent-2", branch="agent-2/fix")
        result = sal.handle_pull_request(api, event)
        self.assertEqual(result["refs"], [15])
        self.assertEqual(api.labels(15), set())

    def test_unclaim_slash_command_releases_all_locks(self) -> None:
        api = FakeAPI({16: ["lane:agent-3", "status:in-progress", "status:blocked"]})
        result = sal.handle_issue_comment(api, comment_event(16, "/unclaim"))
        self.assertEqual(result["command"], "unclaim")
        self.assertEqual(api.labels(16), set())


class SlashCommandPermissionTests(unittest.TestCase):
    def test_unauthorized_association_is_ignored(self) -> None:
        api = FakeAPI({20: ["agent:ready"]})
        for association in ("CONTRIBUTOR", "NONE", "FIRST_TIME_CONTRIBUTOR", ""):
            result = sal.handle_issue_comment(
                api,
                comment_event(20, "/claim lane:agent-2", association=association, login="bob"),
            )
            self.assertEqual(result, {"skipped": "unauthorized"})
        self.assertEqual(api.labels(20), {"agent:ready"})
        self.assertEqual(api.calls, [])

    def test_bot_accounts_are_ignored_even_with_privileged_association(self) -> None:
        api = FakeAPI({21: ["agent:ready"]})
        for login in ("github-actions[bot]", "renovate[bot]", "dependabot[bot]"):
            result = sal.handle_issue_comment(
                api,
                comment_event(21, "/claim lane:agent-2", association="OWNER", login=login),
            )
            self.assertEqual(result, {"skipped": "unauthorized"})
        self.assertEqual(api.labels(21), {"agent:ready"})
        self.assertEqual(api.calls, [])

    def test_owner_claim_and_collaborator_block(self) -> None:
        api = FakeAPI({22: ["agent:ready"]})
        result = sal.handle_issue_comment(
            api,
            comment_event(22, "/claim lane:agent-2", association="OWNER", login="owner"),
        )
        self.assertTrue(result["result"]["ok"])
        self.assertEqual(api.labels(22), {"agent:ready", "lane:agent-2", "status:in-progress"})

        result = sal.handle_issue_comment(
            api,
            comment_event(
                22,
                "/blocked",
                association="COLLABORATOR",
                login="collab",
                issue_labels=["agent:ready", "lane:agent-2", "status:in-progress"],
            ),
        )
        self.assertTrue(result["result"]["ok"])
        self.assertEqual(api.labels(22), {"agent:ready", "lane:agent-2", "status:blocked"})

    def test_member_unclaim_is_allowed(self) -> None:
        api = FakeAPI({23: ["lane:agent-4", "status:in-progress"]})
        result = sal.handle_issue_comment(
            api,
            comment_event(23, "/unclaim", association="MEMBER", login="member"),
        )
        self.assertEqual(result["command"], "unclaim")
        self.assertEqual(api.labels(23), set())


class PullRequestEventTests(unittest.TestCase):
    def test_opened_pr_claims_referenced_issue(self) -> None:
        api = FakeAPI({30: ["agent:ready"]})
        event = pr_event("opened", body="Refs #30\nLane: agent-2", branch="feat/something")
        result = sal.handle_pull_request(api, event)
        self.assertEqual(result["refs"], [30])
        self.assertTrue(result["claimed"][0]["ok"])
        self.assertEqual(api.labels(30), {"agent:ready", "lane:agent-2", "status:in-progress"})

    def test_status_blocked_marks_issue_blocked(self) -> None:
        api = FakeAPI({31: ["agent:ready"]})
        event = pr_event(
            "opened",
            body="Fixes #31\nLane: agent-3\nStatus: blocked",
            branch="feat/x",
        )
        result = sal.handle_pull_request(api, event)
        self.assertTrue(result["blocked"][0]["ok"])
        self.assertEqual(api.labels(31), {"agent:ready", "lane:agent-3", "status:blocked"})

    def test_converted_to_draft_blocks_with_branch_lane(self) -> None:
        api = FakeAPI({32: ["agent:ready"]})
        event = pr_event("converted_to_draft", body="Part of #32", branch="agent-4/foo")
        result = sal.handle_pull_request(api, event)
        self.assertTrue(result["blocked"][0]["ok"])
        self.assertEqual(api.labels(32), {"agent:ready", "lane:agent-4", "status:blocked"})

    def test_bot_sender_is_skipped(self) -> None:
        api = FakeAPI({33: ["agent:ready"]})
        event = pr_event("opened", body="Refs #33\nLane: agent-2")
        event["sender"]["login"] = "github-actions[bot]"
        result = sal.handle_pull_request(api, event)
        self.assertEqual(result, {"skipped": "bot"})
        self.assertEqual(api.labels(33), {"agent:ready"})


class ParserTests(unittest.TestCase):
    def test_issue_ref_keywords_and_urls_are_same_repo_only(self) -> None:
        body = (
            "Refs #1\n"
            "Closes #2, and #3\n"
            "Fixes https://github.com/sovoyf999/pi-desktop/issues/4\n"
            "Part of https://github.com/other/repo/issues/99\n"
            "Relates to #5\n"
            "https://github.com/sovoyf999/pi-desktop/issues/6\n"
        )
        self.assertEqual(
            sal.parse_issue_refs(body, "sovoyf999/pi-desktop"),
            [1, 2, 3, 4, 5, 6],
        )

    def test_lane_parsing_from_text_and_branch(self) -> None:
        self.assertEqual(sal.parse_lane("Lane: agent-2"), "lane:agent-2")
        self.assertEqual(sal.parse_lane("Claim: agent-1"), "lane:agent-1")
        self.assertEqual(sal.parse_lane("lane:agent-4"), "lane:agent-4")
        self.assertEqual(sal.parse_lane("no lane", "agent/3-fix"), "lane:agent-3")
        self.assertEqual(sal.parse_lane("no lane", "feat/agent-2-x"), "lane:agent-2")
        self.assertIsNone(sal.parse_lane("no lane", "feat/no-lane"))
        self.assertIsNone(sal.parse_lane("Lane: agent-5"))

    def test_blocked_and_slash_command_parsing(self) -> None:
        self.assertTrue(sal.parse_blocked("Status: blocked"))
        self.assertTrue(sal.parse_blocked("status:blocked"))
        self.assertFalse(sal.parse_blocked("Status: ready"))
        self.assertEqual(sal.parse_slash_command("/claim lane:agent-2"), ("claim", "lane:agent-2"))
        self.assertEqual(sal.parse_slash_command("  /claim  "), ("claim", None))
        self.assertEqual(sal.parse_slash_command("/blocked"), ("blocked", None))
        self.assertEqual(sal.parse_slash_command("/unclaim"), ("unclaim", None))
        self.assertIsNone(sal.parse_slash_command("please claim"))
        self.assertIsNone(sal.parse_slash_command("/claim lane:agent-9"))


if __name__ == "__main__":
    unittest.main()
