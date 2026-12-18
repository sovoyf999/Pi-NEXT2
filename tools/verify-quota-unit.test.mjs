// verify-quota-unit.mjs 的自测：真仓库通过、用例数对得上、注入回归必须红。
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
  const r = spawnSync(process.execPath, [path.join(dir, "tools/verify-quota-unit.mjs")], {
    cwd: dir, encoding: "utf8", env: { ...process.env },
  });
  return { code: r.status, out: (r.stdout || "") + (r.stderr || "") };
}
const FILES = [
  "tools/verify-quota-unit.mjs", "pi-app/src/main/assets/quota-core.js",
  "pi-app/src/main/assets/quota-panel.js", "pi-app/src/main/assets/index.html",
  "pi-app/src/main/assets/app.js", "pi-app/src/main/java/dev/pidesktop/WebBridge.java",
];
function copyRepo(dir) {
  for (const f of FILES) {
    const dst = path.join(dir, f);
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.copyFileSync(path.join(root, f), dst);
  }
}

const real = runIn(root);
chk("real_repo_passes", real.code === 0 && /quota unit gate OK: 6\/6/.test(real.out), real.out.slice(0, 300));
const src = fs.readFileSync(path.join(here, "verify-quota-unit.mjs"), "utf8");
const nums = [...src.matchAll(/^\/\/ (\d+)\. /gm)].map((m) => Number(m[1]));
const maxCase = nums.length ? Math.max(...nums) : 0;
chk("case_count_matches", /6\/6/.test(real.out) && maxCase === 6, { maxCase });

// 回归一：去掉桥端点白名单断言（换成任意 URL）→ 必须红。
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "quota-test-"));
try {
  copyRepo(dir);
  let bridge = fs.readFileSync(path.join(dir, "pi-app/src/main/java/dev/pidesktop/WebBridge.java"), "utf8");
  bridge = bridge.replace('|| url.equals("https://openrouter.ai/api/v1/credits");', '|| true; // SSRF regression');
  fs.writeFileSync(path.join(dir, "pi-app/src/main/java/dev/pidesktop/WebBridge.java"), bridge);
  const r = runIn(dir);
  chk("whitelist_regression_fails", r.code !== 0, r.out.slice(0, 300));
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}

// 回归二：把预设端点改成 http（明文）→ 必须红。
const dir2 = fs.mkdtempSync(path.join(os.tmpdir(), "quota-test2-"));
try {
  copyRepo(dir2);
  let core = fs.readFileSync(path.join(dir2, "pi-app/src/main/assets/quota-core.js"), "utf8");
  core = core.replace('https://api.moonshot.cn/v1', 'http://api.moonshot.cn/v1');
  fs.writeFileSync(path.join(dir2, "pi-app/src/main/assets/quota-core.js"), core);
  const r = runIn(dir2);
  chk("insecure_preset_fails", r.code !== 0, r.out.slice(0, 300));
} finally {
  fs.rmSync(dir2, { recursive: true, force: true });
}

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) { console.error("QUOTA SELFTEST FAILED"); process.exit(1); }
console.log("QUOTA SELFTEST PASS");