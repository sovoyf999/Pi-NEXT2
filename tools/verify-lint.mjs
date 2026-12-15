// Lint 门禁：ESLint（四条基础规则）+ tsc --checkJs。
//
// 为什么单独一道门禁：这两项都是「跑一次就知道」，但都是外部工具，CI 里各写一行
// 的话失败信息散落在两处、也没法本地一条命令复现。这里把它们收成一道，输出统一。
//
// 允许的失败：none。ESLint 的 error 数必须为 0；no-var 是 warning，不阻断。
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const problems = [];
const notes = [];

function run(cmd, args, label) {
  const r = spawnSync(cmd, args, { cwd: root, encoding: "utf8", timeout: 300000, maxBuffer: 64 * 1024 * 1024 });
  return { status: r.status, out: r.stdout || "", err: r.stderr || "", label };
}

// ---- ESLint ----
const eslintBin = path.join(root, "node_modules/.bin/eslint");
if (!fs.existsSync(eslintBin)) {
  problems.push("缺少 node_modules/.bin/eslint（先跑 npm ci）");
} else {
  const r = run(eslintBin, [
    "--format", "json",
    "pi-app/src/main/assets/*.js",
    "tools/*.mjs",
  ], "eslint");
  if (r.status !== 0) {
    let parsed = null;
    try { parsed = JSON.parse(r.out); } catch { /* 非 JSON 说明 ESLint 自己崩了 */ }
    if (parsed) {
      const errors = [];
      for (const f of parsed) {
        for (const m of f.messages || []) {
          if (m.severity === 2) {
            errors.push(`${path.relative(root, f.filePath)}:${m.line}:${m.column}  ${m.ruleId}  ${m.message}`);
          }
        }
      }
      if (errors.length) {
        problems.push(`ESLint 报 ${errors.length} 个 error：`);
        for (const e of errors.slice(0, 20)) problems.push("  " + e);
        if (errors.length > 20) problems.push(`  …还有 ${errors.length - 20} 个`);
      } else {
        problems.push("ESLint 退出码非 0 但没有 error 条目：\n" + (r.err || r.out).slice(0, 800));
      }
    } else {
      problems.push("ESLint 无法解析输出（工具本身出错？）：\n" + (r.err || r.out).slice(0, 800));
    }
  } else {
    // 统计 warning 数，作为进度提示，不阻断。
    try {
      const parsed = JSON.parse(r.out);
      let warn = 0;
      for (const f of parsed) for (const m of f.messages || []) if (m.severity === 1) warn++;
      if (warn) notes.push(`ESLint warning ${warn} 个（no-var 为主，后续逐模块收紧）`);
    } catch { /* 忽略 */ }
  }
}

// ---- tsc --checkJs ----
const tscBin = path.join(root, "node_modules/.bin/tsc");
const tsconfig = path.join(root, "tools/ts/tsconfig.checkjs.json");
if (!fs.existsSync(tscBin)) {
  problems.push("缺少 node_modules/.bin/tsc（先跑 npm ci）");
} else if (!fs.existsSync(tsconfig)) {
  problems.push("缺少 tools/ts/tsconfig.checkjs.json");
} else {
  const r = run(tscBin, ["-p", tsconfig], "tsc");
  if (r.status !== 0) {
    const lines = (r.out + r.err).split("\n").filter((l) => /error TS\d+/.test(l));
    problems.push(`checkJs 报 ${lines.length} 个类型错误：`);
    for (const l of lines.slice(0, 20)) problems.push("  " + l.trim());
    if (lines.length > 20) problems.push(`  …还有 ${lines.length - 20} 个`);
  }
}

if (problems.length) {
  console.error("LINT: FAIL");
  for (const p of problems) console.error("  x " + p);
  process.exit(1);
}
for (const n of notes) console.log("  ~ " + n);
console.log("LINT: PASS（ESLint 0 error，checkJs 0 error）");
