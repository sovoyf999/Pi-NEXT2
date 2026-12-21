// 思考分段门禁：每段思考一张独立折叠卡，按 思考→工具→思考 顺序排。
//
// 用户截图里的 bug：整轮 144k 字思考全堆在一个 details 窗里，工具调用夹在
// 中间也看不见顺序。旧实现 ensureThinkCard 复用同一张卡、beginThinkRound 只
// 往里加 section。这条门禁在真 chromium 里喂一段「思考→工具→思考→正文」的
// RPC 流，断言 DOM 里是两张独立 thinking 卡、中间夹着工具组、摘要只计本段字数。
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

// ---- 1. 静态：beginThinkRound 必须新建卡，不能复用 ----
{
  const app = fs.readFileSync(path.join(ASSETS, "app.js"), "utf8");
  const fn = (app.match(/function beginThinkRound\(view\)[\s\S]*?\n  \}/) || [""])[0];
  chk("beginThinkRound_creates_card", /document\.createElement\('details'\)/.test(fn), fn.slice(0, 200));
  chk("beginThinkRound_appends_to_body", /view\.body\.appendChild\(det\)/.test(fn), fn.slice(0, 300));
  chk("no_ensureThinkCard_reuse", !/function ensureThinkCard/.test(app), "ensureThinkCard 仍在（复用旧卡的根因）");
  // 摘要只计本段：refreshThinkCard 用 bodyEl.textContent，不是 querySelectorAll 累加
  const rc = (app.match(/function refreshThinkCard\(bodyEl,\s*active\)[\s\S]*?\n  \}/) || [""])[0];
  chk("summary_counts_own_card", /String\(bodyEl\.textContent \|\| ''\)\.length/.test(rc), rc.slice(0, 300));
  chk("no_round_accumulation", !/querySelectorAll\('\.think-round-body'\)/.test(app), "仍在累加所有 round 的字数");
}

// ---- 2. 真浏览器：思考→工具→思考→正文 ----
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
  NAMES.forEach(function (n) {
    fake[n] = function () {
      if (/^(get|list|read|load|fetch|check|appInfo|export|dump)/.test(n)) return '{}';
      if (/^(is|has|can)/.test(n)) return false;
      return null;
    };
  });
  fake.appInfo = function () { return JSON.stringify({ versionName: '0.1β', versionCode: 109, piVersion: '1.9.1', piVersionState: 'ok' }); };
  fake.getParallelSlots = function () { return 1; };
  fake.workspacePath = function () { return '/data/user/0/dev.pidesktop/files/home/workspace'; };
  window.AndroidBridge = fake;

  function b64(s) {
    var u = new TextEncoder().encode(s), bin = '';
    for (var i = 0; i < u.length; i++) bin += String.fromCharCode(u[i]);
    return btoa(bin);
  }
  function ev(o) { try { window.piSlotRpc(0, b64(JSON.stringify(o))); } catch (e) {} }
  function run() {
    var out = {};
    ev({ type: 'agent_start' });
    ev({ type: 'message_start', message: { role: 'assistant', content: [] } });
    // 第一段思考
    ev({ type: 'message_update', usage: {}, assistantMessageEvent: { type: 'thinking_start', contentIndex: 0 } });
    ev({ type: 'message_update', usage: {}, assistantMessageEvent: { type: 'thinking_delta', contentIndex: 0, delta: '第一段思考内容甲' } });
    ev({ type: 'message_update', usage: {}, assistantMessageEvent: { type: 'thinking_end', contentIndex: 0, content: '第一段思考内容甲' } });
    // 工具调用
    ev({ type: 'message_update', usage: {}, assistantMessageEvent: { type: 'toolcall_start', contentIndex: 1, id: 't1', toolName: 'bash' } });
    ev({ type: 'tool_execution_start', toolCallId: 't1', toolName: 'bash', args: { command: 'ls' } });
    ev({ type: 'tool_execution_end', toolCallId: 't1', toolName: 'bash', args: { command: 'ls' }, result: 'ok', isError: false });
    // 第二段思考
    ev({ type: 'message_update', usage: {}, assistantMessageEvent: { type: 'thinking_start', contentIndex: 2 } });
    ev({ type: 'message_update', usage: {}, assistantMessageEvent: { type: 'thinking_delta', contentIndex: 2, delta: '第二段思考内容乙丙' } });
    ev({ type: 'message_update', usage: {}, assistantMessageEvent: { type: 'thinking_end', contentIndex: 2, content: '第二段思考内容乙丙' } });
    // 正文
    ev({ type: 'message_update', usage: {}, assistantMessageEvent: { type: 'text_start', contentIndex: 3 } });
    ev({ type: 'message_update', usage: {}, assistantMessageEvent: { type: 'text_delta', contentIndex: 3, delta: '最终回答' } });
    ev({ type: 'message_update', usage: {}, assistantMessageEvent: { type: 'text_end', contentIndex: 3, content: '最终回答' } });
    ev({ type: 'message_end', message: { role: 'assistant', content: [
      { type: 'thinking', thinking: '第一段思考内容甲' },
      { type: 'toolCall', id: 't1', name: 'bash', arguments: { command: 'ls' } },
      { type: 'thinking', thinking: '第二段思考内容乙丙' },
      { type: 'text', text: '最终回答' }
    ], stopReason: 'stop' } });
    ev({ type: 'agent_settled', aborted: false });
    setTimeout(function () {
      var bot = document.querySelector('#chat .msg.bot');
      var body = bot ? bot.querySelector('.body') : null;
      var cards = body ? body.querySelectorAll('details.thinking') : [];
      var groups = body ? body.querySelectorAll('.tool-group') : [];
      var texts = body ? body.querySelectorAll('.text') : [];
      // DOM 顺序：thinking, tool-group, thinking, text
      var order = [];
      if (body) Array.prototype.forEach.call(body.children, function (c) {
        if (c.classList.contains('thinking')) order.push('think');
        else if (c.classList.contains('tool-group')) order.push('tool');
        else if (c.classList.contains('text')) order.push('text');
      });
      out.cardCount = cards.length;
      out.groupCount = groups.length;
      out.textCount = texts.length;
      out.order = order;
      out.summaries = Array.prototype.map.call(cards, function (c) {
        var s = c.querySelector('summary');
        return s ? s.textContent : '';
      });
      out.bodies = Array.prototype.map.call(cards, function (c) {
        var b = c.querySelector('.think-body');
        return b ? b.textContent : '';
      });
      // 转圈：结束后所有卡的 spin 都必须 display:none
      out.spins = Array.prototype.map.call(cards, function (c) {
        var sp = c.querySelector('.think-spin');
        return sp ? sp.style.display : 'missing';
      });
      // 第二轮：工具组还没被正文封口时，又出现一张新思考卡。
      // 旧实现 toolGroupFor 会把整组 appendChild 到宿主末尾，
      // 于是新思考卡反而跑到工具组前面 —— 顺序变成 思考,思考,工具。
      // 这是用户截图「8 张思考卡连成一排」的直接来源。
      ev({ type: 'message_start', message: { role: 'assistant', content: [] } });
      ev({ type: 'message_update', usage: {}, assistantMessageEvent: { type: 'thinking_start', contentIndex: 0 } });
      ev({ type: 'message_update', usage: {}, assistantMessageEvent: { type: 'thinking_delta', contentIndex: 0, delta: '第三段' } });
      ev({ type: 'message_update', usage: {}, assistantMessageEvent: { type: 'thinking_end', contentIndex: 0, content: '第三段' } });
      ev({ type: 'message_update', usage: {}, assistantMessageEvent: { type: 'toolcall_start', contentIndex: 1, id: 't2', toolName: 'bash' } });
      ev({ type: 'tool_execution_start', toolCallId: 't2', toolName: 'bash', args: { command: 'pwd' } });
      ev({ type: 'tool_execution_end', toolCallId: 't2', toolName: 'bash', args: { command: 'pwd' }, result: 'ok', isError: false });
      // 关键：这里不写正文（不封口），直接再来一段思考 + 一个同类工具
      ev({ type: 'message_update', usage: {}, assistantMessageEvent: { type: 'thinking_start', contentIndex: 2 } });
      ev({ type: 'message_update', usage: {}, assistantMessageEvent: { type: 'thinking_delta', contentIndex: 2, delta: '第四段' } });
      ev({ type: 'message_update', usage: {}, assistantMessageEvent: { type: 'thinking_end', contentIndex: 2, content: '第四段' } });
      ev({ type: 'message_update', usage: {}, assistantMessageEvent: { type: 'toolcall_start', contentIndex: 3, id: 't3', toolName: 'bash' } });
      ev({ type: 'tool_execution_start', toolCallId: 't3', toolName: 'bash', args: { command: 'ls' } });
      ev({ type: 'tool_execution_end', toolCallId: 't3', toolName: 'bash', args: { command: 'ls' }, result: 'ok', isError: false });
      var order2 = [];
      if (body) Array.prototype.forEach.call(body.children, function (c) {
        if (c.classList.contains('thinking')) order2.push('think');
        else if (c.classList.contains('tool-group')) order2.push('tool');
        else if (c.classList.contains('text')) order2.push('text');
      });
      out.interleaved = order2;
      var d = document.createElement('div');
      d.id = 'PROBE_DONE';
      d.textContent = JSON.stringify(out);
      document.body.appendChild(d);
    }, 900);
  }
  if (document.readyState === 'complete') setTimeout(run, 1200);
  else window.addEventListener('load', function () { setTimeout(run, 1200); });
})();
`;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "think-split-"));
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
      chk("two_thinking_cards", data.cardCount === 2, data);
      chk("tool_group_between", data.groupCount >= 1, data);
      chk("order_think_tool_think_text",
        JSON.stringify(data.order) === JSON.stringify(['think', 'tool', 'think', 'text']), data.order);
      chk("first_card_own_text", (data.bodies || [])[0] === '第一段思考内容甲', data.bodies);
      chk("second_card_own_text", (data.bodies || [])[1] === '第二段思考内容乙丙', data.bodies);
      // 摘要只计本段：第一张 8 字、第二张 10 字，不能是 18 或 144k
      chk("summary_per_card", (data.summaries || []).every((s) => /思考过程/.test(s)) &&
        !(data.summaries || []).some((s) => /18|144/.test(s)), data.summaries);
      chk("spinners_stopped", (data.spins || []).every((d) => d === 'none'), data.spins);
      // 多段交替：工具组必须停在各自那段后面，不能全被挪到末尾。
      // 用户截图里 8 张思考卡连成一排 + 9 步挤在底下，就是旧实现
      // toolGroupFor 每来一次就 appendChild 到宿主末尾造成的。
      chk("interleaved_order", JSON.stringify(data.interleaved) ===
        JSON.stringify(['think', 'tool', 'think', 'text', 'think', 'tool', 'think']), data.interleaved);
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

if (fail) { console.log(`THINK SPLIT GATE FAIL: ${pass} pass, ${fail} fail`); process.exit(1); }
console.log(`THINK SPLIT GATE PASS: ${pass}/${pass}`);
