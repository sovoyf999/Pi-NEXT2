/* extras.js — permission levels, about dialog and the context progress bar.
   Loaded after app.js. Adds globals plus a small, non-invasive style block. */
(function () {
  'use strict';

  var PERMISSION_KEYS = ['approve_deny', 'deny_bash', 'deny_edit', 'deny_write',
    'approve_tools', 'approve_bash', 'approve_edit', 'approve_write'];
  var LEVELS = {
    // 全部拒绝：扩展里 PI_APPROVE_DENY=1 直接 block 所有工具
    deny: { approve_deny: '1', deny_bash: '0', deny_edit: '0', deny_write: '0',
      approve_tools: '1', approve_bash: '1', approve_edit: '1', approve_write: '1' },
    // 只读规划：read 允许，bash/edit/write 直接 block（不是自动放行）
    safe: { approve_deny: '0', deny_bash: '1', deny_edit: '1', deny_write: '1',
      approve_tools: '1', approve_bash: '1', approve_edit: '1', approve_write: '1' },
    // 逐项确认：每次 bash/edit/write 都问，read 直接放行
    ask: { approve_deny: '0', deny_bash: '0', deny_edit: '0', deny_write: '0',
      approve_tools: '1', approve_bash: '1', approve_edit: '1', approve_write: '1' },
    // 自动接受编辑：edit/write 不问，bash 仍然询问
    auto: { approve_deny: '0', deny_bash: '0', deny_edit: '0', deny_write: '0',
      approve_tools: '1', approve_bash: '1', approve_edit: '0', approve_write: '0' },
    // 全部放行：不弹确认（UI 会单独弹风险确认）
    allow: { approve_deny: '0', deny_bash: '0', deny_edit: '0', deny_write: '0',
      approve_tools: '0', approve_bash: '0', approve_edit: '0', approve_write: '0' }
  };
  var LEVEL_META = [
    { id: 'deny', label: '全部拒绝', short: '拒绝', desc: '任何工具都不执行，只能聊天和看历史' },
    { id: 'safe', label: '只读规划', short: '只读', desc: '只读文件、搜索和出计划；改文件、跑命令直接拒绝' },
    { id: 'ask', label: '逐项确认', short: '逐项', desc: '读文件不问；改文件、跑命令、联网前先问你' },
    { id: 'auto', label: '自动接受编辑', short: '自动', desc: '改文件不问，跑命令还要问' },
    { id: 'allow', label: '全部放行', short: '放行', desc: '什么都不问。Pi 可以不经你同意删文件、跑任意命令' }
  ];
  function levelFromSettings(settings) {
    var s = settings || {};
    function isOn(v) { return v === true || v === '1' || v === 1 || v === 'true'; }
    function isOff(v) { return v === false || v === '0' || v === 0 || v === 'false'; }
    if (isOn(s.approve_deny)) return 'deny';
    if (isOn(s.deny_bash) || isOn(s.deny_edit) || isOn(s.deny_write)) return 'safe';
    var askOn = !isOff(s.approve_tools);
    if (!askOn) return 'allow';
    if (isOff(s.approve_bash) && isOff(s.approve_edit) && isOff(s.approve_write)) return 'allow';
    if (!isOff(s.approve_bash) && isOff(s.approve_edit) && isOff(s.approve_write)) return 'auto';
    return 'ask';
  }

  function androidBridge() {
    return window.AndroidBridge || null;
  }

  function readSettings() {
    try {
      var ab = androidBridge();
      if (ab && typeof ab.getPiSettings === 'function') {
        return JSON.parse(ab.getPiSettings() || '{}') || {};
      }
    } catch (e) {}
    try {
      if (window.piSettingsBridge && typeof window.piSettingsBridge.getSettings === 'function') {
        return window.piSettingsBridge.getSettings() || {};
      }
    } catch (e) {}
    return {};
  }

  function setPiPref(key, value) {
    var done = false;
    try {
      var ab = androidBridge();
      if (ab && typeof ab.setPiPref === 'function') {
        ab.setPiPref(key, value);
        done = true;
      }
    } catch (e) {}
    if (!done) {
      // Browser / bridge-less fallback: reuse the app's own preference writer.
      try {
        if (window.piSettingsBridge && typeof window.piSettingsBridge.setPref === 'function') {
          window.piSettingsBridge.setPref(key, value);
          done = true;
        }
      } catch (e) {}
    }
    return done;
  }

  function setLegacySwitch(key, on) {
    try {
      // Compare the attribute directly instead of building a selector: `key`
      // would otherwise be interpolated into CSS, where quotes and backslashes
      // need escaping that a plain string concat does not provide.
      var nodes = document.querySelectorAll('[data-pref]');
      for (var i = 0; i < nodes.length; i++) {
        var b = nodes[i];
        if (b.getAttribute('data-pref') !== key) continue;
        b.classList.toggle('on', !!on);
        if (b.tagName === 'BUTTON') b.textContent = on ? '开' : '关';
      }
    } catch (e) {}
  }

  function metaById(id) {
    for (var i = 0; i < LEVEL_META.length; i++) if (LEVEL_META[i].id === id) return LEVEL_META[i];
    return LEVEL_META[2];
  }
  function syncAccessChip(on, deny) {
    try {
      var lv = levelFromSettings(readSettings());
      var meta = metaById(lv);
      var chip = document.getElementById('accessChip');
      if (chip) {
        chip.textContent = '确认·' + meta.short;
        chip.title = '权限确认: ' + meta.label + '（' + meta.desc + '）';
        chip.classList.toggle('off', lv === 'allow' || lv === 'deny');
      }
      var lab = document.getElementById('permLevelLabel');
      if (lab) lab.textContent = meta.label + ' · ' + meta.desc;
      var at = document.getElementById('approveTools');
      if (at) {
        at.classList.toggle('on', !!on && !deny);
        at.textContent = deny ? '拒绝' : (on ? '开' : '关');
      }
    } catch (e) {}
  }
  window.piPermissionLevelsInfo = function () { return LEVEL_META; };
  window.piCurrentPermissionLevel = function () { return levelFromSettings(readSettings()); };
  window.piPermissionMeta = function (id) { return metaById(id); };
  /**
   * 把当前档位刷到所有显示它的地方：设置页那行「权限确认档位」的说明、
   * 权限弹层里的选中项、以及状态行胶囊。
   * 设置页刷新时调用它 —— 以前各页面自己拼判据，键名对不上就永远显示默认值。
   */
  window.piRefreshPermLevel = function () {
    var lv = levelFromSettings(readSettings());
    var meta = metaById(lv);
    try {
      var lab = document.getElementById('permLevelLabel');
      if (lab) lab.textContent = meta.label + ' · ' + meta.desc;
      var list = document.getElementById('permList');
      if (list) {
        var opts = list.querySelectorAll('.perm-opt');
        for (var i = 0; i < opts.length; i++) {
          var on = opts[i].getAttribute('data-perm') === lv;
          opts[i].classList.toggle('on', on);
          opts[i].setAttribute('aria-checked', on ? 'true' : 'false');
        }
      }
      var chip = document.getElementById('accessChip');
      if (chip) {
        chip.textContent = '确认·' + meta.short;
        chip.title = '权限确认: ' + meta.label + '（' + meta.desc + '）';
        chip.classList.toggle('off', lv === 'allow' || lv === 'deny');
      }
    } catch (e) {}
    return lv;
  };

  // level: 'deny' | 'safe' | 'allow' | 'auto'
  // Returns { approve_tools, approve_bash, approve_edit, approve_write } booleans
  // so the Vue settings page can update its switches without a reload.
  window.piSetPermissionLevel = function (level) {
    var map = LEVELS[level] || LEVELS.ask;
    var applied = {};

    Object.keys(map).forEach(function (key) {
      setPiPref(key, map[key]);
      if (PERMISSION_KEYS.indexOf(key) !== -1) applied[key] = map[key] === '1';
    });
    PERMISSION_KEYS.forEach(function (key) {
      setLegacySwitch(key, applied[key] === true);
    });
    syncAccessChip(applied.approve_tools === true && applied.approve_deny !== true,
      applied.approve_deny === true);
    var meta = metaById(level);
    try {
      var chip = document.getElementById('accessChip');
      if (chip) {
        chip.textContent = '确认·' + meta.short;
        chip.title = '权限确认: ' + meta.label + '（' + meta.desc + '）';
      }
      var lab = document.getElementById('permLevelLabel');
      if (lab) lab.textContent = meta.label + ' · ' + meta.desc;
    } catch (e) {}
    return applied;
  };

  // Keep the reply/status chip honest when the setting is loaded from native.
  window.piSyncAccessChip = function () {
    var settings = readSettings();
    syncAccessChip(settings.approve_tools !== false, settings.approve_deny === true);
  };

  // ---- context progress bar ----

  function injectStyle() {
    if (document.getElementById('piExtrasStyle')) return;
    var style = document.createElement('style');
    style.id = 'piExtrasStyle';
    style.textContent = [
      '#ctxBar{position:relative}',
      '#ctxBarTrack{position:absolute;left:0;right:0;bottom:0;height:3px;border-radius:999px;background:rgba(127,127,127,.18);overflow:hidden;pointer-events:none}',
      '#ctxBarFill{height:100%;width:0%;background:var(--accent);border-radius:999px;transition:width .25s ease,background-color .25s ease}',
      '.ms-perm-level{position:relative;z-index:1;padding:14px 16px;border-bottom:.5px solid rgba(120,124,132,.18)}',
      '.ms-perm-level-title{margin-bottom:10px;font-family:var(--sans);font-size:14px;font-weight:600;color:var(--m-color-on-surface,var(--fg))}',
      '.ms-perm-chips{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:8px}',
      '.ms-glass-chip{-webkit-appearance:none;appearance:none;cursor:pointer;min-height:38px;padding:0 6px;border-radius:999px;border:.5px solid rgba(120,124,132,.22);background:rgba(255,255,255,.42);color:var(--m-color-on-surface,var(--fg));font-family:var(--sans);font-size:12.5px;font-weight:500;line-height:1;box-shadow:inset 0 1px 0 rgba(255,255,255,.6);-webkit-backdrop-filter:blur(18px) saturate(170%);backdrop-filter:blur(18px) saturate(170%);transition:background-color .18s ease,transform .12s ease}',
      '.m-theme-dark .ms-glass-chip{background:rgba(255,255,255,.08);border-color:rgba(255,255,255,.14);box-shadow:inset 0 1px 0 rgba(255,255,255,.12)}',
      '.ms-glass-chip:active{transform:scale(.97)}',
      '.ms-glass-chip.on{background:var(--m-color-primary,var(--accent));border-color:transparent;color:var(--m-color-on-primary,#fff);box-shadow:0 6px 18px rgba(0,0,0,.16)}'
    ].join('\n');
    (document.head || document.documentElement).appendChild(style);
  }

  // ---- context compaction threshold ----

  var CTX_KEY = 'pi.ctxCompact';   // localStorage: 50-100, percent of the context window
  var CTX_DEFAULT = 90;
  var CTX_MIN = 50;
  var CTX_MAX = 100;
  var CTX_STEP = 5;

  var ctxLastPct = null;  // latest usage reported by app.js renderStats

  function clampContextThreshold(v) {
    var n = parseFloat(v);
    if (!isFinite(n)) n = CTX_DEFAULT;
    n = Math.max(CTX_MIN, Math.min(CTX_MAX, n));
    return Math.round(n / CTX_STEP) * CTX_STEP;
  }

  function readContextThreshold() {
    try {
      var raw = window.localStorage ? window.localStorage.getItem(CTX_KEY) : null;
      if (raw !== null && raw !== '') return clampContextThreshold(raw);
    } catch (e) {}
    return CTX_DEFAULT;
  }

  function writeContextThreshold(v) {
    try {
      if (window.localStorage) window.localStorage.setItem(CTX_KEY, String(v));
    } catch (e) {}
  }

  // Fire the Pi RPC `compact` command at most once per crossing. If the RPC
  // bridge is not there yet (app.js still loading / older build), stay armed
  // and retry on the next stats update.
  function renderContextThresholdUI() {
    var input = document.getElementById('ctxThreshold');
    var label = document.getElementById('ctxThresholdLabel');
    var v = readContextThreshold();
    if (input && String(input.value) !== String(v)) input.value = String(v);
    if (label) label.textContent = v + '%';
    return v;
  }

  function bindContextThreshold() {
    var input = document.getElementById('ctxThreshold');
    if (!input) return false;
    if (!input.__piCtxBound) {
      input.__piCtxBound = true;
      input.addEventListener('input', function () {
        window.piSetContextThreshold(input.value);
      });
      input.addEventListener('change', function () {
        window.piSetContextThreshold(input.value);
      });
    }
    renderContextThresholdUI();
    return true;
  }

  // The settings sheet is mounted by miuix-settings.js after extras.js init,
  // so wait for its DOM (and stop observing as soon as the slider is bound).
  function watchContextThreshold() {
    if (bindContextThreshold()) return;
    if (typeof MutationObserver === 'undefined') {
      var tries = 0;
      (function retry() {
        if (bindContextThreshold() || ++tries > 40) return;
        setTimeout(retry, 250);
      })();
      return;
    }
    var mo = new MutationObserver(function () {
      if (bindContextThreshold()) mo.disconnect();
    });
    mo.observe(document.documentElement || document.body, { childList: true, subtree: true });
  }

  // Persist a new threshold, refresh the row, and preview the bar with the
  // last known usage (preview never fires a compaction by itself; app.js keeps
  // calling piSetContext after every stats refresh).
  window.piSetContextThreshold = function (v) {
    var n = clampContextThreshold(v);
    writeContextThreshold(n);
    renderContextThresholdUI();
    if (ctxLastPct !== null && typeof window.piSetContext === 'function') {
      window.piSetContext(ctxLastPct, true);
    }
    return n;
  };

  window.piSetContext = function (pct, previewOnly) {
    var n = parseFloat(String(pct));
    if (!isFinite(n)) n = 0;
    n = Math.max(0, Math.min(100, n));
    ctxLastPct = n;

    var fill = document.getElementById('ctxBarFill');
    if (fill) {
      fill.style.width = n + '%';
      fill.style.background = n > 90 ? 'var(--err)' : 'var(--accent)';
    }

    // 自动压缩现在由 Pi 自己的 compaction 设置（settings.json 的
    // compaction.enabled / reserveTokens / keepRecentTokens）负责：它会在
    // 上下文超过 窗口-reserveTokens 时、在安全时机自行压缩，比这里按百分比
    // 抢发 RPC compact 更准，也不会和用户在设置里关掉自动压缩打架。
    // 这里只保留进度条绘制。
  };

  // ---- about dialog ----

  function versionName() {
    try {
      var ab = androidBridge();
      if (ab && typeof ab.versionName === 'function') return String(ab.versionName() || '');
    } catch (e) {}
    return '';
  }

  // 运行时版本不写死：从内置 usr 里的 package.json 读，Pi 升级后这里自动跟着变。
  function piVersion() {
    try {
      var ab = androidBridge();
      if (ab && typeof ab.appInfo === 'function') {
        var d = JSON.parse(ab.appInfo() || '{}');
        if (d && d.piVersion) return String(d.piVersion);
      }
    } catch (e) {}
    return '';
  }

  var aboutClose = null;

  function makeAboutDialog() {
    var light = document.body.classList.contains('light') || !document.body.classList.contains('dark');
    var scrim = document.createElement('div');
    scrim.className = 'pi-about';
    scrim.style.cssText = [
      'position:fixed', 'inset:0', 'z-index:170',
      'display:flex', 'align-items:center', 'justify-content:center',
      'padding:24px', 'background:rgba(12,18,30,.34)',
      '-webkit-backdrop-filter:blur(4px)', 'backdrop-filter:blur(4px)',
      'font-family:var(--sans)'
    ].join(';');

    var card = document.createElement('div');
    card.setAttribute('role', 'dialog');
    card.setAttribute('aria-modal', 'true');
    card.setAttribute('aria-label', '关于 Pi-NEXT');
    card.style.cssText = [
      'box-sizing:border-box', 'width:min(340px,100%)',
      'padding:22px 20px 16px', 'border-radius:22px',
      'border:.5px solid ' + (light ? 'rgba(255,255,255,.9)' : 'rgba(255,255,255,.16)'),
      'background:' + (light
        ? 'linear-gradient(140deg,rgba(255,255,255,.84),rgba(255,255,255,.54))'
        : 'linear-gradient(140deg,rgba(56,58,66,.84),rgba(24,25,30,.7))'),
      'box-shadow:inset 0 1px 0 ' + (light ? 'rgba(255,255,255,.9)' : 'rgba(255,255,255,.12)') + ',0 24px 64px rgba(0,0,0,.28)',
      '-webkit-backdrop-filter:blur(30px) saturate(180%)',
      'backdrop-filter:blur(30px) saturate(180%)',
      'color:var(--fg)'
    ].join(';');

    var head = document.createElement('div');
    head.style.cssText = 'display:flex;align-items:center;gap:12px;margin-bottom:16px';

    var mark = document.createElement('span');
    mark.style.cssText = 'flex:0 0 auto;width:44px;height:44px;border-radius:14px;display:flex;align-items:center;justify-content:center;background:rgba(127,127,127,.14);box-shadow:inset 0 1px 0 rgba(255,255,255,.35)';
    var svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('class', 'icon');
    svg.setAttribute('style', 'width:28px;height:28px;display:block');
    var use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
    use.setAttribute('href', '#i-pi-mark');
    svg.appendChild(use);
    mark.appendChild(svg);

    var idBox = document.createElement('div');
    idBox.style.cssText = 'min-width:0';
    var title = document.createElement('div');
    title.textContent = 'Pi-NEXT';
    title.style.cssText = 'font-size:18px;font-weight:650;letter-spacing:-.2px;line-height:1.25';
    var ver = document.createElement('div');
    var v = versionName();
    var pv = piVersion();
    ver.textContent = (v ? '版本 ' + v : '版本未知') + (pv ? ' · Pi ' + pv + ' 运行时' : ' · Pi 运行时');
    ver.style.cssText = 'margin-top:3px;font-size:12px;color:var(--fg3)';
    idBox.appendChild(title);
    idBox.appendChild(ver);

    head.appendChild(mark);
    head.appendChild(idBox);

    var body = document.createElement('div');
    body.style.cssText = 'font-size:12.5px;line-height:1.7;color:var(--fg2)';
    body.textContent = '许可说明：这是调试签名的侧载版本，仅供本机个人使用。Pi-NEXT 原创代码以 AGPL-3.0-or-later 发布（v1.6.0 及更早为 MIT；LICENSE 第 13 条覆盖通过网络使用本程序的用户）。Pi 运行时归其作者所有；内置 xterm.js、marked（MIT）、DOMPurify（Apache-2.0 / MPL-2.0）与 OFL 字体按各自许可证分发。';

    var close = document.createElement('button');
    close.type = 'button';
    close.textContent = '关闭';
    close.style.cssText = [
      'width:100%', 'margin-top:18px', 'padding:11px 16px',
      'border:0', 'border-radius:13px', 'background:var(--accent)',
      'color:#fff', 'font-family:var(--sans)', 'font-size:14px', 'font-weight:600',
      'letter-spacing:.2px', 'cursor:pointer', '-webkit-tap-highlight-color:transparent'
    ].join(';');

    card.appendChild(head);
    card.appendChild(body);
    card.appendChild(close);
    scrim.appendChild(card);
    document.body.appendChild(scrim);

    function closeDialog() {
      try { document.removeEventListener('keydown', onKey); } catch (e) {}
      if (aboutClose === closeDialog) aboutClose = null;
      if (scrim.parentNode) scrim.parentNode.removeChild(scrim);
    }
    function onKey(ev) {
      if (ev && (ev.key === 'Escape' || ev.keyCode === 27)) closeDialog();
    }
    close.addEventListener('click', closeDialog);
    scrim.addEventListener('click', function (ev) {
      if (ev.target === scrim) closeDialog();
    });
    document.addEventListener('keydown', onKey);
    aboutClose = closeDialog;
    return scrim;
  }

  window.piOpenAbout = function () {
    if (aboutClose) {
      try { aboutClose(); } catch (e) {}
      aboutClose = null;
    }
    var old = document.querySelector('.pi-about');
    if (old && old.parentNode) old.parentNode.removeChild(old);
    return makeAboutDialog();
  };

  function bindDrawerAbout() {
    var btn = document.getElementById('drawerAbout');
    if (!btn || btn.__piAboutBound) return;
    btn.__piAboutBound = true;
    btn.addEventListener('click', function (ev) {
      ev.preventDefault();
      window.piOpenAbout();
    });
  }

  function init() {
    injectStyle();
    bindDrawerAbout();
    watchContextThreshold();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();

/* parallel slots: 1-5, injected into the settings 模型与思考 card */
(function () {
  if (window.piParallelInstalled) return;
  window.piParallelInstalled = true;
  var style = document.createElement('style');
  style.textContent = ''
    + '.ms-parallel{display:flex;flex-direction:column;gap:10px;padding:14px 16px 16px;border-top:.5px solid rgba(127,127,127,.12)}'
    + '.ms-parallel-head{display:flex;align-items:center;gap:8px;font-size:15px;font-weight:600;color:var(--m-color-on-surface,#111)}'
    + '.ms-parallel-head small{margin-left:auto;font-weight:400;font-size:11.5px;color:var(--m-color-on-surface-variant-summary,#888)}'
    + '.ms-parallel-chips{display:grid;grid-template-columns:repeat(5,1fr);gap:8px}'
    + '.ms-parallel-chips button{height:40px;border:.5px solid rgba(127,127,127,.18);border-radius:999px;background:rgba(127,127,127,.08);color:var(--m-color-on-surface,#111);font-size:14px}'
    + '.ms-parallel-chips button.on{background:#3482ff;border-color:#3482ff;color:#fff;font-weight:600}';
  document.head.appendChild(style);

  function current() {
    var n = 1;
    try {
      var s = window.AndroidBridge && window.AndroidBridge.getPiSettings
        ? JSON.parse(window.AndroidBridge.getPiSettings() || '{}') : {};
      if (s && s.parallel_slots) n = parseInt(s.parallel_slots, 10) || 1;
    } catch (e) {}
    try { var ls = localStorage.getItem('pi.parallelSlots'); if (ls) n = parseInt(ls, 10) || n; } catch (e) {}
    return Math.max(1, Math.min(5, n));
  }

  function paint(row, n) {
    var btns = row.querySelectorAll('.ms-parallel-chips button');
    for (var i = 0; i < btns.length; i++) btns[i].classList.toggle('on', parseInt(btns[i].getAttribute('data-n'), 10) === n);
  }

  function setSlots(n) {
    n = Math.max(1, Math.min(5, n | 0));
    try { localStorage.setItem('pi.parallelSlots', String(n)); } catch (e) {}
    try {
      if (window.piSettingsBridge && window.piSettingsBridge.setParallelSlots) window.piSettingsBridge.setParallelSlots(n);
      else if (window.AndroidBridge && window.AndroidBridge.setPiPref) window.AndroidBridge.setPiPref('parallel_slots', String(n));
    } catch (e) {}
    var row = document.querySelector('.ms-parallel');
    if (row) paint(row, n);
    try { if (window.piSettingsBridge && window.piSettingsBridge.toast) window.piSettingsBridge.toast('并行会话上限：' + n); } catch (e) {}
  }
  window.piSetParallelSlots = setSlots;

  function paintMulti(box, on) {
    var bs = box.querySelectorAll('button');
    for (var i = 0; i < bs.length; i++) {
      bs[i].classList.toggle('on', (bs[i].getAttribute('data-m') === 'on') === !!on);
    }
  }

  function inject() {
    var root = document.getElementById('miuixSettingsRoot');
    if (!root) return;
    if (root.querySelector('.ms-parallel')) return;
    var card = root.querySelector('.ms-scroll .m-card');
    if (!card) return;
    var n = current();
    var row = document.createElement('div');
    row.className = 'ms-parallel';
    var head = document.createElement('div');
    head.className = 'ms-parallel-head';
    head.innerHTML = '<span>并行会话</span><small>最多同时跑几个任务</small>';
    var chips = document.createElement('div');
    chips.className = 'ms-parallel-chips';
    [1, 2, 3, 4, 5].forEach(function (k) {
      var b = document.createElement('button');
      b.type = 'button';
      b.setAttribute('data-n', String(k));
      b.textContent = String(k);
      b.addEventListener('click', function () { setSlots(k); });
      chips.appendChild(b);
    });
    row.appendChild(head);
    row.appendChild(chips);

    var mh = document.createElement('div');
    mh.className = 'ms-parallel-head';
    mh.style.marginTop = '12px';
    mh.innerHTML = '<span>子代理模式</span><small>主 Agent 拆任务，最多派 3 个子代理并行执行</small>';
    var mc = document.createElement('div');
    mc.className = 'ms-parallel-chips';
    ['off', 'on'].forEach(function (k) {
      var b = document.createElement('button');
      b.type = 'button';
      b.setAttribute('data-m', k);
      b.textContent = k === 'on' ? '开启' : '关闭';
      b.addEventListener('click', function () {
        try { localStorage.setItem('pi.multiAgent', k === 'on' ? '1' : '0'); } catch (e) {}
        paintMulti(mc, k === 'on');
        try { if (window.piSettingsBridge && window.piSettingsBridge.toast) window.piSettingsBridge.toast('子代理模式：' + (k === 'on' ? '开' : '关')); } catch (e) {}
      });
      mc.appendChild(b);
    });
    row.appendChild(mh);
    row.appendChild(mc);
    paintMulti(mc, (function(){ try { return localStorage.getItem('pi.multiAgent') !== '0'; } catch (e) { return true; } })());
    card.appendChild(row);
    paint(row, n);
  }

  // ---- 加密备份 / 恢复 ----
  // 口令走 piPromptPassword（masked input），只进内存；桥侧 PBKDF2+AES-GCM。
  // 恢复是破坏性操作：先 piConfirmDialog 明示会覆盖哪些数据，再输口令。

  function backupBridge() {
    return window.AndroidBridge || null;
  }

  function uiToast(msg) {
    try { if (window.piToast) { window.piToast(msg); return; } } catch (e) {}
  }

  function wireEncryptedBackup() {
    var encRow = document.getElementById('exportBackupEncRow');
    var resRow = document.getElementById('restoreBackupRow');
    if (!encRow || !resRow || encRow._piBkBound) return;
    encRow._piBkBound = true;

    encRow.addEventListener('click', function () {
      var ab = backupBridge();
      if (!ab || typeof ab.exportBackupEncrypted !== 'function') { uiToast('备份接口未连接'); return; }
      var ask = window.piPromptPassword;
      var confirm = window.piConfirmDialog;
      if (!ask || !confirm) { uiToast('对话框未就绪'); return; }
      confirm('加密备份包含工作区、会话、技能与配置。\n要连 API Key 一起备份吗？\n「确定」= 包含密钥；「取消」= 不包含。', '包含密钥', false)
        .then(function (includeKeys) {
          return ask('设置备份口令（至少 6 位，请牢记，忘了无法恢复）', '下一步').then(function (pw) {
            if (pw == null) return null;
            if (pw.length < 6) { uiToast('口令至少 6 位'); return null; }
            return ask('再输一遍确认口令', '导出').then(function (pw2) {
              if (pw2 == null) return null;
              if (pw !== pw2) { uiToast('两次口令不一致'); return null; }
              return { pw: pw, keys: !!includeKeys };
            });
          });
        })
        .then(function (r) {
          if (!r) return;
          uiToast('正在加密打包…');
          var out = {};
          try { out = JSON.parse(ab.exportBackupEncrypted(r.pw, r.keys) || '{}'); }
          catch (e) { out = { ok: false, error: e.message }; }
          if (!out.ok) { uiToast(out.error || '加密备份失败'); return; }
          uiToast('加密备份已导出：' + out.path);
        })
        .catch(function () { /* 用户取消 */ });
    });

    resRow.addEventListener('click', function () {
      var ab = backupBridge();
      if (!ab || typeof ab.restoreBackup !== 'function') { uiToast('恢复接口未连接'); return; }
      var ask = window.piPromptPassword;
      var confirm = window.piConfirmDialog;
      var prompt = window.piPromptDialog;
      if (!ask || !confirm || !prompt) { uiToast('对话框未就绪'); return; }
      confirm('恢复会覆盖当前工作区、会话与技能配置（旧数据先留副本，失败自动回滚）。\n备份文件须放在 /sdcard/cccodroid 下。继续？', '继续', true)
        .then(function (ok) {
          if (!ok) return null;
          return prompt('备份文件名（/sdcard/cccodroid 下的 .pibk 文件）', 'pi-backup.pibk', '下一步');
        })
        .then(function (name) {
          if (name == null || !String(name).trim()) return null;
          var n = String(name).trim();
          if (n.indexOf('/') >= 0 || n.indexOf('..') >= 0) { uiToast('只要文件名，不要路径'); return null; }
          return ask('输入备份口令', '恢复').then(function (pw) {
            if (pw == null) return null;
            return { path: '/sdcard/cccodroid/' + n, pw: pw };
          });
        })
        .then(function (r) {
          if (!r) return;
          uiToast('正在解密恢复…');
          var out = {};
          try { out = JSON.parse(ab.restoreBackup(r.path, r.pw) || '{}'); }
          catch (e) { out = { ok: false, error: e.message }; }
          if (!out.ok) { uiToast(out.error || '恢复失败'); return; }
          uiToast('恢复完成（' + out.files + ' 个文件），重启 Pi 生效');
        })
        .catch(function () { /* 用户取消 */ });
    });
  }

  // The legacy Miuix settings page is hidden in this build; watch just long
// enough to inject once, then disconnect so streaming DOM churn is free.
  try {
    var mo = new MutationObserver(function () {
      inject();
      var root = document.getElementById('miuixSettingsRoot');
      if (root && root.querySelector('.ms-parallel')) { try { mo.disconnect(); } catch (e) {} }
    });
    mo.observe(document.body, { childList: true, subtree: true });
  } catch (e) {}
  inject();
  wireEncryptedBackup();
})();
