// verify-path-unit.mjs 的自测：真仓库通过、用例数对得上、注入回归必须红。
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
  const r = spawnSync(process.execPath, [path.join(dir, "tools/verify-path-unit.mjs")], {
    cwd: dir, encoding: "utf8",
  });
  return { code: r.status, out: (r.stdout || "") + (r.stderr || "") };
}
const FILES = [
  "tools/verify-path-unit.mjs", "pi-app/src/main/assets/path-core.js",
  "pi-app/src/main/assets/index.html", ".github/workflows/ci.yml",
  "pi-app/src/main/java/dev/pidesktop/WebBridge.java",
  "pi-app/src/main/java/dev/pidesktop/MediaServer.kt",
];
function copyRepo(dir) {
  for (const f of FILES) {
    const dst = path.join(dir, f);
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.copyFileSync(path.join(root, f), dst);
  }
}

const real = runIn(root);
chk("real_repo_passes", real.code === 0 && /path unit gate OK: 7\/7/.test(real.out), real.out.slice(0, 300));
const src = fs.readFileSync(path.join(here, "verify-path-unit.mjs"), "utf8");
const nums = [...src.matchAll(/^\/\/ (\d+)\. /gm)].map((m) => Number(m[1]));
const maxCase = nums.length ? Math.max(...nums) : 0;
chk("case_count_matches", /7\/7/.test(real.out) && maxCase === 7, { maxCase });

// 回归一：字面路径校验被拆掉 → 必须红。
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "path-test-"));
try {
  copyRepo(dir);
  let bridge = fs.readFileSync(path.join(dir, "pi-app/src/main/java/dev/pidesktop/WebBridge.java"), "utf8");
  bridge = bridge.replace("if (!literalWithinRoot(root, f)) return null;", "/* literal check removed */");
  fs.writeFileSync(path.join(dir, "pi-app/src/main/java/dev/pidesktop/WebBridge.java"), bridge);
  const r = runIn(dir);
  chk("literal_check_regression_fails", r.code !== 0, r.out.slice(0, 300));
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}

// 回归二：本地媒体来源校验被拆掉 → 必须红。
const dir2 = fs.mkdtempSync(path.join(os.tmpdir(), "path-test2-"));
try {
  copyRepo(dir2);
  let media = fs.readFileSync(path.join(dir2, "pi-app/src/main/java/dev/pidesktop/MediaServer.kt"), "utf8");
  media = media.replace("if (!originAllowed(originHeader, client.inetAddress?.hostAddress)) {", "if (false) {");
  fs.writeFileSync(path.join(dir2, "pi-app/src/main/java/dev/pidesktop/MediaServer.kt"), media);
  const r = runIn(dir2);
  chk("origin_check_regression_fails", r.code !== 0, r.out.slice(0, 300));
} finally {
  fs.rmSync(dir2, { recursive: true, force: true });
}

// 回归三：压缩比防线被放宽到 1000000 → 必须红。
const dir3 = fs.mkdtempSync(path.join(os.tmpdir(), "path-test3-"));
try {
  copyRepo(dir3);
  let core = fs.readFileSync(path.join(dir3, "pi-app/src/main/assets/path-core.js"), "utf8");
  core = core.replace("var RATIO_LIMIT = 100;", "var RATIO_LIMIT = 1000000;");
  fs.writeFileSync(path.join(dir3, "pi-app/src/main/assets/path-core.js"), core);
  const r = runIn(dir3);
  chk("ratio_limit_regression_fails", r.code !== 0, r.out.slice(0, 300));
} finally {
  fs.rmSync(dir3, { recursive: true, force: true });
}

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) { console.error("PATH SELFTEST FAILED"); process.exit(1); }
console.log("PATH SELFTEST PASS");