#!/usr/bin/env python3
"""Delete a merged PR's temporary branch, skipping protected branch names.

Runs after ``pull_request: closed``; skips non-merged PRs, fork branches, the
repository's default branch, ``main``/``master``, ``release/*`` and ``spike/*``.
Python 3.11+ standard library only (urllib.request).
"""
from __future__ import annotations

import fnmatch
import json
import os
import sys
import urllib.error
import urllib.parse
import urllib.request

SKIP_PATTERNS = ("release/*", "spike/*")
SKIP_EXACT = {"main", "master"}


def should_skip_branch(branch: str, default_branch: str = "main") -> bool:
    branch = (branch or "").strip()
    if not branch:
        return True
    if branch in SKIP_EXACT or branch == default_branch:
        return True
    if branch.startswith("/") or ".." in branch.split("/"):
        return True
    return any(fnmatch.fnmatch(branch, pattern) for pattern in SKIP_PATTERNS)


class BranchDeleter:
    def __init__(self, repo: str, token: str, api_url: str = "https://api.github.com"):
        self.repo = repo
        self.token = token
        self.api_url = api_url.rstrip("/")

    def delete_branch(self, branch: str) -> tuple[bool, str]:
        path = f"/repos/{self.repo}/git/refs/heads/{urllib.parse.quote(branch, safe='/')}"
        headers = {
            "Accept": "application/vnd.github+json",
            "Authorization": f"Bearer {self.token}",
            "X-GitHub-Api-Version": "2022-11-28",
            "User-Agent": "pi-desktop-pr-cleanup",
        }
        request = urllib.request.Request(self.api_url + path, headers=headers, method="DELETE")
        try:
            with urllib.request.urlopen(request, timeout=30) as response:
                del response
            return True, "deleted"
        except urllib.error.HTTPError as exc:
            if exc.code in (404, 422):
                return False, f"HTTP {exc.code} (already gone or protected)"
            body = exc.read().decode("utf-8", "replace")[:300]
            raise RuntimeError(f"DELETE {path} -> HTTP {exc.code}: {body}") from exc


def main(argv: list[str] | None = None) -> int:
    del argv
    event_path = os.environ.get("GITHUB_EVENT_PATH", "")
    if not event_path or not os.path.isfile(event_path):
        print("pr_cleanup: GITHUB_EVENT_PATH not found; nothing to do")
        return 0
    with open(event_path, encoding="utf-8") as fh:
        event = json.load(fh)
    pr = event.get("pull_request") or {}
    if event.get("action") != "closed" or not pr.get("merged"):
        print("pr_cleanup: PR not merged; skipping")
        return 0
    repo = (event.get("repository") or {}).get("full_name") or os.environ.get("GITHUB_REPOSITORY", "")
    default_branch = (event.get("repository") or {}).get("default_branch") or "main"
    head = pr.get("head") or {}
    branch = head.get("ref") or ""
    head_repo = (head.get("repo") or {}).get("full_name")
    if head_repo and head_repo != repo:
        print(f"pr_cleanup: fork branch {head_repo}:{branch} not deleted")
        return 0
    if should_skip_branch(branch, default_branch):
        print(f"pr_cleanup: protected branch skipped: {branch}")
        return 0
    token = os.environ.get("GITHUB_TOKEN", "")
    if not repo or not token:
        print("pr_cleanup: GITHUB_REPOSITORY and GITHUB_TOKEN are required", file=sys.stderr)
        return 2
    deleter = BranchDeleter(
        repo, token, os.environ.get("GITHUB_API_URL") or "https://api.github.com"
    )
    deleted, reason = deleter.delete_branch(branch)
    print(f"pr_cleanup: {branch}: {reason}")
    return 0 if (deleted or "already gone" in reason or "protected" in reason) else 1


if __name__ == "__main__":
    raise SystemExit(main())
