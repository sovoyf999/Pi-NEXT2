// verify-live-updates.mjs 的自测：证明它真能拦住「胶囊永远不收」这类回归。
//
// 最容易犯的错不是不推送，而是推了不收 —— 用户切回来发现状态栏一直挂着
// 一条「正在运行 bash」。这里改副本，把收尾删掉，门禁必须红。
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
  else { fail++; console.log("FAIL " + name + (extra !== undefined ? " " + String(extra).slice(0, 400) : "")); }
}

const FILES = [
  "tools/ts-app/app.ts",
  "pi-app/src/main/java/dev/pidesktop/WebBridge.java",
  "pi-app/src/main/java/dev/pidesktop/PiService.kt",
  "tools/ts/bridge.d.ts",
];

function makeRepo(mutate) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "live-test-"));
  fs.mkdirSync(path.join(dir, "tools"), { recursive: true });
  fs.copyFileSync(path.join(here, "verify-live-updates.mjs"), path.join(dir, "tools/verify-live-updates.mjs"));
  for (const rel of FILES) {
    fs.mkdirSync(path.join(dir, path.dirname(rel)), { recursive: true });
    let s = fs.readFileSync(path.join(root, rel), "utf8");
    if (mutate) s = mutate(rel, s);
    fs.writeFileSync(path.join(dir, rel), s);
  }
  return dir;
}
function runIn(dir) {
  const r = spawnSync(process.execPath, [path.join(dir, "tools/verify-live-updates.mjs")], {
    cwd: dir, encoding: "utf8", timeout: 120000,
  });
  return { code: r.status, out: (r.stdout || "") + (r.stderr || "") };
}

// 1. 真实仓库通过
{
  const r = runIn(root);
  chk("real_repo_passes", r.code === 0 && /LIVE UPDATES GATE PASS/.test(r.out), r.out.slice(0, 400));
}

// 2. 本轮结束不收胶囊 → 红
{
  const dir = makeRepo((rel, s) => rel.endsWith("app.ts")
    ? s.replace("        if (slot === activeSlot) workProgressDone();\n", "")
    : s);
  try {
    const r = runIn(dir);
    chk("catches_missing_cleanup", r.code !== 0 && /本轮结束时必须收掉胶囊/.test(r.out), r.out.slice(-400));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

// 3. 通道退回 IMPORTANCE_LOW（胶囊不出现）→ 红
{
  const dir = makeRepo((rel, s) => rel.endsWith("PiService.kt")
    ? s.replace('NotificationChannel(LIVE_CHANNEL, "Pi 任务进度", NotificationManager.IMPORTANCE_DEFAULT)',
                'NotificationChannel(LIVE_CHANNEL, "Pi 任务进度", NotificationManager.IMPORTANCE_LOW)')
    : s);
  try {
    const r = runIn(dir);
    chk("catches_low_importance", r.code !== 0 && /IMPORTANCE_DEFAULT/.test(r.out), r.out.slice(-400));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

// 4. 消息增量也开始推进度（每个 token 闪一下）→ 红
{
  const dir = makeRepo((rel, s) => rel.endsWith("app.ts")
    ? s.replace("      case 'message_update':\n        handleMessageUpdate(ev);\n        break;",
                "      case 'message_update':\n        workProgress('正在生成');\n        handleMessageUpdate(ev);\n        break;")
    : s);
  try {
    const r = runIn(dir);
    chk("catches_per_token_push", r.code !== 0 && /message_update/.test(r.out), r.out.slice(-400));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

console.log(`live updates gate self-test: ${pass} pass, ${fail} fail`);
process.exit(fail ? 1 : 0);
