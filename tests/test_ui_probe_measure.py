"""Unit tests for scripts/ui-probe/measure.py (development-only telemetry parser)."""
from __future__ import annotations

import importlib.util
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SCRIPT = ROOT / "scripts" / "ui-probe" / "measure.py"
spec = importlib.util.spec_from_file_location("ui_probe_measure", SCRIPT)
if spec is None or spec.loader is None:
    raise RuntimeError(f"cannot load {SCRIPT}")
m = importlib.util.module_from_spec(spec)
sys.modules[spec.name] = m
spec.loader.exec_module(m)  # type: ignore[union-attr]


class ParseTests(unittest.TestCase):
    def test_gfxinfo_parses_frame_stats_only(self) -> None:
        text = (
            "Applications Graphics Acceleration Info:\n"
            "  16.0\n"
            "FRAMESTATS\n"
            "  16.0\n"
            "  8.0\n"
            "  50.0\n"
            "  not a number\n"
        )
        out = m.parse_gfxinfo(text)
        self.assertEqual(out["frames"], 3)
        self.assertEqual(out["avg_ms"], 24.67)
        self.assertEqual(out["p95_ms"], 50.0)
        self.assertEqual(out["fps_est"], 40.5)

    def test_gfxinfo_empty_is_safe(self) -> None:
        self.assertEqual(
            m.parse_gfxinfo("no stats here"),
            {"frames": 0, "avg_ms": None, "p95_ms": None, "fps_est": None},
        )

    def test_meminfo_parses_total_rss(self) -> None:
        out = m.parse_meminfo("TOTAL RSS:  204800K\n")
        self.assertEqual(out["total_rss_kb"], 204800)
        self.assertEqual(out["total_rss_mb"], 200.0)

    def test_meminfo_missing_is_safe(self) -> None:
        self.assertEqual(m.parse_meminfo("nothing"), {"total_rss_kb": None, "total_rss_mb": None})

    def test_collect_uses_adb_with_serial(self) -> None:
        calls: list[list[str]] = []

        def fake(serial: str | None, args: list[str]) -> str:
            calls.append(([serial] if serial else []) + args)
            if "gfxinfo" in args:
                return "FRAMESTATS\n  16.0\n"
            return "TOTAL RSS: 1024K\n"

        orig = m.run_adb
        m.run_adb = fake
        try:
            out = m.collect("serial-1", "dev.pidesktop")
        finally:
            m.run_adb = orig
        self.assertEqual(out["frames"]["frames"], 1)
        self.assertEqual(out["memory"]["total_rss_mb"], 1.0)
        self.assertEqual(calls[0][0], "serial-1")


if __name__ == "__main__":
    unittest.main()
