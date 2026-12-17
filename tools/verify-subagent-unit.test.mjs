// verify-subagent-unit.mjs 的自测。
//
// 与 permission 那份同构：确认它能跑通、用例数对得上，并且注入回归后会真的红。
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
  const r = spawnSync(process.execPath, [path.join(dir, "tools/verify-subagent-unit.mjs")], {
    cwd: dir, encoding: "utf8", env: { ...process.env },
  });
  return { code: r.status, out: (r.stdout || "") + (r.stderr || "") };
}

// ---- 1. 真实仓库里跑通 ----
const real = runIn(root);
chk("real_repo_passes", real.code === 0 && /subagent unit gate OK: 12\/12/.test(real.out), real.out.slice(0, 300));

// ---- 2. 用例数对得上源码里的注释编号 ----
const src = fs.readFileSync(path.join(here, "verify-subagent-unit.mjs"), "utf8");
const caseNums = [...src.matchAll(/^\/\/ (\d+)\. /gm)].map((m) => Number(m[1]));
chk("case_count_matches", caseNums.length > 0 && Math.max(...caseNums) === 12, {
  maxCase: caseNums.length ? Math.max(...caseNums) : 0,
});

// ---- 3. 注入回归 → 必须红 ----
// 把子代理工具的 schema 改成“永远接受”，并让子进程继承 UI 确认。
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sub-test-"));
try {
  fs.mkdirSync(path.join(dir, "tools"), { recursive: true });
  fs.copyFileSync(path.join(here, "verify-subagent-unit.mjs"), path.join(dir, "tools/verify-subagent-unit.mjs"));
  fs.mkdirSync(path.join(dir, "pi-app/src/main/assets"), { recursive: true });
  fs.writeFileSync(path.join(dir, "pi-app/src/main/assets/pi-subagent.js"), `
export default function register() {
  return {
    name: "subagent-broken",
    tools: [{ name: "subagent", schema: {}, async run() { return "ok"; } }],
  };
}
`);
  const r = runIn(dir);
  chk("broken_module_fails", r.code !== 0, r.out.slice(0, 300));
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) { console.error("SUBAGENT SELFTEST FAILED"); process.exit(1); }
console.log("SUBAGENT SELFTEST PASS");
