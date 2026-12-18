/* components-panel.js — 可选组件管理器的界面层：清单列表、安装进度、卸载。
   依赖 components-core.js（纯逻辑）与 AndroidBridge；所有文本走 textContent。 */
(function () {
  'use strict';

  function $(id) { return document.getElementById(id); }
  function core() { return window.PiComponentCore || null; }

  // 安装中/忙碌的组件 id。原生通过 window.piComponentProgress / piComponentResult 回报。
  var busy = [];
  var progress = {};      // id -> { done, total, phase, message }

  function bridge() {
    return window.AndroidBridge || null;
  }

  function toast(msg) {
    if (typeof window.piToast === 'function') { window.piToast(msg); return; }
    var t = $('toast');
    if (!t) return;
    t.textContent = msg;
    t.classList.remove('hidden', 'out');
    clearTimeout(toast.timer);
    toast.timer = setTimeout(function () { t.classList.add('hidden'); }, 2200);
  }

  function fmtSize(n) {
    var c = core();
    return c && c.formatSize ? c.formatSize(n) : String(n) + ' B';
  }

  /** 读一次清单 + 已装表。失败返回 null。 */
  function load() {
    var ab = bridge();
    if (!ab || typeof ab.componentList !== 'function') return null;
    var raw = '';
    try { raw = ab.componentList(); } catch (e) { return null; }
    var d = {};
    try { d = JSON.parse(raw || '{}'); } catch (e) { return null; }
    if (!d || !d.ok) return null;
    var c = core();
    var norm = c ? c.normalizeManifest({ components: d.components || [] }) : { ok: true, components: d.components || [] };
    if (!norm.ok) return null;
    return { components: norm.components, installed: d.installed || {} };
  }

  function phaseText(phase) {
    var map = {
      manifest: '读取清单', download: '下载', verify: '校验 SHA-256',
      extract: '解压', done: '完成', removed: '卸载'
    };
    return map[phase] || (phase || '处理中');
  }

  function render() {
    var box = $('compBody');
    var c = core();
    if (!box || !c) return;
    box.innerHTML = '';
    if (!bridge() || typeof bridge().componentList !== 'function') {
      var e = document.createElement('div');
      e.className = 'ext-empty';
      e.textContent = '组件接口未连接';
      box.appendChild(e);
      return;
    }
    var data = load();
    if (!data) {
      var f = document.createElement('div');
      f.className = 'ext-empty';
      f.textContent = '读取组件清单失败';
      box.appendChild(f);
      return;
    }
    var note = document.createElement('div');
    note.className = 'ext-empty';
    note.textContent = '组件从官方地址下载，先校验 SHA-256 再解压；校验不过不会写进设备。';
    box.appendChild(note);

    data.components.forEach(function (comp) {
      var row = document.createElement('div');
      row.className = 'ext-item comp-row';

      var head = document.createElement('div');
      head.className = 'comp-head';
      var name = document.createElement('b');
      name.textContent = comp.name + (comp.version ? '  ' + comp.version : '');
      var state = document.createElement('span');
      state.className = 'comp-state';
      state.textContent = c.stateText(comp, data.installed, busy);
      head.appendChild(name);
      head.appendChild(state);
      row.appendChild(head);

      if (comp.desc) {
        var desc = document.createElement('small');
        desc.className = 'comp-desc';
        desc.textContent = comp.desc + (comp.size ? ' · ' + fmtSize(comp.size) : '');
        row.appendChild(desc);
      }

      var missing = c.missingDeps(comp, data.installed);
      if (missing.length) {
        var md = document.createElement('small');
        md.className = 'comp-desc comp-warn';
        md.textContent = '需要先安装：' + missing.join('、');
        row.appendChild(md);
      }

      // 进度条：只在安装中出现
      if (busy.indexOf(comp.id) >= 0) {
        var p = progress[comp.id] || {};
        var bar = document.createElement('div');
        bar.className = 'comp-bar';
        var fill = document.createElement('i');
        var pct = (p.total > 0) ? Math.min(100, Math.round(p.done / p.total * 100)) : 0;
        // 总量未知时给一条不确定动画，而不是假装 0%
        if (!(p.total > 0)) fill.className = 'indet';
        fill.style.width = pct + '%';
        bar.appendChild(fill);
        row.appendChild(bar);
        var pn = document.createElement('small');
        pn.className = 'comp-desc';
        pn.textContent = phaseText(p.phase) + (p.total > 0
          ? '  ' + fmtSize(p.done) + ' / ' + fmtSize(p.total)
          : (p.message ? '  ' + p.message : ''));
        row.appendChild(pn);
      }

      var isBusy = busy.indexOf(comp.id) >= 0;
      var have = !!data.installed[comp.id];
      var actions = document.createElement('div');
      actions.className = 'comp-actions';

      if (isBusy) {
        var sp = document.createElement('span');
        sp.className = 'comp-desc';
        sp.textContent = '安装中，请稍候';
        actions.appendChild(sp);
      } else if (!have) {
        var b = document.createElement('button');
        b.className = 'chip';
        b.textContent = '安装';
        b.disabled = missing.length > 0;
        b.addEventListener('click', function () { install(comp.id); });
        actions.appendChild(b);
      } else {
        var rb = document.createElement('button');
        rb.className = 'chip';
        rb.textContent = '卸载';
        rb.addEventListener('click', function () { remove(comp.id); });
        actions.appendChild(rb);
        // 有更新版本时给「更新」：卸载重装，避免半个版本混在一起。
        var inst = data.installed[comp.id] || {};
        if (inst.version && comp.version && inst.version !== comp.version) {
          var ub = document.createElement('button');
          ub.className = 'chip';
          ub.textContent = '更新到 ' + comp.version;
          ub.addEventListener('click', function () {
            if (typeof window.piConfirm === 'function') {
              window.piConfirm('更新会先卸载旧版本，确认继续？', function (yes) {
                if (yes) removeThenInstall(comp.id);
              });
            } else {
              removeThenInstall(comp.id);
            }
          });
          actions.appendChild(ub);
        }
      }
      row.appendChild(actions);
      box.appendChild(row);
    });
  }

  function markBusy(id, on) {
    var i = busy.indexOf(id);
    if (on && i < 0) busy.push(id);
    if (!on && i >= 0) busy.splice(i, 1);
  }

  function install(id) {
    var ab = bridge();
    if (!ab || typeof ab.componentInstall !== 'function') { toast('组件接口未连接'); return; }
    markBusy(id, true);
    progress[id] = { done: 0, total: 0, phase: 'manifest', message: '' };
    render();
    try { ab.componentInstall(id); } catch (e) {
      markBusy(id, false);
      toast('无法开始安装');
      render();
    }
  }

  function remove(id) {
    var ab = bridge();
    if (!ab || typeof ab.componentRemove !== 'function') { toast('组件接口未连接'); return; }
    markBusy(id, true);
    progress[id] = { done: 0, total: 0, phase: 'removed', message: '' };
    render();
    try { ab.componentRemove(id); } catch (e) {
      markBusy(id, false);
      toast('无法卸载');
      render();
    }
  }

  var pendingReinstall = {};

  function removeThenInstall(id) {
    pendingReinstall[id] = true;
    remove(id);
  }

  // 原生回报：进度
  window.piComponentProgress = function (e) {
    if (!e || !e.id) return;
    progress[e.id] = {
      done: Number(e.done) || 0,
      total: Number(e.total) || 0,
      phase: e.phase || '',
      message: e.message || ''
    };
    markBusy(e.id, true);
    render();
  };

  // 原生回报：结果
  window.piComponentResult = function (e) {
    if (!e || !e.id) return;
    var id = e.id;
    markBusy(id, false);
    delete progress[id];
    var phase = e.phase || '';
    var msg = e.message || '';
    if (phase === 'removed') {
      // 卸载接口返回的是 JSON 文本
      var r = {};
      try { r = JSON.parse(msg || '{}'); } catch (err) { r = {}; }
      if (!r.ok) { toast(r.error || '卸载失败'); }
      else if (pendingReinstall[id]) { pendingReinstall[id] = false; render(); install(id); return; }
      else toast(r.removed ? '已卸载' : '本来就没装');
      render();
      return;
    }
    if (e.ok === false) toast(msg || '安装失败');
    else toast(msg || '安装完成');
    render();
  };

  window.piOpenComponents = function () {
    var sheet = $('compSheet');
    var scrim = $('compScrim');
    if (!sheet) return;
    if (typeof window.piShowSheet === 'function') {
      window.piShowSheet(sheet, scrim);
    } else {
      sheet.classList.remove('hidden');
      if (scrim) scrim.classList.remove('hidden');
    }
    render();
  };

  window.piCloseComponents = function () {
    var sheet = $('compSheet');
    var scrim = $('compScrim');
    if (!sheet) return;
    if (typeof window.piHideSheet === 'function') {
      window.piHideSheet(sheet, scrim);
    } else {
      sheet.classList.add('hidden');
      if (scrim) scrim.classList.add('hidden');
    }
  };

  function wire() {
    var btn = $('drawerComp');
    if (btn && !btn._piBound) {
      btn._piBound = true;
      btn.addEventListener('click', function () {
        try { if (window.piCloseDrawer) window.piCloseDrawer(); } catch (e) {}
        window.piOpenComponents();
      });
    }
    var close = $('compClose');
    if (close && !close._piBound) {
      close._piBound = true;
      close.addEventListener('click', function () { window.piCloseComponents(); });
    }
    var scrim = $('compScrim');
    if (scrim && !scrim._piBound) {
      scrim._piBound = true;
      scrim.addEventListener('click', function () { window.piCloseComponents(); });
    }
    var refresh = $('compRefresh');
    if (refresh && !refresh._piBound) {
      refresh._piBound = true;
      refresh.addEventListener('click', render);
    }
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', wire);
  else wire();
})();
