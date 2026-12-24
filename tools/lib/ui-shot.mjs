// 逐页截图与几何实测的共用夹具（第三轮 UI 改造用）。
//
// 为什么要有它：ui-style.css 有 2800 行、app.css 有 1400 多处 !important，
// 新写的覆盖层很容易「看着写了、其实被后段盖掉」。肉眼对比截图会漏掉
// 这类假绿，所以这里既出图，也把关键计算值量出来写成 JSON。
//
// 做法与 verify-webview-ui 一致：assets 复制到临时目录 → 从 WebBridge.java
// 自动生成假 bridge → 注入探针 → headless chromium 跑真实页面。
// 差别是这里给「有内容」的假数据（会话列表、文件列表、用量、模型），
// 否则截出来全是空态，看不出排版。
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
export const root = path.resolve(here, "../..");
export const ASSETS = path.join(root, "pi-app/src/main/assets");

export function findChromium() {
  for (const c of ["chromium-browser", "chromium", "google-chrome", "chrome"]) {
    const r = spawnSync("sh", ["-c", `command -v ${c}`], { encoding: "utf8" });
    if (r.status === 0 && r.stdout.trim()) return r.stdout.trim();
  }
  return null;
}

function bridgeNames() {
  const src = fs.readFileSync(
    path.join(root, "pi-app/src/main/java/dev/pidesktop/WebBridge.java"), "utf8");
  const re = /@JavascriptInterface\s*(?:@[\w.]+\s*)*public\s+[\w<>[\].]+\s+(\w+)\s*\(/g;
  const names = new Set();
  let m;
  while ((m = re.exec(src)) !== null) names.add(m[1]);
  return [...names].sort();
}

const WS = "/data/user/0/dev.tau/files/home/workspace";

// 固定假数据：每次截图内容一致，才能逐页对比。
const SESSIONS = [
  { path: WS + "/.pi/chat-sessions/a.jsonl", name: "重构Tau界面", slot: 0, time: Date.now() - 6e5, size: 48211 },
  { path: WS + "/.pi/chat-sessions/b.jsonl", name: "修复运行时缺库", slot: 1, time: Date.now() - 72e5, size: 12044 },
  { path: WS + "/.pi/chat-sessions/c.jsonl", name: "写一份周报", slot: 2, time: Date.now() - 864e5, size: 8123 },
  { path: WS + "/.pi/chat-sessions/d.jsonl", name: "整理下载目录", slot: 3, time: Date.now() - 1728e5, size: 3021 },
];
const FILES = [
  { name: "docs", path: "docs", dir: true, size: 0, time: Date.now() - 36e5 },
  { name: "pi-app", path: "pi-app", dir: true, size: 0, time: Date.now() - 72e5 },
  { name: "tools", path: "tools", dir: true, size: 0, time: Date.now() - 9e5 },
  { name: "README.md", path: "README.md", dir: false, size: 18422, time: Date.now() - 18e5 },
  { name: "CHANGELOG.md", path: "CHANGELOG.md", dir: false, size: 40211, time: Date.now() - 864e5 },
  { name: "LICENSE", path: "LICENSE", dir: false, size: 34520, time: Date.now() - 2592e5 },
  { name: "报告-2026-12.pdf", path: "报告-2026-12.pdf", dir: false, size: 2411003, time: Date.now() - 6e5 },
];
const USAGE = {
  contextUsage: { tokens: 41230, contextWindow: 200000, percent: 20.6 },
  tokens: { input: 128400, output: 39200, cacheRead: 812000, cacheWrite: 24100 },
  cost: 1.2841,
};
const HISTORY = {
  ok: true, files: 42, truncated: false,
  month: { tokens: 4820000, input: 620000, cacheRead: 3100000 },
  daily: Array.from({ length: 14 }, (_, i) => ({
    day: "2026-12-" + String(10 + i).padStart(2, "0"),
    tokens: [120000, 340000, 0, 520000, 410000, 280000, 610000, 190000, 0, 450000, 720000, 380000, 260000, 540000][i],
  })),
  byModel: [
    { key: "claude-opus-4-6", tokens: 2410000 },
    { key: "model-b", tokens: 1620000 },
    { key: "model-c", tokens: 790000 },
  ],
  topSessions: [
    { name: "重构Tau界面", tokens: 820000 },
    { name: "修复运行时缺库", tokens: 410000 },
    { name: "写一份周报", tokens: 260000 },
  ],
};
const MODELS = [
  { id: "claude-opus-4-6", name: "Claude Opus 4.6", provider: "anthropic" },
  { id: "claude-sonnet-4-6", name: "Claude Sonnet 4.6", provider: "anthropic" },
  { id: "qwen3-coder-plus", name: "Qwen3 Coder Plus", provider: "bailian" },
];

// 合成 Markdown：H1–H3、列表、代码块含 != 与 ->、表格、引用、中英混排、emoji。
const MD = [
  "# 重构清单",
  "",
  "这一轮把 **页面外壳** 统一到 Eta 语法：实色表面、单强调色、内容优先。",
  "",
  "## 已完成",
  "",
  "1. 抽屉改实色 `surfaceVariant`，82% 宽",
  "2. 内页头部压成三槽，标题真居中",
  "- 弹层统一 26 圆角，去掉 `will-change`",
  "- 设置页图标去底块 ✅",
  "",
  "### 代码",
  "",
  "```ts",
  "if (a != b) {",
  "  const next = items.map((x) => x -> x.id);",
  "  return next.filter(Boolean);",
  "}",
  "```",
  "",
  "| 区域 | 圆角 | 行高 |",
  "| --- | --- | --- |",
  "| 抽屉行 | 14 | 46 |",
  "| 设置行 | 16 | 52 |",
  "",
  "> 玻璃只留给浮控件，消息列表与设置页一律不模糊。",
  "",
  "中英混排 with English words and 一个长单词 supercalifragilisticexpialidocious 结束。",
].join("\n");

function probeSource(action, theme, style, glass) {
  return `/* 自动生成：逐页截图夹具 */
(function () {
  // 首帧脚本与 boot 里的 applyTheme 都读 localStorage；只改 body.class 会被
  // 它们改回去（深色截图会变成浅色）。所以先把偏好写进 storage。
  try {
    localStorage.setItem('tau.theme', ${JSON.stringify(theme)});
    localStorage.setItem('tau.uiStyle', ${JSON.stringify(style)});
    localStorage.setItem('tau.glass', ${JSON.stringify(glass)});
    localStorage.setItem('tau.glassPct', '100');
  } catch (e) {}
  var NAMES = ${JSON.stringify(bridgeNames())};
  var calls = [];
  var fake = {};
  NAMES.forEach(function (n) {
    fake[n] = function () {
      calls.push(n);
      if (/^(get|list|read|load|fetch|check|appInfo|export|dump)/.test(n)) return '{}';
      if (/^(is|has|can)/.test(n)) return false;
      return null;
    };
  });
  var WS = ${JSON.stringify(WS)};
  fake.workspacePath = function () { return WS; };
  fake.workspaceRootPath = function () { return WS; };
  fake.appInfo = function () { return JSON.stringify({ versionName: '0.3β', versionCode: 300, piVersion: '1.9.1', piVersionState: 'ok' }); };
  fake.getParallelSlots = function () { return 4; };
  fake.listSessions = function () { return JSON.stringify(${JSON.stringify(SESSIONS)}); };
  fake.listFiles = function () { return JSON.stringify(${JSON.stringify(FILES)}); };
  fake.usageHistory = function () { return JSON.stringify(${JSON.stringify(HISTORY)}); };
  fake.getPiSettings = function () { return JSON.stringify({ parallel_slots: 4, think_default: '' }); };
  fake.getAgentSettings = function () { return JSON.stringify({ defaultProvider: 'anthropic' }); };
  fake.needsOnboarding = function () { return false; };
  fake.runtimeReady = function () { return true; };
  fake.termuxList = function () { return JSON.stringify({ ok: true, packages: [], installed: {} }); };
  fake.fileExists = function () { return true; };
  fake.resolveFile = function (p) { return p; };
  // 真实的 sendCmd 会把回调挂在 S.pending[id] 上，id 由前端自增。
  // 用固定 id 回包永远匹配不到回调（用量页会一直停在「正在读取用量…」），
  // 所以这里记下每个命令最后一次请求的 id，按真实 id 回包。
  var lastId = {};
  function noteId(json) {
    try {
      var o = JSON.parse(json);
      if (o && o.id && o.type) lastId[o.type] = o.id;
    } catch (e) {}
  }
  fake.rpcSend = function (json) { calls.push('rpcSend'); noteId(json); };
  fake.rpcSendTo = function (slot, json) { calls.push('rpcSendTo'); noteId(json); };
  window.AndroidBridge = fake;

  function b64(s) {
    var u = new TextEncoder().encode(s), bin = '';
    for (var i = 0; i < u.length; i++) bin += String.fromCharCode(u[i]);
    return btoa(bin);
  }
  // 走真实 RPC 通道喂数据，而不是直接改 DOM：这样渲染路径与真机一致。
  function resp(command, data) {
    var id = lastId[command];
    if (!id) return;
    try { window.piSlotRpc(0, b64(JSON.stringify({ type: 'response', id: id, success: true, command: command, data: data }))); } catch (e) {}
  }
  function ev(o) { try { window.piSlotRpc(0, b64(JSON.stringify(o))); } catch (e) {} }

  var USAGE_DATA = ${JSON.stringify(USAGE)};
  var HISTORY_DATA = ${JSON.stringify(HISTORY)};
  function seed() {
    try { window.piSlotState(0, 'running'); } catch (e) {}
    resp('get_state', { sessionFile: ${JSON.stringify(SESSIONS[0].path)}, isStreaming: false, tools: [], model: ${JSON.stringify(MODELS[0])} });
    resp('get_available_models', { models: ${JSON.stringify(MODELS)} });
    resp('get_session_stats', ${JSON.stringify(USAGE)});
    try { window.piUsageHistoryResult(14, ${JSON.stringify(HISTORY)}); } catch (e) {}
  }
  // 真实事件形状：文本走 message_update.assistantMessageEvent 的
  // text_start / text_delta / text_end 三段，message_end 带 stopReason。
  // 直接发 message_delta 不会被任何分支接住，截出来就是空白对话。
  function seedChat() {
    var MD = ${JSON.stringify(MD)};
    ev({ type: 'agent_start' });
    ev({ type: 'message_start', message: { role: 'assistant', content: [] } });
    ev({ type: 'message_update', assistantMessageEvent: { type: 'text_start', contentIndex: 0 } });
    // 分段送 delta，让 chatScroll 滚到回复尾部（首屏截到结尾的操作行）
    for (var ci = 0; ci < MD.length; ci += 400) {
      ev({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', contentIndex: 0, delta: MD.slice(ci, ci + 400) } });
    }
    ev({ type: 'message_update', assistantMessageEvent: { type: 'text_end', contentIndex: 0, content: MD } });
    ev({ type: 'message_end', message: { role: 'assistant', stopReason: 'stop' } });
    ev({ type: 'agent_settled', aborted: false });
  }
  function noMotion() {
    var s = document.createElement('style');
    s.textContent = '*,*::before,*::after{transition:none!important;animation:none!important}';
    document.head.appendChild(s);
  }
  function measure() {
    function cs(sel, props) {
      var el = document.querySelector(sel);
      if (!el) return null;
      var c = getComputedStyle(el), o = {};
      props.forEach(function (p) { o[p] = c.getPropertyValue(p).trim(); });
      var r = el.getBoundingClientRect();
      o._box = { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) };
      return o;
    }
    var G = ['background-color', 'border-top-left-radius', 'border-top-right-radius',
             'border-bottom-right-radius', 'min-height', 'padding', 'font-size', 'backdrop-filter', 'will-change'];
    var out = {};
    ['#drawer', '#drawer .dw-item', '#drawer .dw-search', '#drawer .dw-bottom',
     '#usagePage .page-head', '#usagePage .page-title', '#usagePage .page-actions',
     '#usagePage .usage-hero', '#usagePage .usage-cell',
     '#filesPage .page-head', '#filesPage .file-row',
     '#termPage .page-head', '#keys', '#keys button',
     '#compSheet', '#modelSheet', '#permSheet .perm-opt',
     '#settingsSheet .mi-top', '#settingsSheet .mi-title', '#settingsSheet .mi-card',
     '#settingsSheet .mi-row', '#settingsSheet .mi-ico',
     '#settingsSheet .settings-cat-row .mi-ico', '#settingsSheet .settings-search',
     '#welcome', '#welcome .w-card', '#welcome .w-progress i', '#welcome .w-cta'
    ].forEach(function (s) { out[s] = cs(s, G); });
    // 三槽居中度：标题中心与画布中心的偏差（dp）。
    out._centering = {};
    [['usage', '#usagePage .page-title-wrap'], ['files', '#filesPage .page-title-wrap'],
     ['term', '#termPage .page-title-wrap'], ['preview', '#filePreview .page-title-wrap']].forEach(function (p) {
      var el = document.querySelector(p[1]);
      if (!el) { out._centering[p[0]] = null; return; }
      var r = el.getBoundingClientRect();
      if (!r.width) { out._centering[p[0]] = 'hidden'; return; }
      out._centering[p[0]] = Math.round(((r.x + r.width / 2) - window.innerWidth / 2) * 10) / 10;
    });
    // 结束槽按钮不许重叠：逐个量矩形，两两相交面积必须为 0。
    out._overlap = {};
    ['#usagePage', '#filesPage', '#termPage', '#filePreview'].forEach(function (pg) {
      var acts = document.querySelectorAll(pg + ' .page-actions > *');
      var boxes = [];
      Array.prototype.forEach.call(acts, function (a) {
        var r = a.getBoundingClientRect();
        if (r.width && r.height) boxes.push([r.left, r.right]);
      });
      var bad = 0;
      for (var i = 0; i < boxes.length; i++) {
        for (var j = i + 1; j < boxes.length; j++) {
          if (boxes[i][0] < boxes[j][1] && boxes[j][0] < boxes[i][1]) bad++;
        }
      }
      out._overlap[pg] = { n: boxes.length, overlaps: bad };
    });
    // PR4：动效与玻璃实测
    out._motion = {
      easeOut: getComputedStyle(document.documentElement).getPropertyValue('--ease-out').trim(),
      easeInOut: getComputedStyle(document.documentElement).getPropertyValue('--ease-in-out').trim(),
      durFast: getComputedStyle(document.documentElement).getPropertyValue('--dur-fast').trim(),
      durBase: getComputedStyle(document.documentElement).getPropertyValue('--dur-base').trim(),
      durSlow: getComputedStyle(document.documentElement).getPropertyValue('--dur-slow').trim(),
      glass: document.body.getAttribute('data-glass'),
      gBlur: getComputedStyle(document.body).getPropertyValue('--g-blur').trim(),
      topbarBlur: getComputedStyle(document.getElementById('topbar') || document.body).backdropFilter,
      composerBlur: getComputedStyle(document.getElementById('composer') || document.body).backdropFilter,
      sheetBlur: (function () {
        var s = document.querySelector('#compSheet:not(.hidden), #modelSheet:not(.hidden), #permSheet:not(.hidden)');
        return s ? getComputedStyle(s).backdropFilter : 'none';
      })(),
      menuBlur: (function () {
        var d = document.querySelector('details.page-more[open] > .page-menu');
        return d ? getComputedStyle(d).backdropFilter : 'none';
      })(),
      willChange: (function () {
        var bad = [];
        ['.app-sheet', '#compSheet', '#modelSheet', '#permSheet', '#drawer', '#chat', '#usagePage', '#settingsSheet']
          .forEach(function (sel) {
            var el = document.querySelector(sel);
            if (el && /transform/.test(getComputedStyle(el).willChange || '')) bad.push(sel);
          });
        return bad;
      })(),
    };
    return out;
  }

  function run() {
    try {
      document.body.classList.remove('light', 'dark');
      document.body.classList.add(${JSON.stringify(theme)});
      document.body.classList.remove('ui-miuix', 'ui-material');
      document.body.classList.add('ui-' + ${JSON.stringify(style)});
      document.body.setAttribute('data-glass', ${JSON.stringify(glass)});
      seed();
      ${action}
    } catch (e) { window.__shotErr = String(e && e.stack || e); }
    setTimeout(function () {
      noMotion();
      var out = { error: window.__shotErr || null, geo: measure() };
      var d = document.createElement('div');
      d.id = 'SHOT_RESULT';
      d.textContent = JSON.stringify(out);
      document.body.appendChild(d);
    }, 700);
  }
  if (document.readyState === 'complete') setTimeout(run, 900);
  else window.addEventListener('load', function () { setTimeout(run, 900); });
})();`;
}

export function stage(action, theme, style, glass) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "tau-shot-"));
  for (const name of fs.readdirSync(ASSETS)) {
    if (name === "usr.zip" || name === "uploads") continue;
    const from = path.join(ASSETS, name), to = path.join(tmp, name);
    if (fs.statSync(from).isDirectory()) fs.cpSync(from, to, { recursive: true });
    else fs.copyFileSync(from, to);
  }
  const index = path.join(tmp, "index.html");
  let html = fs.readFileSync(index, "utf8");
  const anchor = /<script\b[^>]*\bsrc="app\.js"[^>]*><\/script>/;
  if (!anchor.test(html)) throw new Error("index.html 里找不到 app.js 锚点");
  html = html.replace(anchor, (m) => '<script src="__shot.js"></script>\n' + m);
  fs.writeFileSync(index, html);
  fs.writeFileSync(path.join(tmp, "__shot.js"), probeSource(action, theme, style, glass));
  // 本机 chromium 的窗口有 500×786 下限，--window-size=393,873 会被静默忽略。
  // 直接截外层窗口，量到的就不是手机视口（vw / 百分比全偏）。所以套一层
  // 393×873 的 iframe：应用在里面按真实手机宽度排版，外层只负责搬运结果。
  fs.writeFileSync(path.join(tmp, "__frame.html"), `<!doctype html>
<meta charset="utf-8"><title>Tau shot</title>
<body style="margin:0;background:#888">
<iframe id="f" src="index.html" style="width:393px;height:873px;border:0;display:block"></iframe>
<script>
document.getElementById('f').addEventListener('load', function () {
  var w = this.contentWindow, d = this.contentDocument;
  (function poll() {
    var el = d.getElementById('SHOT_RESULT');
    if (el) {
      var o = document.createElement('div');
      o.id = 'FRAME_RESULT';
      o.textContent = el.textContent;
      document.body.appendChild(o);
      return;
    }
    setTimeout(poll, 100);
  })();
});
</script>
`);
  return tmp;
}

export function shoot(bin, tmp, png, budget = 9000) {
  // 外层窗口要装得下 393×873 的 iframe；本机 chromium 最小窗口 500×786，
  // 所以给 520×950，多余的部分在裁图时去掉。
  // --allow-file-access-from-files 只为了让外层读 iframe 里的探针结果；
  // 应用本身仍是 file:// 下的普通页面，模块/CORS 行为不变。
  const common = ["--headless", "--disable-gpu", "--no-sandbox", "--hide-scrollbars",
    "--allow-file-access-from-files", "--window-size=520,950",
    "--virtual-time-budget=" + budget];
  const frameUrl = "file://" + path.join(tmp, "__frame.html");
  const raw = png.replace(/\.png$/, "-raw.png");
  spawnSync(bin, [...common, "--screenshot=" + raw, frameUrl],
    { encoding: "utf8", timeout: 180000, maxBuffer: 64 * 1024 * 1024 });
  // 裁掉 iframe 之外的灰边，只留 393×873 的手机画面。
  const crop = spawnSync("magick", [raw, "-crop", "393x873+0+0", "+repage", png],
    { encoding: "utf8", timeout: 60000 });
  if (crop.status === 0) fs.rmSync(raw, { force: true });
  else fs.renameSync(raw, png);
  const r = spawnSync(bin, [...common, "--dump-dom", frameUrl],
    { encoding: "utf8", timeout: 180000, maxBuffer: 64 * 1024 * 1024 });
  const dom = (r.stdout || "") + (r.stderr || "");
  const m = dom.match(/id="FRAME_RESULT">([^<]*)</);
  if (!m) return { error: "探针没有输出", stderr: (r.stderr || "").slice(-400) };
  try { return JSON.parse(m[1].replace(/&quot;/g, '"').replace(/&amp;/g, "&")); }
  catch (e) { return { error: "探针 JSON 解析失败: " + m[1].slice(0, 200) }; }
}

export const SEED_CHAT = "seedChat();";
export const ACTIONS = {
  chat: SEED_CHAT,
  empty: "",
  drawer: "document.getElementById('menuBtn').click();",
  usage: SEED_CHAT + "window.piNativeTab(1);setTimeout(function(){resp('get_session_stats', USAGE_DATA);try{window.piUsageHistoryResult(14,HISTORY_DATA);}catch(e){}},420);",
  files: SEED_CHAT + "document.getElementById('filesBtn').click();",
  term: SEED_CHAT + "document.getElementById('termBtn').click();setTimeout(function(){try{window.piWriteMany([b64('\\x1b[38;2;214;214;216m$ tau ~ ./tools\\r\\n\\x1b[38;2;35;165;90m●\\x1b[38;2;214;214;216m Pi 已就绪 · 本地运行\\r\\n\\x1b[38;2;124;124;128m> \\x1b[0m')]);}catch(e){}},420);",
  settings: SEED_CHAT + "window.piNativeTab(3);",
  settingsSub: SEED_CHAT + "window.piNativeTab(3);setTimeout(function(){var s=document.getElementById('settingsSheet');if(s&&s._piShowSettingsPage)s._piShowSettingsPage('appearance');},260);",
  settingsSearch: SEED_CHAT + "window.piNativeTab(3);setTimeout(function(){var t=document.getElementById('settingsSearchToggle');if(t)t.click();var i=document.getElementById('settingsSearchInput');if(i){i.value='模型';i.dispatchEvent(new Event('input'));}},260);",
  bookmarks: SEED_CHAT + "window.piNativeTab(2);",
  comp: SEED_CHAT + "if(window.piOpenComponents)window.piOpenComponents(false);",
  model: SEED_CHAT + "document.getElementById('modelBtn').click();",
  perm: SEED_CHAT + "if(window.piShowSheet)window.piShowSheet(document.getElementById('permSheet'),document.getElementById('permScrim'));",
  welcome: "if(window.piOpenWelcome)window.piOpenWelcome(true);",
  menu: SEED_CHAT + "window.piNativeTab(1);setTimeout(function(){resp('get_session_stats', USAGE_DATA);},380);setTimeout(function(){var d=document.getElementById('usageMore');if(d)d.setAttribute('open','');},620);",
};