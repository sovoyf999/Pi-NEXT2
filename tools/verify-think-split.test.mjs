// verify-think-split.mjs 的自测：证明它真能拦住「思考又堆回一个窗」。
//
// 负例改 app.js 副本：把 beginThinkRound 退回「复用上一张卡」的旧写法
// （不新建 details，往 view.thinkBody 里加 section），门禁的行为断言必须红。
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
  else { fail++; console.log("FAIL " + name + (extra !== undefined ? " " + String(extra).slice(0, 300) : "")); }
}

const FILES = [
  "pi-app/src/main/assets/app.js",
  "pi-app/src/main/assets/app.css",
  "pi-app/src/main/assets/index.html",
  "pi-app/src/main/java/dev/pidesktop/WebBridge.java",
];

function makeRepo(mutate) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "think-split-test-"));
  fs.mkdirSync(path.join(dir, "tools"), { recursive: true });
  fs.copyFileSync(path.join(here, "verify-think-split.mjs"), path.join(dir, "tools/verify-think-split.mjs"));
  const assets = path.join(root, "pi-app/src/main/assets");
  const dst = path.join(dir, "pi-app/src/main/assets");
  fs.mkdirSync(dst, { recursive: true });
  for (const n of fs.readdirSync(assets)) {
    if (n === "usr.zip" || n === "uploads") continue;
    const from = path.join(assets, n), to = path.join(dst, n);
    if (fs.statSync(from).isDirectory()) fs.cpSync(from, to, { recursive: true });
    else fs.copyFileSync(from, to);
  }
  for (const rel of FILES) {
    if (rel.startsWith("pi-app/src/main/assets/")) continue; // 已整目录拷
    fs.mkdirSync(path.join(dir, path.dirname(rel)), { recursive: true });
    fs.copyFileSync(path.join(root, rel), path.join(dir, rel));
  }
  if (mutate) {
    const p = path.join(dst, "app.js");
    fs.writeFileSync(p, mutate(fs.readFileSync(p, "utf8")));
  }
  return dir;
}
function runIn(dir) {
  const r = spawnSync(process.execPath, [path.join(dir, "tools/verify-think-split.mjs")], {
    cwd: dir, encoding: "utf8", timeout: 180000,
  });
  return { code: r.status, out: (r.stdout || "") + (r.stderr || "") };
}

// 1. 真实仓库通过
{
  const r = runIn(root);
  chk("real_repo_passes", r.code === 0 && /THINK SPLIT GATE PASS/.test(r.out), r.out.slice(-300));
}

// 2. beginThinkRound 退回「复用旧卡、加 section」→ 行为红
{
  const dir = makeRepo((s) => s.replace(
    /function beginThinkRound\(view\) \{[\s\S]*?\n  \}/,
    `function beginThinkRound(view) {
    if (!view.thinkCard || !view.thinkCard.isConnected) {
      var det = document.createElement('details');
      det.className = 'thinking';
      det.innerHTML = '<summary></summary><div class="think-body"></div>';
      view.body.appendChild(det);
      view.thinkCard = det;
      view.thinkBody = det.querySelector('.think-body');
    }
    var sec = document.createElement('div');
    sec.className = 'think-round';
    var body = document.createElement('div');
    body.className = 'think-round-body';
    sec.appendChild(body);
    view.thinkBody.appendChild(sec);
    view.thinkRoundBody = body;
    view.thinkRoundEl = sec;
    view.thinkRoundActive = true;
    return body;
  }`));
  try {
    const r = runIn(dir);
    chk("catches_reused_card", r.code !== 0 && /two_thinking_cards|order_think_tool_think_text/.test(r.out), r.out.slice(-400));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

// 3. 摘要退回累加所有 round → 静态红
{
  const dir = makeRepo((s) => s.replace(
    "var chars = String(bodyEl.textContent || '').length;",
    "var chars = 0; var bs = bodyEl.querySelectorAll('.think-round-body'); for (var i = 0; i < bs.length; i++) chars += String(bs[i].textContent || '').length;"));
  try {
    const r = runIn(dir);
    chk("catches_accumulated_summary", r.code !== 0 && /summary_counts_own_card/.test(r.out), r.out.slice(-300));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

console.log(`think split gate self-test: ${pass} pass, ${fail} fail`);
process.exit(fail ? 1 : 0);
