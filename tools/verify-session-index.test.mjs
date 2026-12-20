// verify-session-index.mjs 的自测：证明它真能拦住「索引退化成全量扫描」。
//
// 这条门禁的价值全在负例上：静态检查永远绿、真跑也绿，但如果有人把增量判断
// 写错（比如用 return@ 跳出同步块），搜索结果照样对，只是每次按键都重读所有
// 会话 —— 用户体感是「搜索还是卡」，而中间量断言全过。这里直接改一份副本，
// 把增量判断破坏掉，门禁必须红。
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
  "pi-app/src/main/java/dev/pidesktop/SessionIndex.kt",
  "pi-app/src/main/java/dev/pidesktop/WebBridge.java",
];

function makeRepo(mutate) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sidx-test-"));
  fs.mkdirSync(path.join(dir, "tools"), { recursive: true });
  fs.copyFileSync(path.join(here, "verify-session-index.mjs"), path.join(dir, "tools/verify-session-index.mjs"));
  for (const rel of FILES) {
    fs.mkdirSync(path.join(dir, path.dirname(rel)), { recursive: true });
    let s = fs.readFileSync(path.join(root, rel), "utf8");
    if (mutate) s = mutate(rel, s);
    fs.writeFileSync(path.join(dir, rel), s);
  }
  return dir;
}
function runIn(dir) {
  const r = spawnSync(process.execPath, [path.join(dir, "tools/verify-session-index.mjs")], {
    cwd: dir, encoding: "utf8", timeout: 900000,
  });
  return { code: r.status, out: (r.stdout || "") + (r.stderr || "") };
}

// 1. 真实仓库通过
{
  const r = runIn(root);
  chk("real_repo_passes", r.code === 0 && /SESSION INDEX GATE PASS/.test(r.out), r.out.slice(0, 400));
}

// 2. 增量判断被写坏（return@ 跳出同步块）必须红
{
  const dir = makeRepo((rel, s) => {
    if (!rel.endsWith("SessionIndex.kt")) return s;
    return s
      .replace("            if (fresh) continue\n", "            if (fresh) { }\n")
      .replace("            val fresh = synchronized(lock) {", "            @Suppress(\"UNUSED\") val fresh = synchronized(lock) {");
  });
  try {
    const r = runIn(dir);
    chk("catches_broken_incremental", r.code !== 0 && /磁盘只该读 1 次/.test(r.out), r.out.slice(-500));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

// 3. 桥不委托（退回自己扫文件）必须红
{
  const dir = makeRepo((rel, s) => {
    if (!rel.endsWith("WebBridge.java")) return s;
    return s.replace("return SessionIndex.search(dir, query, 40);", "return \"[]\";");
  });
  try {
    const r = runIn(dir);
    chk("catches_undeligated_bridge", r.code !== 0 && /必须委托给 SessionIndex/.test(r.out), r.out.slice(-400));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

// 4. 单字查询被放开（界面语义破坏）必须红
{
  const dir = makeRepo((rel, s) => {
    if (!rel.endsWith("SessionIndex.kt")) return s;
    return s.replace('if (q.length < 2) return "[]"', 'if (q.isEmpty()) return "[]"');
  });
  try {
    const r = runIn(dir);
    chk("catches_single_char_search", r.code !== 0, r.out.slice(-400));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

console.log(`session index gate self-test: ${pass} pass, ${fail} fail`);
process.exit(fail ? 1 : 0);
