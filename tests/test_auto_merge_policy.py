"""Unit tests for scripts/auto_merge_policy.py."""
from __future__ import annotations

import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from scripts import auto_merge_policy as amp


def _base_payload(**overrides: object) -> dict[str, object]:
    payload: dict[str, object] = {
        "base_ref": "main",
        "is_cross_repository": False,
        "is_draft": False,
        "auto_merge_enabled": False,
        "labels": [],
        "blocking_refs": [],
        "changed_files": ["docs/guide.md"],
    }
    payload.update(overrides)
    return payload


class AutoMergePolicyTests(unittest.TestCase):
    def test_eligible_same_repo_pr_enables_auto_merge(self) -> None:
        out = amp.evaluate(_base_payload())
        self.assertEqual(out["action"], "enable")
        self.assertTrue(out["eligible"])

    def test_already_enabled_eligible_pr_is_noop(self) -> None:
        out = amp.evaluate(_base_payload(auto_merge_enabled=True))
        self.assertEqual(out["action"], "noop")
        self.assertTrue(out["eligible"])

    def test_fork_draft_and_non_main_are_rejected(self) -> None:
        for kw in (
            {"is_cross_repository": True},
            {"is_draft": True},
            {"base_ref": "release/0.2"},
        ):
            out = amp.evaluate(_base_payload(**kw))
            self.assertEqual(out["action"], "noop")
            self.assertFalse(out["eligible"])

    def test_blocking_label_revokes_existing_auto_merge(self) -> None:
        out = amp.evaluate(
            _base_payload(auto_merge_enabled=True, labels=["status:blocked"])
        )
        self.assertEqual(out["action"], "disable")
        self.assertFalse(out["eligible"])

    def test_protected_path_is_rejected_and_revoked(self) -> None:
        for protected in (
            ".github/workflows/ci.yml",
            "scripts/ci_router.py",
            "permission-extension.js",
            "pi-app/src/main/jni/pty.c",
            "AGENTS.md",
        ):
            out = amp.evaluate(
                _base_payload(auto_merge_enabled=True, changed_files=[protected])
            )
            self.assertEqual(out["action"], "disable", protected)
            self.assertFalse(out["eligible"], protected)

    def test_unresolved_blocker_is_rejected(self) -> None:
        out = amp.evaluate(
            _base_payload(blocking_refs=[{"number": 42, "state": "open"}])
        )
        self.assertEqual(out["action"], "noop")
        self.assertFalse(out["eligible"])
        self.assertIn("#42", out["reason"])

    def test_closed_blocker_is_allowed(self) -> None:
        out = amp.evaluate(
            _base_payload(blocking_refs=[{"number": 42, "state": "closed"}])
        )
        self.assertEqual(out["action"], "enable")
        self.assertTrue(out["eligible"])

    def test_empty_changed_files_fails_closed(self) -> None:
        out = amp.evaluate(_base_payload(changed_files=[]))
        self.assertEqual(out["action"], "noop")
        self.assertFalse(out["eligible"])

    def test_parse_blocking_refs(self) -> None:
        refs = amp.parse_blocking_refs("Blocked by #12\nDepends on #34 and blocked by #12.")
        self.assertEqual(refs, [12, 34])


if __name__ == "__main__":
    unittest.main()
