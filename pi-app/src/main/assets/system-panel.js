/* system-panel.js — 系统面板：Shizuku 状态、内存、耗电。
   依赖 system-core.js（纯逻辑）与 AndroidBridge；所有文本走 textContent。 */
(function () {
  'use strict';
  function $(id) { return document.getElementById(id); }
  function core() { return window.PiSystemCore || null; }
  function fmtKb(kb) {
    var n = Number(kb) || 0;
    if (n >= 1024 * 1024) return (n / 1024 / 1024).toFixed(1) + ' GB';
    if (n >= 1024) return Math.round(n / 1024) + ' MB';
    return n + ' KB';
  }

  function row(label, value, note) {
    var r = document.createElement('div');
    r.className = 'sys-row';
    var l = document.createElement('span'); l.className = 'sys-label'; l.textContent = label;
    var v = document.createElement('b'); v.className = 'sys-value'; v.textContent = value;
    r.appendChild(l); r.appendChild(v);
    if (note) {
      var n = document.createElement('small'); n.className = 'sys-note'; n.textContent = note;
      r.appendChild(n);
    }
    return r;
  }

  function render() {
    var box = $('sysBody');
    var c = core();
    var ab = window.AndroidBridge;
    if (!box || !c) return;
    box.innerHTML = '';
    if (!ab || typeof ab.systemInfo !== 'function') {
      var e = document.createElement('div');
      e.className = 'ext-empty'; e.textContent = '系统接口未连接';
      box.appendChild(e); return;
    }
    var d = {};
    try { d = JSON.parse(ab.systemInfo() || '{}'); } catch (err) { d = { ok: false }; }
    if (!d.ok) {
      var f = document.createElement('div');
      f.className = 'ext-empty'; f.textContent = '读取系统信息失败';
      box.appendChild(f); return;
    }

    var sh = d.shizuku || {};
    var secA = document.createElement('div'); secA.className = 'ext-sec'; secA.textContent = '特权通道';
    box.appendChild(secA);
    box.appendChild(row('Shizuku', sh.state || 'unknown', sh.note || ''));
    var auth = $('sysAuth');
    if (auth) {
      auth.style.display = sh.state === 'no_permission' ? '' : 'none';
      auth.disabled = sh.state === 'ready';
    }
    var stBtn = $('sysStorage');
    if (stBtn) {
      var sa = {};
      try { if (ab && typeof ab.storageAccess === 'function') sa = JSON.parse(ab.storageAccess() || '{}'); } catch (e) { sa = {}; }
      box.appendChild(row('共享存储', sa.ok ? '已授权' : '未授权', sa.note || ''));
      stBtn.style.display = sa.ok ? 'none' : '';
    }

    var mem = d.memory || {};
    var secB = document.createElement('div'); secB.className = 'ext-sec'; secB.textContent = '内存';
    box.appendChild(secB);
    if (mem.ok) {
      var pct = mem.totalKb ? Math.round((mem.totalKb - mem.availableKb) / mem.totalKb * 100) : 0;
      box.appendChild(row('总内存', fmtKb(mem.totalKb)));
      box.appendChild(row('可用（MemAvailable）', fmtKb(mem.availableKb), '已用 ' + pct + '%'));
      box.appendChild(row('本应用占用', fmtKb(mem.selfRssKb)));
      box.appendChild(row('Pi 任务', mem.piBusy ? '运行中' : '空闲'));
    } else {
      box.appendChild(row('内存', '不可用', mem.error || ''));
    }

    var bat = d.battery || {};
    var secC = document.createElement('div'); secC.className = 'ext-sec'; secC.textContent = '耗电';
    box.appendChild(secC);
    if (bat.ok) {
      box.appendChild(row('电量', bat.level != null ? bat.level + '%' : '未知'));
      box.appendChild(row('温度', bat.temperatureC != null ? bat.temperatureC.toFixed(1) + ' °C' : '未知'));
      box.appendChild(row('瞬时功耗', bat.watts != null ? bat.watts.toFixed(2) + ' W' : '不可用', bat.note || ''));
    } else {
      box.appendChild(row('耗电', '不可用', bat.error || ''));
    }
  }

  function wire() {
    var btn = $('drawerSys');
    if (!btn || btn._piBound) return;
    btn._piBound = true;
    btn.addEventListener('click', function () {
      try { if (window.piCloseDrawer) window.piCloseDrawer(); } catch (e) {}
      render();
      try { window.piShowSheet($('sysSheet'), $('sysScrim')); } catch (e) {}
    });
    var close = $('sysClose');
    if (close) close.addEventListener('click', function () {
      try { window.piHideSheet($('sysSheet'), $('sysScrim')); } catch (e) {}
    });
    var scrim = $('sysScrim');
    if (scrim) scrim.addEventListener('click', function () {
      try { window.piHideSheet($('sysSheet'), $('sysScrim')); } catch (e) {}
    });
    var refresh = $('sysRefresh');
    if (refresh) refresh.addEventListener('click', render);
    var auth = $('sysAuth');
    if (auth) auth.addEventListener('click', function () {
      try {
        var ab = window.AndroidBridge;
        if (!ab || typeof ab.shizukuRequestPermission !== 'function') return;
        ab.shizukuRequestPermission();
        setTimeout(render, 200);
      } catch (e) {}
    });
    var stBtn = $('sysStorage');
    if (stBtn) stBtn.addEventListener('click', function () {
      try {
        var ab = window.AndroidBridge;
        if (ab && typeof ab.requestStorageAccess === 'function') ab.requestStorageAccess();
      } catch (e) {}
    });
  }

  window.piRefreshSystem = render;
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', wire);
  else wire();
})();