// verify-accent-ink.mjs 的自测。
//
// 这条门禁存在的原因：用户切强调色时，按钮上的文字会毫无预兆地从白变黑。
// 它的自测要证明三件事：
//   1. 阈值回到旧写法（0.179 一刀切）必须红 —— 那正是 bug 的形态
//   2. CSS 里把强调色上的文字写死成白色必须红
//   3. 正确的浅色翻深色逻辑不能被误判（防止门禁过严变成噪声）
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
  else { fail++; console.log("FAIL " + name + (extra !== undefined ? " " + JSON.stringify(extra).slice(0, 300) : "")); }
}

const FILES = [
  "pi-app/src/main/assets/app.js",
  "pi-app/src/main/assets/app.css",
  "pi-app/src/main/assets/ui-style.css",
];

function makeRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ink-test-"));
  fs.mkdirSync(path.join(dir, "tools"), { recursive: true });
  fs.copyFileSync(path.join(here, "verify-accent-ink.mjs"), path.join(dir, "tools/verify-accent-ink.mjs"));
  for (const rel of FILES) {
    fs.mkdirSync(path.join(dir, path.dirname(rel)), { recursive: true });
    fs.copyFileSync(path.join(root, rel), path.join(dir, rel));
  }
  return dir;
}
function runIn(dir) {
  const r = spawnSync(process.execPath, [path.join(dir, "tools/verify-accent-ink.mjs")], {
    cwd: dir, encoding: "utf8", timeout: 120000,
  });
  return { code: r.status, out: (r.stdout || "") + (r.stderr || "") };
}
function patch(dir, rel, from, to) {
  const p = path.join(dir, rel);
  const s = fs.readFileSync(p, "utf8");
  if (!s.includes(from)) return false;
  fs.writeFileSync(p, s.replace(from, to));
  return true;
}

// ---- 1. 真实仓库里跑通 ----
{
  const r = runIn(root);
  chk("real_repo_passes", r.code === 0 && /ACCENT INK GATE PASS/.test(r.out), r.out.slice(0, 300));
}

const cases = [];
function scenario(name, mutate, expectIn) {
  const dir = makeRepo();
  try {
    const ok = mutate(dir);
    const r = runIn(dir);
    cases.push({ name, ok, red: r.code !== 0, msg: !expectIn || r.out.includes(expectIn), out: r.out });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

// ---- 2. 阈值退回旧写法：必须红 ----
scenario("old_luminance_threshold",
  (d) => patch(d, "pi-app/src/main/assets/app.js",
    "    var whiteContrast = 1.05 / (bg + 0.05);\n    return whiteContrast >= 3.0 ? '#ffffff' : '#101215';",
    "    return bg > 0.179 ? '#101215' : '#ffffff';"),
  "presets_same_ink");

// ---- 3. CSS 把强调色上的文字写死成白色：必须红 ----
scenario("hardcoded_white_on_accent",
  (d) => patch(d, "pi-app/src/main/assets/ui-style.css",
    ".ic-btn.primary { background: var(--accent); border-color: var(--accent); color: var(--on-accent, #fff); font-weight: 600; }",
    ".ic-btn.primary { background: var(--accent); border-color: var(--accent); color: #fff; font-weight: 600; }"),
  "no_hardcoded_white_on_accent:ui-style.css");

// ---- 4. 浅色不翻深色（白字看不见）：必须红 ----
scenario("pale_does_not_flip",
  (d) => patch(d, "pi-app/src/main/assets/app.js",
    "    return whiteContrast >= 3.0 ? '#ffffff' : '#101215';",
    "    return '#ffffff';"),
  "pale_flips_dark");

// ---- 5. 缺文件也要红 ----
scenario("missing_app_js",
  (d) => { fs.rmSync(path.join(d, "pi-app/src/main/assets/app.js")); return true; },
  "ink_fn_exists");

for (const c of cases) {
  chk("anchor_intact:" + c.name, c.ok, "门禁锚点漂了 —— 这条用例其实什么都没改，是假绿");
  chk("fails:" + c.name, c.red, c.out.slice(0, 300));
  if (c.msg !== true) chk("message:" + c.name, c.msg, c.out.slice(0, 300));
}

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) { console.error("ACCENT INK SELFTEST FAILED"); process.exit(1); }
console.log("ACCENT INK SELFTEST PASS");
