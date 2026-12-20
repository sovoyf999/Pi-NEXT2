// Self-test for the governance unit gate: inject regressions and confirm it reds.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..");
let pass = 0, fail = 0;
function chk(n, c, extra) {
  if (c) { pass++; console.log("PASS " + n); }
  else { fail++; console.log("FAIL " + n + (extra ? " " + JSON.stringify(extra) : "")); }
}
function makeRepo() {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "gov-unit-test-"));
  fs.mkdirSync(path.join(d, "tools"), { recursive: true });
  fs.mkdirSync(path.join(d, "pi-app/src/main/assets"), { recursive: true });
  fs.copyFileSync(path.join(here, "verify-governance-unit.mjs"), path.join(d, "tools/verify-governance-unit.mjs"));
  fs.copyFileSync(path.join(root, "pi-app/src/main/assets/pi-governance.js"),
    path.join(d, "pi-app/src/main/assets/pi-governance.js"));
  fs.copyFileSync(path.join(root, "permission-extension.js"), path.join(d, "permission-extension.js"));
  fs.copyFileSync(path.join(root, "pi-app/src/main/assets/pi-permission.js"),
    path.join(d, "pi-app/src/main/assets/pi-permission.js"));
  // 护栏只在治理仓库里生效：标记文件（AGENTS.md + .github/workflows）必须存在，
  // 否则受保护路径检查按设计直接放行，基线永远过不了。
  fs.writeFileSync(path.join(d, "AGENTS.md"), "# AGENTS\n");
  fs.mkdirSync(path.join(d, ".github/workflows"), { recursive: true });
  return d;
}
function run(d) {
  const r = spawnSync(process.execPath, [path.join(d, "tools/verify-governance-unit.mjs")], { cwd: d, encoding: "utf8" });
  return { code: r.status, out: (r.stdout || "") + (r.stderr || "") };
}

{
  const d = makeRepo();
  try {
    const r = run(d);
    chk("baseline", r.code === 0 && /6\/6/.test(r.out), r.out.slice(0, 300));
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
}
{
  const d = makeRepo();
  try {
    const p = path.join(d, "pi-app/src/main/assets/pi-governance.js");
    const s = fs.readFileSync(p, "utf8");
    fs.writeFileSync(p, s.replace('return "禁止 rm -rf 根目录或主目录";', 'return "";'));
    const r = run(d);
    chk("rm_guard_removed_fails", r.code !== 0, r.out.slice(0, 300));
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
}
{
  const d = makeRepo();
  try {
    const p = path.join(d, "pi-app/src/main/assets/pi-governance.js");
    const s = fs.readFileSync(p, "utf8");
    fs.writeFileSync(p, s.replace("if (hit) {", "if (false && hit) {"));
    const r = run(d);
    chk("protected_file_escape_fails", r.code !== 0, r.out.slice(0, 300));
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
}
{
  const d = makeRepo();
  try {
    const p = path.join(d, "pi-app/src/main/assets/pi-governance.js");
    const s = fs.readFileSync(p, "utf8");
    fs.writeFileSync(p, s.replace("if (count >= limit) {", "if (false && count >= limit) {"));
    const r = run(d);
    chk("loop_limit_removed_fails", r.code !== 0, r.out.slice(0, 300));
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
}

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) { console.error("GOVERNANCE UNIT SELFTEST FAILED"); process.exit(1); }
console.log("GOVERNANCE UNIT SELFTEST PASS");
