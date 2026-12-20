/* Liquid glass parameter editor.
   Schema mirrors the native GlassParams keys; the dock is the live preview. */
(function () {
  'use strict';

  var bridge = window.AndroidBridge || null;
  var root = document.getElementById('glassEditor');
  var listEl = document.getElementById('geList');
  var searchEl = document.getElementById('geSearch');
  var countEl = document.getElementById('geCount');
  var dirtyEl = document.getElementById('geDirty');
  if (!root || !listEl) return;

  var SCHEMA = [
    { g: '光学与折射', icon: '◐', rows: [
      { k: 'brightness', l: '亮度', min: -1, max: 1, step: 0.01, def: 0 },
      { k: 'contrast', l: '对比度', min: 0, max: 2, step: 0.01, def: 1 },
      { k: 'saturation', l: '饱和度', min: 0, max: 3, step: 0.01, def: 1.5 },
      { k: 'blur', l: '高斯模糊半径', min: 0, max: 20, step: 0.5, def: 8, unit: 'dp' },
      { k: 'lens', l: '透镜强度', min: 0, max: 40, step: 1, def: 24, unit: 'dp' }
    ]},
    { g: '颜色', icon: '◑', rows: [
      { k: 'tintColor', l: '容器颜色', type: 'color', def: 0xFF121212 },
      { k: 'tintAlpha', l: '容器颜色透明度', min: 0, max: 1, step: 0.01, def: 0.4 },
      { k: 'accentColor', l: '选中强调色', type: 'color', def: 0xFF0091FF }
    ]},
    { g: '液态标签栏', icon: '▥', rows: [
      { k: 'iconSize', l: '图标大小', min: 16, max: 40, step: 1, def: 24, unit: 'dp' },
      { k: 'labelSize', l: '标签字号', min: 8, max: 18, step: 1, def: 11, unit: 'sp' }
    ]}
  ];

  var ALL = [];
  SCHEMA.forEach(function (g) { g.rows.forEach(function (r) { ALL.push(r); }); });

  var state = {};
  var initial = {};
  var open = false;
  var rowEls = {};
  var activePreset = '';

  function signed(n) { return (n | 0); }
  function hexOf(c) {
    var v = c >>> 0;
    return '#' + ('000000' + (v & 0xFFFFFF).toString(16)).slice(-6);
  }
  function rgbOf(c) { return signed(0xFF000000 | (c & 0xFFFFFF)); }
  function fmt(v, step, unit) {
    var dec = step >= 1 ? 0 : (step >= 0.1 ? 1 : 2);
    var s = Number(v).toFixed(dec);
    return s + (unit || '');
  }
  function isCorner(r) { return !!r.corner; }

  var pendingPatch = {};
  var applyTimer = 0;
  function apply(patch) {
    for (var k in patch) pendingPatch[k] = patch[k];
    if (applyTimer) return;
    applyTimer = setTimeout(function () {
      var p = pendingPatch;
      pendingPatch = {};
      applyTimer = 0;
      try { bridge && bridge.glassApply(JSON.stringify(p)); } catch (e) {}
    }, 80);
  }

  function loadState() {
    var raw = '{}';
    try { raw = bridge && bridge.glassGet ? bridge.glassGet() : '{}'; } catch (e) {}
    var obj = {};
    try { obj = JSON.parse(raw) || {}; } catch (e) {}
    state = {};
    ALL.forEach(function (r) {
      var v = obj[r.k];
      if (v === undefined || v === null) v = r.def;
      if (r.type === 'toggle') v = !!v;
      else if (r.type === 'color') v = signed(v);
      else v = Number(v);
      state[r.k] = v;
    });
    initial = JSON.parse(JSON.stringify(state));
  }

  function dirtyCount() {
    var n = 0;
    ALL.forEach(function (r) { if (state[r.k] !== initial[r.k]) n++; });
    return n;
  }

  function updateDirty() {
    var n = dirtyCount();
    dirtyEl.textContent = n ? ('已修改 ' + n + ' 项') : '未修改';
  }

  function setFill(el, v, min, max) {
    var pct = max > min ? ((v - min) / (max - min)) * 100 : 0;
    el.style.setProperty('--fill', Math.max(0, Math.min(100, pct)) + '%');
  }

  function makeToggle(r) {
    var row = document.createElement('div');
    row.className = 'ge-row ge-toggle';
    var label = document.createElement('div');
    label.className = 'ge-label';
    label.textContent = r.l;
    var sw = document.createElement('button');
    sw.className = 'ge-switch' + (state[r.k] ? ' on' : '');
    sw.setAttribute('role', 'switch');
    sw.setAttribute('aria-checked', state[r.k] ? 'true' : 'false');
    sw.addEventListener('click', function () {
      state[r.k] = !state[r.k];
      sw.classList.toggle('on', state[r.k]);
      sw.setAttribute('aria-checked', state[r.k] ? 'true' : 'false');
      var patch = {}; patch[r.k] = state[r.k]; apply(patch);
      if (r.k === 'capsule') syncCorners();
      updateDirty();
      activePreset = ''; syncPresets();
    });
    row.appendChild(label);
    row.appendChild(sw);
    rowEls[r.k] = row;
    return row;
  }

  function makeColor(r) {
    var row = document.createElement('div');
    row.className = 'ge-row';
    var top = document.createElement('div');
    top.className = 'ge-row-top';
    var label = document.createElement('div');
    label.className = 'ge-label';
    label.textContent = r.l;
    var val = document.createElement('div');
    val.className = 'ge-val';
    var wrap = document.createElement('div');
    wrap.className = 'ge-color-row';

    var swatch = document.createElement('label');
    swatch.className = 'ge-swatch';
    var input = document.createElement('input');
    input.type = 'color';
    input.value = hexOf(state[r.k] || 0xFFFFFF);
    swatch.appendChild(input);

    var autoBtn = null;
    if (r.auto) {
      autoBtn = document.createElement('button');
      autoBtn.className = 'ge-auto' + (state[r.k] === 0 ? ' on' : '');
      autoBtn.textContent = '自动';
      autoBtn.addEventListener('click', function () {
        state[r.k] = 0;
        autoBtn.classList.add('on');
        input.value = '#ffffff';
        val.textContent = '跟随主题';
        var patch = {}; patch[r.k] = 0; apply(patch);
        updateDirty(); activePreset = ''; syncPresets();
      });
    }

    function refresh() {
      if (r.auto && state[r.k] === 0) {
        val.textContent = '跟随主题';
        return;
      }
      val.textContent = hexOf(state[r.k]);
      input.value = hexOf(state[r.k]);
    }
    input.addEventListener('input', function () {
      var c = rgbOf(parseInt(input.value.slice(1), 16));
      state[r.k] = c;
      if (autoBtn) autoBtn.classList.remove('on');
      val.textContent = hexOf(c);
      var patch = {}; patch[r.k] = c; apply(patch);
      updateDirty(); activePreset = ''; syncPresets();
    });

    top.appendChild(label);
    top.appendChild(val);
    wrap.appendChild(swatch);
    if (autoBtn) wrap.appendChild(autoBtn);
    row.appendChild(top);
    row.appendChild(wrap);
    refresh();
    rowEls[r.k] = row;
    return row;
  }

  function makeRange(r) {
    var row = document.createElement('div');
    row.className = 'ge-row' + (isCorner(r) ? ' ge-corner-wrap' : '');
    var top = document.createElement('div');
    top.className = 'ge-row-top';
    var label = document.createElement('div');
    label.className = 'ge-label';
    label.textContent = r.l;
    var val = document.createElement('div');
    val.className = 'ge-val';
    val.textContent = fmt(state[r.k], r.step, r.unit || '');
    top.appendChild(label);
    top.appendChild(val);
    var input = document.createElement('input');
    input.type = 'range';
    input.className = 'ge-slider';
    input.min = String(r.min);
    input.max = String(r.max);
    input.step = String(r.step);
    input.value = String(state[r.k]);
    setFill(input, state[r.k], r.min, r.max);
    input.addEventListener('input', function () {
      var v = Number(input.value);
      state[r.k] = v;
      val.textContent = fmt(v, r.step, r.unit || '');
      setFill(input, v, r.min, r.max);
      var patch = {}; patch[r.k] = v; apply(patch);
      updateDirty(); activePreset = ''; syncPresets();
    });
    row.appendChild(top);
    row.appendChild(input);
    if (isCorner(r)) row.dataset.corner = '1';
    rowEls[r.k] = row;
    return row;
  }

  function syncCorners() {
    var on = !!state.capsule;
    Object.keys(rowEls).forEach(function (k) {
      var el = rowEls[k];
      if (el && el.dataset && el.dataset.corner === '1') {
        el.style.display = on ? 'none' : '';
      }
    });
  }

  function build() {
    listEl.innerHTML = '';
    rowEls = {};
    SCHEMA.forEach(function (g) {
      var group = document.createElement('div');
      group.className = 'ge-group';
      var head = document.createElement('div');
      head.className = 'ge-group-head';
      var t = document.createElement('span');
      t.textContent = (g.icon ? g.icon + '  ' : '') + g.g;
      var n = document.createElement('span');
      n.textContent = g.rows.length + ' 项';
      head.appendChild(t); head.appendChild(n);
      var card = document.createElement('div');
      card.className = 'ge-card';
      g.rows.forEach(function (r) {
        var el;
        if (r.type === 'toggle') el = makeToggle(r);
        else if (r.type === 'color') el = makeColor(r);
        else el = makeRange(r);
        card.appendChild(el);
      });
      group.appendChild(head);
      group.appendChild(card);
      listEl.appendChild(group);
    });
    countEl.textContent = ALL.length + ' 项调节 · 实时预览';
    syncCorners();
    updateDirty();
  }

  function syncPresets() {
    var chips = root.querySelectorAll('.ge-chip');
    for (var i = 0; i < chips.length; i++) {
      chips[i].classList.toggle('on', chips[i].getAttribute('data-preset') === activePreset);
    }
  }

  function refreshValues() {
    ALL.forEach(function (r) {
      var el = rowEls[r.k];
      if (!el) return;
      if (r.type === 'toggle') {
        var sw = el.querySelector('.ge-switch');
        if (sw) {
          sw.classList.toggle('on', !!state[r.k]);
          sw.setAttribute('aria-checked', state[r.k] ? 'true' : 'false');
        }
      } else if (r.type === 'color') {
        var input = el.querySelector('input[type=color]');
        if (input && !(r.auto && state[r.k] === 0)) input.value = hexOf(state[r.k]);
        var vv = el.querySelector('.ge-val');
        if (vv) vv.textContent = (r.auto && state[r.k] === 0) ? '跟随主题' : hexOf(state[r.k]);
        var ab = el.querySelector('.ge-auto');
        if (ab) ab.classList.toggle('on', state[r.k] === 0);
      } else {
        var sl = el.querySelector('.ge-slider');
        if (sl) {
          sl.value = String(state[r.k]);
          setFill(sl, state[r.k], r.min, r.max);
        }
        var v = el.querySelector('.ge-val');
        if (v) v.textContent = fmt(state[r.k], r.step, r.unit || '');
      }
    });
    syncCorners();
    updateDirty();
    syncPresets();
  }

  function filter(q) {
    q = (q || '').trim().toLowerCase();
    var groups = root.querySelectorAll('.ge-group');
    for (var i = 0; i < groups.length; i++) {
      var card = groups[i].querySelector('.ge-card');
      var rows = card.querySelectorAll('.ge-row');
      var visible = 0;
      for (var j = 0; j < rows.length; j++) {
        var txt = rows[j].textContent.toLowerCase();
        var show = !q || txt.indexOf(q) >= 0;
        rows[j].style.display = show ? '' : 'none';
        if (show) visible++;
      }
      groups[i].style.display = visible ? '' : 'none';
    }
    syncCorners();
  }

  function openEditor() {
    if (open) return;
    open = true;
    activePreset = '';
    loadState();
    build();
    searchEl.value = '';
    listEl.scrollTop = 0;
    root.classList.remove('hidden');
    document.body.classList.add('ge-open');
    requestAnimationFrame(function () {
      requestAnimationFrame(function () { root.classList.add('open'); });
    });
    try { bridge && bridge.dockVisible && bridge.dockVisible(true); } catch (e) {}
    try { bridge && bridge.dockRefresh && bridge.dockRefresh(); } catch (e) {}
    setTimeout(function () { try { bridge && bridge.dockRefresh && bridge.dockRefresh(); } catch (e) {} }, 320);
  }

  function closeEditor(revert) {
    if (!open) return;
    open = false;
    root.classList.remove('open');
    document.body.classList.remove('ge-open');
    if (revert) { try { bridge && bridge.glassRevert && bridge.glassRevert(); } catch (e) {} }
    setTimeout(function () {
      root.classList.add('hidden');
      try { if (window.syncNativeDock) window.syncNativeDock(); } catch (e) {}
      try { bridge && bridge.dockRefresh && bridge.dockRefresh(); } catch (e) {}
    }, 240);
  }

  // Buttons
  document.getElementById('geClose').addEventListener('click', function () { closeEditor(true); });
  document.getElementById('geCancel').addEventListener('click', function () { closeEditor(true); });
  document.getElementById('geSave').addEventListener('click', function () {
    try { bridge && bridge.glassSave && bridge.glassSave(); } catch (e) {}
    closeEditor(false);
  });
  document.getElementById('geReset').addEventListener('click', function () {
    try { bridge && bridge.glassReset && bridge.glassReset(); } catch (e) {}
    setTimeout(function () { loadState(); refreshValues(); }, 60);
  });
  document.getElementById('gePresets').addEventListener('click', function (ev) {
    var b = ev.target.closest('.ge-chip');
    if (!b) return;
    var name = b.getAttribute('data-preset');
    activePreset = name;
    try { bridge && bridge.glassPreset && bridge.glassPreset(name); } catch (e) {}
    setTimeout(function () { loadState(); refreshValues(); }, 60);
  });
  searchEl.addEventListener('input', function () { filter(searchEl.value); });

  var entry = document.getElementById('openGlassEditor');
  if (entry) entry.addEventListener('click', openEditor);

  window.piCloseGlassEditor = function () {
    if (!open) return false;
    closeEditor(true);
    return true;
  };

  window.piOpenGlassEditor = openEditor;
})();