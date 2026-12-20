// verify-app-ts.mjs 的自测：证明漂移门禁两个方向都能拦。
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
  else { fail++; console.log("FAIL " + name + (extra !== undefined ? " " + String(extra).slice(0, 200) : "")); }
}

const FILES = [
  "tools/erase-types.mjs",
  "tools/ts-app/app.ts",
  "tools/ts-app/tsconfig.json",
  "tools/ts/assets-globals.d.ts",
  "tools/ts/bridge.d.ts",
  "pi-app/src/main/assets/app.js",
];

function makeRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "appts-test-"));
  // tsc 需要 node_modules；符号链接过去（只读使用）
  fs.symlinkSync(path.join(root, "node_modules"), path.join(dir, "node_modules"));
  for (const rel of FILES) {
    fs.mkdirSync(path.join(dir, path.dirname(rel)), { recursive: true });
    fs.copyFileSync(path.join(root, rel), path.join(dir, rel));
  }
  fs.copyFileSync(path.join(here, "verify-app-ts.mjs"), path.join(dir, "tools/verify-app-ts.mjs"));
  return dir;
}
function runIn(dir) {
  const r = spawnSync(process.execPath, [path.join(dir, "tools/verify-app-ts.mjs")], {
    cwd: dir, encoding: "utf8", timeout: 300000,
  });
  return { code: r.status, out: (r.stdout || "") + (r.stderr || "") };
}

// 1. 真实仓库通过
{
  const r = spawnSync(process.execPath, [path.join(here, "verify-app-ts.mjs")], { cwd: root, encoding: "utf8", timeout: 300000 });
  chk("real_repo_passes", r.status === 0 && /APP TS GATE PASS/.test(r.stdout || ""), (r.stdout || r.stderr || "").slice(0, 200));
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

// 2. 手改 app.js（产物漂移）必须红
scenario("hand_edited_js",
  (d) => {
    const p = path.join(d, "pi-app/src/main/assets/app.js");
    const s = fs.readFileSync(p, "utf8");
    fs.writeFileSync(p, s.replace("var ASK_TAG = 'PI_ASK_V1:';", "var ASK_TAG = 'PI_ASK_V2:';"));
    return true;
  },
  "no_drift");

// 3. 改 app.ts 不重构建 必须红
scenario("ts_changed_not_built",
  (d) => {
    const p = path.join(d, "tools/ts-app/app.ts");
    const s = fs.readFileSync(p, "utf8");
    fs.writeFileSync(p, s.replace("var ASK_TAG = 'PI_ASK_V1:';", "var ASK_TAG = 'PI_ASK_V2:';"));
    return true;
  },
  "no_drift");

// 4. app.ts 引入类型错误 必须红
scenario("type_error_in_ts",
  (d) => {
    const p = path.join(d, "tools/ts-app/app.ts");
    const s = fs.readFileSync(p, "utf8");
    fs.writeFileSync(p, s.replace("var S: any = {", "var S: number = {"));
    return true;
  },
  "tsc_zero_errors");

for (const c of cases) {
  chk("anchor_intact:" + c.name, c.ok, "用例没改到东西");
  chk("fails:" + c.name, c.red, c.out.slice(0, 200));
  if (c.msg !== true) chk("message:" + c.name, c.msg, c.out.slice(0, 200));
}

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) { console.error("APP TS SELFTEST FAILED"); process.exit(1); }
console.log("APP TS SELFTEST PASS");
