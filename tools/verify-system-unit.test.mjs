// verify-system-unit.mjs 的自测：真仓库通过、用例数对得上、注入回归必须红。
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
  const r = spawnSync(process.execPath, [path.join(dir, "tools/verify-system-unit.mjs")], {
    cwd: dir, encoding: "utf8",
  });
  return { code: r.status, out: (r.stdout || "") + (r.stderr || "") };
}
const FILES = [
  "tools/verify-system-unit.mjs",
  "pi-app/src/main/assets/system-core.js",
  "pi-app/src/main/assets/system-panel.js",
  "pi-app/src/main/assets/index.html",
  "pi-app/src/main/java/dev/pidesktop/SystemBridge.kt",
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
chk("real_repo_passes", real.code === 0 && /system unit gate OK: 7\/7/.test(real.out), real.out.slice(0, 300));
const src = fs.readFileSync(path.join(here, "verify-system-unit.mjs"), "utf8");
const nums = [...src.matchAll(/^\/\/ (\d+)\. /gm)].map((m) => Number(m[1]));
const maxCase = nums.length ? Math.max(...nums) : 0;
chk("case_count_matches", /7\/7/.test(real.out) && maxCase === 7, { maxCase });

// 回归一：白名单放宽成任意命令 → 必须红。
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "system-test-"));
try {
  copyRepo(dir);
  let core = fs.readFileSync(path.join(dir, "pi-app/src/main/assets/system-core.js"), "utf8");
  const before = core;
  core = core.replace("    return false;\n  }\n\n  function truncateOutput", "    return true;\n  }\n\n  function truncateOutput");
  if (core === before) throw new Error("白名单注入未命中");
  fs.writeFileSync(path.join(dir, "pi-app/src/main/assets/system-core.js"), core);
  const r = runIn(dir);
  chk("allowlist_regression_fails", r.code !== 0, r.out.slice(0, 300));
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}

// 回归二：耗电估算不再标 estimate → 必须红。
const dir2 = fs.mkdtempSync(path.join(os.tmpdir(), "system-test2-"));
try {
  copyRepo(dir2);
  let core = fs.readFileSync(path.join(dir2, "pi-app/src/main/assets/system-core.js"), "utf8");
  const before = core;
  core = core.replace("estimate: true,", "estimate: false,");
  if (core === before) throw new Error("estimate 注入未命中");
  fs.writeFileSync(path.join(dir2, "pi-app/src/main/assets/system-core.js"), core);
  const r = runIn(dir2);
  chk("estimate_flag_regression_fails", r.code !== 0, r.out.slice(0, 300));
} finally {
  fs.rmSync(dir2, { recursive: true, force: true });
}

// 回归三：Kotlin 去掉 MemAvailable 判读 → 必须红。
const dir3 = fs.mkdtempSync(path.join(os.tmpdir(), "system-test3-"));
try {
  copyRepo(dir3);
  let kt = fs.readFileSync(path.join(dir3, "pi-app/src/main/java/dev/pidesktop/SystemBridge.kt"), "utf8");
  const before = kt;
  kt = kt.replace('parsed["MemAvailable"]', 'parsed["MemFree"]');
  if (kt === before) throw new Error("MemAvailable 注入未命中");
  fs.writeFileSync(path.join(dir3, "pi-app/src/main/java/dev/pidesktop/SystemBridge.kt"), kt);
  const r = runIn(dir3);
  chk("memavailable_regression_fails", r.code !== 0, r.out.slice(0, 300));
} finally {
  fs.rmSync(dir3, { recursive: true, force: true });
}

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) { console.error("SYSTEM SELFTEST FAILED"); process.exit(1); }
console.log("SYSTEM SELFTEST PASS");