#!/usr/bin/env python3
"""Print or apply the 4-lane Agent label set with gh label create.

Usage:
    python3 scripts/setup_agent_labels.py [--repo OWNER/REPO]
    python3 scripts/setup_agent_labels.py --apply [--repo OWNER/REPO]

Without --apply it prints a ready-to-run shell script (one gh label create
command per label, each with --force so existing labels are updated).
Python 3.11+ standard library only.
"""
from __future__ import annotations

import argparse
import shlex
import subprocess
import sys

LABELS: tuple[tuple[str, str, str], ...] = (
    ("agent:ready", "0e8a16", "可被 Agent 认领的就绪任务（规格明确、验收标准清晰）"),
    ("human:architecture", "b60205", "架构/红线/维护者保护标签；未同时挂载 agent:ready 时禁止认领"),
    ("track:no-seed", "c5def5", "与历史遗留代码解耦、优先认领的任务"),
    ("stage0-break-glass", "d93f0b", "冻结核心路径的紧急破窗标签，仅人工可加"),
    ("lane:agent-1", "1d76db", "并发泳道 1"),
    ("lane:agent-2", "5319e7", "并发泳道 2"),
    ("lane:agent-3", "0052cc", "并发泳道 3"),
    ("lane:agent-4", "006b75", "并发泳道 4"),
    ("status:in-progress", "fbca04", "Agent 正在执行该任务"),
    ("status:blocked", "d93f0b", "遇到依赖/规格歧义/门禁阻塞，等待人工介入"),
)


def gh_command(
    name: str, color: str, description: str, repo: str | None = None
) -> list[str]:
    command = [
        "gh",
        "label",
        "create",
        name,
        "--color",
        color,
        "--description",
        description,
        "--force",
    ]
    if repo:
        command += ["--repo", repo]
    return command


def render_shell(repo: str | None = None) -> str:
    lines = ["#!/usr/bin/env bash", "set -euo pipefail"]
    for name, color, description in LABELS:
        lines.append(" ".join(shlex.quote(part) for part in gh_command(name, color, description, repo)))
    return "\n".join(lines) + "\n"


def apply_labels(repo: str | None = None) -> int:
    for name, color, description in LABELS:
        result = subprocess.run(
            gh_command(name, color, description, repo), check=False, text=True
        )
        if result.returncode != 0:
            print(f"failed to create/update label: {name}", file=sys.stderr)
            return result.returncode or 1
    print(f"labels applied: {len(LABELS)}")
    return 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--repo", help="OWNER/REPO for gh --repo")
    parser.add_argument("--apply", action="store_true", help="run gh label create now")
    args = parser.parse_args(argv)
    if args.apply:
        return apply_labels(args.repo)
    sys.stdout.write(render_shell(args.repo))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
