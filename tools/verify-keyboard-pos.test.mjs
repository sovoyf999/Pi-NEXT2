// verify-keyboard-pos.mjs 的自测。
//
// 这条门禁存在的原因就是「上一版门禁骗了我五轮」：它检查的是「滚动函数里
// 有没有某行代码」，而真正的 bug 是「算出来的位置是错的」。
//
// 这一版的自测要证明：
//   1. composer 的 bottom 公式退回旧四分支必须红
//   2. #app 不再跟随可视区（CSS 退回 inset:0）必须红
//   3. syncViewportPin 不再写 top/height 必须红
//   4. 正确的实现不能被误判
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
  "pi-app/src/main/assets/index.html",
  "pi-app/src/main/java/dev/pidesktop/WebBridge.java",
];

function makeRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kbdpos-test-"));
  fs.mkdirSync(path.join(dir, "tools"), { recursive: true });
  fs.copyFileSync(path.join(here, "verify-keyboard-pos.mjs"), path.join(dir, "tools/verify-keyboard-pos.mjs"));
  for (const rel of FILES) {
    fs.mkdirSync(path.join(dir, path.dirname(rel)), { recursive: true });
    fs.copyFileSync(path.join(root, rel), path.join(dir, rel));
  }
  return dir;
}
function runIn(dir) {
  const r = spawnSync(process.execPath, [path.join(dir, "tools/verify-keyboard-pos.mjs")], {
    cwd: dir, encoding: "utf8", timeout: 180000,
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
  chk("real_repo_passes", r.code === 0 && /KEYBOARD POSITION GATE PASS/.test(r.out), r.out.slice(0, 400));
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

// ---- 2. 公式退回旧四分支：必须红 ----
scenario("old_four_branch_formula",
  (d) => patch(d, "pi-app/src/main/assets/app.js",
    "    return m && m.kbd ? 6 : 86;",
    "    if (!m || !m.kbd) return 86;\n    if (m.vvGap > 1) return m.vvGap + 6;\n    if (m.ime > 120) return m.ime + 6;\n    return 6;"),
  "open_is_6");

// ---- 3. 键盘收起时不是 86：必须红 ----
scenario("closed_not_86",
  (d) => patch(d, "pi-app/src/main/assets/app.js",
    "    return m && m.kbd ? 6 : 86;",
    "    return m && m.kbd ? 6 : 6;"),
  "closed_is_86");

// ---- 4. CSS 退回 inset:0（不跟随可视区）：必须红 ----
scenario("css_inset_zero",
  (d) => patch(d, "pi-app/src/main/assets/app.css",
    "  position: fixed; left: 0; right: 0; top: 0; height: 100%;",
    "  position: fixed; inset: 0;"),
  "css_app_has_top");

// ---- 5. #app 不再是 fixed：必须红 ----
scenario("css_app_not_fixed",
  (d) => patch(d, "pi-app/src/main/assets/app.css",
    "  position: fixed; left: 0; right: 0; top: 0; height: 100%;",
    "  position: relative; left: 0; right: 0; top: 0; height: 100%;"),
  "css_app_fixed");

// ---- 6. syncViewportPin 不再写 top/height：必须红 ----
scenario("pin_not_writing_top",
  (d) => patch(d, "pi-app/src/main/assets/app.js",
    "        app.style.top = top + 'px';\n        app.style.height = h + 'px';",
    "        void top; void h;"),
  "vv_rect_equals_viewport");

// ---- 7. 缺文件也要红 ----
scenario("missing_app_js",
  (d) => { fs.rmSync(path.join(d, "pi-app/src/main/assets/app.js")); return true; },
  "");

for (const c of cases) {
  chk("anchor_intact:" + c.name, c.ok, "门禁锚点漂了 —— 这条用例其实什么都没改，是假绿");
  chk("fails:" + c.name, c.red, c.out.slice(0, 300));
  if (c.msg !== true) chk("message:" + c.name, c.msg, c.out.slice(0, 300));
}

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) { console.error("KEYBOARD POSITION SELFTEST FAILED"); process.exit(1); }
console.log("KEYBOARD POSITION SELFTEST PASS");
