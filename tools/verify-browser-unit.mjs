// 会话导出 + 应用内浏览器契约门禁。
// session-export.js 用 vm 以经典脚本加载；导出 HTML 必须无脚本注入；
// BrowserPanel.kt 与 WebBridge 的接线用源码点名；页面只接受 http/https。
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const sandbox = {};
sandbox.globalThis = sandbox;
vm.createContext(sandbox);
vm.runInContext(fs.readFileSync(path.join(root, "pi-app/src/main/assets/session-export.js"), "utf8"), sandbox);
const ex = sandbox.PiSessionExport;
assert.ok(ex && typeof ex.toMarkdown === "function", "session-export.js 必须挂 PiSessionExport");
function read(rel) { try { return fs.readFileSync(path.join(root, rel), "utf8"); } catch { return ""; } }
let passed = 0;

const sample = [
  JSON.stringify({ type: "message", timestamp: "2026-12-18T10:00:00Z", message: { role: "user", content: "帮我看看 README" } }),
  JSON.stringify({ type: "message", timestamp: "2026-12-18T10:00:01Z", message: { role: "assistant", content: [{ type: "text", text: "好的 <b>重点</b> 如下" }] } }),
  JSON.stringify({ type: "tool_call", toolName: "read", input: { path: "README.md" } }),
  JSON.stringify({ type: "tool_result", toolName: "read", output: { content: [{ type: "text", text: "# README" }] } }),
  "not json at all",
].join("\n");

// 1. 解析：坏行计数、消息规范化、工具折叠
{
  const p = ex.parseSession(sample);
  assert.equal(p.bad, 1, "坏行必须计数");
  const m = ex.toMessages(p.events);
  assert.equal(m.length, 4);
  assert.equal(m[0].role, "user");
  assert.equal(m[1].role, "assistant");
  assert.equal(m[2].role, "tool");
  assert.equal(m[2].name, "read");
  passed++;
}

// 2. Markdown 导出：标题取第一条用户消息，工具以引用块出现
{
  const md = ex.toMarkdown(sample);
  assert.match(md, /^# 帮我看看 README/);
  assert.match(md, /## 用户/);
  assert.match(md, /## Pi/);
  assert.match(md, /> 工具 `read` 调用/);
  assert.match(md, /> 工具 `read` 结果/);
  assert.match(md, /1 行无法解析/);
  passed++;
}

// 3. HTML 导出：不得出现任何 <script>，正文必须被转义
{
  const html = ex.toHtml(sample);
  assert.ok(!/<script/i.test(html), "导出 HTML 不得包含 <script>");
  assert.ok(!/<b>重点<\/b>/.test(html), "正文里的标签必须被转义");
  assert.match(html, /&lt;b&gt;重点&lt;\/b&gt;/);
  assert.ok(!/onerror|onclick=/i.test(html), "不得输出事件属性");
  passed++;
}

// 4. 恶意会话内容：脚本 / 属性注入 / 图片事件都只剩转义文本
{
  const evil = JSON.stringify({
    type: "message", message: {
      role: "assistant",
      content: [{ type: "text", text: "<script>alert(1)</script><img src=x onerror=alert(2)>" }],
    },
  });
  const html = ex.toHtml(evil);
  assert.ok(!/<script/i.test(html));
  assert.ok(!/<img/i.test(html));
  assert.ok(html.includes("&lt;script&gt;"));
  passed++;
}

// 5. 超长输入被截断
{
  const many = [];
  for (let i = 0; i < 5000; i++) {
    many.push(JSON.stringify({ type: "message", message: { role: "user", content: "x".repeat(600) } }));
  }
  const md = ex.toMarkdown(many.join("\n"));
  assert.ok(md.length <= ex.MAX_CHARS + 32, "导出必须截断");
  passed++;
}

// 6. 浏览器：只接受 http/https，桥与原生面板接线
{
  const ab = read("pi-app/src/main/assets/export-browser.js");
  assert.ok(/function openInBrowser/.test(ab) || /window\.openInBrowser =/.test(ab), "缺少 openInBrowser");
  assert.ok(/\^https\?:\\\/\\\/\//.test(ab), "openInBrowser 必须校验 http/https");
  assert.ok(/browserOpen/.test(ab), "必须调用 browserOpen");

  const panel = read("pi-app/src/main/java/dev/pidesktop/BrowserPanel.kt");
  assert.ok(panel, "缺少 BrowserPanel.kt");
  const allowLine = (panel.match(/return\s+u\.startsWith[^\n]*/) || [""])[0];
  assert.equal(allowLine.trim(), 'return u.startsWith("http://") || u.startsWith("https://")',
    "原生白名单只能有 http/https 两种协议");
  const codeOnly = panel.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");
  assert.ok(!/file:\/\/|javascript:|data:/.test(codeOnly),
    "原生代码不得放行 file/javascript/data 协议");
  assert.ok(/allowFileAccess = false/.test(panel), "必须关闭 file 访问");
  assert.ok(/allowContentAccess = false/.test(panel), "必须关闭 content 访问");
  assert.ok(/setSupportMultipleWindows\(false\)/.test(panel), "必须禁止多窗口");
  assert.ok(!/addJavascriptInterface\(.*AndroidBridge/.test(panel), "浏览器 WebView 不得注册主桥");
  assert.ok(/PiBrowser/.test(panel), "元素选取回传桥名应为 PiBrowser");
  assert.ok(/__piPick/.test(panel), "选取器注入必须带关闭逻辑");

  const bridge = read("pi-app/src/main/java/dev/pidesktop/WebBridge.java");
  for (const m of ["browserOpen", "browserClose", "browserBack", "browserReload", "browserPick"]) {
    assert.ok(new RegExp(`@JavascriptInterface\\s*\\n\\s*public\\s+void\\s+${m}\\s*\\(`).test(bridge),
      `WebBridge.${m} 没有挂 @JavascriptInterface`);
  }
  assert.ok(/@JavascriptInterface\s*\n\s*public\s+String\s+readSession\s*\(/.test(bridge), "缺少 readSession");
  assert.ok(/@JavascriptInterface\s*\n\s*public\s+String\s+exportSession\s*\(/.test(bridge), "缺少 exportSession");
  assert.ok(/只支持 \.md 或 \.html/.test(bridge), "exportSession 必须限制扩展名");
  passed++;
}

// 7. 前端接线
{
  const html = read("pi-app/src/main/assets/index.html");
  for (const id of ["piBrowserBar", "piBrowserInput", "piBrowserOpen"]) {
    assert.ok(html.includes(`id="${id}"`), `index.html 缺少 #${id}`);
  }
  assert.ok(html.includes('src="session-export.js"') && html.includes('src="export-browser.js"'),
    "没有引入导出/浏览器脚本");
  const app = read("pi-app/src/main/assets/app.js");
  assert.ok(/exportSessionFile\(it\.path\)/.test(app), "会话菜单必须调用 exportSessionFile");
  assert.ok(!/shareSession\(it\.path\)/.test(app) || /exportSessionFile/.test(app), "导出必须走新流程");
  const cb = read("pi-app/src/main/assets/export-browser.js");
  assert.ok(/window\.piBrowserPicked\s*=/.test(cb), "缺少元素选取回传");
  assert.ok(/window\.piBrowserUrl\s*=/.test(cb), "缺少地址回传");
  passed++;
}

console.log(`browser unit gate OK: ${passed}/${passed}`);