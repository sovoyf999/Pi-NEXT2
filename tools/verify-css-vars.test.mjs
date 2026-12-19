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
const cssPath = path.join(assets, "app.css");
const original = fs.readFileSync(cssPath, "utf8");
const baseline = fs.readFileSync(path.join(repo, "tools/css-vars-baseline.json"), "utf8");
const baselinePath = path.join(fixture, "tools/css-vars-baseline.json");
fs.writeFileSync(baselinePath, baseline);

function runGate() { return run([path.join(fixture, "tools/verify-css-vars.mjs")]); }

const r0 = runGate();
check("基线一致时通过", r0.status === 0);

// 深色主题的生效值在 app.css 的 body.dark 块里；按块定位，别误改到别处的同名声明。
const mutatedDark = original.replace(/(body\.dark\s*\{[^}]*?)--accent:\s*#0071e3;/, "$1--accent: #123456;");
fs.writeFileSync(cssPath, mutatedDark);
const r1 = runGate();
check("body.dark 的 --accent 改值后失败",
  mutatedDark !== original && r1.status !== 0 && /--accent/.test(r1.stderr || ""));

// 只改 :root 初始值也必须红：主题会覆盖 body 上的值，但没覆盖的地方用根值。
fs.writeFileSync(cssPath, original.replace("  --accent: #d97757;", "  --accent: #ff0000;"));
const r1b = runGate();
check(":root 的 --accent 改值后失败", r1b.status !== 0 && /html --accent/.test(r1b.stderr || ""));
fs.writeFileSync(cssPath, original);

// 浅色主题的生效值在最后加载的 ui-style.css（首帧默认强调色）：改坏必须红。
const stylePath = path.join(assets, "ui-style.css");
const styleOriginal = fs.readFileSync(stylePath, "utf8");
const mutatedLight = styleOriginal.replace("  --accent: #0071e3;", "  --accent: #123456;");
fs.writeFileSync(stylePath, mutatedLight);
const r1c = runGate();
check("body.light 的 --accent 改值后失败",
  mutatedLight !== styleOriginal && r1c.status !== 0 && /--accent/.test(r1c.stderr || ""));
fs.writeFileSync(stylePath, styleOriginal);

const r2 = runGate();
check("还原后恢复通过", r2.status === 0);

const bad = checks.filter(([, ok]) => !ok);
if (bad.length) {
  console.error(`CSS VARS SELFTEST: FAIL (${bad.length}/${checks.length})`);
  process.exit(1);
}
console.log(`CSS VARS SELFTEST: PASS (${checks.length} 项)`);
