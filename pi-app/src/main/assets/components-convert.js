/* components-convert.js — 文件预览操作行上的「转换」与「识别文字」入口。
   依赖 components-core.js（纯逻辑）与 AndroidBridge；结果经 window.piOfficeResult 回来。 */
(function () {
  'use strict';

  function $(id) { return document.getElementById(id); }

  function toast(msg) {
    if (typeof window.piToast === 'function') { window.piToast(msg); return; }
    var t = $('toast');
    if (!t) return;
    t.textContent = msg;
    t.classList.remove('hidden', 'out');
    clearTimeout(toast.timer);
    toast.timer = setTimeout(function () { t.classList.add('hidden'); }, 2600);
  }

  var CONVERT_FROM = ['md', 'markdown', 'html', 'htm', 'docx', 'odt', 'epub', 'rtf', 'txt', 'org'];
  var IMAGE_EXT = ['png', 'jpg', 'jpeg', 'webp', 'tif', 'tiff', 'bmp'];

  function extOf(name) {
    var s = String(name || '').toLowerCase();
    var i = s.lastIndexOf('.');
    return i >= 0 ? s.slice(i + 1) : '';
  }

  function stripExt(name) {
    var i = String(name).lastIndexOf('.');
    return i > 0 ? String(name).slice(0, i) : String(name);
  }

  /** 绝对路径 → 工作区相对路径；不在工作区内返回空串。 */
  function workspaceRel(abs) {
    var ab = window.AndroidBridge;
    if (!ab || typeof ab.workspaceRootPath !== 'function') return '';
    var ws = '';
    try { ws = String(ab.workspaceRootPath() || ''); } catch (e) { ws = ''; }
    if (!ws) return '';
    var p = String(abs || '');
    if (p.indexOf(ws) !== 0) return '';
    var rel = p.slice(ws.length);
    if (rel.charAt(0) === '/') rel = rel.slice(1);
    return rel;
  }

  function busy(on) {
    var bar = $('previewOps');
    if (bar) bar.classList.toggle('is-busy', !!on);
  }

  // 当前预览的文件（由 app.js 的预览操作行设置）
  var current = { abs: '', rel: '', name: '' };

  function setCurrent(abs) {
    current.abs = String(abs || '');
    current.name = current.abs.split('/').pop();
    current.rel = workspaceRel(current.abs);
  }

  /** 打开转换选择：列出可转的目标格式。 */
  function openConvert(abs) {
    setCurrent(abs);
    if (!current.rel) { toast('只能转换工作区里的文件'); return; }
    var from = extOf(current.name);
    if (CONVERT_FROM.indexOf(from) < 0) { toast('不支持从 .' + from + ' 转换'); return; }
    var targets = ['docx', 'html', 'markdown', 'epub', 'odt', 'rtf', 'plain'];
    var box = $('convertBody');
    if (!box) return;
    box.innerHTML = '';
    var note = document.createElement('div');
    note.className = 'ext-empty';
    note.textContent = '输出写在同一个目录下，同名文件会被覆盖。';
    box.appendChild(note);
    targets.forEach(function (t) {
      if (t === from) return;
      var b = document.createElement('button');
      b.className = 'set-btn';
      b.textContent = '转成 .' + (t === 'markdown' ? 'md' : t === 'plain' ? 'txt' : t);
      b.addEventListener('click', function () { runConvert(t); });
      box.appendChild(b);
    });
    showSheet('convertSheet', 'convertScrim');
  }

  function runConvert(target) {
    var ab = window.AndroidBridge;
    if (!ab || typeof ab.pandocConvertAsync !== 'function') { toast('转换接口未连接'); return; }
    var dir = current.rel.indexOf('/') >= 0 ? current.rel.slice(0, current.rel.lastIndexOf('/') + 1) : '';
    var outName = stripExt(current.name) + '.' + (target === 'markdown' ? 'md' : target === 'plain' ? 'txt' : target);
    var dst = dir + outName;
    hideSheet('convertSheet', 'convertScrim');
    busy(true);
    toast('正在转换，请稍候…');
    try { ab.pandocConvertAsync(current.rel, dst); } catch (e) {
      busy(false);
      toast('无法开始转换');
    }
  }

  /** OCR：把图片识别成 .txt。 */
  function runOcr(abs, lang) {
    setCurrent(abs);
    if (!current.rel) { toast('只能识别工作区里的图片'); return; }
    var ex = extOf(current.name);
    if (IMAGE_EXT.indexOf(ex) < 0) { toast('不支持 .' + ex + ' 格式'); return; }
    var ab = window.AndroidBridge;
    if (!ab || typeof ab.ocrImageAsync !== 'function') { toast('识别接口未连接'); return; }
    var dir = current.rel.indexOf('/') >= 0 ? current.rel.slice(0, current.rel.lastIndexOf('/') + 1) : '';
    var dst = dir + stripExt(current.name) + '.ocr.txt';
    busy(true);
    toast('正在识别文字…');
    try { ab.ocrImageAsync(current.rel, dst, lang || 'chi_sim+eng'); } catch (e) {
      busy(false);
      toast('无法开始识别');
    }
  }

  // 原生回报
  window.piOfficeResult = function (e) {
    busy(false);
    if (!e) return;
    var r = {};
    try { r = JSON.parse(e.result || '{}'); } catch (err) { r = { ok: false }; }
    if (!r.ok) {
      toast(r.error || '操作失败');
      return;
    }
    toast((e.kind === 'ocr' ? '识别完成：' : '转换完成：') + (r.path || '').split('/').pop());
    if (typeof window.piOpenPreviewPath === 'function' && r.path) {
      window.piOpenPreviewPath(r.path, 'files');
    }
  };

  function showSheet(sheetId, scrimId) {
    if (typeof window.piShowSheet === 'function') {
      try { window.piShowSheet($(sheetId), $(scrimId)); return; } catch (e) {}
    }
    var s = $(sheetId); if (s) s.classList.remove('hidden');
    var c = $(scrimId); if (c) c.classList.remove('hidden');
  }

  function hideSheet(sheetId, scrimId) {
    if (typeof window.piHideSheet === 'function') {
      try { window.piHideSheet($(sheetId), $(scrimId)); return; } catch (e) {}
    }
    var s = $(sheetId); if (s) s.classList.add('hidden');
    var c = $(scrimId); if (c) c.classList.add('hidden');
  }

  function wire() {
    var cvt = $('previewConvert');
    if (cvt && !cvt._piBound) {
      cvt._piBound = true;
      cvt.addEventListener('click', function () {
        var abs = cvt.getAttribute('data-path') || '';
        openConvert(abs);
      });
    }
    var ocr = $('previewOcr');
    if (ocr && !ocr._piBound) {
      ocr._piBound = true;
      ocr.addEventListener('click', function () {
        var abs = ocr.getAttribute('data-path') || '';
        runOcr(abs, ocr.getAttribute('data-lang') || 'chi_sim+eng');
      });
    }
    var close = $('convertClose');
    if (close && !close._piBound) {
      close._piBound = true;
      close.addEventListener('click', function () { hideSheet('convertSheet', 'convertScrim'); });
    }
    var scrim = $('convertScrim');
    if (scrim && !scrim._piBound) {
      scrim._piBound = true;
      scrim.addEventListener('click', function () { hideSheet('convertSheet', 'convertScrim'); });
    }
  }

  /**
   * 由 app.js 的预览操作行调用：按文件类型显示/隐藏两个入口，并记下路径。
   */
  window.piPreviewOps = function (abs) {
    setCurrent(abs);
    var ex = extOf(current.name);
    var cvt = $('previewConvert');
    if (cvt) {
      var canCvt = !!current.rel && CONVERT_FROM.indexOf(ex) >= 0;
      cvt.classList.toggle('hidden', !canCvt);
      cvt.setAttribute('data-path', current.abs);
    }
    var ocr = $('previewOcr');
    if (ocr) {
      var canOcr = !!current.rel && IMAGE_EXT.indexOf(ex) >= 0;
      ocr.classList.toggle('hidden', !canOcr);
      ocr.setAttribute('data-path', current.abs);
    }
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', wire);
  else wire();
})();
