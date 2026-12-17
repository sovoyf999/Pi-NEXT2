#!/usr/bin/env python3
"""Check off Issue checkboxes from merged PR body directives.

Supported directives (case-insensitive, repeatable):

    Check: #123 keyword
    Done: #123 keyword
    Checklist: #123 keyword

Only unchecked ``- [ ]`` lines are toggled. Lines inside HTML comment metadata
blocks are ignored. Python 3.11+ standard library only (urllib.request).
"""
from __future__ import annotations

import json
import os
import re
import sys
import urllib.error
import urllib.parse
import urllib.request
from typing import Any

DIRECTIVE_RE = re.compile(
    r"^\s*(?:Check|Done|Checklist)\s*:\s*#(\d+)\s+(.+?)\s*$",
    re.IGNORECASE | re.MULTILINE,
)
TASK_RE = re.compile(r"^(\s*[-*]\s+\[)([ xX])(\]\s+.*)$")
META_START_RE = re.compile(r"^\s*<!--\s*(?:pi-governance-meta|template-meta)", re.IGNORECASE)
META_END_RE = re.compile(r"^\s*--!?>\s*$")


def parse_directives(body: str | None) -> list[tuple[int, str]]:
    out: list[tuple[int, str]] = []
    for match in DIRECTIVE_RE.finditer(body or ""):
        out.append((int(match.group(1)), match.group(2).strip()))
    return out


def find_unchecked_line(issue_body: str, keyword: str) -> int:
    """Return the 0-based index of the first matching ``- [ ]`` line, or -1."""
    needle = (keyword or "").strip().lower()
    if not needle:
        return -1
    in_meta = False
    for index, line in enumerate((issue_body or "").splitlines()):
        if in_meta:
            if META_END_RE.match(line):
                in_meta = False
            continue
        if META_START_RE.match(line):
            in_meta = True
            continue
        match = TASK_RE.match(line)
        if match and match.group(2) == " " and needle in match.group(3).lower():
            return index
    return -1


def toggle_task_line(issue_body: str, line_index: int) -> tuple[str, bool]:
    lines = (issue_body or "").splitlines()
    if line_index < 0 or line_index >= len(lines):
        return issue_body, False
    match = TASK_RE.match(lines[line_index])
    if not match or match.group(2).lower() != " ":
        return issue_body, False
    lines[line_index] = match.group(1) + "x" + match.group(3)
    return "\n".join(lines), True


class ChecklistAPI:
    def __init__(self, repo: str, token: str, api_url: str = "https://api.github.com"):
        if not repo or not token:
            raise ValueError("repo and token are required")
        self.repo = repo
        self.token = token
        self.api_url = api_url.rstrip("/")

    def _request(self, method: str, path: str, payload: dict[str, Any] | None = None) -> Any:
        data = json.dumps(payload).encode("utf-8") if payload is not None else None
        headers = {
            "Accept": "application/vnd.github+json",
            "Authorization": f"Bearer {self.token}",
            "X-GitHub-Api-Version": "2022-11-28",
            "User-Agent": "pi-desktop-issue-checklist",
        }
        if data is not None:
            headers["Content-Type"] = "application/json"
        request = urllib.request.Request(
            self.api_url + path, data=data, headers=headers, method=method
        )
        try:
            with urllib.request.urlopen(request, timeout=30) as response:
                raw = response.read()
                return json.loads(raw.decode("utf-8")) if raw else None
        except urllib.error.HTTPError as exc:
            body = exc.read().decode("utf-8", "replace")[:500]
            raise RuntimeError(f"{method} {path} -> HTTP {exc.code}: {body}") from exc

    def get_issue(self, number: int) -> dict[str, Any]:
        data = self._request("GET", f"/repos/{self.repo}/issues/{int(number)}")
        if not isinstance(data, dict):
            raise RuntimeError(f"issue #{number} not found")
        return data

    def update_issue_body(self, number: int, body: str) -> Any:
        return self._request(
            "PATCH",
            f"/repos/{self.repo}/issues/{int(number)}",
            {"body": body},
        )


def apply_updates(api: Any, pr_body: str | None) -> list[dict[str, Any]]:
    """Apply all directives; return a deterministic result summary."""
    directives = parse_directives(pr_body)
    results: list[dict[str, Any]] = []
    cache: dict[int, dict[str, Any]] = {}
    for issue_number, keyword in directives:
        if issue_number not in cache:
            cache[issue_number] = api.get_issue(issue_number)
        issue = cache[issue_number]
        body = str(issue.get("body") or "")
        line_index = find_unchecked_line(body, keyword)
        if line_index < 0:
            results.append(
                {"issue": issue_number, "keyword": keyword, "status": "no-match"}
            )
            continue
        new_body, changed = toggle_task_line(body, line_index)
        if not changed:
            results.append(
                {"issue": issue_number, "keyword": keyword, "status": "no-match"}
            )
            continue
        api.update_issue_body(issue_number, new_body)
        issue["body"] = new_body
        results.append(
            {
                "issue": issue_number,
                "keyword": keyword,
                "status": "updated",
                "line": line_index + 1,
            }
        )
    return results


def main(argv: list[str] | None = None) -> int:
    del argv
    event_path = os.environ.get("GITHUB_EVENT_PATH", "")
    if not event_path or not os.path.isfile(event_path):
        print("sync_issue_checklist: GITHUB_EVENT_PATH not found; nothing to do")
        return 0
    with open(event_path, encoding="utf-8") as fh:
        event = json.load(fh)
    pr = event.get("pull_request") or {}
    if event.get("action") != "closed" or not pr.get("merged"):
        print("sync_issue_checklist: PR not merged; nothing to do")
        return 0
    body = pr.get("body") or ""
    directives = parse_directives(body)
    if not directives:
        print("sync_issue_checklist: no Check/Done/Checklist directives; nothing to do")
        return 0
    repo = os.environ.get("GITHUB_REPOSITORY", "")
    token = os.environ.get("GITHUB_TOKEN", "")
    if not repo or not token:
        print("sync_issue_checklist: GITHUB_REPOSITORY and GITHUB_TOKEN are required", file=sys.stderr)
        return 2
    api = ChecklistAPI(
        repo, token, os.environ.get("GITHUB_API_URL") or "https://api.github.com"
    )
    results = apply_updates(api, body)
    print(json.dumps(results, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
