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
<details>
<summary>简体中文</summary>

### 摘要
这是中文摘要，说明动机与做法。

### 验证
- `node tools/verify-governance.mjs` 通过。

</details>

## Summary

English summary explaining the motivation and approach.

## Tracking

Closes #123

## Verification

- [x] unit tests pass
- [ ] manual check done
"""

REPO = "sovoyf999/pi-desktop"


class PrGovernanceTests(unittest.TestCase):
    def test_valid_pr_passes(self) -> None:
        pr = {
            "title": "feat(governance): add four-lane label controller",
            "body": VALID_BODY,
        }
        self.assertEqual(pg.validate_pr(pr, REPO), [])

    def test_title_must_be_english_conventional(self) -> None:
        errors = pg.validate_pr(
            {"title": "feat: 添加四泳道控制器", "body": VALID_BODY},
            REPO,
        )
        self.assertTrue(any("英文" in e or "Conventional" in e for e in errors))
        errors = pg.validate_pr(
            {"title": "update things", "body": VALID_BODY},
            REPO,
        )
        self.assertTrue(any("Conventional" in e for e in errors))

    def test_legacy_chinese_heading_is_rejected(self) -> None:
        body = VALID_BODY.replace(
            "<details>\n<summary>简体中文</summary>\n\n### 摘要\n这是中文摘要，说明动机与做法。\n\n"
            "### 验证\n- `node tools/verify-governance.mjs` 通过。\n\n</details>",
            "## 简体中文\n\n这是中文摘要，说明动机与做法。",
        )
        self.assertIn("## 简体中文", body)
        errors = pg.validate_pr({"title": "fix: repair something", "body": body}, REPO)
        self.assertTrue(any("已废弃" in e for e in errors), errors)

    def test_collapsible_chinese_summary_must_be_top_and_non_empty(self) -> None:
        body = VALID_BODY.replace(
            "<details>\n<summary>简体中文</summary>", "<details>\n<summary>中文</summary>"
        )
        errors = pg.validate_pr({"title": "fix: repair something", "body": body}, REPO)
        self.assertTrue(any("details" in e for e in errors), errors)

        body = VALID_BODY.replace(
            "### 摘要\n这是中文摘要，说明动机与做法。\n\n### 验证\n- `node tools/verify-governance.mjs` 通过。\n",
            "",
        )
        errors = pg.validate_pr({"title": "fix: repair something", "body": body}, REPO)
        self.assertTrue(any("简体中文" in e for e in errors), errors)

        body = VALID_BODY.replace(
            "### 摘要\n这是中文摘要，说明动机与做法。\n\n### 验证\n- `node tools/verify-governance.mjs` 通过。\n",
            "English only summary.\n",
        )
        errors = pg.validate_pr({"title": "fix: repair something", "body": body}, REPO)
        self.assertTrue(any("中文" in e for e in errors), errors)

        # 折叠块必须位于正文顶部：前面放一段文字就不再是顶部摘要
        body = "Some preamble.\n\n" + VALID_BODY
        errors = pg.validate_pr({"title": "fix: repair something", "body": body}, REPO)
        self.assertTrue(any("顶部" in e for e in errors), errors)

    def test_summary_verification_and_tracking_are_required(self) -> None:
        body = VALID_BODY.replace("Closes #123", "Tracking: none")
        self.assertEqual(pg.validate_pr({"title": "fix: repair something", "body": body}, REPO), [])

        body = VALID_BODY.replace("- [x] unit tests pass\n- [ ] manual check done\n", "")
        errors = pg.validate_pr({"title": "fix: repair something", "body": body}, REPO)
        self.assertTrue(any("Verification" in e for e in errors), errors)

        body = VALID_BODY.replace("English summary explaining the motivation and approach.", "")
        errors = pg.validate_pr({"title": "fix: repair something", "body": body}, REPO)
        self.assertTrue(any("Summary" in e for e in errors), errors)

        body = VALID_BODY.replace("Closes #123", "Refs: #123")
        self.assertEqual(pg.validate_pr({"title": "fix: repair something", "body": body}, REPO), [])

    def test_tracking_rejects_malformed_reference(self) -> None:
        body = VALID_BODY.replace("Closes #123", "Tracking: #123")
        errors = pg.validate_pr({"title": "fix: repair something", "body": body}, REPO)
        self.assertTrue(any("Tracking" in e for e in errors), errors)

        body = VALID_BODY.replace("## Tracking\n\nCloses #123\n", "")
        errors = pg.validate_pr({"title": "fix: repair something", "body": body}, REPO)
        self.assertTrue(any("Tracking" in e for e in errors), errors)

    def test_legacy_related_issues_section_still_accepted(self) -> None:
        body = VALID_BODY.replace("## Tracking", "## Related Issues")
        self.assertEqual(pg.validate_pr({"title": "fix: repair something", "body": body}, REPO), [])

    def test_related_issue_url_must_be_same_repo(self) -> None:
        body = VALID_BODY.replace(
            "Closes #123", "Closes https://github.com/other/repo/issues/9"
        ).replace("## Tracking", "## Related Issues")
        errors = pg.validate_pr({"title": "fix: repair something", "body": body}, REPO)
        self.assertTrue(any("Related Issues" in e for e in errors), errors)
        body = VALID_BODY.replace(
            "Closes #123",
            "Closes https://github.com/sovoyf999/pi-desktop/issues/9",
        ).replace("## Tracking", "## Related Issues")
        self.assertEqual(pg.validate_pr({"title": "fix: repair something", "body": body}, REPO), [])


if __name__ == "__main__":
    unittest.main()
