"""Unit tests for scripts/ci_router.py (Docs Fast-Path + fail-closed routing)."""
from __future__ import annotations

import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from scripts import ci_router as r  # noqa: E402


class ClassifyTests(unittest.TestCase):
    def test_documentation_paths_are_docs(self) -> None:
        for p in [
            "README.md",
            "README.en.md",
            "CHANGELOG.md",
            "AGENTS.md",
            "SECURITY.md",
            "THIRD-PARTY.md",
            "LICENSE",
            "CONTRIBUTING.md",
            "GOVERNANCE.md",
            "CODE_OF_CONDUCT.md",
            "SUPPORT.md",
            "docs/governance/LABELS.md",
            "docs/adr/0002-something.md",
            ".github/PULL_REQUEST_TEMPLATE.md",
            ".github/ISSUE_TEMPLATE/bug_report.yml",
            ".github/tavern-experts.md",
        ]:
            self.assertEqual(r.classify(p), "doc", p)

    def test_code_and_unknown_paths_are_full(self) -> None:
        for p in [
            "pi-app/src/main/assets/app.js",
            "pi-app/src/main/java/dev/pidesktop/PiService.java",
            "permission-extension.js",
            "package.json",
            "scripts/ci_router.py",
            "tools/verify-governance.mjs",
            "tests/test_ci_router.py",
            "ssot/manifest.json",
            ".github/workflows/ci.yml",
            ".github/CODEOWNERS",
            "gradle/wrapper/gradle-wrapper.properties",
            "some/new/unknown.txt",
            "assets/logo.png",
        ]:
            self.assertEqual(r.classify(p), "full", p)


class RouteTests(unittest.TestCase):
    def test_docs_only_pr_skips_heavy_lane(self) -> None:
        out = r.route(["README.md", "docs/adr/0002-x.md"], "pull_request")
        self.assertEqual(out["mode"], "docs")
        self.assertFalse(out["run_heavy"])
        self.assertEqual(len(out["docs"]), 2)

    def test_code_pr_runs_full_lane(self) -> None:
        out = r.route(["README.md", "pi-app/src/main/assets/app.js"], "pull_request")
        self.assertEqual(out["mode"], "full")
        self.assertTrue(out["run_heavy"])
        self.assertIn("pi-app/src/main/assets/app.js", out["full_paths"])

    def test_unknown_path_is_fail_closed(self) -> None:
        out = r.route(["totally/unclassified/file.bin"], "pull_request")
        self.assertEqual(out["mode"], "full")
        self.assertTrue(out["run_heavy"])

    def test_main_push_and_merge_group_are_always_full(self) -> None:
        for event in ("push", "merge_group", "workflow_dispatch", "schedule"):
            out = r.route(["README.md"], event, "refs/heads/main")
            self.assertEqual(out["mode"], "full", event)
            self.assertTrue(out["run_heavy"], event)

    def test_empty_change_set_is_fail_closed(self) -> None:
        out = r.route([], "pull_request")
        self.assertEqual(out["mode"], "full")
        self.assertTrue(out["run_heavy"])

    def test_router_inputs_always_full(self) -> None:
        out = r.route(["scripts/ci_router.py"], "pull_request")
        self.assertEqual(out["mode"], "full")
        self.assertTrue(out["run_heavy"])
        out = r.route([".github/workflows/ci.yml"], "pull_request")
        self.assertEqual(out["mode"], "full")


if __name__ == "__main__":
    unittest.main()
