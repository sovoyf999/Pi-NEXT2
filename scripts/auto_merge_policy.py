#!/usr/bin/env python3
"""Fail-closed auto-merge eligibility policy (Python 3.11+ stdlib, zero deps).

Evaluates whether a same-repository pull request targeting ``main`` is eligible
for squash auto-merge, following the control-plane safety boundary:

  * Fork PRs, draft PRs, and PRs targeting non-``main`` branches are rejected.
  * PRs carrying blocking or high-risk labels (``status:blocked``,
    ``human:architecture``, ``stage0-break-glass``, ``review:security``,
    ``impact:breaking``, ``allow-core-edit``, ``allow-gate-edit``) are rejected.
  * PRs with declared open/unknown blockers (``Blocked by #N`` /
    ``Depends on #N``) are rejected.
  * PRs touching protected control-plane or trust-boundary paths are rejected
    so they always receive explicit human merge approval.

Outputs JSON: ``{"action": "enable"|"disable"|"noop", "eligible": bool, "reason": str}``.
"""
from __future__ import annotations

import json
import os
import re
import sys
from typing import Any

BLOCKING_LABELS: frozenset[str] = frozenset(
    {
        "status:blocked",
        "human:architecture",
        "stage0-break-glass",
        "review:security",
        "impact:breaking",
        "allow-core-edit",
        "allow-gate-edit",
    }
)

PROTECTED_PATH_PREFIXES: tuple[str, ...] = (
    ".github/workflows/",
    ".github/actions/",
    "scripts/",
    "pi-app/src/main/jni/",
)

PROTECTED_EXACT_PATHS: frozenset[str] = frozenset(
    {
        ".github/CODEOWNERS",
        ".github/dependabot.yml",
        ".pi/gate.json",
        ".pi/board.md",
        "AGENTS.md",
        "SECURITY.md",
        "permission-extension.js",
        "pi-app/src/main/assets/pi-permission.js",
        "tools/check-anti-tamper.mjs",
        "tools/frozen-manifest.json",
        "tools/verify-governance.mjs",
        "tools/verify-pr-governance.mjs",
    }
)

BLOCKER_RE = re.compile(
    r"(?i)\b(?:blocked\s+by|depends\s+on)\s+#(\d+)\b"
)


def parse_blocking_refs(body: str) -> list[int]:
    """Extract unique issue/PR numbers declared as blockers in the PR body."""
    seen: set[int] = set()
    ordered: list[int] = []
    for match in BLOCKER_RE.finditer(body or ""):
        num = int(match.group(1))
        if num not in seen:
            seen.add(num)
            ordered.append(num)
    return ordered


def is_protected_path(path: str) -> bool:
    """Return True if ``path`` belongs to the protected control-plane or core boundary."""
    p = path.strip()
    while p.startswith("./"):
        p = p[2:]
    if not p:
        return True
    if p in PROTECTED_EXACT_PATHS:
        return True
    return any(p.startswith(prefix) for prefix in PROTECTED_PATH_PREFIXES)


def evaluate(payload: dict[str, Any]) -> dict[str, Any]:
    """Evaluate auto-merge eligibility and return the desired state transition."""
    auto_enabled = bool(payload.get("auto_merge_enabled", False))

    def reject(reason: str) -> dict[str, Any]:
        return {
            "action": "disable" if auto_enabled else "noop",
            "eligible": False,
            "reason": reason,
        }

    if bool(payload.get("is_cross_repository", True)):
        return reject("cross-repository fork PR")
    if str(payload.get("base_ref", "")).strip() != "main":
        return reject("base branch is not main")
    if bool(payload.get("is_draft", False)):
        return reject("PR is draft")

    labels = {str(lbl).strip() for lbl in (payload.get("labels") or []) if str(lbl).strip()}
    blocked_labels = sorted(labels & BLOCKING_LABELS)
    if blocked_labels:
        return reject(f"blocking labels present: {', '.join(blocked_labels)}")

    blocking_refs = payload.get("blocking_refs") or []
    unresolved = [
        int(item["number"])
        for item in blocking_refs
        if isinstance(item, dict) and str(item.get("state", "")).lower() != "closed"
    ]
    if unresolved:
        refs = ", ".join(f"#{n}" for n in sorted(unresolved))
        return reject(f"unresolved blockers: {refs}")

    changed_files = [str(f).strip() for f in (payload.get("changed_files") or []) if str(f).strip()]
    if not changed_files:
        return reject("empty changed_files list (fail closed)")

    protected = sorted({f for f in changed_files if is_protected_path(f)})
    if protected:
        sample = ", ".join(protected[:5])
        return reject(f"touches protected control-plane/core path(s): {sample}")

    return {
        "action": "noop" if auto_enabled else "enable",
        "eligible": True,
        "reason": "eligible same-repo PR with no blocking labels, blockers, or protected paths",
    }


def main(argv: list[str] | None = None) -> int:
    args = argv if argv is not None else sys.argv[1:]
    if "--parse-blocking-refs" in args:
        body = os.environ.get("PR_BODY", "")
        print(json.dumps(parse_blocking_refs(body)))
        return 0

    raw = os.environ.get("AUTO_MERGE_INPUT_JSON", "").strip()
    if not raw:
        raw = sys.stdin.read().strip()
    if not raw:
        print(json.dumps({"action": "noop", "eligible": False, "reason": "missing input JSON"}))
        return 2
    payload = json.loads(raw)
    result = evaluate(payload)
    print(json.dumps(result, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
