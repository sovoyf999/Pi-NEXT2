// CSS 快照门禁的自测：改坏一个变量必须变红。
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const gate = path.join(here, "verify-css-vars.mjs");
const repo = path.resolve(here, "..");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pi-css-test-"));

function run(args, env) {
  return spawnSync(process.execPath, args, { encoding: "utf8", env: env || process.env });
}

function cleanup() { fs.rmSync(tmp, { recursive: true, force: true }); }
process.on("exit", cleanup);

const checks = [];
function check(name, ok) {
  checks.push([name, ok]);
  if (!ok) console.error("  x " + name);
}

// 基线存在时，改一个 CSS 变量并确认门禁变红。
// 用隔离的假仓库：复制门禁和基线，CSS 通过 assets 符号链接指向临时副本。
const fixture = path.join(tmp, "repo");
fs.mkdirSync(path.join(fixture, "tools"), { recursive: true });
fs.mkdirSync(path.join(fixture, "pi-app/src/main/assets"), { recursive: true });
fs.copyFileSync(gate, path.join(fixture, "tools/verify-css-vars.mjs"));
const assets = path.join(fixture, "pi-app/src/main/assets");
for (const f of fs.readdirSync(path.join(repo, "pi-app/src/main/assets"))) {
  if (f === "usr.zip" || f === "uploads") continue;
  const from = path.join(repo, "pi-app/src/main/assets", f);
  const to = path.join(assets, f);
  const st = fs.statSync(from);
  if (st.isDirectory()) fs.cpSync(from, to, { recursive: true });
  else fs.copyFileSync(from, to);
}
const tokensPath = path.join(assets, "tokens.css");
const tokensOriginal = fs.readFileSync(tokensPath, "utf8");
const baselinePath = path.join(fixture, "tools/css-vars-baseline.json");
fs.writeFileSync(baselinePath, fs.readFileSync(path.join(repo, "tools/css-vars-baseline.json"), "utf8"));

function runGate() { return run([path.join(fixture, "tools/verify-css-vars.mjs")]); }

const r0 = runGate();
check("基线一致时通过", r0.status === 0);

// tokens.css 是唯一主题来源：深色强调色在 :root/body.dark 块里。
const mutatedDark = tokensOriginal.replace("--accent: #277af7;", "--accent: #123456;");
check("深色强调色锚点存在", mutatedDark !== tokensOriginal);
fs.writeFileSync(tokensPath, mutatedDark);
const r1 = runGate();
check("tokens.css 深色 --accent 改值后失败",
  r1.status !== 0 && /--accent/.test(r1.stderr || ""));

// 浅色强调色同样独立一行，改坏必须红。
fs.writeFileSync(tokensPath, tokensOriginal.replace("--accent: #3482ff;", "--accent: #654321;"));
const r1b = runGate();
check("tokens.css 浅色 --accent 改值后失败", r1b.status !== 0 && /--accent/.test(r1b.stderr || ""));

// 还原后必须恢复通过。
fs.writeFileSync(tokensPath, tokensOriginal);
const r2 = runGate();
check("还原后恢复通过", r2.status === 0);

const bad = checks.filter(([, ok]) => !ok);
if (bad.length) {
  console.error(`CSS VARS SELFTEST: FAIL (${bad.length}/${checks.length})`);
  process.exit(1);
}
console.log(`CSS VARS SELFTEST: PASS (${checks.length} 项)`);
