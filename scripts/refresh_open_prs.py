#!/usr/bin/env python3
"""Refresh stale open PR branches after CI / gate scripts change on main.

Lists open PRs against main, orders eligible same-repository PRs using:
  1. Anti-starvation aging boost (PRs older than ``AGING_HOURS`` go first)
  2. Docs/Leaf-first priority (``track:docs-tests`` / ``documentation`` / ``docs:``
     titles ahead of heavier branches)
  3. Stable FIFO tie-break by PR number

Then refreshes up to ``MAX_REFRESH_PER_RUN`` ``behind`` PRs via the
update-branch API to avoid thundering-herd CI floods. Python 3.11+ standard
library only (urllib.request).
"""
from __future__ import annotations

import json
import os
import sys
import urllib.error
import urllib.request
from datetime import UTC, datetime
from typing import Any

DEFAULT_AGING_HOURS = 24
DEFAULT_MAX_REFRESH_PER_RUN = 5
DOCS_LABELS = frozenset({"track:docs-tests", "documentation"})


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
            "User-Agent": "pi-next2-pr-refresh",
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


def _parse_utc(ts: str | None) -> datetime | None:
    if not ts:
        return None
    try:
        return datetime.fromisoformat(str(ts))
    except ValueError:
        return None


def _priority_key(
    item: dict[str, Any],
    now: datetime,
    aging_hours: int,
) -> tuple[int, int, int]:
    """Return (aging_tier, lane_tier, pr_number) where lower sorts earlier."""
    number = int(item.get("number") or 0)
    created = _parse_utc(item.get("created_at") or item.get("updated_at"))
    is_aged = (
        created is not None
        and (now - created).total_seconds() >= aging_hours * 3600
    )
    labels = {
        str(lbl.get("name", "") if isinstance(lbl, dict) else lbl).strip()
        for lbl in (item.get("labels") or [])
    }
    title = str(item.get("title") or "").strip().lower()
    is_docs_leaf = bool(labels & DOCS_LABELS) or title.startswith(("docs:", "docs("))
    return (0 if is_aged else 1, 0 if is_docs_leaf else 1, number)


def refresh_stale_prs(
    api: Any,
    base: str = "main",
    *,
    max_refreshes: int = DEFAULT_MAX_REFRESH_PER_RUN,
    aging_hours: int = DEFAULT_AGING_HOURS,
    now: datetime | None = None,
) -> list[dict[str, Any]]:
    current_time = now or datetime.now(UTC)
    open_pulls = [
        item for item in api.list_open_pulls(base) if isinstance(item, dict)
    ]
    open_pulls.sort(key=lambda item: _priority_key(item, current_time, aging_hours))

    results: list[dict[str, Any]] = []
    refreshed_count = 0
    for item in open_pulls:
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
        if max_refreshes > 0 and refreshed_count >= max_refreshes:
            results.append({"number": number, "status": "deferred-batch-cap"})
            continue
        head_sha = (detail.get("head") or head).get("sha") or ""
        response = api.update_branch(number, head_sha)
        code = response.get("_status")
        status = "update-rejected" if code in (404, 409, 422) else "refreshed"
        if status == "refreshed":
            refreshed_count += 1
        results.append({"number": number, "status": status, "code": code})
    return results


def main(argv: list[str] | None = None) -> int:
    del argv
    repo = os.environ.get("GITHUB_REPOSITORY", "")
    token = os.environ.get("GITHUB_TOKEN", "")
    if not repo or not token:
        print("refresh_open_prs: GITHUB_REPOSITORY and GITHUB_TOKEN are required", file=sys.stderr)
        return 2
    max_refreshes = int(
        os.environ.get("MAX_REFRESH_PER_RUN", str(DEFAULT_MAX_REFRESH_PER_RUN))
    )
    aging_hours = int(os.environ.get("AGING_HOURS", str(DEFAULT_AGING_HOURS)))
    api = RefreshAPI(
        repo, token, os.environ.get("GITHUB_API_URL") or "https://api.github.com"
    )
    results = refresh_stale_prs(
        api, max_refreshes=max_refreshes, aging_hours=aging_hours
    )
    print(json.dumps(results, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
