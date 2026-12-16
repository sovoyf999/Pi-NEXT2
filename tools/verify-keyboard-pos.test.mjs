// verify-keyboard-pos.mjs 的自测。
//
// 这条门禁存在的原因就是「上一版门禁骗了我四轮」：它检查的是「滚动函数里
// 有没有某行代码」，而真正的 bug 是「算出来的位置是错的」。所以它的自测要
// 证明两件事：
//   1. 公式错了（比如回到 ime - resizeGap）必须红
//   2. 公式没被 composer 用上（改了别处）必须红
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

const FILES = [
  "pi-app/src/main/assets/app.js",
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
  chk("real_repo_passes", r.code === 0 && /KEYBOARD POSITION GATE PASS/.test(r.out), r.out.slice(0, 300));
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

// ---- 2. 公式回到老写法：必须红 ----
scenario("old_formula_ime_minus_resize",
  (d) => {
    // 这就是第四轮之前那版：窗口没缩时 resizeGap=0，bottom 变成 6，composer 沉底。
    const p = path.join(d, "pi-app/src/main/assets/app.js");
    const s = fs.readFileSync(p, "utf8");
    const next = s.replace(
      /    if \(m\.vvGap > 1 \|\| m\.vvOffsetTop > 0\) bottom = m\.vvGap \+ 6;\n    else if \(m\.resizeGap > 120\) bottom = 6;\n    else if \(m\.ime > 120\) bottom = m\.ime \+ 6;\n    else bottom = 6;/,
      "    bottom = Math.max(6, m.ime - m.resizeGap + 6);",
    );
    fs.writeFileSync(p, next);
    return next !== s;
  },
  "C_ime");

// ---- 3. 公式没被用上：必须红 ----
scenario("formula_not_used",
  (d) => patch(d, "pi-app/src/main/assets/app.js",
    "    var bottom = composerBottomFor({",
    "    var bottom = 86; // composerBottomFor({"),
  "composer_above_keyboard");

// ---- 4. 上限去掉：必须红 ----
scenario("no_cap",
  (d) => patch(d, "pi-app/src/main/assets/app.js",
    "    return bottom > cap ? cap : bottom;",
    "    return bottom;"),
  "D_cap");

// ---- 5. 键盘收起时不是 86：必须红 ----
scenario("closed_not_86",
  (d) => patch(d, "pi-app/src/main/assets/app.js",
    "    if (!m || !m.kbd) return 86;",
    "    if (!m || !m.kbd) return 6;"),
  "closed_is_86");

// ---- 6. 缺文件也要红 ----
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
