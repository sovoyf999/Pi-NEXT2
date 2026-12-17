"""Unit tests for scripts/pr_governance.py."""
from __future__ import annotations

import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from scripts import pr_governance as pg  # noqa: E402

VALID_BODY = """\
## 简体中文

这是中文摘要，说明动机与做法。

## Summary

English summary explaining the motivation and approach.

## Related Issues

Closes #123

## Verification

- [x] unit tests pass
- [ ] manual check done
"""


class PrGovernanceTests(unittest.TestCase):
    def test_valid_pr_passes(self) -> None:
        pr = {
            "title": "feat(governance): add four-lane label controller",
            "body": VALID_BODY,
        }
        self.assertEqual(pg.validate_pr(pr, "sovoyf999/pi-desktop"), [])

    def test_title_must_be_english_conventional(self) -> None:
        errors = pg.validate_pr(
            {"title": "feat: 添加四泳道控制器", "body": VALID_BODY},
            "sovoyf999/pi-desktop",
        )
        self.assertTrue(any("英文" in e or "Conventional" in e for e in errors))
        errors = pg.validate_pr(
            {"title": "update things", "body": VALID_BODY},
            "sovoyf999/pi-desktop",
        )
        self.assertTrue(any("Conventional" in e for e in errors))

    def test_chinese_summary_must_be_top_and_non_empty(self) -> None:
        body = VALID_BODY.replace("## 简体中文", "## Summary")
        errors = pg.validate_pr(
            {"title": "fix: repair something", "body": body},
            "sovoyf999/pi-desktop",
        )
        self.assertTrue(any("简体中文" in e for e in errors))
        body = VALID_BODY.replace("这是中文摘要，说明动机与做法。", "")
        errors = pg.validate_pr(
            {"title": "fix: repair something", "body": body},
            "sovoyf999/pi-desktop",
        )
        self.assertTrue(any("简体中文" in e for e in errors))

    def test_summary_verification_and_related_issue_are_required(self) -> None:
        body = """\
## 简体中文

中文摘要。

## Summary

English summary.

## Verification

- [x] tests pass

## Related Issues

N/A
"""
        errors = pg.validate_pr(
            {"title": "fix: repair something", "body": body},
            "sovoyf999/pi-desktop",
        )
        self.assertTrue(any("Related Issues" in e for e in errors))
        body = VALID_BODY.replace("- [x] unit tests pass\n- [ ] manual check done\n", "")
        errors = pg.validate_pr(
            {"title": "fix: repair something", "body": body},
            "sovoyf999/pi-desktop",
        )
        self.assertTrue(any("Verification" in e for e in errors))
        body = VALID_BODY.replace("English summary explaining the motivation and approach.", "")
        errors = pg.validate_pr(
            {"title": "fix: repair something", "body": body},
            "sovoyf999/pi-desktop",
        )
        self.assertTrue(any("Summary" in e for e in errors))

    def test_related_issue_url_must_be_same_repo(self) -> None:
        body = VALID_BODY.replace(
            "Closes #123", "Closes https://github.com/other/repo/issues/9"
        )
        errors = pg.validate_pr(
            {"title": "fix: repair something", "body": body},
            "sovoyf999/pi-desktop",
        )
        self.assertTrue(any("Related Issues" in e for e in errors))
        body = VALID_BODY.replace(
            "Closes #123",
            "Closes https://github.com/sovoyf999/pi-desktop/issues/9",
        )
        self.assertEqual(
            pg.validate_pr({"title": "fix: repair something", "body": body}, "sovoyf999/pi-desktop"),
            [],
        )


if __name__ == "__main__":
    unittest.main()
