// verify-browser-unit.mjs 的自测：真仓库通过、用例数对得上、注入回归必须红。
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
  const r = spawnSync(process.execPath, [path.join(dir, "tools/verify-browser-unit.mjs")], {
    cwd: dir, encoding: "utf8",
  });
  return { code: r.status, out: (r.stdout || "") + (r.stderr || "") };
}
const FILES = [
  "tools/verify-browser-unit.mjs",
  "pi-app/src/main/assets/session-export.js",
  "pi-app/src/main/assets/export-browser.js",
  "pi-app/src/main/assets/app.js",
  "pi-app/src/main/assets/index.html",
  "pi-app/src/main/java/dev/pidesktop/WebBridge.java",
  "pi-app/src/main/java/dev/pidesktop/BrowserPanel.kt",
];
function copyRepo(dir) {
  for (const f of FILES) {
    const dst = path.join(dir, f);
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.copyFileSync(path.join(root, f), dst);
  }
}

const real = runIn(root);
chk("real_repo_passes", real.code === 0 && /browser unit gate OK: 7\/7/.test(real.out), real.out.slice(0, 300));
const src = fs.readFileSync(path.join(here, "verify-browser-unit.mjs"), "utf8");
const nums = [...src.matchAll(/^\/\/ (\d+)\. /gm)].map((m) => Number(m[1]));
const maxCase = nums.length ? Math.max(...nums) : 0;
chk("case_count_matches", /7\/7/.test(real.out) && maxCase === 7, { maxCase });

// 回归一：导出 HTML 不再转义正文 → 必须红。
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "browser-test-"));
try {
  copyRepo(dir);
  let ex = fs.readFileSync(path.join(dir, "pi-app/src/main/assets/session-export.js"), "utf8");
  const before = ex;
  ex = ex.replace("escapeHtml(m.text)", "m.text");
  if (ex === before) throw new Error("escape 注入未命中");
  fs.writeFileSync(path.join(dir, "pi-app/src/main/assets/session-export.js"), ex);
  const r = runIn(dir);
  chk("escape_regression_fails", r.code !== 0, r.out.slice(0, 300));
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}

// 回归二：浏览器放行 file:// → 必须红。
const dir2 = fs.mkdtempSync(path.join(os.tmpdir(), "browser-test2-"));
try {
  copyRepo(dir2);
  let p = fs.readFileSync(path.join(dir2, "pi-app/src/main/java/dev/pidesktop/BrowserPanel.kt"), "utf8");
  const beforeKt = p;
  p = p.replace('u.startsWith("http://") || u.startsWith("https://")',
    'u.startsWith("http://") || u.startsWith("https://") || u.startsWith("file://")');
  if (p === beforeKt) throw new Error("scheme 注入未命中");
  fs.writeFileSync(path.join(dir2, "pi-app/src/main/java/dev/pidesktop/BrowserPanel.kt"), p);
  const r = runIn(dir2);
  chk("file_scheme_regression_fails", r.code !== 0, r.out.slice(0, 300));
} finally {
  fs.rmSync(dir2, { recursive: true, force: true });
}

// 回归三：浏览器 WebView 打开 file 访问 → 必须红。
const dir3 = fs.mkdtempSync(path.join(os.tmpdir(), "browser-test3-"));
try {
  copyRepo(dir3);
  let p = fs.readFileSync(path.join(dir3, "pi-app/src/main/java/dev/pidesktop/BrowserPanel.kt"), "utf8");
  p = p.replace("s.allowFileAccess = false", "s.allowFileAccess = true");
  fs.writeFileSync(path.join(dir3, "pi-app/src/main/java/dev/pidesktop/BrowserPanel.kt"), p);
  const r = runIn(dir3);
  chk("file_access_regression_fails", r.code !== 0, r.out.slice(0, 300));
} finally {
  fs.rmSync(dir3, { recursive: true, force: true });
}

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) { console.error("BROWSER SELFTEST FAILED"); process.exit(1); }
console.log("BROWSER SELFTEST PASS");