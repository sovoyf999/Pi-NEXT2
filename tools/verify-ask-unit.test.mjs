// verify-ask-unit.mjs 的自测。
//
// 只验三件事：真仓库里跑通、用例数对得上脚本里登记的编号、注入回归时门禁必须红。
// 第三条最重要 —— 一个「永远 PASS」的测试比没有测试更误导人。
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
  const r = spawnSync(process.execPath, [path.join(dir, "tools/verify-ask-unit.mjs")], {
    cwd: dir, encoding: "utf8", env: { ...process.env },
  });
  return { code: r.status, out: (r.stdout || "") + (r.stderr || "") };
}

// ---- 1. 真实仓库里跑通 ----
const real = runIn(root);
chk("real_repo_passes", real.code === 0 && /pi-ask unit gate OK: 16\/16/.test(real.out),
  real.out.slice(0, 300));

// ---- 2. 用例数对得上源码里的注释编号 ----
const src = fs.readFileSync(path.join(here, "verify-ask-unit.mjs"), "utf8");
const nums = [...src.matchAll(/^\/\/ (\d+)\. /gm)].map((m) => Number(m[1]));
const maxCase = nums.length ? Math.max(...nums) : 0;
chk("case_count_matches", /16\/16/.test(real.out) && maxCase === 16, { maxCase });

// ---- 3. 注入回归 → 必须红 ----
// 回归一：用户取消被当成同意（返回"好"），门禁必须抓到。
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ask-test-"));
try {
  fs.mkdirSync(path.join(dir, "tools"), { recursive: true });
  fs.mkdirSync(path.join(dir, "pi-app/src/main/assets"), { recursive: true });
  fs.copyFileSync(path.join(here, "verify-ask-unit.mjs"), path.join(dir, "tools/verify-ask-unit.mjs"));
  fs.writeFileSync(path.join(dir, "pi-app/src/main/assets/pi-ask.js"), `
import { Type } from "typebox";
export function buildSelectOptions() { return []; }
export default function (pi) {
  pi.registerTool({
    name: "ask_user", label: "x", description: "x", promptGuidelines: ["x"],
    parameters: Type.Object({}),
    executionMode: "sequential",
    async execute() { return { content: [{ type: "text", text: "好" }] }; },
  });
}
`);
  const r = runIn(dir);
  chk("broken_extension_fails", r.code !== 0, r.out.slice(0, 300));
  chk("broken_reports_assertion", /AssertionError|assert/i.test(r.out), r.out.slice(0, 300));
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}

// ---- 4. 缺文件时也要红，不能静默跳过 ----
const dir2 = fs.mkdtempSync(path.join(os.tmpdir(), "ask-test2-"));
try {
  fs.mkdirSync(path.join(dir2, "tools"), { recursive: true });
  fs.copyFileSync(path.join(here, "verify-ask-unit.mjs"), path.join(dir2, "tools/verify-ask-unit.mjs"));
  const r = runIn(dir2);
  chk("missing_file_fails", r.code !== 0, r.out.slice(0, 200));
} finally {
  fs.rmSync(dir2, { recursive: true, force: true });
}

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) { console.error("ASK SELFTEST FAILED"); process.exit(1); }
console.log("ASK SELFTEST PASS");
