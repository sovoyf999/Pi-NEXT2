#!/usr/bin/env python3
"""PR metadata gate (Python 3.11+ standard library, zero external dependencies).

Checks, on the pull_request event payload:
  * English Conventional Commits title
  * top-of-body native Chinese summary (## 简体中文) followed by English Summary
  * ## Verification checkbox list
  * ## Related Issues with at least one same-repo issue reference
"""
from __future__ import annotations

import json
import os
import re
import sys
from typing import Any

TITLE_RE = re.compile(
    r"^(?:feat|fix|docs|style|refactor|perf|test|build|ci|chore|revert)"
    r"(?:\([a-z0-9._-]+\))?!?: .{2,}$"
)
HEADING_RE = re.compile(r"^##\s+(.+?)\s*$")
CHECKBOX_RE = re.compile(r"^\s*[-*]\s+\[[ xX]\]\s+\S", re.MULTILINE)
HASH_REF_RE = re.compile(r"(?<![A-Za-z0-9_])#(\d+)\b")
ISSUE_URL_RE = re.compile(
    r"https?://github\.com/([A-Za-z0-9_.-]+)/([A-Za-z0-9_.-]+)/issues/(\d+)",
    re.IGNORECASE,
)
CJK_RE = re.compile(r"[㐀-䶿一-鿿]")


def strip_html_comments(text: str) -> str:
    return re.sub(r"<!--.*?-->", "", text or "", flags=re.DOTALL)


def parse_sections(body: str) -> tuple[dict[str, str], list[str]]:
    """Return (section_name -> content, headings in order)."""
    sections: dict[str, list[str]] = {}
    order: list[str] = []
    current: str | None = None
    for line in strip_html_comments(body or "").splitlines():
        match = HEADING_RE.match(line)
        if match:
            current = match.group(1).strip()
            if current not in sections:
                sections[current] = []
                order.append(current)
        elif current is not None:
            sections[current].append(line)
    return {name: "\n".join(lines).strip() for name, lines in sections.items()}, order


def _has_issue_reference(text: str, repo: str | None) -> bool:
    if HASH_REF_RE.search(text):
        return True
    for match in ISSUE_URL_RE.finditer(text):
        if not repo:
            return True
        if f"{match.group(1)}/{match.group(2)}".lower() == repo.lower():
            return True
    return False


def validate_pr(pr: dict[str, Any], repo: str | None = None) -> list[str]:
    """Return a list of human-readable gate failures (empty means PASS)."""
    errors: list[str] = []
    title = str(pr.get("title") or "").strip()
    if not TITLE_RE.match(title):
        errors.append(
            "PR 标题不符合英文 Conventional Commits：<type>(scope): <English description>"
        )
    elif not title.isascii():
        errors.append("PR 标题必须是英文 Conventional Commits（不得含中文或非 ASCII 字符）")

    body = str(pr.get("body") or "")
    sections, order = parse_sections(body)
    if not order or order[0] != "简体中文":
        errors.append("PR 正文顶部必须首先是 `## 简体中文` 原生中文摘要")
    elif not sections.get("简体中文", "").strip():
        errors.append("`## 简体中文` 摘要不能为空")
    elif not CJK_RE.search(sections.get("简体中文", "")):
        errors.append("`## 简体中文` 摘要必须使用中文")

    summary = sections.get("Summary")
    if summary is None:
        errors.append("缺少 `## Summary` 英文摘要")
    elif not summary.strip():
        errors.append("`## Summary` 不能为空")
    elif CJK_RE.search(summary):
        errors.append("`## Summary` 必须使用英文")
    elif "简体中文" in order and "Summary" in order and order.index("简体中文") > order.index("Summary"):
        errors.append("`## 简体中文` 必须位于 `## Summary` 之前")

    verification = sections.get("Verification")
    if verification is None:
        errors.append("缺少 `## Verification` 检查清单")
    elif not CHECKBOX_RE.search(verification):
        errors.append("`## Verification` 至少需要一条 `- [ ]` / `- [x]` 勾选清单项")

    related = sections.get("Related Issues")
    if related is None:
        errors.append("缺少 `## Related Issues` 章节")
    elif not _has_issue_reference(related, repo):
        errors.append("`## Related Issues` 必须包含至少一个同仓 Issue 引用（#N 或 Issue URL）")

    return errors


def main(argv: list[str] | None = None) -> int:
    del argv
    event_path = os.environ.get("GITHUB_EVENT_PATH", "")
    pr: dict[str, Any] | None = None
    if event_path and os.path.isfile(event_path):
        try:
            with open(event_path, encoding="utf-8") as fh:
                event = json.load(fh)
            pr = event.get("pull_request") if isinstance(event, dict) else None
        except (OSError, json.JSONDecodeError) as exc:
            print(f"pr_governance: 读不了事件载荷: {exc}", file=sys.stderr)
            return 1
    if not isinstance(pr, dict):
        print("pr_governance: 无 PR 上下文，跳过")
        return 0

    repo = (
        ((pr.get("base") or {}).get("repo") or {}).get("full_name")
        or os.environ.get("GITHUB_REPOSITORY")
        or ""
    )
    errors = validate_pr(pr, repo)
    if errors:
        print("PR GOVERNANCE (metadata) FAILED:", file=sys.stderr)
        for error in errors:
            print(f"  - {error}", file=sys.stderr)
        return 1
    print("pr governance metadata OK: English conventional title, 简体中文 + Summary, Verification checklist, Related Issues")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
