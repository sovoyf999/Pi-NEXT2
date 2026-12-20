// verify-lint.mjs 的自测：在临时假仓库里跑真实门禁，逐个注入回归，断言必须变红。
//
// 一条悄悄失效的门禁比没有门禁更危险。这里验证三件事：
//   1. 干净的代码 → 绿
//   2. 用了未定义变量 → 红（no-undef）
//   3. 声明了没用的变量 → 红（no-unused-vars）
//   4. checkJs 能抓到类型错误 → 红
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
let passed = 0;
const ok = (cond, msg) => { assert.ok(cond, msg); passed++; };

const NODE_MODULES = path.join(root, "node_modules");
if (!fs.existsSync(path.join(NODE_MODULES, ".bin/eslint"))) {
  console.log("SKIP: 没有 node_modules（先 npm ci）");
  process.exit(0);
}

function makeRepo(jsSource) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-lint-selftest-"));
  fs.mkdirSync(path.join(dir, "tools/ts"), { recursive: true });
  fs.mkdirSync(path.join(dir, "pi-app/src/main/assets"), { recursive: true });
  // 门禁脚本 + 配置 + tsconfig + 声明文件
  for (const rel of [
    "tools/verify-lint.mjs",
    "tools/ts/tsconfig.checkjs.json",
    "tools/ts/assets-globals.d.ts",
    "eslint.config.mjs",
  ]) {
    const src = path.join(root, rel);
    if (fs.existsSync(src)) fs.copyFileSync(src, path.join(dir, rel));
  }
  // 用符号链接复用真实的 node_modules，避免每个用例都装一遍。
  fs.symlinkSync(NODE_MODULES, path.join(dir, "node_modules"), "dir");
  // 用 extras.js：它既在 eslint 的检查范围里，也在 tsconfig.checkjs.json 的
  // include 里。不能写 app.js —— 那是 app.ts 的产物，已在 eslint ignores 中，
  // 全被忽略时 ESLint 会直接报错，门禁自测就永远红。
  fs.writeFileSync(path.join(dir, "pi-app/src/main/assets/extras.js"), jsSource);
  return dir;
}

function run(dir) {
  const r = spawnSync("node", ["tools/verify-lint.mjs"], {
    cwd: dir, encoding: "utf8", timeout: 300000, maxBuffer: 64 * 1024 * 1024,
  });
  return { code: r.status, out: (r.stdout || "") + (r.stderr || "") };
}

const dirs = [];
const CLEAN = `'use strict';\nfunction hello(name) {\n  return 'hi ' + name;\n}\nhello('pi');\n`;

try {
  // 1. 干净代码必须绿。
  {
    const d = makeRepo(CLEAN); dirs.push(d);
    const r = run(d);
    ok(r.code === 0, `基线应当通过，实际退出码 ${r.code}：\n${r.out.slice(0, 900)}`);
    ok(/LINT: PASS/.test(r.out), "基线输出里应当有 LINT: PASS");
  }

  // 2. no-undef：用了没定义的变量。
  {
    const d = makeRepo(CLEAN + "\nnotDefinedAnywhere();\n"); dirs.push(d);
    const r = run(d);
    ok(r.code !== 0, "no-undef 负例应当失败");
    ok(/no-undef/.test(r.out), `应当点名 no-undef，实际：\n${r.out.slice(0, 600)}`);
  }

  // 3. no-unused-vars：声明了没人用。
  {
    const d = makeRepo(CLEAN + "\nvar neverUsed = 1;\n"); dirs.push(d);
    const r = run(d);
    ok(r.code !== 0, "no-unused-vars 负例应当失败");
    ok(/no-unused-vars/.test(r.out), `应当点名 no-unused-vars，实际：\n${r.out.slice(0, 600)}`);
  }

  // 4. checkJs：类型错误。
  {
    const bad = `'use strict';\n/** @type {string} */\nvar s = 42;\ns.length;\n`;
    const d = makeRepo(bad); dirs.push(d);
    const r = run(d);
    ok(r.code !== 0, "checkJs 负例应当失败");
    ok(/checkJs/.test(r.out), `应当报告 checkJs 错误，实际：\n${r.out.slice(0, 600)}`);
  }
} finally {
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
}

console.log(`LINT 门禁自测: PASS（${passed} 项）`);
