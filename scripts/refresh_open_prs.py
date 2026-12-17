#!/usr/bin/env python3
"""Refresh stale open PR branches after CI / gate scripts change on main.

Lists open PRs against main, and for same-repository PR branches that GitHub
reports as ``behind``, calls the update-branch API. Python 3.11+ standard
library only (urllib.request).
"""
from __future__ import annotations

import json
import os
import sys
import urllib.error
import urllib.request
from typing import Any


class RefreshAPI:
    def __init__(self, repo: str, token: str, api_url: str = "https://api.github.com"):
        if not repo or not token:
            raise ValueError("repo and token are required")
        self.repo = repo
        self.token = token
        self.api_url = api_url.rstrip("/")

    def _request(
        self,
        method: str,
        path: str,
        payload: dict[str, Any] | None = None,
        allow_status: tuple[int, ...] = (200, 201, 202, 204),
    ) -> Any:
        data = json.dumps(payload).encode("utf-8") if payload is not None else None
        headers = {
            "Accept": "application/vnd.github+json",
            "Authorization": f"Bearer {self.token}",
            "X-GitHub-Api-Version": "2022-11-28",
            "User-Agent": "pi-desktop-pr-refresh",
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
            if exc.code in allow_status:
                return {"_status": exc.code}
            body = exc.read().decode("utf-8", "replace")[:400]
            raise RuntimeError(f"{method} {path} -> HTTP {exc.code}: {body}") from exc

    def list_open_pulls(self, base: str) -> list[dict[str, Any]]:
        pulls: list[dict[str, Any]] = []
        for page in range(1, 11):
            data = self._request(
                "GET",
                f"/repos/{self.repo}/pulls?state=open&base={base}&per_page=100&page={page}",
            )
            if not isinstance(data, list) or not data:
                break
            pulls.extend(data)
            if len(data) < 100:
                break
        return pulls

    def get_pull(self, number: int) -> dict[str, Any]:
        data = self._request("GET", f"/repos/{self.repo}/pulls/{int(number)}")
        return data if isinstance(data, dict) else {}

    def update_branch(self, number: int, expected_head_sha: str) -> dict[str, Any]:
        data = self._request(
            "PUT",
            f"/repos/{self.repo}/pulls/{int(number)}/update-branch",
            {"expected_head_sha": expected_head_sha},
            allow_status=(200, 201, 202, 204, 422),
        )
        return data if isinstance(data, dict) else {"_status": 200}


def refresh_stale_prs(api: Any, base: str = "main") -> list[dict[str, Any]]:
    results: list[dict[str, Any]] = []
    for item in api.list_open_pulls(base):
        if not isinstance(item, dict):
            continue
        number = item.get("number")
        if not isinstance(number, int):
            continue
        head = item.get("head") or {}
        head_repo = (head.get("repo") or {}).get("full_name")
        branch = head.get("ref") or ""
        if head_repo and head_repo != api.repo:
            results.append({"number": number, "status": "skipped-fork"})
            continue
        if not branch or branch in (base, "main", "master") or branch.startswith(("release/", "spike/")):
            results.append({"number": number, "status": "skipped-protected"})
            continue
        detail = api.get_pull(number)
        mergeable_state = detail.get("mergeable_state") or item.get("mergeable_state")
        if mergeable_state != "behind":
            results.append({"number": number, "status": "up-to-date", "mergeable_state": mergeable_state})
            continue
        head_sha = (detail.get("head") or head).get("sha") or ""
        response = api.update_branch(number, head_sha)
        code = response.get("_status")
        status = "update-rejected" if code in (404, 409, 422) else "refreshed"
        results.append({"number": number, "status": status, "code": code})
    return results


def main(argv: list[str] | None = None) -> int:
    del argv
    repo = os.environ.get("GITHUB_REPOSITORY", "")
    token = os.environ.get("GITHUB_TOKEN", "")
    if not repo or not token:
        print("refresh_open_prs: GITHUB_REPOSITORY and GITHUB_TOKEN are required", file=sys.stderr)
        return 2
    api = RefreshAPI(
        repo, token, os.environ.get("GITHUB_API_URL") or "https://api.github.com"
    )
    results = refresh_stale_prs(api)
    print(json.dumps(results, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
