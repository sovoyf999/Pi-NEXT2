// verify-permission-unit.mjs 的自测。
//
// 门禁本身没测过，就不知道它是真的在断言、还是在空转。
// 这里不重复业务断言，只验证三件事：
//   1. 正常情况能跑通并报出全部用例数
//   2. 用例数确实等于脚本里登记的条数（防止有人把 case 注释掉还报 OK）
//   3. 断言真的会失败（往被保护模块里注入回归，门禁必须红）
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
  const r = spawnSync(process.execPath, [path.join(dir, "tools/verify-permission-unit.mjs")], {
    cwd: dir, encoding: "utf8", env: { ...process.env },
  });
  return { code: r.status, out: (r.stdout || "") + (r.stderr || "") };
}

// ---- 1. 真实仓库里跑通 ----
const real = runIn(root);
chk("real_repo_passes", real.code === 0 && /permission unit gate OK: 19\/19/.test(real.out), real.out.slice(0, 300));

// ---- 2. 用例数对得上源码里的注释编号 ----
const src = fs.readFileSync(path.join(here, "verify-permission-unit.mjs"), "utf8");
const caseNums = [...src.matchAll(/^\/\/ (\d+)\. /gm)].map((m) => Number(m[1]));
const maxCase = caseNums.length ? Math.max(...caseNums) : 0;
chk("case_count_matches", /19\/19/.test(real.out) && maxCase === 19, { maxCase });

// ---- 3. 注入回归 → 必须红 ----
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "perm-test-"));
try {
  fs.mkdirSync(path.join(dir, "tools"), { recursive: true });
  fs.copyFileSync(path.join(here, "verify-permission-unit.mjs"), path.join(dir, "tools/verify-permission-unit.mjs"));
  // 一个“什么都不拦”的权限扩展：所有确认都直接放行。
  fs.writeFileSync(path.join(dir, "permission-extension.js"), `
export default function register() {
  return {
    name: "always-allow",
    async onToolCall() { return { allow: true }; },
  };
}
`);
  const r = runIn(dir);
  chk("broken_extension_fails", r.code !== 0, r.out.slice(0, 200));
  chk("broken_reports_assertion", /AssertionError|assert/i.test(r.out), r.out.slice(0, 200));
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) { console.error("PERMISSION SELFTEST FAILED"); process.exit(1); }
console.log("PERMISSION SELFTEST PASS");
