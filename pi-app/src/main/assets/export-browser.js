/* export-browser.js — 会话导出（Markdown / HTML）与应用内浏览器入口。
   依赖 session-export.js（纯函数渲染）与 AndroidBridge。
   浏览器工具栏是原生视图（BrowserPanel.kt），这里只管入口、URL 回传与元素选取结果。 */
(function () {
  'use strict';
  function $(id) { return document.getElementById(id); }
  function toast(m) { try { if (window.piToast) window.piToast(m); } catch (e) {} }
  function ask(msg, ok) { return window.piConfirmDialog ? window.piConfirmDialog(msg, ok || '确定', false) : Promise.resolve(true); }

  /** 会话导出：jsonl → Markdown / HTML，写工作区 exports/，再走分享。 */
  window.exportSessionFile = function (path) {
    var ab = window.AndroidBridge;
    var ex = window.PiSessionExport;
    if (!ab || !ex || typeof ab.readSession !== 'function') { toast('导出接口未连接'); return; }
    var r = {};
    try { r = JSON.parse(ab.readSession(path) || '{}'); } catch (e) { r = { ok: false, error: e.message }; }
    if (!r.ok) { toast(r.error || '读取会话失败'); return; }
    var base = String(r.name || 'session').replace(/\.[^.]*$/, '').replace(/[^A-Za-z0-9._-]/g, '_') || 'session';
    ask('导出格式：确定 = HTML（自包含，可直接分享查看），取消 = Markdown', 'HTML').then(function (html) {
      var content = html ? ex.toHtml(r.text || '') : ex.toMarkdown(r.text || '');
      var name = base + (html ? '.html' : '.md');
      var w = {};
      try { w = JSON.parse(ab.exportSession(name, content) || '{}'); } catch (e) { w = { ok: false, error: e.message }; }
      if (!w.ok) { toast(w.error || '导出失败'); return; }
      toast('已导出到 ' + w.path);
      try { if (ab.shareFile) ab.shareFile(w.path); } catch (e) {}
    });
  };

  /** 浏览器入口：只在应用内 WebView 里打开 http(s) 页面。 */
  window.openInBrowser = function (url) {
    var u = String(url || '').trim();
    if (!/^https?:\/\//i.test(u)) { toast('只能打开 http/https 链接'); return; }
    var ab = window.AndroidBridge;
    if (!ab || typeof ab.browserOpen !== 'function') { toast('浏览器接口未连接'); return; }
    try { ab.browserOpen(u); } catch (e) { toast('打开失败'); }
  };

  /** 原生工具栏回传当前地址：记下来，供「交给 Pi」按钮与外部入口复用。 */
  window.piBrowserUrl = function (url) {
    window.__piBrowserUrl = String(url || '');
  };

  /** 元素选取结果：填进输入框交给 Agent。 */
  window.piBrowserPicked = function (html) {
    var snippet = String(html || '').slice(0, 8192);
    if (!snippet) return;
    var input = $('input');
    if (input) {
      var prefix = '这是我在浏览器里选中的元素（outerHTML）：\n```html\n' + snippet + '\n```\n';
      input.value = (input.value ? input.value + '\n\n' : '') + prefix;
      input.focus();
      try { input.setSelectionRange(input.value.length, input.value.length); } catch (e) {}
    }
    toast('元素已填进输入框');
  };

  function wire() {
    var open = $('piBrowserOpen');
    if (!open || open._piBound) return;
    open._piBound = true;
    open.addEventListener('click', function () {
      var v = ($('piBrowserInput') || {}).value || '';
      window.openInBrowser(v);
    });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', wire);
  else wire();
})();