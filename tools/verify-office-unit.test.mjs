// verify-office-unit.mjs 的自测：真仓库通过、用例数对得上、注入 XXE 回归必须红。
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
  const r = spawnSync(process.execPath, [path.join(dir, "tools/verify-office-unit.mjs")], {
    cwd: dir, encoding: "utf8", maxBuffer: 1024 * 1024,
  });
  return { code: r.status, out: (r.stdout || "") + (r.stderr || "") };
}
const FILES = [
  "tools/verify-office-unit.mjs", "pi-app/src/main/assets/office-core.js",
  "pi-app/src/main/assets/app.js", "pi-app/src/main/assets/index.html",
  "pi-app/src/main/java/dev/pidesktop/WebBridge.java",
  "pi-app/src/main/assets/usr.zip",
];
function copyRepo(dir) {
  for (const f of FILES) {
    const src = path.join(root, f);
    // usr.zip 是发布产物、不进 git，CI 里没有；缺了就跳过，门禁自己也会 SKIP。
    if (!fs.existsSync(src)) continue;
    const dst = path.join(dir, f);
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.copyFileSync(src, dst);
  }
  // 复制 gate 依赖的 check-runtime-pack.py（usr.zip 检查）
  const dst = path.join(dir, "tools/check-runtime-pack.py");
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.copyFileSync(path.join(root, "tools/check-runtime-pack.py"), dst);
  const perm = path.join(dir, "permission-extension.js");
  fs.copyFileSync(path.join(root, "permission-extension.js"), perm);
}

const real = runIn(root);
chk("real_repo_passes", real.code === 0 && /office unit gate OK: 8\/8/.test(real.out), real.out.slice(0, 300));
const src = fs.readFileSync(path.join(here, "verify-office-unit.mjs"), "utf8");
const nums = [...src.matchAll(/^\/\/ (\d+)\. /gm)].map((m) => Number(m[1]));
const maxCase = nums.length ? Math.max(...nums) : 0;
chk("case_count_matches", /8\/8/.test(real.out) && maxCase === 8, { maxCase });

// 回归一：office-core 去掉 DOCTYPE 拒绝 → 必须红。
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "office-test-"));
try {
  copyRepo(dir);
  let core = fs.readFileSync(path.join(dir, "pi-app/src/main/assets/office-core.js"), "utf8");
  core = core.replace('return /<!DOCTYPE|<!ENTITY|<\\?xml-stylesheet|<!\\[CDATA\\[/i.test(String(xml || \'\'));', 'return false;');
  if (core === fs.readFileSync(path.join(dir, "pi-app/src/main/assets/office-core.js"), "utf8")) {
    throw new Error("XXE 注入未命中");
  }
  fs.writeFileSync(path.join(dir, "pi-app/src/main/assets/office-core.js"), core);
  const r = runIn(dir);
  chk("xxe_guard_regression_fails", r.code !== 0, r.out.slice(0, 300));
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}

// 回归二：去掉桥扩展名白名单 → 必须红。
const dir2 = fs.mkdtempSync(path.join(os.tmpdir(), "office-test2-"));
try {
  copyRepo(dir2);
  let bridge = fs.readFileSync(path.join(dir2, "pi-app/src/main/java/dev/pidesktop/WebBridge.java"), "utf8");
  bridge = bridge.replace('return fileError("只支持 docx / xlsx / pptx");', '/* removed allowlist error */;');
  fs.writeFileSync(path.join(dir2, "pi-app/src/main/java/dev/pidesktop/WebBridge.java"), bridge);
  const r = runIn(dir2);
  chk("extension_allowlist_fails", r.code !== 0, r.out.slice(0, 300));
} finally {
  fs.rmSync(dir2, { recursive: true, force: true });
}

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) { console.error("OFFICE SELFTEST FAILED"); process.exit(1); }
console.log("OFFICE SELFTEST PASS");