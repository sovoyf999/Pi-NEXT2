// verify-schedule-unit.mjs 的自测：真仓库通过、用例数对得上、注入回归必须红。
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..");
let pass = 0, fail = 0;
function chk(name, cond, extra) {
  if (cond) { pass++; console.log("PASS " + name); }
  else { fail++; console.log("FAIL " + name + (extra !== undefined ? " " + JSON.stringify(extra) : "")); }
}
function runIn(dir) {
  const r = spawnSync(process.execPath, [path.join(dir, "tools/verify-schedule-unit.mjs")], {
    cwd: dir, encoding: "utf8", env: { ...process.env },
  });
  return { code: r.status, out: (r.stdout || "") + (r.stderr || "") };
}
const FILES = [
  "tools/verify-schedule-unit.mjs",
  "pi-app/src/main/assets/sched-core.js",
  "pi-app/src/main/assets/app.js",
  "pi-app/src/main/assets/index.html",
  "pi-app/src/main/java/dev/pidesktop/ScheduleReceiver.kt",
  "pi-app/src/main/java/dev/pidesktop/PiService.java",
  "pi-app/src/main/java/dev/pidesktop/WebBridge.java",
];
function copyRepo(dir) {
  for (const f of FILES) {
    const dst = path.join(dir, f);
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.copyFileSync(path.join(root, f), dst);
  }
}

const real = runIn(root);
chk("real_repo_passes", real.code === 0 && /schedule unit gate OK: 8\/8/.test(real.out), real.out.slice(0, 300));
const src = fs.readFileSync(path.join(here, "verify-schedule-unit.mjs"), "utf8");
const nums = [...src.matchAll(/^\/\/ (\d+)\. /gm)].map((m) => Number(m[1]));
const maxCase = nums.length ? Math.max(...nums) : 0;
chk("case_count_matches", /8\/8/.test(real.out) && maxCase === 8, { maxCase });

// 回归一：忙碌时仍触发（叠加）→ 必须红。
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sched-test-"));
try {
  copyRepo(dir);
  let core = fs.readFileSync(path.join(dir, "pi-app/src/main/assets/sched-core.js"), "utf8");
  core = core.replace("if (busy) return false;", "if (busy) return true;");
  fs.writeFileSync(path.join(dir, "pi-app/src/main/assets/sched-core.js"), core);
  const r = runIn(dir);
  chk("busy_overlap_fails", r.code !== 0, r.out.slice(0, 300));
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}

// 回归二：崩溃恢复把 inFlight 自动补投（state 保持 queued）→ 必须红。
const dir2 = fs.mkdtempSync(path.join(os.tmpdir(), "sched-test2-"));
try {
  copyRepo(dir2);
  let core = fs.readFileSync(path.join(dir2, "pi-app/src/main/assets/sched-core.js"), "utf8");
  core = core.replace("state: it.state === 'inFlight' ? 'maybe' : 'queued',", "state: 'queued',");
  fs.writeFileSync(path.join(dir2, "pi-app/src/main/assets/sched-core.js"), core);
  const r = runIn(dir2);
  chk("inflight_replay_fails", r.code !== 0, r.out.slice(0, 300));
} finally {
  fs.rmSync(dir2, { recursive: true, force: true });
}

// 回归三：Kotlin 侧去掉停用判断 → 必须红。
const dir3 = fs.mkdtempSync(path.join(os.tmpdir(), "sched-test3-"));
try {
  copyRepo(dir3);
  let kt = fs.readFileSync(path.join(dir3, "pi-app/src/main/java/dev/pidesktop/ScheduleReceiver.kt"), "utf8");
  kt = kt.replace("if (!item.enabled) continue", "// enabled ignored");
  fs.writeFileSync(path.join(dir3, "pi-app/src/main/java/dev/pidesktop/ScheduleReceiver.kt"), kt);
  const r = runIn(dir3);
  chk("disabled_ignored_fails", r.code !== 0, r.out.slice(0, 300));
} finally {
  fs.rmSync(dir3, { recursive: true, force: true });
}

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) { console.error("SCHEDULE SELFTEST FAILED"); process.exit(1); }
console.log("SCHEDULE SELFTEST PASS");