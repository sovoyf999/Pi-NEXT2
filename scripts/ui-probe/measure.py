#!/usr/bin/env python3
"""Measure Pi-NEXT UI smoothness and memory on a real Android device.

Development-only probe. It is NOT bundled into the APK and is NOT a correctness gate.
It uses `adb shell dumpsys gfxinfo <package> framestats` and `dumpsys meminfo <package>`,
parses the numbers, and prints a compact JSON report. No adb command output is executed.
"""
from __future__ import annotations

import argparse
import json
import re
import subprocess
import sys
from collections.abc import Iterable

FRAME_TIME_MS = re.compile(r"^\s*(\d+(?:\.\d+)?)\s*$")
TOTAL_RSS = re.compile(r"TOTAL\s+RSS:\s*(\d+)", re.IGNORECASE)


def run_adb(serial: str | None, args: list[str]) -> str:
    cmd = ["adb"]
    if serial:
        cmd += ["-s", serial]
    cmd += args
    proc = subprocess.run(cmd, check=False, capture_output=True, text=True, timeout=30)
    if proc.returncode != 0:
        raise RuntimeError(f"adb failed ({proc.returncode}): {proc.stderr.strip() or ' '.join(cmd)}")
    return proc.stdout


def parse_gfxinfo(text: str) -> dict:
    """Parse frame times from the FRAMESTATS section of dumpsys gfxinfo."""
    frame_times: list[float] = []
    in_frame_stats = False
    for line in text.splitlines():
        if "FRAMESTATS" in line.upper():
            in_frame_stats = True
            continue
        if in_frame_stats:
            m = FRAME_TIME_MS.match(line)
            if m:
                frame_times.append(float(m.group(1)))
    if not frame_times:
        return {"frames": 0, "avg_ms": None, "p95_ms": None, "fps_est": None}
    ordered = sorted(frame_times)
    avg = sum(frame_times) / len(frame_times)
    p95 = ordered[min(len(ordered) - 1, int(len(ordered) * 0.95))]
    return {
        "frames": len(frame_times),
        "avg_ms": round(avg, 2),
        "p95_ms": round(p95, 2),
        "fps_est": round(1000.0 / avg, 1) if avg > 0 else None,
    }


def parse_meminfo(text: str) -> dict:
    for line in text.splitlines():
        m = TOTAL_RSS.search(line)
        if m:
            kb = int(m.group(1))
            return {"total_rss_kb": kb, "total_rss_mb": round(kb / 1024.0, 1)}
    return {"total_rss_kb": None, "total_rss_mb": None}


def collect(serial: str | None, package: str) -> dict:
    gfx = run_adb(serial, ["shell", "dumpsys", "gfxinfo", package, "framestats"])
    mem = run_adb(serial, ["shell", "dumpsys", "meminfo", package])
    return {"package": package, "frames": parse_gfxinfo(gfx), "memory": parse_meminfo(mem)}


def parse_args(argv: Iterable[str] | None = None) -> argparse.Namespace:
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--package", default="dev.pidesktop")
    p.add_argument("--serial", default=None, help="adb device serial (optional)")
    p.add_argument("--out", default=None, help="write JSON report to this file")
    return p.parse_args(list(argv) if argv is not None else None)


def main(argv: Iterable[str] | None = None) -> int:
    args = parse_args(argv)
    try:
        report = collect(args.serial, args.package)
    except (RuntimeError, subprocess.SubprocessError) as exc:
        print(f"ui-probe failed: {exc}", file=sys.stderr)
        return 2
    text = json.dumps(report, ensure_ascii=False, indent=2)
    if args.out:
        with open(args.out, "w", encoding="utf-8") as f:
            f.write(text + "\n")
    print(text)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
