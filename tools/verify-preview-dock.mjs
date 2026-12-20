// 预览 ↔ 原生底栏 的行为门禁。
//
// 用户报的 bug：点聊天里的图片进预览，返回后底栏没了。根因有三层：
//   1. openPreview 的各类型分支只摘 filePreview 的 hidden，不显式 syncNativeDock；
//   2. installNativeDockWatch 的 watchIds 里没有 filesPage / filePreview，
//      观察器不为这两个容器醒过来；
//   3. closePreview 不重置 dockSig，syncNativeDock 按旧签名早退，
//      而 closeDrawer 先直接 dockVisible(true) 又把状态弄得更乱。
// 静态正则只能查「有没有某行代码」，查不出「签名早退」。所以这条门禁在真
// chromium 里把 打开预览 → 返回 走一遍，量 bridge.dockVisible 的实参序列。
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ASSETS = path.join(root, "pi-app/src/main/assets");
const JAVA = path.join(root, "pi-app/src/main/java/dev/pidesktop/WebBridge.java");

let pass = 0, fail = 0;
function chk(name, cond, extra) {
  if (cond) { pass++; console.log("PASS " + name); }
  else { fail++; console.log("FAIL " + name + (extra !== undefined ? " " + JSON.stringify(extra).slice(0, 400) : "")); }
}

// ---- 1. 静态：观察器必须看这两个容器；closePreview 必须重算签名 ----
{
  const app = fs.readFileSync(path.join(ASSETS, "app.js"), "utf8");
  const watch = (app.match(/var watchIds = \{[\s\S]*?\};/) || [""])[0];
  chk("watch_includes_filesPage", /filesPage:\s*1/.test(watch), watch.slice(0, 200));
  chk("watch_includes_filePreview", /filePreview:\s*1/.test(watch), watch.slice(0, 200));
  const closeFn = (app.match(/function closePreview\(\)[\s\S]*?\n  \}/) || [""])[0];
  chk("closePreview_resets_dockSig", /dockSig = '';\s*syncNativeDock\(\)/.test(closeFn), closeFn.slice(-200));
  // 每个「展示预览」的出口都要同步底栏（7 处）
  const shows = app.match(/\$\('filePreview'\)\.classList\.remove\('hidden'\);\s*\n\s*try \{ dockSig = ''; syncNativeDock\(\); \} catch \(e\) \{\}/g) || [];
  chk("all_preview_shows_sync", shows.length >= 7, shows.length);
}

// ---- 2. 真浏览器：打开图片预览 → 返回，底栏实参必须 先 false 后 true ----
function findChromium() {
  for (const c of ["chromium-browser", "chromium", "google-chrome", "chrome"]) {
    const r = spawnSync("sh", ["-c", `command -v ${c}`], { encoding: "utf8" });
    if (r.status === 0 && r.stdout.trim()) return r.stdout.trim();
  }
  return null;
}
const chrome = findChromium();
if (!chrome) {
  console.log("SKIP 浏览器部分：找不到 chromium");
} else {
  const src = fs.readFileSync(JAVA, "utf8");
  const re = /@JavascriptInterface\s*(?:@[\w.]+\s*)*public\s+[\w<>[\].]+\s+(\w+)\s*\(/g;
  const names = new Set();
  let m;
  while ((m = re.exec(src)) !== null) names.add(m[1]);

  const probe = `
(function () {
  var NAMES = ${JSON.stringify([...names].sort())};
  var fake = {};
  var dockSeq = [];
  NAMES.forEach(function (n) {
    fake[n] = function () {
      if (n === 'dockVisible' || n === 'dockVisibleNow') dockSeq.push([n, arguments[0]]);
      if (/^(get|list|read|load|fetch|check|appInfo|export|dump)/.test(n)) return '{}';
      if (/^(is|has|can)/.test(n)) return false;
      return null;
    };
  });
  fake.workspacePath = function () { return '/data/user/0/dev.pidesktop/files/home/workspace'; };
  fake.resolveFile = function (p) { return p; };
  fake.fileExists = function () { return true; };
  fake.imageThumb = function () { return JSON.stringify({ ok: true, mime: 'image/png', data: 'iVBORw0KGgo=' }); };
  fake.readFile = function () { return JSON.stringify({ ok: true, type: 'image', mime: 'image/png', data: 'iVBORw0KGgo=' }); };
  fake.mediaUrl = function () { return ''; };
  fake.appInfo = function () { return JSON.stringify({ versionName: '0.1β', versionCode: 109, piVersion: '1.9.1', piVersionState: 'ok' }); };
  fake.getParallelSlots = function () { return 1; };
  window.AndroidBridge = fake;

  function run() {
    var out = { dockSeq: dockSeq, steps: [] };
    function snap(label) {
      var fp = document.getElementById('filePreview');
      var fpg = document.getElementById('filesPage');
      out.steps.push({
        label: label,
        previewShown: fp ? !fp.classList.contains('hidden') : null,
        filesShown: fpg ? !fpg.classList.contains('hidden') : null,
        lastDock: dockSeq.length ? dockSeq[dockSeq.length - 1] : null,
      });
    }
    // 造一张聊天内图片（走 addChatImage 的同一条点击路径）。
    // 直接调内部函数不可行（IIFE），用 DOM：插一个 .chat-artifact-img 按钮
    // 不行 —— 点击处理器是闭包挂的。改用产出文件面板的真实入口：
    // window.piOpenPreview 不存在；但 app.js 暴露了 openPreview 吗？没有。
    // 所以走「产出文件」sheet：renderArtifacts 需要 localStorage 里有产物。
    try {
      localStorage.setItem('pi.artifacts./data/user/0/dev.pidesktop/files/home/workspace/x.png',
        JSON.stringify(['/data/user/0/dev.pidesktop/files/home/workspace/x.png']));
    } catch (e) {}
    // 更直接：聊天图片按钮的 click 闭包在 addChatImage 里。我们触发一次
    // tool_execution_end（write 工具）让 recordArtifact → addChatImage 真跑。
    function b64(s) {
      var u = new TextEncoder().encode(s), bin = '';
      for (var i = 0; i < u.length; i++) bin += String.fromCharCode(u[i]);
      return btoa(bin);
    }
    function ev(o) { try { window.piSlotRpc(0, b64(JSON.stringify(o))); } catch (e) { out.evErr = String(e); } }
    ev({ type: 'agent_start' });
    ev({ type: 'message_start', message: { role: 'assistant', content: [] } });
    ev({ type: 'tool_execution_start', toolCallId: 't1', toolName: 'write', args: { path: '/data/user/0/dev.pidesktop/files/home/workspace/x.png', content: 'x' } });
    ev({ type: 'tool_execution_end', toolCallId: 't1', toolName: 'write', args: { path: '/data/user/0/dev.pidesktop/files/home/workspace/x.png', content: 'x' }, result: 'ok', isError: false });
    setTimeout(function () {
      var btn = document.querySelector('.chat-artifact-img');
      out.hasImgBtn = !!btn;
      snap('before-click');
      if (btn) btn.click();
      setTimeout(function () {
        snap('preview-open');
        var back = document.getElementById('previewBack');
        if (back) back.click();
        setTimeout(function () {
          snap('after-back');
          var d = document.createElement('div');
          d.id = 'PROBE_DONE';
          d.textContent = JSON.stringify(out);
          document.body.appendChild(d);
        }, 400);
      }, 400);
    }, 600);
  }
  if (document.readyState === 'complete') setTimeout(run, 1200);
  else window.addEventListener('load', function () { setTimeout(run, 1200); });
})();
`;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "preview-dock-"));
  try {
    for (const n of fs.readdirSync(ASSETS)) {
      if (n === "usr.zip" || n === "uploads") continue;
      const from = path.join(ASSETS, n), to = path.join(tmp, n);
      if (fs.statSync(from).isDirectory()) fs.cpSync(from, to, { recursive: true });
      else fs.copyFileSync(from, to);
    }
    fs.writeFileSync(path.join(tmp, "__probe.js"), probe);
    const idx = path.join(tmp, "index.html");
    let html = fs.readFileSync(idx, "utf8");
    html = html.replace(/<script\b[^>]*\bsrc="app\.js"[^>]*><\/script>/,
      (x) => '<script src="__probe.js"></script>\n' + x);
    fs.writeFileSync(idx, html);
    const r = spawnSync(chrome, [
      "--headless=new", "--no-sandbox", "--disable-gpu",
      "--window-size=400,820", "--virtual-time-budget=12000", "--dump-dom",
      "file://" + idx,
    ], { encoding: "utf8", timeout: 120000 });
    const hit = (r.stdout || "").match(/id="PROBE_DONE"[^>]*>([^<]*)</);
    chk("browser_probe_ran", !!hit, (r.stderr || "").slice(0, 300));
    if (hit) {
      const data = JSON.parse(hit[1].replace(/&quot;/g, '"').replace(/&amp;/g, "&"));
      chk("chat_image_button_created", data.hasImgBtn === true, data);
      const open = (data.steps || []).find((s) => s.label === "preview-open");
      const back = (data.steps || []).find((s) => s.label === "after-back");
      chk("preview_opens", !!open && open.previewShown === true, open);
      // 打开预览时底栏必须被收起（最后一次 dock 调用是 false）
      chk("dock_hidden_on_open", !!open && open.lastDock && open.lastDock[1] === false, open && open.lastDock);
      chk("preview_closes_on_back", !!back && back.previewShown === false && back.filesShown === false, back);
      // 返回后底栏必须恢复（最后一次 dock 调用是 true）
      chk("dock_restored_on_back", !!back && back.lastDock && back.lastDock[1] === true, back && back.lastDock);
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

if (fail) { console.log(`PREVIEW DOCK GATE FAIL: ${pass} pass, ${fail} fail`); process.exit(1); }
console.log(`PREVIEW DOCK GATE PASS: ${pass}/${pass}`);
