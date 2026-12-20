// verify-preview-dock.mjs 的自测：证明它真能拦住「预览返回后底栏没了」。
//
// 负例直接改 app.js 副本（门禁读的是产物）：
//   1. 删掉 closePreview 里的 dockSig 重算 → 静态 + 行为都要红
//   2. 从 watchIds 里删掉 filesPage / filePreview → 静态红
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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "preview-dock-test-"));
  fs.mkdirSync(path.join(dir, "tools"), { recursive: true });
  fs.copyFileSync(path.join(here, "verify-preview-dock.mjs"), path.join(dir, "tools/verify-preview-dock.mjs"));
  for (const rel of FILES) {
    fs.mkdirSync(path.join(dir, path.dirname(rel)), { recursive: true });
    let s = fs.readFileSync(path.join(root, rel), "utf8");
    if (mutate) s = mutate(rel, s);
    fs.writeFileSync(path.join(dir, rel), s);
  }
  // 门禁还要复制其余 assets（i18n、协议层等），整目录拷过去再覆盖被改的文件
  const assets = path.join(root, "pi-app/src/main/assets");
  const dst = path.join(dir, "pi-app/src/main/assets");
  for (const n of fs.readdirSync(assets)) {
    if (n === "usr.zip" || n === "uploads") continue;
    const to = path.join(dst, n);
    if (fs.existsSync(to)) continue;
    const from = path.join(assets, n);
    if (fs.statSync(from).isDirectory()) fs.cpSync(from, to, { recursive: true });
    else fs.copyFileSync(from, to);
  }
  return dir;
}
function runIn(dir) {
  const r = spawnSync(process.execPath, [path.join(dir, "tools/verify-preview-dock.mjs")], {
    cwd: dir, encoding: "utf8", timeout: 180000,
  });
  return { code: r.status, out: (r.stdout || "") + (r.stderr || "") };
}

// 1. 真实仓库通过
{
  const r = runIn(root);
  chk("real_repo_passes", r.code === 0 && /PREVIEW DOCK GATE PASS/.test(r.out), r.out.slice(-300));
}

// 2. closePreview 不重算 dockSig → 红
{
  const dir = makeRepo((rel, s) => {
    if (!rel.endsWith("app.js")) return s;
    return s.replace(/function closePreview\(\)[\s\S]*?\n  \}/, (fn) =>
      fn.replace(/try \{ dockSig = ''; syncNativeDock\(\); \} catch \(e\) \{\}/, ""));
  });
  try {
    const r = runIn(dir);
    chk("catches_missing_close_sync", r.code !== 0 && /closePreview_resets_dockSig/.test(r.out), r.out.slice(-300));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

// 3. watchIds 漏掉 filePreview → 红
{
  const dir = makeRepo((rel, s) => {
    if (!rel.endsWith("app.js")) return s;
    return s.replace("filesPage: 1, filePreview: 1 };", "};");
  });
  try {
    const r = runIn(dir);
    chk("catches_missing_watch", r.code !== 0 && /watch_includes_filePreview/.test(r.out), r.out.slice(-300));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

console.log(`preview dock gate self-test: ${pass} pass, ${fail} fail`);
process.exit(fail ? 1 : 0);
