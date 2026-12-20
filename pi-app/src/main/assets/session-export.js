/* session-export.js — 会话 jsonl → Markdown / 自包含 HTML。
   纯函数：输入 jsonl 文本，输出字符串；不碰 DOM/桥。
   安全：HTML 模式不输出任何 <script>，所有文本先转义，工具调用折叠为摘要。
   Node 契约测试（tools/verify-browser-unit.mjs）用 vm 加载。 */
(function (root, factory) {
  root.PiSessionExport = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var MAX_LINES = 20000;
  var MAX_CHARS = 2000000;

  function escapeHtml(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  /** 解析 jsonl：每行一个事件；坏行跳过并计数。 */
  function parseSession(text) {
    var events = [];
    var bad = 0;
    var lines = String(text || '').split(/\r?\n/);
    for (var i = 0; i < lines.length && i < MAX_LINES; i++) {
      var line = lines[i];
      if (!line || !line.trim()) continue;
      if (line.length > 262144) { bad++; continue; }
      var o;
      try { o = JSON.parse(line); } catch (e) { bad++; continue; }
      if (o && typeof o === 'object') events.push(o);
    }
    return { events: events, bad: bad };
  }

  function textOfContent(content) {
    if (typeof content === 'string') return content;
    if (!Array.isArray(content)) return '';
    var out = [];
    for (var i = 0; i < content.length; i++) {
      var c = content[i];
      if (!c || typeof c !== 'object') continue;
      if (c.type === 'text' && typeof c.text === 'string') out.push(c.text);
      else if (c.type === 'image') out.push('[图片]');
    }
    return out.join('\n');
  }

  /** 事件 → 规范化消息 [{role, kind, text, name, ts}]。 */
  function toMessages(events) {
    var out = [];
    (events || []).forEach(function (ev) {
      var type = ev && ev.type;
      var msg = ev && ev.message;
      var ts = ev && ev.timestamp ? String(ev.timestamp) : '';
      if (type === 'message' && msg) {
        var role = msg.role === 'assistant' ? 'assistant' : (msg.role === 'user' ? 'user' : 'system');
        out.push({ role: role, kind: 'text', text: textOfContent(msg.content), ts: ts });
        return;
      }
      if (type === 'tool_call' || type === 'tool_result') {
        var name = ev.toolName || (msg && msg.name) || 'tool';
        var body = type === 'tool_call'
          ? JSON.stringify(ev.input || {}, null, 2)
          : textOfContent(ev.output && ev.output.content ? ev.output.content : ev.output);
        out.push({
          role: 'tool', kind: type, name: String(name),
          text: String(body || '').slice(0, 2000), ts: ts,
        });
      }
    });
    return out;
  }

  function titleOf(messages) {
    for (var i = 0; i < messages.length; i++) {
      if (messages[i].role === 'user' && messages[i].text) {
        return messages[i].text.replace(/\s+/g, ' ').trim().slice(0, 60);
      }
    }
    return 'Pi 会话';
  }

  function toMarkdown(text) {
    var parsed = parseSession(text);
    var messages = toMessages(parsed.events);
    var lines = ['# ' + titleOf(messages), ''];
    messages.forEach(function (m) {
      if (m.role === 'user') lines.push('## 用户', '', m.text, '');
      else if (m.role === 'assistant') lines.push('## Pi', '', m.text, '');
      else {
        lines.push('> 工具 `' + m.name + '` ' + (m.kind === 'tool_call' ? '调用' : '结果'), '>',
          '> ' + m.text.split('\n').join('\n> '), '');
      }
    });
    if (parsed.bad) lines.push('', '_（' + parsed.bad + ' 行无法解析，已跳过）_');
    var out = lines.join('\n');
    return out.length > MAX_CHARS ? out.slice(0, MAX_CHARS) + '\n…（已截断）' : out;
  }

  function toHtml(text) {
    var parsed = parseSession(text);
    var messages = toMessages(parsed.events);
    var body = [];
    messages.forEach(function (m) {
      var cls = m.role === 'tool' ? 'tool' : m.role;
      var who = m.role === 'tool' ? ('工具 ' + escapeHtml(m.name)) : (m.role === 'user' ? '用户' : 'Pi');
      body.push('<section class="' + cls + '"><h2>' + who + '</h2><pre>' + escapeHtml(m.text) + '</pre></section>');
    });
    return '<!DOCTYPE html><html lang="zh"><head><meta charset="utf-8">'
      + '<meta name="viewport" content="width=device-width,initial-scale=1">'
      + '<title>' + escapeHtml(titleOf(messages)) + '</title>'
      + '<style>body{font:15px/1.6 -apple-system,system-ui,sans-serif;max-width:760px;margin:0 auto;padding:24px;'
      + 'color:#1b1b1f;background:#fff}h1{font-size:20px}section{margin:16px 0}'
      + 'section.user h2{color:#0a66c2}section.assistant h2{color:#2e7d32}section.tool{opacity:.7}'
      + 'h2{font-size:13px;text-transform:uppercase;letter-spacing:.06em;margin:0 0 6px}'
      + 'pre{white-space:pre-wrap;word-break:break-word;margin:0;font:inherit}</style></head><body>'
      + '<h1>' + escapeHtml(titleOf(messages)) + '</h1>' + body.join('')
      + '</body></html>';
  }

  return {
    parseSession: parseSession,
    toMessages: toMessages,
    toMarkdown: toMarkdown,
    toHtml: toHtml,
    escapeHtml: escapeHtml,
    MAX_CHARS: MAX_CHARS,
  };
});