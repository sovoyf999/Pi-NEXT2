// verify-git-unit.mjs 的自测：真仓库通过、用例数对得上、注入回归必须红。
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
  const r = spawnSync(process.execPath, [path.join(dir, "tools/verify-git-unit.mjs")], {
    cwd: dir, encoding: "utf8", env: { ...process.env },
  });
  return { code: r.status, out: (r.stdout || "") + (r.stderr || "") };
}
function copyRepo(dir, files) {
  for (const f of files) {
    const dst = path.join(dir, f);
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.copyFileSync(path.join(root, f), dst);
  }
}

const FILES = [
  "tools/verify-git-unit.mjs",
  "pi-app/src/main/assets/git-core.js",
  "pi-app/src/main/assets/git-panel.js",
  "pi-app/src/main/assets/index.html",
  "pi-app/src/main/java/dev/pidesktop/GitPanel.java",
  "pi-app/src/main/java/dev/pidesktop/WebBridge.java",
];

const real = runIn(root);
chk("real_repo_passes", real.code === 0 && /git unit gate OK: 8\/8/.test(real.out), real.out.slice(0, 300));
const src = fs.readFileSync(path.join(here, "verify-git-unit.mjs"), "utf8");
const nums = [...src.matchAll(/^\/\/ (\d+)\. /gm)].map((m) => Number(m[1]));
const maxCase = nums.length ? Math.max(...nums) : 0;
chk("case_count_matches", /8\/8/.test(real.out) && maxCase === 8, { maxCase });

// 回归一：重命名解析丢掉原路径（-z 双记录被当单记录）→ 必须红。
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "git-test-"));
try {
  copyRepo(dir, FILES);
  let coreSrc = fs.readFileSync(path.join(dir, "pi-app/src/main/assets/git-core.js"), "utf8");
  coreSrc = coreSrc.replace("orig = parts[i + 1] || '';\n        i++;", "orig = null;");
  fs.writeFileSync(path.join(dir, "pi-app/src/main/assets/git-core.js"), coreSrc);
  const r = runIn(dir);
  chk("rename_parse_fails", r.code !== 0, r.out.slice(0, 300));
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}

// 回归二：执行层偷偷加 push → 机械点名必须红。
const dir2 = fs.mkdtempSync(path.join(os.tmpdir(), "git-test2-"));
try {
  copyRepo(dir2, FILES);
  let java = fs.readFileSync(path.join(dir2, "pi-app/src/main/java/dev/pidesktop/GitPanel.java"), "utf8");
  java = java.replace('Result rc = run(repo, "commit", "-m", msg);',
    'Result rc = run(repo, "commit", "-m", msg);\n            run(repo, "push");');
  fs.writeFileSync(path.join(dir2, "pi-app/src/main/java/dev/pidesktop/GitPanel.java"), java);
  const r = runIn(dir2);
  chk("push_injection_fails", r.code !== 0, r.out.slice(0, 300));
} finally {
  fs.rmSync(dir2, { recursive: true, force: true });
}

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) { console.error("GIT SELFTEST FAILED"); process.exit(1); }
console.log("GIT SELFTEST PASS");