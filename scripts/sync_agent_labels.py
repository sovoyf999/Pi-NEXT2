#!/usr/bin/env python3
"""4-Lane mutual-exclusion label controller for GitHub Issues and PRs.

Only the Python 3.11+ standard library is used (urllib.request for GitHub REST).
The controller has a deliberately tiny write allowlist:

    * status:in-progress / status:blocked
    * lane:agent-1 .. lane:agent-4

Every other label is immutable from this process, including agent:ready,
human:architecture, stage0-break-glass and track:no-seed.

Event handlers are pure around a duck-typed API object (see GitHubAPI), so the
mutex/protection/slash-command rules are unit-testable without the network.
"""
from __future__ import annotations

import json
import os
import re
import sys
import urllib.error
import urllib.parse
import urllib.request
from typing import Any, Iterable

LANE_LABELS: tuple[str, ...] = tuple(f"lane:agent-{i}" for i in range(1, 5))
STATUS_LABELS: tuple[str, ...] = ("status:in-progress", "status:blocked")
ALLOWED_LABELS: frozenset[str] = frozenset(STATUS_LABELS + LANE_LABELS)
PROTECTED_LABELS: frozenset[str] = frozenset(
    {"agent:ready", "human:architecture", "stage0-break-glass", "track:no-seed"}
)
PR_ACTIONS: frozenset[str] = frozenset(
    {"opened", "reopened", "edited", "ready_for_review", "converted_to_draft", "closed"}
)
BOT_LOGIN = "github-actions[bot]"
AUTHORIZED_ASSOCIATIONS: frozenset[str] = frozenset({"OWNER", "MEMBER", "COLLABORATOR"})


class ProtectedLabelError(ValueError):
    """Raised before any API call when a non-whitelisted label is touched."""


class GitHubAPIError(RuntimeError):
    """Non-retryable GitHub REST error."""


def validate_label_changes(add: Iterable[str] = (), remove: Iterable[str] = ()) -> None:
    """Strict whitelist gate for every label mutation."""
    for label in list(add) + list(remove):
        if label not in ALLOWED_LABELS:
            raise ProtectedLabelError(
                f"refusing to modify non-whitelisted label {label!r}; "
                f"allowed={sorted(ALLOWED_LABELS)}"
            )


def label_names(issue_or_pr: dict[str, Any]) -> set[str]:
    """Extract label names from a GitHub issue/PR payload."""
    out: set[str] = set()
    for item in issue_or_pr.get("labels") or []:
        if isinstance(item, dict):
            name = item.get("name")
        else:
            name = item
        if isinstance(name, str) and name:
            out.add(name)
    return out


def is_bot_login(login: str | None) -> bool:
    login = (login or "").strip()
    if not login:
        return False
    return login.lower().endswith("[bot]") or login == BOT_LOGIN


def is_authorized_commenter(author_association: str | None, login: str | None) -> bool:
    """Only humans with OWNER / MEMBER / COLLABORATOR may drive slash commands."""
    if is_bot_login(login):
        return False
    return (author_association or "").upper() in AUTHORIZED_ASSOCIATIONS


ISSUE_URL_RE = re.compile(
    r"https?://github\.com/([A-Za-z0-9_.-]+)/([A-Za-z0-9_.-]+)/issues/(\d+)",
    re.IGNORECASE,
)
KEYWORD_RE = re.compile(
    r"(?i)\b(?:refs?|closes?|fixes?|part\s+of|relates?\s+to)\b\s*:?\s*"
)
HASH_REF_RE = re.compile(r"(?<![A-Za-z0-9_])#(\d+)\b")


def _same_repo(owner: str, name: str, repo: str | None) -> bool:
    if not repo:
        return True
    return f"{owner}/{name}".lower() == repo.lower()


def parse_issue_refs(text: str | None, repo: str | None = None) -> list[int]:
    """Extract same-repo Issue numbers from Ref/Closes/Fixes/Part of/Relates to.

    Supports both ``#123`` and https://github.com/<owner>/<repo>/issues/123.
    Order is preserved and duplicates are removed.
    """
    if not text:
        return []
    seen: list[int] = []

    def add(number: str | int) -> None:
        value = int(number)
        if value > 0 and value not in seen:
            seen.append(value)

    for line in text.splitlines():
        for match in KEYWORD_RE.finditer(line):
            tail = line[match.end():]
            for ref in HASH_REF_RE.finditer(tail):
                add(ref.group(1))
            for url in ISSUE_URL_RE.finditer(tail):
                if _same_repo(url.group(1), url.group(2), repo):
                    add(url.group(3))
    for url in ISSUE_URL_RE.finditer(text):
        if _same_repo(url.group(1), url.group(2), repo):
            add(url.group(3))
    return seen


LANE_TEXT_PATTERNS: tuple[re.Pattern[str], ...] = (
    re.compile(r"(?i)\b(?:lane|claim)\s*[:=]\s*(?:lane:)?agent-([1-4])\b"),
    re.compile(r"(?i)\blane:agent-([1-4])\b"),
)
BRANCH_LANE_RE = re.compile(r"(?i)(?:^|[/_.-])(?:agent|lane)[/_-]?([1-4])(?=$|[/_.-])")
BLOCKED_RE = re.compile(r"(?i)\bstatus\s*[:=]\s*blocked\b")
SLASH_RE = re.compile(r"^/(claim|blocked|unclaim)\b(?:\s+(.*))?$", re.IGNORECASE)


def parse_lane(text: str | None, branch: str | None = None) -> str | None:
    """Return canonical ``lane:agent-N`` from text or branch, or None."""
    body = text or ""
    for pattern in LANE_TEXT_PATTERNS:
        match = pattern.search(body)
        if match:
            return f"lane:agent-{match.group(1)}"
    match = BRANCH_LANE_RE.search(branch or "")
    if match:
        return f"lane:agent-{match.group(1)}"
    return None


def parse_blocked(text: str | None) -> bool:
    return bool(BLOCKED_RE.search(text or ""))


def parse_slash_command(body: str | None) -> tuple[str, str | None] | None:
    """Parse ``/claim [lane:agent-N]``, ``/blocked`` or ``/unclaim``.

    Only the first non-empty line is considered. Returns (command, lane_label)
    where lane_label is only set for /claim.
    """
    raw = (body or "").strip()
    if not raw:
        return None
    first_line = raw.splitlines()[0].strip()
    match = SLASH_RE.match(first_line)
    if not match:
        return None
    command = match.group(1).lower()
    rest = (match.group(2) or "").strip()
    if command == "claim":
        lane: str | None = None
        if rest:
            lane = parse_lane(rest)
            if lane is None:
                compact = re.match(r"(?i)^agent-([1-4])$", rest)
                if compact:
                    lane = f"lane:agent-{compact.group(1)}"
                else:
                    return None
        return command, lane
    return command, None


class GitHubAPI:
    """Tiny GitHub REST client using only urllib (Actions GITHUB_TOKEN only)."""

    def __init__(self, repo: str, token: str, api_url: str = "https://api.github.com"):
        if not repo:
            raise ValueError("repo is required")
        if not token:
            raise ValueError("GITHUB_TOKEN is required")
        self.repo = repo
        self.token = token
        self.api_url = api_url.rstrip("/")

    def _request(
        self,
        method: str,
        path: str,
        payload: dict[str, Any] | None = None,
        allow_status: tuple[int, ...] = (200, 201, 204),
    ) -> Any:
        data = json.dumps(payload).encode("utf-8") if payload is not None else None
        headers = {
            "Accept": "application/vnd.github+json",
            "Authorization": f"Bearer {self.token}",
            "X-GitHub-Api-Version": "2022-11-28",
            "User-Agent": "pi-desktop-agent-lanes",
        }
        if data is not None:
            headers["Content-Type"] = "application/json"
        request = urllib.request.Request(
            self.api_url + path, data=data, headers=headers, method=method
        )
        try:
            with urllib.request.urlopen(request, timeout=30) as response:
                raw = response.read()
                if not raw:
                    return None
                return json.loads(raw.decode("utf-8"))
        except urllib.error.HTTPError as exc:
            if exc.code in allow_status:
                return None
            body = exc.read().decode("utf-8", "replace")[:500]
            raise GitHubAPIError(
                f"{method} {path} failed with HTTP {exc.code}: {body}"
            ) from exc

    def get_issue(self, number: int) -> dict[str, Any]:
        data = self._request("GET", f"/repos/{self.repo}/issues/{int(number)}")
        if not isinstance(data, dict):
            raise GitHubAPIError(f"issue #{number} not found")
        return data

    def get_pull(self, number: int) -> dict[str, Any]:
        data = self._request("GET", f"/repos/{self.repo}/pulls/{int(number)}")
        if not isinstance(data, dict):
            raise GitHubAPIError(f"pull request #{number} not found")
        return data

    def list_comments(self, number: int, per_page: int = 30) -> list[dict[str, Any]]:
        data = self._request(
            "GET",
            f"/repos/{self.repo}/issues/{int(number)}/comments?per_page={int(per_page)}",
        )
        return data if isinstance(data, list) else []

    def add_labels(self, number: int, labels: Iterable[str]) -> Any:
        names = list(labels)
        if not names:
            return None
        return self._request(
            "POST",
            f"/repos/{self.repo}/issues/{int(number)}/labels",
            {"labels": names},
        )

    def remove_label(self, number: int, label: str) -> Any:
        quoted = urllib.parse.quote(label, safe="")
        return self._request(
            "DELETE",
            f"/repos/{self.repo}/issues/{int(number)}/labels/{quoted}",
            allow_status=(200, 204, 404),
        )

    def create_comment(self, number: int, body: str) -> Any:
        return self._request(
            "POST",
            f"/repos/{self.repo}/issues/{int(number)}/comments",
            {"body": body},
        )


class LabelController:
    """Enforces the mutex, protection and diagnostic-comment rules."""

    def __init__(self, api: Any, recent_comment_limit: int = 30):
        self.api = api
        self.recent_comment_limit = recent_comment_limit

    def _get_issue_and_labels(self, number: int) -> tuple[dict[str, Any], set[str]]:
        issue = self.api.get_issue(int(number))
        if not isinstance(issue, dict):
            raise GitHubAPIError(f"issue #{number} not found")
        return issue, label_names(issue)

    def change_labels(
        self, number: int, add: Iterable[str] = (), remove: Iterable[str] = ()
    ) -> dict[str, list[str]]:
        """Apply only whitelisted labels; validates before reading or writing."""
        add_list = list(dict.fromkeys(add))
        remove_list = list(dict.fromkeys(remove))
        validate_label_changes(add_list, remove_list)
        overlap = set(add_list) & set(remove_list)
        if overlap:
            raise ValueError(f"labels cannot be both added and removed: {sorted(overlap)}")
        _, current = self._get_issue_and_labels(number)
        to_add = [label for label in add_list if label not in current]
        to_remove = [label for label in remove_list if label in current]
        if to_add:
            self.api.add_labels(int(number), to_add)
        for label in to_remove:
            self.api.remove_label(int(number), label)
        return {"added": to_add, "removed": to_remove}

    def comment_once(self, target: int, fingerprint: str, message: str) -> bool:
        """Post a diagnostic comment unless the same marker is in recent comments."""
        marker = f"<!-- sync-agent-labels:{fingerprint} -->"
        comments = self.api.list_comments(int(target)) or []
        for comment in comments[-self.recent_comment_limit:]:
            body = comment.get("body", "") if isinstance(comment, dict) else str(comment)
            body = body or ""
            if marker in body or body.strip() == message.strip():
                return False
        self.api.create_comment(int(target), f"{message}\n\n{marker}")
        return True

    def claim(
        self, number: int, lane_label: str, diagnostic_target: int | None = None
    ) -> dict[str, Any]:
        if lane_label not in LANE_LABELS:
            raise ValueError(f"unknown lane label: {lane_label!r}")
        target = int(diagnostic_target or number)
        issue, labels = self._get_issue_and_labels(number)
        if issue.get("state") == "closed":
            return {"ok": False, "issue": number, "reason": "closed"}

        if "human:architecture" in labels and "agent:ready" not in labels:
            self.comment_once(
                target,
                f"protect:{number}",
                f"⛔ 无法认领 #{number}：该 Issue 带有 `human:architecture` 且未同时挂载 "
                f"`agent:ready`，需维护者确认后再认领。",
            )
            return {"ok": False, "issue": number, "reason": "protected"}

        existing_lanes = [label for label in LANE_LABELS if label in labels]
        other_lanes = [label for label in existing_lanes if label != lane_label]
        if "status:in-progress" in labels and other_lanes:
            self.comment_once(
                target,
                f"mutex:{number}:{lane_label}",
                f"⛔ 无法认领 #{number} 为 `{lane_label}`：该 Issue 已被 "
                f"`{other_lanes[0]}` 锁定为 `status:in-progress`，拒绝覆盖。",
            )
            return {
                "ok": False,
                "issue": number,
                "reason": "locked",
                "owner": other_lanes[0],
            }

        changes = self.change_labels(
            number,
            add=[lane_label, "status:in-progress"],
            remove=["status:blocked"] + other_lanes,
        )
        return {"ok": True, "issue": number, "lane": lane_label, **changes}

    def block(
        self,
        number: int,
        lane_label: str | None = None,
        diagnostic_target: int | None = None,
    ) -> dict[str, Any]:
        if lane_label is not None and lane_label not in LANE_LABELS:
            raise ValueError(f"unknown lane label: {lane_label!r}")
        target = int(diagnostic_target or number)
        _, labels = self._get_issue_and_labels(number)
        existing_lanes = [label for label in LANE_LABELS if label in labels]
        other_lanes = [label for label in existing_lanes if label != lane_label]

        if lane_label is not None and "status:in-progress" in labels and other_lanes:
            self.comment_once(
                target,
                f"mutex:{number}:{lane_label}",
                f"⛔ 无法把 #{number} 切到 `{lane_label}`：该 Issue 已被 "
                f"`{other_lanes[0]}` 锁定为 `status:in-progress`，拒绝覆盖。",
            )
            return {
                "ok": False,
                "issue": number,
                "reason": "locked",
                "owner": other_lanes[0],
            }

        add = ["status:blocked"]
        remove = ["status:in-progress"]
        if lane_label is not None:
            if lane_label not in labels:
                add.append(lane_label)
            remove.extend(other_lanes)
        changes = self.change_labels(number, add=add, remove=remove)
        return {"ok": True, "issue": number, **changes}

    def release(self, number: int) -> dict[str, Any]:
        _, labels = self._get_issue_and_labels(number)
        remove = [label for label in STATUS_LABELS if label in labels]
        remove += [label for label in LANE_LABELS if label in labels]
        if not remove:
            return {"ok": True, "issue": number, "added": [], "removed": []}
        changes = self.change_labels(number, remove=remove)
        return {"ok": True, "issue": number, **changes}


def handle_pull_request(api: Any, event: dict[str, Any]) -> dict[str, Any]:
    action = event.get("action")
    pr = event.get("pull_request") or {}
    sender = event.get("sender") or {}
    login = sender.get("login") or (pr.get("user") or {}).get("login") or ""
    if is_bot_login(login) or sender.get("type") == "Bot":
        return {"skipped": "bot"}
    if action not in PR_ACTIONS:
        return {"skipped": f"action:{action}"}

    repo_full = (event.get("repository") or {}).get("full_name") or ""
    text = "\n".join([pr.get("title") or "", pr.get("body") or ""])
    refs = parse_issue_refs(text, repo_full)
    branch = ((pr.get("head") or {}).get("ref")) or ""
    lane = parse_lane(text, branch)
    pr_labels = label_names(pr)
    blocked = parse_blocked(text) or "status:blocked" in pr_labels
    pr_number = pr.get("number") or event.get("number")
    controller = LabelController(api)

    if action == "closed":
        return {
            "action": action,
            "refs": refs,
            "released": [controller.release(number) for number in refs],
        }
    if not refs:
        return {"action": action, "skipped": "no-issue-refs"}
    if action == "converted_to_draft" or blocked:
        return {
            "action": action,
            "refs": refs,
            "blocked": [
                controller.block(
                    number, lane_label=lane, diagnostic_target=pr_number
                )
                for number in refs
            ],
        }
    if not lane:
        return {"action": action, "refs": refs, "skipped": "no-lane"}
    return {
        "action": action,
        "refs": refs,
        "claimed": [
            controller.claim(number, lane, diagnostic_target=pr_number)
            for number in refs
        ],
    }


def handle_issue_comment(api: Any, event: dict[str, Any]) -> dict[str, Any]:
    action = event.get("action") or "created"
    if action != "created":
        return {"skipped": f"action:{action}"}
    comment = event.get("comment") or {}
    user = comment.get("user") or {}
    login = user.get("login") or ""
    association = comment.get("author_association") or ""
    if user.get("type") == "Bot" or is_bot_login(login) or not is_authorized_commenter(association, login):
        return {"skipped": "unauthorized"}
    command = parse_slash_command(comment.get("body") or "")
    if not command:
        return {"skipped": "no-command"}
    issue = event.get("issue") or {}
    number = issue.get("number")
    if not isinstance(number, int):
        return {"skipped": "no-issue"}
    name, lane = command
    controller = LabelController(api)

    if name == "claim":
        if lane is None:
            labels = label_names(issue)
            existing = [label for label in LANE_LABELS if label in labels]
            if len(existing) == 1:
                lane = existing[0]
            else:
                lane = parse_lane(issue.get("body") or "") or LANE_LABELS[0]
        return {"command": name, "result": controller.claim(number, lane)}
    if name == "blocked":
        return {"command": name, "result": controller.block(number)}
    return {"command": name, "result": controller.release(number)}


def main(argv: list[str] | None = None) -> int:
    del argv
    event_name = os.environ.get("GITHUB_EVENT_NAME", "")
    event_path = os.environ.get("GITHUB_EVENT_PATH", "")
    repo = os.environ.get("GITHUB_REPOSITORY", "")
    token = os.environ.get("GITHUB_TOKEN", "")
    if not event_path or not os.path.isfile(event_path):
        print("sync_agent_labels: GITHUB_EVENT_PATH not found; nothing to do")
        return 0
    if not repo or not token:
        print("sync_agent_labels: GITHUB_REPOSITORY and GITHUB_TOKEN are required", file=sys.stderr)
        return 2
    with open(event_path, encoding="utf-8") as fh:
        event = json.load(fh)
    api = GitHubAPI(
        repo, token, os.environ.get("GITHUB_API_URL") or "https://api.github.com"
    )
    if event_name == "pull_request":
        result = handle_pull_request(api, event)
    elif event_name == "issue_comment":
        result = handle_issue_comment(api, event)
    else:
        result = {"skipped": f"event:{event_name}"}
    print(json.dumps(result, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
