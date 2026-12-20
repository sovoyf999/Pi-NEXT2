// app.ts 迁移门禁：类型检查 + 产物漂移核对。
//
// 为什么要有这条：app.js 现在是产物，源码在 tools/ts-app/app.ts。
// 两个方向都会漂移：
//   1. 改了 app.ts 忘了重跑 build-app → 产物与源码不一致（APK 里是旧逻辑）
//   2. 直接手改 app.js → 下次构建被覆盖，改动悄悄丢失
// 这条门禁把两个方向都堵死：eraseTypes(app.ts) 必须与 app.js 逐字节相等。
//
// 类型检查用 tsc -p tools/ts-app/tsconfig.json（noEmit），0 error 才过。
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { eraseTypes } from "./erase-types.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const TS = path.join(root, "tools/ts-app/app.ts");
const JS = path.join(root, "pi-app/src/main/assets/app.js");

let pass = 0, fail = 0;
function chk(name, cond, extra) {
  if (cond) { pass++; console.log("PASS " + name); }
  else { fail++; console.log("FAIL " + name + (extra !== undefined ? " " + String(extra).slice(0, 300) : "")); }
}

const tsSrc = fs.existsSync(TS) ? fs.readFileSync(TS, "utf8") : "";
const jsSrc = fs.existsSync(JS) ? fs.readFileSync(JS, "utf8") : "";
chk("app_ts_exists", tsSrc.length > 100000, "tools/ts-app/app.ts 缺失或过小");
chk("app_js_exists", jsSrc.length > 100000, "assets/app.js 缺失或过小");

// ---- 1. 产物漂移：eraseTypes(app.ts) === app.js ----
if (tsSrc && jsSrc) {
  const expected = eraseTypes(tsSrc);
  if (expected === jsSrc) {
    chk("no_drift", true);
  } else {
    // 给出第一处差异的行号，方便定位
    const a = expected.split("\n"), b = jsSrc.split("\n");
    let at = -1;
    for (let i = 0; i < Math.max(a.length, b.length); i++) {
      if (a[i] !== b[i]) { at = i + 1; break; }
    }
    chk("no_drift", false,
      `app.js 与 eraseTypes(app.ts) 不一致（首个差异在第 ${at} 行）。` +
      `改了 app.ts 请跑 node tools/build-app.mjs；不要手改 app.js。`);
  }
}

// ---- 2. tsc 类型检查 ----
const tscBin = path.join(root, "node_modules/.bin/tsc");
const tsconfig = path.join(root, "tools/ts-app/tsconfig.json");
if (!fs.existsSync(tscBin)) {
  chk("tsc_available", false, "缺少 node_modules/.bin/tsc（先跑 npm ci）");
} else {
  const r = spawnSync(tscBin, ["-p", tsconfig], { cwd: root, encoding: "utf8", timeout: 300000, maxBuffer: 64 * 1024 * 1024 });
  const lines = (r.stdout || "").split("\n").filter((l) => /error TS/.test(l));
  chk("tsc_zero_errors", r.status === 0 && lines.length === 0,
    lines.slice(0, 8).join("\n"));
}

// ---- 3. 产物语法 ----
{
  const r = spawnSync(process.execPath, ["--check", JS], { encoding: "utf8", timeout: 60000 });
  chk("app_js_syntax", r.status === 0, (r.stderr || "").slice(0, 200));
}

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) { console.error("APP TS GATE FAILED"); process.exit(1); }
console.log("APP TS GATE PASS");
