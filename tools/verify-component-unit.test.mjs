// verify-component-unit.mjs 的自测：真实仓库通过、用例数对得上、回归会红。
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
  const r = spawnSync(process.execPath, [path.join(dir, "tools/verify-component-unit.mjs")], {
    cwd: dir, encoding: "utf8", env: { ...process.env },
  });
  return { code: r.status, out: (r.stdout || "") + (r.stderr || "") };
}

const real = runIn(root);
chk("real_repo_passes", real.code === 0 && /component unit gate OK: 10\/10/.test(real.out),
  real.out.slice(0, 400));
const src = fs.readFileSync(path.join(here, "verify-component-unit.mjs"), "utf8");
const caseNums = [...src.matchAll(/^\/\/ (\d+)\. /gm)].map((m) => Number(m[1]));
chk("case_count_matches", caseNums.length > 0 && Math.max(...caseNums) === 10, {
  maxCase: caseNums.length ? Math.max(...caseNums) : 0,
});

/** 复制门禁与它读的源码进临时仓库，按需改写后再跑。 */
function fixture(mutate) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "component-test-"));
  const files = [
    "pi-app/src/main/assets/components-core.js",
    "pi-app/src/main/assets/components.json",
    "pi-app/src/main/assets/components-panel.js",
    "pi-app/src/main/assets/components-convert.js",
    "pi-app/src/main/assets/index.html",
    "pi-app/src/main/assets/app.js",
    "pi-app/src/main/java/dev/pidesktop/ComponentInstaller.kt",
    "pi-app/src/main/java/dev/pidesktop/OfficeRunner.kt",
    "pi-app/src/main/java/dev/pidesktop/WebBridge.java",
    ".github/workflows/ci.yml",
    "tools/verify-governance.mjs",
  ];
  for (const rel of files) {
    const src0 = path.join(root, rel);
    if (!fs.existsSync(src0)) continue;
    const dst = path.join(dir, rel);
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.copyFileSync(src0, dst);
  }
  fs.mkdirSync(path.join(dir, "tools"), { recursive: true });
  fs.copyFileSync(path.join(here, "verify-component-unit.mjs"),
    path.join(dir, "tools/verify-component-unit.mjs"));
  if (mutate) mutate(dir);
  return dir;
}

const cases = [];

// core 放宽 Zip Slip 检查 → 必须红
cases.push(["core_zip_slip", (dir) => {
  const p = path.join(dir, "pi-app/src/main/assets/components-core.js");
  let s = fs.readFileSync(p, "utf8");
  s = s.replace("if (p === '..') return null;", "");
  fs.writeFileSync(p, s);
}]);

// 清单里出现 http 地址 → 必须红
cases.push(["manifest_http", (dir) => {
  const p = path.join(dir, "pi-app/src/main/assets/components.json");
  const m = JSON.parse(fs.readFileSync(p, "utf8"));
  m.components[0].url = m.components[0].url.replace(/^https:/, "http:");
  fs.writeFileSync(p, JSON.stringify(m, null, 2));
}]);

// 安装器不再校验哈希 → 必须红
cases.push(["kt_no_sha", (dir) => {
  const p = path.join(dir, "pi-app/src/main/java/dev/pidesktop/ComponentInstaller.kt");
  const s = fs.readFileSync(p, "utf8").replace(/MessageDigest\.getInstance\("SHA-256"\)/g, "null");
  fs.writeFileSync(p, s);
}]);

// 执行层去掉路径校验 → 必须红
cases.push(["runner_no_path_check", (dir) => {
  const p = path.join(dir, "pi-app/src/main/java/dev/pidesktop/OfficeRunner.kt");
  const s = fs.readFileSync(p, "utf8").replace(/canonicalPath/g, "absolutePath");
  fs.writeFileSync(p, s);
}]);

// 前端不再接原生回调 → 必须红
cases.push(["panel_no_callback", (dir) => {
  const p = path.join(dir, "pi-app/src/main/assets/components-panel.js");
  const s = fs.readFileSync(p, "utf8").replace(/piComponentResult/g, "piComponentDone");
  fs.writeFileSync(p, s);
}]);

// CI 漏跑门禁 → 必须红
cases.push(["ci_missing", (dir) => {
  const p = path.join(dir, ".github/workflows/ci.yml");
  const s = fs.readFileSync(p, "utf8").replace(/^\s*node tools\/verify-component-unit\.mjs\s*$/m, "");
  fs.writeFileSync(p, s);
}]);

for (const [name, mutate] of cases) {
  const dir = fixture(mutate);
  try {
    const r = runIn(dir);
    chk("regression_red:" + name, r.code !== 0, r.out.slice(0, 300));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

// 无改动副本应通过（证明 fixture 本身没坏）
{
  const dir = fixture(null);
  try {
    const r = runIn(dir);
    chk("fixture_green", r.code === 0, r.out.slice(0, 300));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
