/* components-panel.js — 组件库：Termux 扩展包（必装基础库 + 可选工具模块）与文档/OCR 组件。
   依赖 components-core.js（纯逻辑）与 AndroidBridge；所有文本走 textContent。 */
(function () {
  'use strict';

  function $(id) { return document.getElementById(id); }
  function core() { return window.PiComponentCore || null; }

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

  /** 确认框：window.piConfirmDialog 返回 Promise<boolean>。没有就当作同意。 */
  function askConfirm(msg, cb) {
    try {
      if (typeof window.piConfirmDialog === 'function') {
        var p = window.piConfirmDialog(msg, '继续', false);
        if (p && typeof p.then === 'function') {
          p.then(function (v) { cb(v === true); });
          return;
        }
      }
    } catch (e) {}
    cb(true);
  }

  // 当前标签：扩展库（Termux） / 文档与 OCR（旧的组件）。
  var ctab = 'termux';

  /** 塞一个「顶部标签」条。 */
  function tabBar() {
    var tabs = document.createElement('div');
    tabs.className = 'cl-tabs';
    function add(id, label) {
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'cl-tab' + (ctab === id ? ' on' : '');
      b.textContent = label;
      b.addEventListener('click', function () {
        if (ctab === id) return;
        ctab = id;
        render();
      });
      tabs.appendChild(b);
    }
    add('termux', '扩展库');
    add('docs', '文档与 OCR');
    return tabs;
  }

  // ====================================================================
  //  文档与 OCR 组件（原有组件管理器：pandoc + tessdata）
  // ====================================================================

  // 安装中/忙碌的组件 id。原生通过 window.piComponentProgress / piComponentResult 回报。
  var busy = [];
  var progress = {};      // id -> { done, total, phase, message }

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

  function renderDocs(box) {
    var c = core();
    if (!c) return;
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
    note.textContent = '文档转换与 OCR 组件从官方地址下载，先校验 SHA-256 再解压；校验不过不会写进设备。';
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
        b.addEventListener('click', function () { compInstall(comp.id); });
        actions.appendChild(b);
      } else {
        var rb = document.createElement('button');
        rb.className = 'chip';
        rb.textContent = '卸载';
        rb.addEventListener('click', function () { compRemove(comp.id); });
        actions.appendChild(rb);
        // 有更新版本时给「更新」：卸载重装，避免半个版本混在一起。
        var inst = data.installed[comp.id] || {};
        if (inst.version && comp.version && inst.version !== comp.version) {
          var ub = document.createElement('button');
          ub.className = 'chip';
          ub.textContent = '更新到 ' + comp.version;
          ub.addEventListener('click', function () {
            askConfirm('更新会先卸载旧版本，确认继续？', function (yes) {
              if (yes) removeThenInstall(comp.id);
            });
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

  function compInstall(id) {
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

  function compRemove(id) {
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
    compRemove(id);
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
      else if (pendingReinstall[id]) { pendingReinstall[id] = false; render(); compInstall(id); return; }
      else toast(r.removed ? '已卸载' : '本来就没装');
      render();
      return;
    }
    if (e.ok === false) toast(msg || '安装失败');
    else toast(msg || '安装完成');
    render();
  };

  // ====================================================================
  //  Termux 扩展库：必装基础库 + 可选工具模块
  //  数据来自 bridge.termuxList()（assets/termux-packages.json +
  //  usr/var/lib/pi-termux/installed.json）。安装/卸载走 termuxInstall /
  //  termuxRemove，回调 piTermuxProgress / piTermuxResult。
  // ====================================================================

  var tbusy = [];
  var tprogress = {};
  var tqueue = [];      // 排队中的 id（依赖链 / 一键安装）
  var tcurrent = '';    // 队列里正在装的那个
  var tReqOpen = false; // 必装基础库明细是否展开
  var tOpenMod = {};    // 可选模块默认折叠：cat -> 是否展开
  // 必装闸门：必装基础库没装齐时，组件库处于「锁定」状态——不能关闭，
  // 只显示必装组和一键安装。用户明确要求「必装库不安不能进去」。
  var tGate = false;

  // 下载源（镜像）选择与测速状态
  var tMirror = { info: null, open: false, testing: false, speeds: {} };

  var TCAT_ORDER = ['cli', 'editor', 'archive', 'net', 'data', 'build',
    'cc', 'android', 'gpu', 'media', 'lang-go', 'lang-node', 'lang-rust',
    'lang-python', 'lang-jvm', 'lang-php', 'lang-erlang', 'lang-lisp',
    'lang-modern', 'lang-retro', 'haskell'];
  var TCAT_NAME = {
    cli: ['命令行增强', '文件、进程与文本处理'],
    editor: ['终端编辑器', 'Vim / Neovim'],
    archive: ['压缩与归档', 'gzip / tar / zip'],
    net: ['网络与同步', '下载、同步与云存储'],
    data: ['文档与数据', 'Typst 排版与 DuckDB SQL'],
    build: ['构建工具', 'make / cmake'],
    cc: ['C/C++ 构建', 'clang / LLVM 工具链'],
    android: ['安卓打包', 'aapt2 / apksigner / d8'],
    gpu: ['GPU 图形', 'Vulkan 驱动与工具'],
    media: ['音视频', 'ffmpeg 与编解码库'],
    'lang-go': ['Go 语言', 'golang 工具链'],
    'lang-node': ['Node.js 生态', 'node / pnpm / yarn / bun / deno'],
    'lang-rust': ['Rust 语言', 'rustc / cargo'],
    'lang-python': ['Python 现代工具', 'python / uv / ruff'],
    'lang-jvm': ['JVM 语言', 'OpenJDK 21 / Kotlin'],
    'lang-php': ['PHP', 'php'],
    'lang-erlang': ['Erlang 与 Elixir', 'erlang / elixir'],
    'lang-lisp': ['Lisp 与 Scheme', 'guile / sbcl / racket'],
    'lang-modern': ['现代编译型语言', 'nim / crystal / ldc / zig'],
    'lang-retro': ['复古语言', 'tcl / gforth'],
    haskell: ['Haskell', 'ghc']
  };

  function tmarkBusy(id, on) {
    var i = tbusy.indexOf(id);
    if (on && i < 0) tbusy.push(id);
    if (!on && i >= 0) tbusy.splice(i, 1);
  }

  // termuxList() 会跨线程把 226 个包的清单序列化成 JSON 再传回 JS 解析。
  // 装 200 个包时每次 render 都调一遍 = 200 次全量序列化 + 解析，
  // 而且每次都卡在主线程上。这里缓存 600ms：安装期间同一批渲染只读一次。
  var tcache = { at: 0, data: null };
  function tload(force) {
    var ab = bridge();
    if (!ab || typeof ab.termuxList !== 'function') return null;
    var now = Date.now();
    if (!force && tcache.data && now - tcache.at < 600) return tcache.data;
    var raw = '';
    try { raw = ab.termuxList(); } catch (e) { return tcache.data; }
    var d = {};
    try { d = JSON.parse(raw || '{}'); } catch (e) { return tcache.data; }
    if (!d || !d.ok) return tcache.data;
    tcache = { at: now, data: d };
    return d;
  }
  function tinvalidate() { tcache.at = 0; }

  // ---- 下载源（镜像）----
  function tmirrorLoad(force) {
    if (tMirror.info && !force) return tMirror.info;
    var ab = bridge();
    if (!ab || typeof ab.termuxMirrors !== 'function') { tMirror.info = null; return null; }
    try {
      var r = JSON.parse(ab.termuxMirrors() || '{}');
      tMirror.info = r && r.ok && r.mirrors ? r : null;
    } catch (e) { tMirror.info = null; }
    return tMirror.info;
  }
  function tmirrorName(id) {
    var info = tmirrorLoad(false);
    if (info && info.mirrors) {
      for (var i = 0; i < info.mirrors.length; i++) {
        if (info.mirrors[i].id === id) return info.mirrors[i].name || id;
      }
    }
    return '清华源';
  }
  function tmirrorPick(id) {
    var ab = bridge();
    if (!ab || typeof ab.termuxSetMirror !== 'function') return;
    var r = {};
    try { r = JSON.parse(ab.termuxSetMirror(id) || '{}'); } catch (e) { r = {}; }
    if (r && r.ok) {
      tMirror.info = r;
      toast('下载源已切换为 ' + tmirrorName(r.current));
      render();
    } else {
      toast((r && r.error) || '切换下载源失败');
    }
  }
  function tmirrorTest() {
    var ab = bridge();
    if (!ab || typeof ab.termuxSpeedTest !== 'function') { toast('测速接口未连接'); return; }
    if (tMirror.testing) return;
    tMirror.testing = true;
    tMirror.speeds = {};
    render();
    try { ab.termuxSpeedTest(); } catch (e) { tMirror.testing = false; render(); }
  }
  function tmirrorFastest() {
    var best = '', bestMs = Infinity;
    var keys = Object.keys(tMirror.speeds || {});
    for (var i = 0; i < keys.length; i++) {
      var r = tMirror.speeds[keys[i]];
      if (r && r.ok && typeof r.ms === 'number' && r.ms < bestMs) { bestMs = r.ms; best = keys[i]; }
    }
    return best;
  }
  window.piMirrorSpeed = function (res) {
    tMirror.testing = false;
    tMirror.speeds = {};
    if (res && res.ok && res.results) {
      res.results.forEach(function (r) { if (r && r.id) tMirror.speeds[r.id] = r; });
    }
    render();
  };
  function tmirrorCard() {
    var card = document.createElement('div');
    card.className = 'cl-mod cl-mirror';
    var info = tmirrorLoad(false);
    var cur = info && info.current ? info.current : 'tuna';
    var head = document.createElement('div');
    head.className = 'cl-mod-head';
    var tb = document.createElement('div');
    tb.className = 'cl-mod-title';
    var b = document.createElement('b');
    b.textContent = '下载源';
    var sm = document.createElement('small');
    sm.textContent = '当前 ' + tmirrorName(cur);
    tb.appendChild(b); tb.appendChild(sm);
    head.appendChild(tb);
    var tog = document.createElement('button');
    tog.type = 'button'; tog.className = 'cl-link';
    tog.textContent = tMirror.open ? '收起' : '切换';
    tog.addEventListener('click', function () {
      tMirror.open = !tMirror.open;
      if (tMirror.open) tmirrorLoad(true);
      render();
    });
    head.appendChild(tog);
    card.appendChild(head);
    if (!tMirror.open) return card;
    if (!info || !info.mirrors) {
      var e0 = document.createElement('small');
      e0.className = 'comp-desc';
      e0.textContent = '没有可用的下载源列表';
      card.appendChild(e0);
      return card;
    }
    var list = document.createElement('div');
    list.className = 'cl-mirror-list';
    var fastest = tmirrorFastest();
    info.mirrors.forEach(function (m) {
      var row = document.createElement('button');
      row.type = 'button';
      row.className = 'cl-mirror-item' + (m.id === cur ? ' on' : '');
      var dot = document.createElement('span');
      dot.className = 'cl-mirror-dot';
      var nm = document.createElement('b');
      nm.textContent = (m.name || m.id) + (m.id === fastest ? ' · 最快' : '');
      var sp = document.createElement('small');
      var r = tMirror.speeds[m.id];
      if (tMirror.testing) sp.textContent = '测速中…';
      else if (r) sp.textContent = r.ok ? (r.ms + ' ms · ' + r.kbps + ' KB/s') : ('失败' + (r.error ? '：' + r.error : ''));
      else sp.textContent = m.base ? m.base.replace(/^https?:\/\//, '').replace(/\/.*$/, '') : '';
      row.appendChild(dot); row.appendChild(nm); row.appendChild(sp);
      row.addEventListener('click', function () { tmirrorPick(m.id); });
      list.appendChild(row);
    });
    card.appendChild(list);
    var acts = document.createElement('div');
    acts.className = 'comp-actions';
    var tbtn = document.createElement('button');
    tbtn.className = 'chip';
    tbtn.textContent = tMirror.testing ? '测速中…' : '全部测速';
    tbtn.addEventListener('click', function () { tmirrorTest(); });
    acts.appendChild(tbtn);
    if (fastest) {
      var fbtn = document.createElement('button');
      fbtn.className = 'chip cl-primary-chip';
      fbtn.textContent = '用最快：' + tmirrorName(fastest);
      fbtn.addEventListener('click', function () { tmirrorPick(fastest); });
      acts.appendChild(fbtn);
    }
    card.appendChild(acts);
    return card;
  }

  function tphaseText(phase) {
    var map = {
      download: '下载', verify: '校验 SHA-256', extract: '解包',
      rewrite: '重写路径前缀', merge: '合并到运行时', done: '完成', removed: '卸载'
    };
    return map[phase] || (phase || '处理中');
  }

  function tprogressText(p) {
    p = p || {};
    var label = tphaseText(p.phase);
    var extra = String(p.message || '').trim();
    // 原生消息和阶段名相同（"合并到运行时"）时不要拼两遍。
    if (extra === label || extra === String(p.phase || '')) extra = '';
    if (p.total > 0) return label + '  ' + fmtSize(p.done) + ' / ' + fmtSize(p.total);
    return label + (extra ? '  ' + extra : '');
  }

  function tappendProgress(row, id) {
    var p = tprogress[id] || {};
    var bar = document.createElement('div');
    bar.className = 'comp-bar';
    bar.setAttribute('data-progress-for', id);
    var fill = document.createElement('i');
    var pct = (p.total > 0) ? Math.min(100, Math.round(p.done / p.total * 100)) : 0;
    if (!(p.total > 0)) fill.className = 'indet';
    fill.style.width = pct + '%';
    bar.appendChild(fill);
    row.appendChild(bar);
    var pn = document.createElement('small');
    pn.className = 'comp-desc';
    pn.setAttribute('data-progress-text', id);
    pn.textContent = tprogressText(p);
    row.appendChild(pn);
  }

  /**
   * 进度就地刷新：只改已存在的进度条节点，不重建面板。
   *
   * 以前每次进度回调都调 render()，而 render() 会 innerHTML='' 重建整个
   * 组件库（226 个包行 + 21 个模块卡）。下载每 512KB 回调一次，等于主线程
   * 一直在重建 DOM —— 界面完全卡死，× 按钮的点击都排不上队。
   */
  function tpatchProgress(id) {
    var p = tprogress[id] || {};
    // 不拼 CSS 属性选择器（包名里有 + . 之类的字符，拼进去就得转义整条路径）。
    // 直接遍历带 data-progress-for 的节点比 getAttribute，数量只有一两个。
    var bar = null, pn = null;
    var bars = document.querySelectorAll('[data-progress-for]');
    for (var i = 0; i < bars.length; i++) {
      if (bars[i].getAttribute('data-progress-for') === id) { bar = bars[i]; break; }
    }
    if (!bar) return false;
    var texts = document.querySelectorAll('[data-progress-text]');
    for (var j = 0; j < texts.length; j++) {
      if (texts[j].getAttribute('data-progress-text') === id) { pn = texts[j]; break; }
    }
    var fill = bar.firstChild;
    var pct = (p.total > 0) ? Math.min(100, Math.round(p.done / p.total * 100)) : 0;
    if (fill) {
      if (p.total > 0) {
        fill.className = '';
        fill.style.width = pct + '%';
      } else {
        fill.className = 'indet';
      }
    }
    if (pn) {
      pn.textContent = tprogressText(p);
    }
    return true;
  }

  /** 必装基础库是否已装齐（闸门判据）。 */
  function tRequiredReady() {
    // 闸门判据必须读最新清单：缓存里可能还是装之前的状态。
    var d = tload(true);
    if (!d) return true;           // 接口没连上时不要把人锁在外面
    var inst = d.installed || {};
    var req = (d.packages || []).filter(function (p) { return p.group === 'required'; });
    if (!req.length) return true;
    for (var i = 0; i < req.length; i++) if (!inst[req[i].id]) return false;
    return true;
  }
  window.piRequiredReady = tRequiredReady;

  function tstateText(p, inst) {
    if (tbusy.indexOf(p.id) >= 0) return '安装中…';
    var have = inst && inst[p.id];
    if (have) return '已安装' + (p.version ? ' ' + p.version : '');
    return '未安装';
  }

  /** 单个可选包的一行（名字/版本、状态、描述、进度、安装或卸载）。 */
  function pkgRow(p, inst) {
    var row = document.createElement('div');
    row.className = 'ext-item comp-row';

    var head = document.createElement('div');
    head.className = 'comp-head';
    var name = document.createElement('b');
    name.textContent = p.name + (p.version ? '  ' + p.version : '');
    var state = document.createElement('span');
    state.className = 'comp-state';
    state.textContent = tstateText(p, inst);
    head.appendChild(name);
    head.appendChild(state);
    row.appendChild(head);

    var desc = document.createElement('small');
    desc.className = 'comp-desc';
    desc.textContent = (p.desc ? p.desc + ' · ' : '') + fmtSize(p.size);
    row.appendChild(desc);

    var isBusy = tbusy.indexOf(p.id) >= 0;
    if (isBusy) tappendProgress(row, p.id);

    var actions = document.createElement('div');
    actions.className = 'comp-actions';
    if (isBusy) {
      var sp = document.createElement('span');
      sp.className = 'comp-desc';
      sp.textContent = '安装中，请稍候';
      actions.appendChild(sp);
    } else if (!inst[p.id]) {
      var b = document.createElement('button');
      b.className = 'chip';
      b.textContent = '安装';
      b.addEventListener('click', function () { tinstallChain(p.id); });
      actions.appendChild(b);
    } else {
      var rb = document.createElement('button');
      rb.className = 'chip';
      rb.textContent = '卸载';
      rb.addEventListener('click', function () { tremove(p.id); });
      actions.appendChild(rb);
    }
    row.appendChild(actions);
    return row;
  }

  /**
   * 模块卡片。list 是这个模块里的包（有序），opts:
   *   badge  必装徽标文字
   *   rows   true 时把每个包的行列出来
   *   toggle 额外按钮（如「查看明细」）
   */
  function moduleCard(title, sub, list, inst, opts) {
    opts = opts || {};
    var card = document.createElement('div');
    card.className = 'cl-mod';

    var head = document.createElement('div');
    head.className = 'cl-mod-head';
    var titleBox = document.createElement('div');
    titleBox.className = 'cl-mod-title';
    var tb = document.createElement('b');
    tb.textContent = title;
    titleBox.appendChild(tb);
    if (opts.badge) {
      var bd = document.createElement('span');
      bd.className = 'cl-badge';
      bd.textContent = opts.badge;
      titleBox.appendChild(bd);
    }
    var sm = document.createElement('small');
    sm.textContent = sub;
    titleBox.appendChild(sm);
    head.appendChild(titleBox);

    var acts = document.createElement('div');
    acts.className = 'cl-mod-acts';

    var have = 0;
    list.forEach(function (p) { if (inst[p.id]) have++; });
    if (have >= list.length) {
      var done = document.createElement('span');
      done.className = 'comp-desc';
      done.textContent = '已装齐';
      acts.appendChild(done);
    } else {
      var btn = document.createElement('button');
      btn.className = 'chip cl-mod-btn';
      btn.textContent = '一键安装 · ' + (list.length - have) + ' 个';
      btn.addEventListener('click', function () { tinstallGroup(list); });
      acts.appendChild(btn);
    }
    if (opts.toggle) acts.appendChild(opts.toggle);
    head.appendChild(acts);
    card.appendChild(head);

    if (opts.rows) {
      var rows = document.createElement('div');
      rows.className = 'cl-mod-rows';
      list.forEach(function (p) { rows.appendChild(pkgRow(p, inst)); });
      card.appendChild(rows);
    }
    return card;
  }

  function renderTermux(box) {
    var d = tload();
    if (!d) {
      var e = document.createElement('div');
      e.className = 'ext-empty';
      e.textContent = '扩展库接口未连接';
      box.appendChild(e);
      return;
    }
    var pkgs = d.packages || [];
    var inst = d.installed || {};

    var reqList = [];
    var optList = [];
    var byCat = {};
    pkgs.forEach(function (p) {
      if (p.group === 'required') { reqList.push(p); return; }
      optList.push(p);
      var cat = p.cat || 'cli';
      if (!byCat[cat]) byCat[cat] = [];
      byCat[cat].push(p);
    });

    // ---- 总览卡：已装统计 + 全部安装 ----
    var haveAll = 0, sizeAll = 0, pendingSize = 0, pendingN = 0;
    pkgs.forEach(function (p) {
      sizeAll += Number(p.size) || 0;
      if (inst[p.id]) haveAll++;
      else { pendingN++; pendingSize += Number(p.size) || 0; }
    });

    var ov = document.createElement('div');
    ov.className = 'cl-ov';

    var ovTop = document.createElement('div');
    ovTop.className = 'cl-ov-top';
    var ovTitle = document.createElement('b');
    ovTitle.textContent = 'Termux 扩展库';
    var ovStat = document.createElement('span');
    ovStat.className = 'cl-ov-stat';
    ovStat.textContent = '已装 ' + haveAll + ' / ' + pkgs.length + ' · ' + fmtSize(sizeAll);
    ovTop.appendChild(ovTitle);
    ovTop.appendChild(ovStat);
    ov.appendChild(ovTop);

    var ovNote = document.createElement('small');
    ovNote.className = 'comp-desc';
    var minfo = tmirrorLoad(false);
    ovNote.textContent = tmirrorName(minfo && minfo.current ? minfo.current : 'tuna') + '的 Termux 官方包，SHA-256 校验后装进应用运行时。先装必装基础库，可选工具就能用了。';
    ov.appendChild(ovNote);

    // 全部装完（pendingN=0）就不再画进度：哪怕有迟到的状态没清掉，
    // 也不能出现「已装 226/226」还挂着「下载 10 MB / 215.9 MB」。
    if (pendingN > 0 && tcurrent && tbusy.indexOf(tcurrent) >= 0) tappendProgress(ov, tcurrent);

    var ovActs = document.createElement('div');
    ovActs.className = 'comp-actions';
    // 检查更新：把已装但清单里版本变了的包列出来，一键更新
    var updBtn = document.createElement('button');
    updBtn.className = 'chip';
    updBtn.textContent = '检查更新';
    updBtn.addEventListener('click', function () { tcheckUpdates(); });
    ovActs.appendChild(updBtn);
    if (pendingN > 0) {
      var allBtn = document.createElement('button');
      allBtn.className = 'chip cl-primary-chip';
      allBtn.textContent = '全部安装 · ' + pendingN + ' 个 · ' + fmtSize(pendingSize);
      allBtn.addEventListener('click', function () { tinstallAll(); });
      ovActs.appendChild(allBtn);
    } else {
      var allDone = document.createElement('span');
      allDone.className = 'comp-desc';
      allDone.textContent = '全部已安装';
      ovActs.appendChild(allDone);
    }
    ov.appendChild(ovActs);
    box.appendChild(ov);

    // ---- 下载源（镜像）选择 + 测速 ----
    box.appendChild(tmirrorCard());

    // ---- 必装基础库 ----
    var reqHave = 0, reqSize = 0;
    reqList.forEach(function (p) { reqSize += Number(p.size) || 0; if (inst[p.id]) reqHave++; });
    var reqToggle = document.createElement('button');
    reqToggle.type = 'button';
    reqToggle.className = 'cl-link';
    reqToggle.textContent = tReqOpen ? '收起明细' : '明细';
    reqToggle.addEventListener('click', function () { tReqOpen = !tReqOpen; render(); });

    var reqMod = moduleCard(
      '必装基础库',
      reqList.length + ' 个 · 已装 ' + reqHave + ' · ' + fmtSize(reqSize) + ' · 其它包依赖这些运行库',
      reqList, inst,
      { badge: '必装', rows: false, toggle: reqToggle }
    );
    if (tReqOpen) {
      var detail = document.createElement('div');
      detail.className = 'cl-detail';
      reqList.forEach(function (p) {
        var line = document.createElement('div');
        line.className = 't-req-line';
        line.textContent = p.id + (inst[p.id] ? ' ✓' : '');
        detail.appendChild(line);
      });
      reqMod.appendChild(detail);
    }
    box.appendChild(reqMod);

    if (tGate && !tRequiredReady()) {
      var gateNote = document.createElement('div');
      gateNote.className = 'cl-gate';
      gateNote.textContent = '首次使用需要先装好必装基础库（Pi 运行时依赖它们）。装完自动进入。';
      box.appendChild(gateNote);
    }

    // ---- 可选工具模块 ----
    if (tGate && !tRequiredReady()) return;   // 闸门期间不展示可选模块，避免误点
    for (var ci = 0; ci < TCAT_ORDER.length; ci++) {
      var cid = TCAT_ORDER[ci];
      var list = byCat[cid];
      if (!list || !list.length) continue;
      var meta = TCAT_NAME[cid] || [cid, ''];
      var sz = 0;
      list.forEach(function (p) { sz += Number(p.size) || 0; });
      var mopen = !!tOpenMod[cid];
      var mtog = document.createElement('button');
      mtog.type = 'button';
      mtog.className = 'cl-link';
      mtog.textContent = mopen ? '收起' : '展开';
      (function (cid2) {
        mtog.addEventListener('click', function () { tOpenMod[cid2] = !tOpenMod[cid2]; render(); });
      })(cid);
      box.appendChild(moduleCard(meta[0], list.length + ' 个 · ' + fmtSize(sz) + (meta[1] ? ' · ' + meta[1] : ''), list, inst, { rows: mopen, toggle: mtog }));
    }
    // 未知分类兜底
    var rest = optList.filter(function (p) { return TCAT_ORDER.indexOf(p.cat || 'cli') < 0; });
    if (rest.length) box.appendChild(moduleCard('其它', rest.length + ' 个', rest, inst, { rows: true }));
  }

  // 顶层渲染：标签 + 内容
  // 安装期间一次队列会触发上百次 render（每装完一个包一次）。全量重建
  // 226 行 DOM 每次几十毫秒，串起来就是「卡死、点不动」。这里把同一帧内的
  // 多次请求合并成一次，并且只在真的该重画时才重画。
  var renderTimer = 0;
  var renderPending = false;
  function render() {
    if (renderPending) return;
    renderPending = true;
    renderTimer = setTimeout(function () {
      renderPending = false;
      renderNow();
    }, 60);
  }
  function renderNow() {
    clearTimeout(renderTimer);
    renderTimer = 0;
    renderPending = false;
    var box = $('compBody');
    if (!box) return;
    box.innerHTML = '';
    box.appendChild(tabBar());
    if (ctab === 'docs') renderDocs(box);
    else renderTermux(box);
  }

  /** 按依赖顺序排好要装的 id（跳过已装的）。 */
  function tplan(ids) {
    var d = tload();
    if (!d) return [];
    var byId = {};
    (d.packages || []).forEach(function (p) { byId[p.id] = p; });
    var inst = d.installed || {};
    var seen = {};
    var order = [];
    function visit(pid) {
      if (seen[pid]) return;
      seen[pid] = true;
      if (inst[pid]) return;
      if (!byId[pid]) return;
      var req = byId[pid].requires || [];
      for (var i = 0; i < req.length; i++) visit(req[i]);
      order.push(pid);
    }
    for (var i = 0; i < ids.length; i++) visit(ids[i]);
    return order;
  }

  function tqueuePush(ids) {
    if (!ids.length) return;
    // 运行时还没展开完就别往 usr/ 里装包：ensureRuntime 会 deleteRec(usr)
    // 把刚装的库全抹掉（用户实测「首页装一半，进去说什么都没安装」）。
    try {
      var ab0 = bridge();
      if (ab0 && typeof ab0.runtimeReady === 'function' && !ab0.runtimeReady()) {
        toast('正在展开本地运行时，稍候…');
        return;
      }
    } catch (e) { }
    // 去重：已装的、正在装的、排队中的都不再入队。
    // 以前重复点击「全部安装」会把同一个包（比如 216 MB 的 ghc）排两遍：
    // 第一遍装完已装数变成 226/226，第二遍又从头下载 → 界面显示「全部已安装」
    // 却还挂着「下载 10.0 MB / 215.9 MB」的进度条。
    var fresh = null;
    try { fresh = tload(true); } catch (e) { fresh = null; }
    var instNow = (fresh && fresh.installed) || {};
    var addedIds = [];
    for (var i = 0; i < ids.length; i++) {
      var id0 = ids[i];
      if (!id0 || instNow[id0]) continue;
      if (id0 === tcurrent || tbusy.indexOf(id0) >= 0) continue;
      if (tqueue.indexOf(id0) >= 0 || addedIds.indexOf(id0) >= 0) continue;
      addedIds.push(id0);
    }
    if (!addedIds.length) { render(); return; }
    for (var j = 0; j < addedIds.length; j++) tqueue.push(addedIds[j]);
    // 整条队列先交给原生并行预取（4 条连接）。安装线程仍然串行解包合并，
    // 但轮到某个包时它多半已经躺在缓存里了 —— 这是「下载慢」的主要来源。
    var ab = bridge();
    if (ab && typeof ab.termuxPrefetch === 'function') {
      try { ab.termuxPrefetch(JSON.stringify(addedIds)); } catch (e) {}
    }
    if (!tcurrent) tstep();
    render();
  }

  function tstep() {
    if (tqueue.length === 0) {
      tcurrent = '';
      // 整批装完：撤掉前台服务（通知栏那条「正在安装」消失）。
      var ab0 = bridge();
      if (ab0 && typeof ab0.termuxEndBatch === 'function') {
        try { ab0.termuxEndBatch(); } catch (e) {}
      }
      render();
      return;
    }
    var id = tqueue.shift();
    tcurrent = id;
    var ab = bridge();
    if (!ab || typeof ab.termuxInstall !== 'function') {
      tcurrent = ''; tqueue = []; toast('扩展库接口未连接'); render(); return;
    }
    tmarkBusy(id, true);
    tprogress[id] = { done: 0, total: 0, phase: 'download', message: '' };
    try {
      ab.termuxInstall(id);
    } catch (e) {
      tmarkBusy(id, false); tcurrent = ''; tqueue = [];
      toast('无法开始安装');
    }
    render();
  }

  function tinstallChain(id) {
    var order = tplan([id]);
    if (!order.length) { toast('已经装好了'); return; }
    tqueuePush(order);
  }

  /** 一键安装一组包（模块卡用）。 */
  function tinstallGroup(list) {
    var ids = [];
    list.forEach(function (p) { ids.push(p.id); });
    var order = tplan(ids);
    if (!order.length) { toast('这一组已经装齐了'); return; }
    tqueuePush(order);
  }

  /** 一键安装全部（必装 + 可选）。 */
  function tinstallAll() {
    var d = tload();
    if (!d) return;
    var inst = d.installed || {};
    var ids = [];
    var byId = {};
    (d.packages || []).forEach(function (p) { byId[p.id] = p; if (!inst[p.id]) ids.push(p.id); });
    var order = tplan(ids);
    if (!order.length) { toast('已经全部装好了'); return; }
    var size = 0;
    order.forEach(function (id) { size += Number((byId[id] || {}).size) || 0; });
    askConfirm('将下载并安装 ' + order.length + ' 个包（约 ' + fmtSize(size) + '），继续？', function (yes) {
      if (yes) tqueuePush(order);
    });
  }

  /**
   * 检查更新：已装版本与清单版本不一致的包。
   *
   * 注意 installed 里存的是「安装时的清单版本」，清单本身随 APK 更新，
   * 所以升级 APK 后这里就能看出哪些包需要重装到新版本。
   */
  function tstale() {
    var d = tload();
    if (!d) return [];
    var inst = d.installed || {};
    var out = [];
    (d.packages || []).forEach(function (p) {
      var have = inst[p.id];
      if (!have) return;
      if (have.version && p.version && String(have.version) !== String(p.version)) out.push(p);
    });
    return out;
  }
  window.piTermuxStale = tstale;

  function tcheckUpdates() {
    var stale = tstale();
    if (!stale.length) { toast('已是最新版本'); return; }
    var names = stale.slice(0, 5).map(function (p) { return p.name || p.id; }).join('、');
    var more = stale.length > 5 ? (' 等 ' + stale.length + ' 个') : '';
    askConfirm('有 ' + stale.length + ' 个包可更新：' + names + more + '。现在更新？', function (yes) {
      if (!yes) return;
      // 更新 = 逐个「先卸再装」，避免半个版本混在一起。
      // 以前只调度了 ids[0]，后面的包永远不会更新。
      tUpdQueue = stale.map(function (p) { return p.id; });
      tUpdNext();
    });
  }
  var pendingUpd = {};
  var tUpdQueue = [];
  function tUpdNext() {
    if (!tUpdQueue.length) { toast('更新完成'); render(); return; }
    if (tcurrent || tqueue.length || tbusy.length) { setTimeout(tUpdNext, 300); return; }
    var id = tUpdQueue.shift();
    var ab = bridge();
    if (!ab || typeof ab.termuxRemove !== 'function') { toast('接口未连接'); return; }
    tprogress[id] = { done: 0, total: 0, phase: 'removed', message: '' };
    tmarkBusy(id, true);
    pendingUpd[id] = true;
    render();
    try { ab.termuxRemove(id); } catch (e) {
      tmarkBusy(id, false);
      delete pendingUpd[id];
      delete tprogress[id];
      tUpdNext();
    }
  }

  function tremove(id) {
    var ab = bridge();
    if (!ab || typeof ab.termuxRemove !== 'function') { toast('扩展库接口未连接'); return; }
    tmarkBusy(id, true);
    tprogress[id] = { done: 0, total: 0, phase: 'removed', message: '' };
    render();
    try { ab.termuxRemove(id); } catch (e) {
      tmarkBusy(id, false); toast('无法卸载'); render();
    }
  }

  // 原生回报：进度
  // 只就地更新进度条，绝不重建面板 —— 这是「组件库卡死、退不出去」的根因。
  window.piTermuxProgress = function (e) {
    if (!e || !e.id) return;
    tprogress[e.id] = {
      done: Number(e.done) || 0,
      total: Number(e.total) || 0,
      phase: e.phase || '',
      message: e.message || ''
    };
    if (!tpatchProgress(e.id)) {
      // 这个包还没有进度条节点（刚进队列/刚切回来）：补一次完整渲染即可。
      tmarkBusy(e.id, true);
      render();
    }
  };

  // 原生回报：结果
  window.piTermuxResult = function (e) {
    if (!e || !e.id) return;
    var id = e.id;
    tmarkBusy(id, false);
    delete tprogress[id];
    // 已装清单变了：缓存必须立刻失效，否则下一个包看到的是旧状态。
    tinvalidate();
    if (e.phase === 'removed') {
      if (pendingUpd[id]) {
        delete pendingUpd[id];
        // 更新流程：卸完立刻装新版本；装完后由 tUpdNext 轮询到空闲再更新下一个。
        if (e.ok === false) { tUpdNext(); return; }
        var plan = tplan([id]);
        if (plan.length) tqueuePush(plan);
        tUpdNext();
        return;
      }
      toast(e.message || (e.ok === false ? '卸载失败' : '已卸载'));
      render();
      return;
    }
    if (e.ok === false) {
      tqueue = [];
      tcurrent = '';
      if (tbusy.length === 0) tprogress = {};
      // 失败也要收掉前台服务通知，否则通知栏那条「正在安装组件」永远挂着。
      try { var abe = bridge(); if (abe && typeof abe.termuxEndBatch === 'function') abe.termuxEndBatch(); } catch (err) {}
      toast(e.message || '安装失败');
      render();
      return;
    }
    if (tcurrent === id && tqueue.length > 0) { tstep(); return; }
    if (tcurrent === id) tcurrent = '';
    if (tqueue.length === 0 && tbusy.length === 0) {
      // 队列结束：清掉任何残留的进度状态，界面只留「全部已安装」。
      tprogress = {};
      try { var abx = bridge(); if (abx && typeof abx.termuxEndBatch === 'function') abx.termuxEndBatch(); } catch (err) {}
    }
    toast(e.message || '安装完成');
    // 必装库装齐了：通知欢迎页往下走（不关窗口，让用户自己看到「已装齐」）。
    if (tRequiredReady()) {
      var wasGate = tGate;
      tGate = false;
      if (wasGate) toast('必装基础库已就绪');
      try { if (window.piRequiredLibsDone) window.piRequiredLibsDone(); } catch (err) {}
    }
    render();
  };

  window.piOpenComponents = function (gate) {
    var sheet = $('compSheet');
    var scrim = $('compScrim');
    if (!sheet) return;
    tGate = !!gate;
    if (typeof window.piShowSheet === 'function') {
      window.piShowSheet(sheet, scrim);
    } else {
      sheet.classList.remove('hidden');
      if (scrim) scrim.classList.remove('hidden');
    }
    // 打开要立刻有内容：清掉缓存读最新的已装状态，同步渲染一次。
    tinvalidate();
    renderNow();
  };

  window.piCloseComponents = function () {
    var sheet = $('compSheet');
    var scrim = $('compScrim');
    if (!sheet) return;
    // 闸门只拦「一个包都没开始装」的情况：那是用户想跳过必装库直接进主界面。
    // 安装已经在跑的时候必须允许关闭 —— 关掉窗口不等于中止安装，后台会继续，
    // 装完自动放行。以前这里无条件拦住，用户被锁在一个关不掉的窗口里。
    var installing = !!tcurrent || tqueue.length > 0 || tbusy.length > 0;
    if (tGate && !installing && !tRequiredReady()) {
      toast('请先开始安装必装基础库');
      return;
    }
    if (tGate && installing) {
      toast('安装继续在后台进行，装完自动进入');
    }
    tGate = false;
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
