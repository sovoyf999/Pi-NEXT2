#!/usr/bin/env python3
"""PR metadata gate (Python 3.11+ standard library, zero external dependencies).

Checks, on the pull_request event payload:
  * English Conventional Commits title
  * top-of-body collapsible Simplified Chinese summary
    ``<details><summary>简体中文</summary>...</details>`` followed by an English main body
  * ``## Tracking`` with exactly one of ``Closes #N`` / ``Refs: #N`` / ``Tracking: none``
    (``## Related Issues`` is still accepted as the legacy alias)
  * ``## Verification`` checkbox list

The legacy ``## 简体中文`` heading is rejected on purpose: keeping both formats would
mean the gate never proves which one is canonical (SSOT anti-drift).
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
LEGACY_CN_HEADING_RE = re.compile(r"^##\s*简体中文\s*$", re.MULTILINE)
DETAILS_BLOCK_RE = re.compile(r"<details\b[^>]*>(.*?)</details>", re.IGNORECASE | re.DOTALL)
SUMMARY_CN_RE = re.compile(
    r"<summary>\s*简体中文\s*</summary>(.*)", re.IGNORECASE | re.DOTALL
)
TRACKING_OK_RE = re.compile(
    r"^(?:Closes\s+#\d+|Refs:\s*#\d+|Tracking:\s*none)$", re.IGNORECASE
)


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


def chinese_block(body: str) -> str | None:
    """Return the top collapsible Chinese summary, or None when missing."""
    text = strip_html_comments(body or "").lstrip()
    if not text.lower().startswith("<details"):
        return None
    match = DETAILS_BLOCK_RE.match(text)
    if not match:
        return None
    inner = match.group(1)
    cn = SUMMARY_CN_RE.search(inner)
    if not cn:
        return None
    return cn.group(1).replace("</summary>", "").strip()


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
    clean = strip_html_comments(body)

    if LEGACY_CN_HEADING_RE.search(clean):
        errors.append(
            "旧的 `## 简体中文` 标题已废弃：请改用顶部 "
            "`<details><summary>简体中文</summary>...</details>` 折叠块"
        )
    else:
        cn = chinese_block(body)
        if cn is None:
            errors.append(
                "PR 正文顶部必须是 `<details><summary>简体中文</summary>...</details>` 折叠中文摘要"
            )
        elif not cn:
            errors.append("折叠块里的简体中文摘要不能为空")
        elif not CJK_RE.search(cn):
            errors.append("折叠块里的摘要必须使用中文")

    sections, order = parse_sections(body)
    summary = sections.get("Summary")
    if summary is None:
        errors.append("缺少 `## Summary` 英文摘要")
    elif not summary.strip():
        errors.append("`## Summary` 不能为空")
    elif CJK_RE.search(summary):
        errors.append("`## Summary` 必须使用英文")

    verification = sections.get("Verification")
    if verification is None:
        errors.append("缺少 `## Verification` 检查清单")
    elif not CHECKBOX_RE.search(verification):
        errors.append("`## Verification` 至少需要一条 `- [ ]` / `- [x]` 勾选清单项")

    tracking = sections.get("Tracking")
    if tracking is not None:
        value = " ".join(tracking.split())
        if not value:
            errors.append("`## Tracking` 不能为空：写 `Closes #N`、`Refs: #N` 或 `Tracking: none`")
        elif not TRACKING_OK_RE.match(value):
            errors.append(
                "`## Tracking` 只能是 `Closes #N`、`Refs: #N` 或 `Tracking: none`"
                "（不要写成 `Tracking: #N`）"
            )
    else:
        related = sections.get("Related Issues")
        if related is None:
            errors.append(
                "缺少 `## Tracking` 章节（`Closes #N` / `Refs: #N` / `Tracking: none`）"
            )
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
    print(
        "pr governance metadata OK: English conventional title, "
        "collapsible 简体中文 + Summary, Tracking, Verification checklist"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
